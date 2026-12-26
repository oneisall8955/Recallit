import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/index.js';
import { RecallRepository } from '../src/db/repository.js';
import { syncGitHubStars } from '../src/connectors/github.js';
import { SyncCoordinator } from '../src/sync/coordinator.js';
import { createApp } from '../src/app.js';

function createTestDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  runMigrations(db);
  return { db, repo: new RecallRepository(db) };
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('SyncCoordinator, orphan cleanup, abort, and README preserve', () => {
  it('cleanupOrphanedSyncRuns transitions stuck running/queued rows to cancelled and backfills counts from sync_run_items', () => {
    const { db, repo } = createTestDb();

    const stuckRunning = repo.createSyncRun('github_star', 'incremental', 'running');
    const stuckQueued = repo.createSyncRun('v2ex', 'full', 'queued');

    const m1 = repo.upsertMemory({
      source: 'github_star',
      externalId: 'orp-1',
      title: 'org/repo-1',
      content: 'desc 1',
    }).record;
    const m2 = repo.upsertMemory({
      source: 'github_star',
      externalId: 'orp-2',
      title: 'org/repo-2',
      content: 'desc 2',
    }).record;
    repo.recordSyncRunItem(stuckRunning.id, m1, 'added');
    repo.recordSyncRunItem(stuckRunning.id, m2, 'updated');

    // Simulate stale zero columns before cleanup
    db.prepare('UPDATE sync_runs SET items_fetched = 0, items_added = 0, items_updated = 0 WHERE id = ?').run(
      stuckRunning.id,
    );

    const cleaned = repo.cleanupOrphanedSyncRuns();
    expect(cleaned).toBe(2);

    const afterRunning = repo.getSyncRunById(stuckRunning.id)!;
    expect(afterRunning.status).toBe('cancelled');
    expect(afterRunning.finishedAt).toBeTruthy();
    expect(afterRunning.itemsAdded).toBe(1);
    expect(afterRunning.itemsUpdated).toBe(1);
    expect(afterRunning.itemsFetched).toBe(2);
    expect(afterRunning.error).toContain('重启');

    const afterQueued = repo.getSyncRunById(stuckQueued.id)!;
    expect(afterQueued.status).toBe('cancelled');
    expect(afterQueued.finishedAt).toBeTruthy();

    db.close();
  });

  it('deduplicates same-mode triggers, queues different-mode triggers once, and auto-runs or cancels cleanly', async () => {
    const { db, repo } = createTestDb();
    repo.saveSettings({
      github: { token: 'ghp_test', username: 'octo', fetchReadme: false, enabled: true },
    });

    const firstStarted = createDeferred();
    const releaseFirst = createDeferred();
    const secondStarted = createDeferred();
    const releaseSecond = createDeferred();
    let callCount = 0;

    const coordinator = new SyncCoordinator(repo, {
      githubRunner: async (r, opts) => {
        callCount += 1;
        const run = opts?.existingRun ?? r.createSyncRun('github_star', opts?.full ? 'full' : 'incremental');
        if (callCount === 1) {
          firstStarted.resolve();
          await releaseFirst.promise;
        } else {
          secondStarted.resolve();
          await releaseSecond.promise;
        }
        return r.finishSyncRun(run.id, {
          status: 'success',
          itemsFetched: 1,
          itemsAdded: 1,
          itemsUpdated: 0,
        })!;
      },
    });

    // 1. Start incremental sync
    const t1 = coordinator.trigger('github', { full: false });
    expect(t1.disposition).toBe('started');
    expect(t1.run.status).toBe('running');
    await firstStarted.promise;

    // 2. Duplicate same-mode trigger while running -> already_running
    const t2 = coordinator.trigger('github', { full: false });
    expect(t2.disposition).toBe('already_running');
    expect(t2.run.id).toBe(t1.run.id);
    expect(callCount).toBe(1);

    // 3. Different-mode trigger while running -> queued (1 slot)
    const t3 = coordinator.trigger('github', { full: true });
    expect(t3.disposition).toBe('queued');
    expect(t3.run.status).toBe('queued');

    // 4. Third trigger while queue occupied -> already_queued
    const t4 = coordinator.trigger('github', { full: false, queueIfBusy: true });
    expect(t4.disposition).toBe('already_queued');
    expect(t4.run.id).toBe(t3.run.id);

    // 5. Release first run -> queued run should auto-start
    releaseFirst.resolve();
    await secondStarted.promise;
    expect(callCount).toBe(2);
    expect(repo.getSyncRunById(t3.run.id)!.status).toBe('running');

    releaseSecond.resolve();
    await new Promise((res) => setTimeout(res, 20));
    expect(repo.getSyncRunById(t3.run.id)!.status).toBe('success');

    db.close();
  });

  it('aborts an in-flight sync via stopRun, preserves partial items and old cursor, and sets status=cancelled', async () => {
    const { db, repo } = createTestDb();
    repo.saveSettings({
      github: { token: 'ghp_test', username: 'octo', fetchReadme: false, enabled: true },
    });

    // Seed an existing successful run cursor so we can verify abort does NOT advance it
    const seedRun = repo.createSyncRun('github_star', 'incremental');
    repo.finishSyncRun(seedRun.id, {
      status: 'success',
      itemsFetched: 1,
      itemsAdded: 1,
      itemsUpdated: 0,
      cursor: '2026-12-01T00:00:00Z',
    });

    const page1 = [
      {
        starred_at: '2026-12-26T10:00:00Z',
        repo: {
          id: 9001,
          full_name: 'org/partial-item',
          name: 'partial-item',
          owner: { login: 'org' },
          html_url: 'https://github.com/org/partial-item',
          description: 'Fetched before cancel',
          language: 'TypeScript',
          stargazers_count: 10,
          topics: [],
        },
      },
      // Fill 100 items so sync tries to fetch page 2
      ...Array.from({ length: 99 }, (_, i) => ({
        starred_at: `2026-12-25T${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00Z`,
        repo: {
          id: 9100 + i,
          full_name: `org/item-${i}`,
          name: `item-${i}`,
          owner: { login: 'org' },
          html_url: `https://github.com/org/item-${i}`,
          description: `Item ${i}`,
          language: 'TS',
          stargazers_count: 1,
          topics: [],
        },
      })),
    ];

    const page2Started = createDeferred();
    let observedAbort = false;

    const controller = new AbortController();
    const run = repo.createSyncRun('github_star', 'incremental');

    const syncPromise = syncGitHubStars(repo, {
      existingRun: run,
      signal: controller.signal,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (new URL(url).searchParams.get('page') === '1') {
          return new Response(JSON.stringify(page1), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        page2Started.resolve();
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            observedAbort = true;
            const err = new Error('The operation was aborted.');
            err.name = 'AbortError';
            reject(err);
          });
        });
      },
    });

    await page2Started.promise;
    controller.abort();
    const finished = await syncPromise;

    expect(observedAbort).toBe(true);
    expect(finished.status).toBe('cancelled');
    expect(finished.itemsAdded).toBe(100);
    expect(finished.error).toContain('停止');
    // Cursor MUST remain old cursor (2026-12-01), NOT 2026-12-26
    expect(finished.cursor).toBe('2026-12-01T00:00:00Z');

    // Partial item is preserved in DB and sync_run_items
    expect(repo.getExternalMemory('github_star', '9001')).not.toBeNull();
    const detail = repo.getSyncRunDetail(run.id)!;
    expect(detail.items).toHaveLength(100);

    // HTTP stop endpoint test for orphaned queued row via createApp
    const { app, scheduler } = createApp(db);
    const orphanQueued = repo.createSyncRun('v2ex', 'full', 'queued');
    const stopRes = await app.request(`/api/sync/runs/${orphanQueued.id}/stop`, { method: 'POST' });
    expect(stopRes.status).toBe(200);
    const stopJson = (await stopRes.json()) as { ok: boolean; run: { status: string } };
    expect(stopJson.ok).toBe(true);
    expect(stopJson.run.status).toBe('cancelled');

    scheduler.stop();
    db.close();
  });

  it('preserves existing README content and reports 0 false updates on unchanged GitHub re-sync', async () => {
    const { db, repo } = createTestDb();
    repo.saveSettings({
      github: { token: 'ghp_test', username: 'octo', fetchReadme: true, enabled: true },
    });

    const starPayload = [
      {
        starred_at: '2026-12-20T10:00:00Z',
        repo: {
          id: 7777,
          full_name: 'NebuSec/ArtexPot',
          name: 'ArtexPot',
          owner: { login: 'NebuSec' },
          html_url: 'https://github.com/NebuSec/ArtexPot',
          description: 'Lightweight honeypot tool',
          language: 'Go',
          stargazers_count: 512,
          topics: ['security'],
        },
      },
    ];

    let readmeCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/user/starred')) {
        return new Response(JSON.stringify(starPayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/readme')) {
        readmeCalls += 1;
        return new Response('# ArtexPot\n\nFull README excerpt that must be preserved.', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const run1 = await syncGitHubStars(repo, { fetchImpl: mockFetch, full: true });
    expect(run1.status).toBe('success');
    expect(run1.itemsAdded).toBe(1);
    expect(readmeCalls).toBe(1);

    // Full re-sync skips README fetch for existing repo and MUST preserve README + report 0 false updates
    const run2 = await syncGitHubStars(repo, { fetchImpl: mockFetch, full: true });
    expect(run2.status).toBe('success');
    expect(run2.itemsAdded).toBe(0);
    expect(run2.itemsUpdated).toBe(0);
    expect(readmeCalls).toBe(1);

    const stored = repo.getExternalMemory('github_star', '7777')!;
    expect(stored.content).toContain('Lightweight honeypot tool');
    expect(stored.content).toContain('Full README excerpt that must be preserved.');

    db.close();
  });
});
