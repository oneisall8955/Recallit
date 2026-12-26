import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { WSContext } from 'hono/ws';
import { runMigrations } from '../src/db/index.js';
import { RecallRepository } from '../src/db/repository.js';
import { EdgeGateway } from '../src/edge/gateway.js';

function createTestDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  runMigrations(db);
  return { db, repo: new RecallRepository(db) };
}

describe('Canonical multi-client idempotency, monotonic merge, startup dedup & EdgeGateway', () => {
  it('merges multi-client V2EX reply submissions monotonically without downgrading content/rawMeta or duplicating', () => {
    const { db, repo } = createTestDb();

    // 1. Browser Extension submits rich reply with replyAnchor, nodeTitle, and full topic content
    const fromExt = repo.upsertMemory({
      source: 'v2ex_reply',
      platform: 'v2ex',
      action: 'replied',
      externalId: '1267730:reply18',
      url: 'https://www.v2ex.com/t/1267730',
      title: 'zed 内存占用明明比 VSCode 更高，怎么就是轻量级呢？',
      content: '完整主题正文与首屏精选回复……非常长非常详尽的上下文内容（长度远超桌面版简版）。',
      myTrace: 'winc 更精简，秒开，更强更丝滑，内存没看',
      occurredAt: '2026-12-26T02:02:48.000Z',
      rawMeta: {
        topicId: '1267730',
        replyAnchor: 'reply18',
        node: 'programmer',
        nodeTitle: '程序员',
        timeText: '6 小时 23 分钟前',
      },
    });
    expect(fromExt.action).toBe('inserted');

    // 2. Edge Desktop submits same reply without replyAnchor, shorter content, missing nodeTitle, jittered relative time
    const fromDesktop = repo.upsertMemory({
      source: 'v2ex_reply',
      platform: 'v2ex',
      action: 'replied',
      externalId: '1267730:legacyhash99',
      url: 'https://www.v2ex.com/t/1267730',
      title: 'zed 内存占用明明比 VSCode 更高，怎么就是轻量级呢？',
      content: '简短摘要',
      myTrace: 'winc 更精简，秒开，更强更丝滑，内存没看',
      occurredAt: '2026-12-26T02:01:48.000Z', // 1 min jitter within 15 min window
      rawMeta: {
        topicId: '1267730',
        node: 'programmer',
        timeText: '6 小时 24 分钟前',
      },
    });

    expect(fromDesktop.action).toBe('unchanged');
    expect(repo.listMemories({ limit: 10 })).toHaveLength(1);
    const saved = repo.getMemoryById(fromExt.record.id)!;
    expect(saved.externalId).toBe('1267730:reply18');
    expect(saved.content).toContain('非常长非常详尽的上下文内容');
    expect(saved.rawMeta.nodeTitle).toBe('程序员');
    expect(saved.rawMeta.replyAnchor).toBe('reply18');
    expect(saved.occurredAt).toBe('2026-12-26T02:02:48.000Z');

    db.close();
  });

  it('deduplicates v2ex_favorite by topicId, v2ex_thank within same UTC minute, and github_star case-insensitively', () => {
    const { db, repo } = createTestDb();

    // v2ex_favorite
    const f1 = repo.upsertMemory({
      source: 'v2ex_favorite',
      platform: 'v2ex',
      action: 'favorited',
      externalId: '1100123',
      url: 'https://www.v2ex.com/t/1100123',
      title: '轻量级蜜罐推荐',
      content: '完整主题正文与附言',
      rawMeta: { topicId: '1100123', nodeTitle: '信息安全' },
    });
    const f2 = repo.upsertMemory({
      source: 'v2ex_favorite',
      platform: 'v2ex',
      action: 'favorited',
      externalId: 'fav:1100123',
      url: 'https://www.v2ex.com/t/1100123',
      title: '轻量级蜜罐推荐',
      content: '简短',
      rawMeta: { topicId: '1100123' },
    });
    expect(f1.action).toBe('inserted');
    expect(f2.record.id).toBe(f1.record.id);

    // v2ex_thank: same topic + counterpart (case-insensitive) + same UTC minute
    const t1 = repo.upsertMemory({
      source: 'v2ex_thank',
      platform: 'v2ex',
      action: 'thanked',
      counterpart: 'Greenm',
      externalId: '1100123:2026-12-26T06:47:49.000Z:Greenm',
      url: 'https://www.v2ex.com/t/1100123',
      title: '轻量级蜜罐推荐',
      myTrace: '感谢了 @Greenm 的回复：推荐 ArtexPot',
      occurredAt: '2026-12-26T06:47:49.000Z',
      rawMeta: { topicId: '1100123' },
    });
    const t2 = repo.upsertMemory({
      source: 'v2ex_thank',
      platform: 'v2ex',
      action: 'thanked',
      counterpart: 'greenm',
      externalId: 'alt-thank-id-2',
      url: 'https://www.v2ex.com/t/1100123',
      title: '轻量级蜜罐推荐',
      myTrace: '感谢了 @Greenm 的回复：推荐 ArtexPot',
      occurredAt: '2026-12-26T06:47:12.000Z',
      rawMeta: { topicId: '1100123' },
    });
    expect(t1.action).toBe('inserted');
    expect(t2.record.id).toBe(t1.record.id);

    // github_star: matches by URL / title case-insensitively
    const g1 = repo.upsertMemory({
      source: 'github_star',
      platform: 'github',
      action: 'starred',
      externalId: '123456',
      url: 'https://github.com/NebuSec/ArtexPot',
      title: 'NebuSec/ArtexPot',
      content: 'Full README excerpt',
    });
    const g2 = repo.upsertMemory({
      source: 'github_star',
      platform: 'github',
      action: 'starred',
      externalId: 'gh:nebusec/artexpot',
      url: 'https://github.com/nebusec/artexpot',
      title: 'nebusec/artexpot',
      content: 'Short',
    });
    expect(g1.action).toBe('inserted');
    expect(g2.record.id).toBe(g1.record.id);
    expect(repo.getMemoryById(g1.record.id)!.content).toBe('Full README excerpt');

    expect(repo.listMemories({ limit: 20 })).toHaveLength(3);
    db.close();
  });

  it('deduplicateExistingMemories merges legacy duplicate v2ex_reply rows, preserves user_note, re-points sync_run_items, and cleans FTS', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON;');
    runMigrations(db);

    const runId = 'run-dedup-1';
    db.prepare(
      `INSERT INTO sync_runs (id, connector, mode, status, started_at, finished_at)
       VALUES (?, 'v2ex', 'incremental', 'success', '2026-12-26T08:00:00Z', '2026-12-26T08:01:00Z')`,
    ).run(runId);

    // Loser row (no replyAnchor, shorter content, HAS user_note!)
    db.prepare(
      `INSERT INTO memories (
         id, source, platform, action, external_id, url, title, content, my_trace, user_note,
         occurred_at, synced_at, updated_at, raw_meta
       ) VALUES (?, 'v2ex_reply', 'v2ex', 'replied', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'dup-loser',
      '1267730:oldhash1',
      'https://www.v2ex.com/t/1267730',
      'zed 内存占用明明比 VSCode 更高，怎么就是轻量级呢？',
      '简短内容',
      'winc 更精简，秒开，更强更丝滑，内存没看',
      '重要批注：要保留！',
      '2026-12-26T02:02:00.000Z',
      '2026-12-26T08:00:00.000Z',
      '2026-12-26T08:00:00.000Z',
      JSON.stringify({ topicId: '1267730', node: 'programmer' }),
    );
    db.prepare(
      `INSERT INTO memories_fts (memory_id, title_seg, trace_seg, note_seg, ai_seg, content_seg)
       VALUES (?, 'zed', 'winc', '保留', '', '简短')`,
    ).run('dup-loser');

    // Winner row (has replyAnchor, richer content & nodeTitle)
    db.prepare(
      `INSERT INTO memories (
         id, source, platform, action, external_id, url, title, content, my_trace, user_note,
         occurred_at, synced_at, updated_at, raw_meta
       ) VALUES (?, 'v2ex_reply', 'v2ex', 'replied', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'dup-winner',
      '1267730:reply18',
      'https://www.v2ex.com/t/1267730',
      'zed 内存占用明明比 VSCode 更高，怎么就是轻量级呢？',
      '完整主题正文与首屏精选回复……非常长',
      'winc 更精简，秒开，更强更丝滑，内存没看',
      '',
      '2026-12-26T02:02:48.000Z',
      '2026-12-26T08:01:00.000Z',
      '2026-12-26T08:01:00.000Z',
      JSON.stringify({ topicId: '1267730', replyAnchor: 'reply18', node: 'programmer', nodeTitle: '程序员' }),
    );
    db.prepare(
      `INSERT INTO memories_fts (memory_id, title_seg, trace_seg, note_seg, ai_seg, content_seg)
       VALUES (?, 'zed', 'winc', '', '', '完整')`,
    ).run('dup-winner');

    // sync_run_items pointing to loser should be re-pointed to winner
    db.prepare(
      `INSERT INTO sync_run_items (id, run_id, memory_id, source, platform, action, change_type, title, url, occurred_at, synced_at)
       VALUES ('sri-1', ?, 'dup-loser', 'v2ex_reply', 'v2ex', 'replied', 'added', 'zed', 'https://www.v2ex.com/t/1267730', '2026-12-26T02:02:00Z', '2026-12-26T08:00:00Z')`,
    ).run(runId);

    // Run startup migration -> deduplicateExistingMemories
    runMigrations(db);

    const remaining = db
      .prepare('SELECT id, user_note, content, raw_meta FROM memories')
      .all() as Array<{ id: string; user_note: string; content: string; raw_meta: string }>;
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe('dup-winner');
    expect(remaining[0].user_note).toBe('重要批注：要保留！');
    expect(remaining[0].content).toContain('非常长');
    expect(JSON.parse(remaining[0].raw_meta).nodeTitle).toBe('程序员');

    const itemRef = db
      .prepare('SELECT memory_id FROM sync_run_items WHERE id = ?')
      .get('sri-1') as { memory_id: string };
    expect(itemRef.memory_id).toBe('dup-winner');

    const ftsRows = db
      .prepare('SELECT memory_id FROM memories_fts')
      .all() as Array<{ memory_id: string }>;
    expect(ftsRows.map((r) => r.memory_id)).toEqual(['dup-winner']);

    db.close();
  });

  it('EdgeGateway replies with heartbeat_ack and ignores close from stale socket with same nodeId', () => {
    const { db, repo } = createTestDb();
    const gateway = new EdgeGateway(repo);

    const sent1: string[] = [];
    const sent2: string[] = [];
    const ws1 = { send: (msg: string) => sent1.push(msg) } as unknown as WSContext;
    const ws2 = { send: (msg: string) => sent2.push(msg) } as unknown as WSContext;

    const h1 = gateway.registerSocket(ws1, 'node-a');
    h1.handleMessage(JSON.stringify({ type: 'hello', nodeId: 'win-pc', name: 'Old PC', capabilities: ['v2ex'] }));
    h1.handleMessage(JSON.stringify({ type: 'heartbeat', ts: 123 }));

    expect(sent1).toHaveLength(1);
    const ack = JSON.parse(sent1[0]) as { type: string; ts: number };
    expect(ack.type).toBe('heartbeat_ack');
    expect(typeof ack.ts).toBe('number');

    // New socket reconnects with same nodeId before old socket closes
    const h2 = gateway.registerSocket(ws2, 'node-b');
    h2.handleMessage(JSON.stringify({ type: 'hello', nodeId: 'win-pc', name: 'New PC', capabilities: ['v2ex'] }));

    // Stale old socket closes -> MUST NOT evict New PC!
    h1.handleClose();
    const nodesAfterStaleClose = gateway.getConnectedNodes();
    expect(nodesAfterStaleClose).toHaveLength(1);
    expect(nodesAfterStaleClose[0].name).toBe('New PC');

    // Closing the active socket removes it properly
    h2.handleClose();
    expect(gateway.getConnectedNodes()).toHaveLength(0);

    db.close();
  });
});
