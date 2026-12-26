import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/index.js';
import { RecallRepository } from '../src/db/repository.js';
import {
  buildReplyExternalId,
  findUserReplyInTopic,
  parseRelativeOrAbsoluteTime,
  parseV2exTopicHtml,
} from '../src/connectors/v2exParser.js';

describe('V2EX Chinese/relative date parsing & stable reply IDs', () => {
  const REF_NOW = new Date('2026-12-26T08:30:00.000Z'); // 2026-12-26 16:30 +08:00

  it('parses Chinese dates, explicit years, slash dates, ISO +08:00, and relative offsets', () => {
    expect(parseRelativeOrAbsoluteTime('11 月 15 日', REF_NOW)).toMatch(/^2026-11-15T/);
    expect(parseRelativeOrAbsoluteTime('10 月 29 日', REF_NOW)).toMatch(/^2026-10-29T/);
    expect(parseRelativeOrAbsoluteTime('2025 年 10 月 29 日', REF_NOW)).toMatch(/^2025-10-29T/);
    expect(parseRelativeOrAbsoluteTime('2026-12-26 14:47:49 +08:00', REF_NOW)).toBe(
      '2026-12-26T06:47:49.000Z',
    );
    expect(parseRelativeOrAbsoluteTime('2026/11/14 21:30', REF_NOW)).toBe(
      '2026-11-14T13:30:00.000Z',
    );

    const rel6h23m = new Date(parseRelativeOrAbsoluteTime('6 小时 23 分钟前', REF_NOW)).getTime();
    expect(REF_NOW.getTime() - rel6h23m).toBe((6 * 60 + 23) * 60_000);

    const rel3d = new Date(parseRelativeOrAbsoluteTime('3 天前', REF_NOW)).getTime();
    expect(REF_NOW.getTime() - rel3d).toBe(3 * 86_400_000);
  });

  it('rolls year back for omitted-year dates in the future (e.g. "12 月 31 日" on 2026-01-05)', () => {
    const janNow = new Date('2026-01-05T02:00:00.000Z');
    expect(parseRelativeOrAbsoluteTime('12 月 31 日', janNow)).toMatch(/^2025-12-31T/);
  });

  it('produces stable replyAnchor external IDs and extracts exact reply createdAt from topic HTML', () => {
    expect(buildReplyExternalId('1257127', '11 月 15 日', '赞一个', 'reply25')).toBe(
      '1257127:reply25',
    );
    // Changing relative time text does not change fallback hash when replyAnchor is absent
    expect(buildReplyExternalId('1257127', '3 天前', '同一条回复内容', null)).toBe(
      buildReplyExternalId('1257127', '4 天前', '同一条回复内容', null),
    );

    const html = `
      <h1>20261114 - 楼中楼样式调整</h1>
      <div id="r_9001" class="cell">
        <span class="no">25</span>
        <strong><a href="/member/liuzc" class="dark">liuzc</a></strong>
        <span class="ago" title="2026-11-15 11:22:33 +08:00">1 个月前</span>
        <div class="reply_content">新的楼中楼视觉清爽很多！</div>
      </div>
    `;
    const topic = parseV2exTopicHtml(html, '1257127');
    expect(topic.replies).toHaveLength(1);
    const matched = findUserReplyInTopic(topic, 'liuzc', '新的楼中楼', 'reply25');
    expect(matched).not.toBeNull();
    expect(matched!.createdAt).toBe('2026-11-15T03:22:33.000Z');
  });

  it('backfills legacy v2ex_reply rows with occurred_at within 60s of synced_at via runMigrations', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON;');
    runMigrations(db);

    const syncedAt = '2026-12-26T08:26:10.000Z';
    const badOccurredAt = '2026-12-26T08:26:05.000Z'; // within 60s of synced_at

    db.prepare(
      `INSERT INTO memories (
         id, source, platform, action, external_id, url, title, content, my_trace,
         occurred_at, synced_at, updated_at, raw_meta
       ) VALUES (?, 'v2ex_reply', 'v2ex', 'replied', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'legacy-1',
      '1257127:oldhash1234',
      'https://www.v2ex.com/t/1257127',
      '20261114 - 楼中楼样式调整',
      '',
      '新的楼中楼视觉清爽很多！',
      badOccurredAt,
      syncedAt,
      syncedAt,
      JSON.stringify({ topicId: '1257127', replyAnchor: 'reply25', timeText: '11 月 15 日' }),
    );

    // Re-running migrations triggers idempotent backfill
    runMigrations(db);

    const row = db
      .prepare('SELECT occurred_at FROM memories WHERE id = ?')
      .get('legacy-1') as { occurred_at: string };
    expect(row.occurred_at).toMatch(/^2026-11-15T/);

    db.close();
  });

  it('deduplicates legacy v2ex_reply rows when re-synced with new stable replyAnchor externalId', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON;');
    runMigrations(db);
    const repo = new RecallRepository(db);

    const legacy = repo.upsertMemory({
      source: 'v2ex_reply',
      platform: 'v2ex',
      action: 'replied',
      externalId: '1257127:legacyhash01',
      url: 'https://www.v2ex.com/t/1257127',
      title: '20261114 - 楼中楼样式调整',
      myTrace: '新的楼中楼视觉清爽很多！',
      occurredAt: '2026-12-26T08:26:05.000Z',
      rawMeta: { topicId: '1257127', replyAnchor: 'reply25', timeText: '11 月 15 日' },
    }).record;

    // Re-sync with stable externalId `1257127:reply25` and exact createdAt
    const resynced = repo.upsertMemory({
      source: 'v2ex_reply',
      platform: 'v2ex',
      action: 'replied',
      externalId: '1257127:reply25',
      url: 'https://www.v2ex.com/t/1257127',
      title: '20261114 - 楼中楼样式调整',
      myTrace: '新的楼中楼视觉清爽很多！',
      occurredAt: '2026-11-15T03:22:33.000Z',
      rawMeta: { topicId: '1257127', replyAnchor: 'reply25', timeText: '11 月 15 日' },
    });

    expect(resynced.action).toBe('updated');
    expect(resynced.record.id).toBe(legacy.id);
    expect(resynced.record.externalId).toBe('1257127:reply25');
    expect(resynced.record.occurredAt).toBe('2026-11-15T03:22:33.000Z');
    expect(repo.listMemories({ limit: 10 })).toHaveLength(1);

    db.close();
  });
});
