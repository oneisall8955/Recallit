import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PartialAppSettingsSchema } from '@recall/shared';
import { MemoryEnricher } from '../src/ai/enricher.js';
import { runMigrations } from '../src/db/index.js';
import { RecallRepository } from '../src/db/repository.js';
import { SyncScheduler } from '../src/scheduler/index.js';
import type { SyncCoordinator } from '../src/sync/coordinator.js';

function createTestRepo() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  runMigrations(db);
  return { db, repo: new RecallRepository(db) };
}

describe('Fixed-rate interval scheduler & settings', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('triggers GitHub at 15m and V2EX at 10m in interval mode and stops cleanly on stop()', () => {
    vi.useFakeTimers();
    const { db, repo } = createTestRepo();
    repo.saveSettings({
      github: {
        enabled: true,
        token: 'ghp_test',
        syncMode: 'interval',
        syncIntervalMinutes: 15,
      },
      v2ex: {
        enabled: true,
        username: 'demo',
        syncMode: 'interval',
        syncIntervalMinutes: 10,
      },
    });

    const trigger = vi.fn();
    const coordinator = { trigger } as unknown as SyncCoordinator;
    const scheduler = new SyncScheduler(repo, new MemoryEnricher(repo), undefined, coordinator);
    scheduler.start();

    vi.advanceTimersByTime(9 * 60_000);
    expect(trigger).not.toHaveBeenCalled();

    // 10m -> V2EX fires
    vi.advanceTimersByTime(1 * 60_000);
    expect(trigger).toHaveBeenCalledTimes(1);
    expect(trigger).toHaveBeenLastCalledWith('v2ex', { full: false, queueIfBusy: false });

    // 15m -> GitHub fires
    vi.advanceTimersByTime(5 * 60_000);
    expect(trigger).toHaveBeenCalledTimes(2);
    expect(trigger).toHaveBeenLastCalledWith('github', { full: false, queueIfBusy: false });

    // 20m -> V2EX fires again
    vi.advanceTimersByTime(5 * 60_000);
    expect(trigger).toHaveBeenCalledTimes(3);
    expect(trigger).toHaveBeenLastCalledWith('v2ex', { full: false, queueIfBusy: false });

    scheduler.stop();
    vi.advanceTimersByTime(60 * 60_000);
    expect(trigger).toHaveBeenCalledTimes(3);

    db.close();
  });

  it('clears interval timers when switching from interval to cron and calling reload()', () => {
    vi.useFakeTimers();
    const { db, repo } = createTestRepo();
    repo.saveSettings({
      github: {
        enabled: true,
        token: 'ghp_test',
        syncMode: 'interval',
        syncIntervalMinutes: 15,
        syncCron: '0 4 * * *',
      },
      v2ex: {
        enabled: true,
        username: 'demo',
        syncMode: 'interval',
        syncIntervalMinutes: 10,
        syncCron: '30 4 * * *',
      },
    });

    const trigger = vi.fn();
    const coordinator = { trigger } as unknown as SyncCoordinator;
    const scheduler = new SyncScheduler(repo, new MemoryEnricher(repo), undefined, coordinator);
    scheduler.start();

    // Switch both to cron (04:00 / 04:30) and reload
    repo.saveSettings({
      github: { syncMode: 'cron', syncCron: '0 4 * * *' },
      v2ex: { syncMode: 'cron', syncCron: '30 4 * * *' },
    });
    scheduler.reload();

    // Advance 30 minutes (would have fired 3 V2EX + 2 GitHub ticks if interval survived)
    vi.advanceTimersByTime(30 * 60_000);
    expect(trigger).not.toHaveBeenCalled();

    scheduler.stop();
    db.close();
  });

  it('validates syncIntervalMinutes bounds [1, 10080] and persists syncMode in DB', () => {
    expect(
      PartialAppSettingsSchema.safeParse({ github: { syncMode: 'interval', syncIntervalMinutes: 0 } })
        .success,
    ).toBe(false);
    expect(
      PartialAppSettingsSchema.safeParse({
        v2ex: { syncMode: 'interval', syncIntervalMinutes: 10081 },
      }).success,
    ).toBe(false);
    expect(
      PartialAppSettingsSchema.safeParse({ github: { syncMode: 'interval', syncIntervalMinutes: 1 } })
        .success,
    ).toBe(true);
    expect(
      PartialAppSettingsSchema.safeParse({
        v2ex: { syncMode: 'interval', syncIntervalMinutes: 10080 },
      }).success,
    ).toBe(true);

    const { db, repo } = createTestRepo();
    const defaults = repo.getPublicSettings();
    expect(defaults.github.syncMode).toBe('cron');
    expect(defaults.github.syncIntervalMinutes).toBe(360);
    expect(defaults.v2ex.syncMode).toBe('cron');
    expect(defaults.v2ex.syncIntervalMinutes).toBe(240);

    repo.saveSettings({
      github: { syncMode: 'interval', syncIntervalMinutes: 30 },
      v2ex: { syncMode: 'interval', syncIntervalMinutes: 45 },
    });

    const reloaded = repo.getPublicSettings();
    expect(reloaded.github.syncMode).toBe('interval');
    expect(reloaded.github.syncIntervalMinutes).toBe(30);
    expect(reloaded.v2ex.syncMode).toBe('interval');
    expect(reloaded.v2ex.syncIntervalMinutes).toBe(45);

    db.close();
  });
});
