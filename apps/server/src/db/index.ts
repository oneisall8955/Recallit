import { DatabaseSync } from 'node:sqlite';
import { segmentForIndex } from '../search/tokenizer.js';

/**
 * Self-contained V2EX timestamp parser for DB migration backfill.
 * Supports Chinese dates ("11 月 15 日", "2025 年 11 月 14 日"), ISO/dash dates,
 * slash dates ("2026/11/14"), and relative Chinese/English offsets.
 * Defaults timezone to +08:00 (Asia/Shanghai).
 */
export function parseV2exTimeText(text: string, referenceIso: string): string | null {
  const cleaned = text.trim().replace(/\s+/g, ' ');
  if (!cleaned) return null;

  const refDate = new Date(referenceIso);
  const refMs = Number.isNaN(refDate.getTime()) ? Date.now() : refDate.getTime();
  // Reference date components in +08:00
  const shanghaiRef = new Date(refMs + 8 * 3600 * 1000);
  const refYear = shanghaiRef.getUTCFullYear();

  const lower = cleaned.toLowerCase();
  if (lower === '刚刚' || lower === 'just now' || lower === '1 秒前') {
    return new Date(refMs).toISOString();
  }

  // Absolute ISO / dash timestamp: YYYY-MM-DD[ T]HH:mm(:ss)? (offset|Z)?
  const isoMatch = cleaned.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/i,
  );
  if (isoMatch) {
    const [, y, mo, d, h = '12', mi = '00', s = '00', tzRaw] = isoMatch;
    const tz = tzRaw
      ? tzRaw.toUpperCase() === 'Z'
        ? 'Z'
        : tzRaw.includes(':')
          ? tzRaw
          : `${tzRaw.slice(0, 3)}:${tzRaw.slice(3)}`
      : '+08:00';
    const candidate = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}T${h.padStart(2, '0')}:${mi}:${s}${tz}`;
    const parsed = new Date(candidate);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }

  // Slash date: YYYY/MM/DD (HH:mm(:ss)?)?
  const slashMatch = cleaned.match(
    /^(\d{4})\/(\d{1,2})\/(\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/,
  );
  if (slashMatch) {
    const [, y, mo, d, h = '12', mi = '00', s = '00'] = slashMatch;
    const candidate = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}T${h.padStart(2, '0')}:${mi}:${s}+08:00`;
    const parsed = new Date(candidate);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }

  // Chinese date: [YYYY 年] MM 月 DD 日 [HH:mm(:ss)?]
  const zhDateMatch = cleaned.match(
    /(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/,
  );
  if (zhDateMatch) {
    const [, yearStr, moStr, dStr, h = '12', mi = '00', s = '00'] = zhDateMatch;
    let year = yearStr ? Number.parseInt(yearStr, 10) : refYear;
    const mo = Number.parseInt(moStr, 10);
    const d = Number.parseInt(dStr, 10);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      let candidate = new Date(
        `${year}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}T${h.padStart(2, '0')}:${mi}:${s}+08:00`,
      );
      if (!Number.isNaN(candidate.getTime())) {
        if (!yearStr && candidate.getTime() > refMs + 24 * 3600 * 1000) {
          year -= 1;
          candidate = new Date(
            `${year}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}T${h.padStart(2, '0')}:${mi}:${s}+08:00`,
          );
        }
        if (!Number.isNaN(candidate.getTime())) return candidate.toISOString();
      }
    }
  }

  // Relative Chinese offsets: e.g. "6 小时 23 分钟前", "1 天前", "2 个月前", "30 分钟前", "昨天"
  if (cleaned.includes('昨天') || cleaned.includes('前天')) {
    const daysBack = cleaned.includes('前天') ? 2 : 1;
    const timeMatch = cleaned.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    const targetDay = new Date(refMs + 8 * 3600 * 1000 - daysBack * 86400 * 1000);
    const y = targetDay.getUTCFullYear();
    const m = String(targetDay.getUTCMonth() + 1).padStart(2, '0');
    const d = String(targetDay.getUTCDate()).padStart(2, '0');
    const h = timeMatch ? timeMatch[1].padStart(2, '0') : '12';
    const mi = timeMatch ? timeMatch[2] : '00';
    const s = timeMatch?.[3] ?? '00';
    const parsed = new Date(`${y}-${m}-${d}T${h}:${mi}:${s}+08:00`);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }

  let offsetMs = 0;
  let matchedRelative = false;
  const relPattern =
    /(\d+)\s*(年|个月|月|周|星期|天|日|小时|时|分钟|分|秒|years?|yrs?|months?|weeks?|days?|hours?|hrs?|minutes?|mins?|seconds?|secs?|[ywdhms])\b/gi;
  // Also handle CJK without word boundary
  const cjkRelPattern = /(\d+)\s*(年|个月|月|周|星期|天|日|小时|时|分钟|分|秒)/g;
  if (cleaned.includes('前') || lower.includes('ago')) {
    let m: RegExpExecArray | null;
    while ((m = cjkRelPattern.exec(cleaned)) !== null) {
      const n = Number.parseInt(m[1], 10);
      const u = m[2];
      matchedRelative = true;
      if (u === '年') offsetMs += n * 365 * 86400_000;
      else if (u === '个月' || u === '月') offsetMs += n * 30 * 86400_000;
      else if (u === '周' || u === '星期') offsetMs += n * 7 * 86400_000;
      else if (u === '天' || u === '日') offsetMs += n * 86400_000;
      else if (u === '小时' || u === '时') offsetMs += n * 3600_000;
      else if (u === '分钟' || u === '分') offsetMs += n * 60_000;
      else if (u === '秒') offsetMs += n * 1000;
    }
    if (!matchedRelative) {
      while ((m = relPattern.exec(lower)) !== null) {
        const n = Number.parseInt(m[1], 10);
        const u = m[2];
        matchedRelative = true;
        if (u.startsWith('y')) offsetMs += n * 365 * 86400_000;
        else if (u.startsWith('mo')) offsetMs += n * 30 * 86400_000;
        else if (u.startsWith('w')) offsetMs += n * 7 * 86400_000;
        else if (u.startsWith('d')) offsetMs += n * 86400_000;
        else if (u.startsWith('h')) offsetMs += n * 3600_000;
        else if (u.startsWith('mi') || u === 'm') offsetMs += n * 60_000;
        else if (u.startsWith('s')) offsetMs += n * 1000;
      }
    }
    if (matchedRelative && offsetMs > 0) {
      return new Date(refMs - offsetMs).toISOString();
    }
  }

  return null;
}

function backfillV2exReplyDates(db: DatabaseSync): void {
  const rows = db
    .prepare(
      `SELECT id, occurred_at, synced_at, raw_meta
       FROM memories
       WHERE source = 'v2ex_reply'`,
    )
    .all() as Array<{
    id: string;
    occurred_at: string;
    synced_at: string;
    raw_meta: string;
  }>;

  const updates: Array<{ id: string; occurredAt: string }> = [];
  for (const row of rows) {
    const occMs = Date.parse(row.occurred_at);
    const synMs = Date.parse(row.synced_at);
    if (Number.isNaN(occMs) || Number.isNaN(synMs)) continue;
    if (Math.abs(occMs - synMs) > 60_000) continue;

    let timeText = '';
    try {
      const meta = JSON.parse(row.raw_meta || '{}') as { timeText?: unknown };
      if (typeof meta.timeText === 'string') timeText = meta.timeText.trim();
    } catch {
      continue;
    }
    if (!timeText) continue;

    const reparsed = parseV2exTimeText(timeText, row.synced_at);
    if (reparsed && reparsed !== row.occurred_at) {
      updates.push({ id: row.id, occurredAt: reparsed });
    }
  }

  if (updates.length === 0) return;

  db.exec('BEGIN IMMEDIATE;');
  try {
    const stmt = db.prepare('UPDATE memories SET occurred_at = ? WHERE id = ?');
    for (const u of updates) {
      stmt.run(u.occurredAt, u.id);
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

function normalizeDedupText(raw: string | null | undefined): string {
  return (raw ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function parseMetaSafe(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function countNonEmptyMetaKeys(meta: Record<string, unknown>): number {
  let count = 0;
  for (const val of Object.values(meta)) {
    if (val === undefined || val === null) continue;
    if (typeof val === 'string' && val.trim() === '') continue;
    count += 1;
  }
  return count;
}

function isHighPrecisionIso(iso: string): boolean {
  return !iso.endsWith('T04:00:00.000Z') && !iso.endsWith('T12:00:00.000Z');
}

function parseStrArrSafe(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function deduplicateExistingMemories(db: DatabaseSync): number {
  const rows = db
    .prepare(
      `SELECT id, external_id, url, title, content, my_trace, user_note,
              ai_summary, ai_tags, ai_keywords, counterpart, occurred_at, synced_at, raw_meta
       FROM memories
       WHERE source = 'v2ex_reply'`,
    )
    .all() as Array<{
    id: string;
    external_id: string | null;
    url: string | null;
    title: string;
    content: string;
    my_trace: string;
    user_note: string;
    ai_summary: string;
    ai_tags: string;
    ai_keywords: string;
    counterpart: string | null;
    occurred_at: string;
    synced_at: string;
    raw_meta: string;
  }>;

  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const normUrl = (row.url ?? '').trim().toLowerCase().replace(/\/+$/, '');
    const normTrace = normalizeDedupText(row.my_trace);
    if (!normUrl || !normTrace) continue;
    const key = `${normUrl}||${normTrace}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }

  let removedCount = 0;
  const dupGroups = Array.from(groups.values()).filter((g) => g.length > 1);
  if (dupGroups.length === 0) return 0;

  db.exec('BEGIN IMMEDIATE;');
  try {
    const updateWinnerStmt = db.prepare(
      `UPDATE memories
       SET external_id = ?, content = ?, my_trace = ?, user_note = ?,
           ai_summary = ?, ai_tags = ?, ai_keywords = ?, occurred_at = ?, raw_meta = ?
       WHERE id = ?`,
    );
    const repointItemsStmt = db.prepare(
      `UPDATE sync_run_items SET memory_id = ? WHERE memory_id = ?`,
    );
    const deleteFtsStmt = db.prepare(`DELETE FROM memories_fts WHERE memory_id = ?`);
    const deleteMemStmt = db.prepare(`DELETE FROM memories WHERE id = ?`);
    const insertFtsStmt = db.prepare(
      `INSERT INTO memories_fts (memory_id, title_seg, trace_seg, note_seg, ai_seg, content_seg)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );

    for (const group of dupGroups) {
      const scored = group.map((row) => {
        const meta = parseMetaSafe(row.raw_meta);
        const hasAnchor = meta.replyAnchor != null && String(meta.replyAnchor).trim() !== '';
        const metaKeys = countNonEmptyMetaKeys(meta);
        const highPrec = isHighPrecisionIso(row.occurred_at);
        return { row, meta, hasAnchor, metaKeys, highPrec };
      });

      scored.sort((a, b) => {
        if (a.hasAnchor !== b.hasAnchor) return a.hasAnchor ? -1 : 1;
        if (b.row.content.length !== a.row.content.length) {
          return b.row.content.length - a.row.content.length;
        }
        if (b.metaKeys !== a.metaKeys) return b.metaKeys - a.metaKeys;
        if (a.highPrec !== b.highPrec) return a.highPrec ? -1 : 1;
        return a.row.synced_at.localeCompare(b.row.synced_at);
      });

      const winner = scored[0];
      const losers = scored.slice(1);

      let nextExternalId = winner.row.external_id;
      let nextContent = winner.row.content;
      let nextMyTrace = winner.row.my_trace;
      let nextUserNote = winner.row.user_note;
      let nextAiSummary = winner.row.ai_summary;
      let nextOccurredAt = winner.row.occurred_at;
      const mergedTags = new Set<string>(parseStrArrSafe(winner.row.ai_tags));
      const mergedKeywords = new Set<string>(parseStrArrSafe(winner.row.ai_keywords));
      const mergedMeta: Record<string, unknown> = { ...winner.meta };

      for (const loser of losers) {
        if (!nextExternalId && loser.row.external_id) nextExternalId = loser.row.external_id;
        if (loser.row.content.length > nextContent.length) nextContent = loser.row.content;
        if (loser.row.my_trace.length > nextMyTrace.length) nextMyTrace = loser.row.my_trace;
        if (!nextUserNote && loser.row.user_note) nextUserNote = loser.row.user_note;
        if (!nextAiSummary && loser.row.ai_summary) nextAiSummary = loser.row.ai_summary;
        if (!isHighPrecisionIso(nextOccurredAt) && loser.highPrec) {
          nextOccurredAt = loser.row.occurred_at;
        }
        for (const t of parseStrArrSafe(loser.row.ai_tags)) mergedTags.add(t);
        for (const k of parseStrArrSafe(loser.row.ai_keywords)) mergedKeywords.add(k);
        for (const [mk, mv] of Object.entries(loser.meta)) {
          if (mergedMeta[mk] !== undefined && mergedMeta[mk] !== null && mergedMeta[mk] !== '') {
            continue;
          }
          if (mv === undefined || mv === null) continue;
          if (typeof mv === 'string' && mv.trim() === '') continue;
          mergedMeta[mk] = mv;
        }

        repointItemsStmt.run(winner.row.id, loser.row.id);
        deleteFtsStmt.run(loser.row.id);
        deleteMemStmt.run(loser.row.id);
        removedCount += 1;
      }

      const tagsArr = Array.from(mergedTags);
      const keywordsArr = Array.from(mergedKeywords);
      updateWinnerStmt.run(
        nextExternalId,
        nextContent,
        nextMyTrace,
        nextUserNote,
        nextAiSummary,
        JSON.stringify(tagsArr),
        JSON.stringify(keywordsArr),
        nextOccurredAt,
        JSON.stringify(mergedMeta),
        winner.row.id,
      );

      // Re-index winner in FTS5
      deleteFtsStmt.run(winner.row.id);
      const aiText = [nextAiSummary, ...tagsArr, ...keywordsArr].filter(Boolean).join(' ');
      const traceText = [nextMyTrace, winner.row.counterpart ?? ''].filter(Boolean).join(' ');
      insertFtsStmt.run(
        winner.row.id,
        segmentForIndex(winner.row.title),
        segmentForIndex(traceText),
        segmentForIndex(nextUserNote),
        segmentForIndex(aiText),
        segmentForIndex(nextContent.slice(0, 12000)),
      );
    }

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return removedCount;
}

export function openDatabase(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  runMigrations(db);
  return db;
}

export function runMigrations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      platform TEXT NOT NULL DEFAULT 'note',
      action TEXT NOT NULL DEFAULT 'noted',
      counterpart TEXT,
      group_key TEXT,
      external_id TEXT,
      url TEXT,
      title TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      my_trace TEXT NOT NULL DEFAULT '',
      user_note TEXT NOT NULL DEFAULT '',
      ai_summary TEXT NOT NULL DEFAULT '',
      ai_tags TEXT NOT NULL DEFAULT '[]',
      ai_keywords TEXT NOT NULL DEFAULT '[]',
      occurred_at TEXT NOT NULL,
      synced_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      enriched_at TEXT,
      raw_meta TEXT NOT NULL DEFAULT '{}'
    );
  `);

  // Backward-compatible column migrations for existing databases
  const columns = new Set(
    (
      db.prepare('PRAGMA table_info(memories)').all() as Array<{ name: string }>
    ).map((c) => c.name),
  );

  if (!columns.has('platform')) {
    db.exec(`ALTER TABLE memories ADD COLUMN platform TEXT NOT NULL DEFAULT 'note';`);
  }
  if (!columns.has('action')) {
    db.exec(`ALTER TABLE memories ADD COLUMN action TEXT NOT NULL DEFAULT 'noted';`);
  }
  if (!columns.has('counterpart')) {
    db.exec(`ALTER TABLE memories ADD COLUMN counterpart TEXT;`);
  }
  if (!columns.has('group_key')) {
    db.exec(`ALTER TABLE memories ADD COLUMN group_key TEXT;`);
  }

  // Backfill derived platform/action for legacy rows created before migration
  db.exec(`
    UPDATE memories SET platform = 'github', action = 'starred'
      WHERE source = 'github_star' AND platform = 'note' AND action = 'noted';
    UPDATE memories SET platform = 'v2ex', action = 'favorited'
      WHERE source = 'v2ex_favorite' AND platform = 'note' AND action = 'noted';
    UPDATE memories SET platform = 'v2ex', action = 'replied'
      WHERE source = 'v2ex_reply' AND platform = 'note' AND action = 'noted';
    UPDATE memories SET platform = 'v2ex', action = 'thanked'
      WHERE source = 'v2ex_thank' AND platform = 'note' AND action = 'noted';
  `);

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_memories_source_ext
      ON memories(source, external_id)
      WHERE external_id IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_memories_source_occurred
      ON memories(source, occurred_at DESC);

    CREATE INDEX IF NOT EXISTS idx_memories_platform_occurred
      ON memories(platform, occurred_at DESC);

    CREATE INDEX IF NOT EXISTS idx_memories_group_key
      ON memories(platform, group_key)
      WHERE group_key IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_memories_occurred
      ON memories(occurred_at DESC);

    CREATE INDEX IF NOT EXISTS idx_memories_enriched
      ON memories(enriched_at);

    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
      memory_id UNINDEXED,
      title_seg,
      trace_seg,
      note_seg,
      ai_seg,
      content_seg
    );

    CREATE TABLE IF NOT EXISTS memory_embeddings (
      memory_id TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
      model TEXT NOT NULL,
      dimensions INTEGER NOT NULL,
      vector BLOB NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_runs (
      id TEXT PRIMARY KEY,
      connector TEXT NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL,
      items_fetched INTEGER NOT NULL DEFAULT 0,
      items_added INTEGER NOT NULL DEFAULT 0,
      items_updated INTEGER NOT NULL DEFAULT 0,
      cursor TEXT,
      error TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_sync_runs_connector_started
      ON sync_runs(connector, started_at DESC);

    CREATE TABLE IF NOT EXISTS sync_run_items (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES sync_runs(id) ON DELETE CASCADE,
      memory_id TEXT,
      source TEXT NOT NULL,
      platform TEXT NOT NULL,
      action TEXT NOT NULL,
      change_type TEXT NOT NULL,
      title TEXT NOT NULL,
      url TEXT,
      occurred_at TEXT NOT NULL,
      synced_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sync_run_items_run_id
      ON sync_run_items(run_id, occurred_at DESC);

    CREATE TABLE IF NOT EXISTS chat_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      citations TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_chat_messages_session_created
      ON chat_messages(session_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS edge_nodes (
      node_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      capabilities TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'offline',
      auth_status TEXT NOT NULL DEFAULT 'unknown',
      last_auth_error TEXT,
      monitor_enabled INTEGER NOT NULL DEFAULT 1,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      disconnected_at TEXT
    );

    CREATE TABLE IF NOT EXISTS alert_events (
      id TEXT PRIMARY KEY,
      dedupe_key TEXT NOT NULL,
      event_name TEXT NOT NULL,
      severity TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      source TEXT NOT NULL,
      node_id TEXT,
      node_name TEXT,
      title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      occurrences INTEGER NOT NULL DEFAULT 1,
      deliveries TEXT NOT NULL DEFAULT '[]',
      first_occurred_at TEXT NOT NULL,
      last_occurred_at TEXT NOT NULL,
      resolved_at TEXT,
      meta TEXT NOT NULL DEFAULT '{}'
    );

    CREATE INDEX IF NOT EXISTS idx_alert_events_status_last
      ON alert_events(status, last_occurred_at DESC);

    CREATE INDEX IF NOT EXISTS idx_alert_events_dedupe_status
      ON alert_events(dedupe_key, status);
  `);

  // Reset stale online edge node markers on server startup
  db.exec(`UPDATE edge_nodes SET status = 'offline' WHERE status = 'online';`);

  backfillV2exReplyDates(db);
  deduplicateExistingMemories(db);
}
