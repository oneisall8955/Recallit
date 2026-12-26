import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  MEMORY_SOURCES,
  SOURCE_TO_PLATFORM_ACTION,
  type AlertChannelConfig,
  type AlertChannelConfigPublic,
  type AlertDeliveryReceipt,
  type AlertEventRecord,
  type AlertSettings,
  type AlertSeverity,
  type AlertStatus,
  type AppSettings,
  type AppSettingsPublic,
  type ChatCitation,
  type ChatMessage,
  type ChatSession,
  type CreateNoteInput,
  type IngestEvent,
  type KnownEdgeNodeRecord,
  type MemoryRecord,
  type MemorySource,
  type PartialAppSettings,
  type SyncRunDetailResponse,
  type SyncRunItemRecord,
  type SyncRunRecord,
  type TimelineBucketCount,
  type TimelineGranularity,
  type TimelineResponse,
  type UpdateMemoryInput,
} from '@recall/shared';
import { maskProxyUrl, resolveEffectiveProxyUrl } from '../net/proxy.js';
import { segmentForIndex } from '../search/tokenizer.js';

export interface UpsertMemoryInput {
  source: MemorySource;
  platform?: string;
  action?: string;
  counterpart?: string | null;
  groupKey?: string | null;
  externalId: string | null;
  url?: string | null;
  title: string;
  content?: string;
  myTrace?: string;
  userNote?: string;
  aiSummary?: string;
  aiTags?: string[];
  aiKeywords?: string[];
  occurredAt?: string;
  rawMeta?: Record<string, unknown>;
}

export interface UpsertMemoryResult {
  record: MemoryRecord;
  action: 'inserted' | 'updated' | 'unchanged';
}

export interface ListMemoriesOptions {
  sources?: MemorySource[];
  platforms?: string[];
  actions?: string[];
  fromDate?: string;
  toDate?: string;
  limit?: number;
  offset?: number;
}

export interface TimelineQueryOptions {
  from?: string;
  to?: string;
  granularity?: TimelineGranularity;
  platforms?: string[];
  actions?: string[];
  sources?: MemorySource[];
  limit?: number;
  offset?: number;
}

export function normalizeToDate(to?: string): string | undefined {
  if (!to) return undefined;
  const trimmed = to.trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T23:59:59.999Z`;
  }
  return trimmed;
}

function derivePlatformAction(source: MemorySource): { platform: string; action: string } {
  return SOURCE_TO_PLATFORM_ACTION[source] ?? { platform: 'note', action: 'noted' };
}

function deriveSourceFromPlatformAction(platform: string, action: string): MemorySource {
  const p = platform.trim().toLowerCase();
  const a = action.trim().toLowerCase();
  for (const [source, meta] of Object.entries(SOURCE_TO_PLATFORM_ACTION)) {
    if (meta.platform === p && meta.action === a) {
      return source as MemorySource;
    }
  }
  return 'note';
}

export interface EmbeddingRow {
  memoryId: string;
  model: string;
  dimensions: number;
  vector: Float32Array;
}

const DEFAULT_SETTINGS: AppSettings = {
  ai: {
    baseUrl: process.env.AI_BASE_URL || 'https://api.openai.com/v1',
    apiKey: process.env.AI_API_KEY || '',
    chatModel: process.env.AI_CHAT_MODEL || 'gpt-4o-mini',
    summaryModel: process.env.AI_SUMMARY_MODEL || 'gpt-4o-mini',
    embeddingModel: process.env.AI_EMBEDDING_MODEL || '',
    embeddingSameAsChat: true,
    embeddingBaseUrl: process.env.AI_EMBEDDING_BASE_URL || '',
    embeddingApiKey: process.env.AI_EMBEDDING_API_KEY || '',
    enabled: Boolean(process.env.AI_API_KEY),
  },
  github: {
    token: process.env.GITHUB_TOKEN || '',
    username: '',
    syncMode: 'cron',
    syncIntervalMinutes: 360,
    syncCron: '0 4 * * *',
    fetchReadme: true,
    enabled: Boolean(process.env.GITHUB_TOKEN),
  },
  v2ex: {
    pat: process.env.V2EX_PAT || '',
    cookie: '',
    username: '',
    syncMode: 'cron',
    syncIntervalMinutes: 240,
    syncCron: '30 4 * * *',
    fetchFirstPageReplies: true,
    syncThanks: true,
    enabled: false,
  },
  edge: {
    authToken: '',
  },
  proxy: {
    mode: 'system',
    protocol: 'http',
    host: '',
    port: 7890,
    username: '',
    password: '',
  },
  alerts: {
    enabled: false,
    offlineGraceSeconds: 60,
    cooldownMinutes: 15,
    channels: [],
  },
};

function parseJsonArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function normalizeCompareText(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function extractV2exTopicId(
  url: string | null | undefined,
  rawMeta: Record<string, unknown>,
  externalId: string | null | undefined,
): string {
  if (rawMeta.topicId != null && String(rawMeta.topicId).trim()) {
    return String(rawMeta.topicId).trim();
  }
  if (url) {
    const m = url.match(/\/t\/(\d+)/);
    if (m?.[1]) return m[1];
  }
  if (externalId) {
    const m = externalId.match(/^(\d+)(?::|$)/);
    if (m?.[1]) return m[1];
  }
  return '';
}

function isRelativeTimeText(text: string): boolean {
  return /(?:前|ago|刚刚|just now)/i.test(text);
}

function isDateOnlyTimeText(text: string): boolean {
  if (!text) return false;
  const hasDate = /(?:月|-|\/)/.test(text);
  const hasClock = /\d{1,2}:\d{2}/.test(text);
  return hasDate && !hasClock;
}

function toShanghaiDay(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso.slice(0, 10);
  return new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
}

function mergeRawMetaMonotonic(
  existingMeta: Record<string, unknown>,
  incomingMeta: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existingMeta };
  for (const [key, val] of Object.entries(incomingMeta)) {
    if (val === undefined || val === null) continue;
    if (typeof val === 'string' && val.trim() === '') continue;
    if (Array.isArray(val) && val.length === 0 && Array.isArray(existingMeta[key]) && (existingMeta[key] as unknown[]).length > 0) {
      continue;
    }
    merged[key] = val;
  }
  return merged;
}

function deriveEventFingerprint(
  platform: string,
  action: string,
  url: string | null,
  title: string,
  myTrace: string,
): string {
  const basis = [
    platform.trim().toLowerCase(),
    action.trim().toLowerCase(),
    (url ?? '').trim().toLowerCase(),
    normalizeCompareText(title),
    normalizeCompareText(myTrace),
  ].join('|');
  return `fp_${crypto.createHash('sha256').update(basis).digest('hex').slice(0, 24)}`;
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function mapMemoryRow(row: Record<string, unknown>): MemoryRecord {
  const source = String(row.source) as MemorySource;
  const derived = derivePlatformAction(source);
  return {
    id: String(row.id),
    source,
    platform: row.platform ? String(row.platform) : derived.platform,
    action: row.action ? String(row.action) : derived.action,
    counterpart: row.counterpart == null ? null : String(row.counterpart),
    groupKey: row.group_key == null ? null : String(row.group_key),
    externalId: row.external_id == null ? null : String(row.external_id),
    url: row.url == null ? null : String(row.url),
    title: String(row.title),
    content: String(row.content ?? ''),
    myTrace: String(row.my_trace ?? ''),
    userNote: String(row.user_note ?? ''),
    aiSummary: String(row.ai_summary ?? ''),
    aiTags: parseJsonArray(row.ai_tags),
    aiKeywords: parseJsonArray(row.ai_keywords),
    occurredAt: String(row.occurred_at),
    syncedAt: String(row.synced_at),
    updatedAt: String(row.updated_at),
    enrichedAt: row.enriched_at == null ? null : String(row.enriched_at),
    rawMeta: parseJsonObject(row.raw_meta),
  };
}

function mapSyncRunRow(row: Record<string, unknown>): SyncRunRecord {
  return {
    id: String(row.id),
    connector: String(row.connector),
    mode: String(row.mode) as SyncRunRecord['mode'],
    status: String(row.status) as SyncRunRecord['status'],
    itemsFetched: Number(row.items_fetched ?? 0),
    itemsAdded: Number(row.items_added ?? 0),
    itemsUpdated: Number(row.items_updated ?? 0),
    cursor: row.cursor == null ? null : String(row.cursor),
    error: row.error == null ? null : String(row.error),
    startedAt: String(row.started_at),
    finishedAt: row.finished_at == null ? null : String(row.finished_at),
  };
}

function mapSyncRunItemRow(row: Record<string, unknown>): SyncRunItemRecord {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    memoryId: row.memory_id == null ? null : String(row.memory_id),
    source: String(row.source) as MemorySource,
    platform: String(row.platform),
    action: String(row.action),
    changeType: String(row.change_type) as 'added' | 'updated',
    title: String(row.title),
    url: row.url == null ? null : String(row.url),
    occurredAt: String(row.occurred_at),
    syncedAt: String(row.synced_at),
  };
}

function mapKnownEdgeNodeRow(row: Record<string, unknown>): KnownEdgeNodeRecord {
  return {
    nodeId: String(row.node_id),
    name: String(row.name),
    capabilities: parseJsonArray(row.capabilities),
    status: String(row.status) === 'online' ? 'online' : 'offline',
    authStatus:
      row.auth_status === 'valid' || row.auth_status === 'invalid'
        ? row.auth_status
        : 'unknown',
    lastAuthError: row.last_auth_error == null ? null : String(row.last_auth_error),
    monitorEnabled: Number(row.monitor_enabled ?? 1) !== 0,
    firstSeenAt: String(row.first_seen_at),
    lastSeenAt: String(row.last_seen_at),
    disconnectedAt: row.disconnected_at == null ? null : String(row.disconnected_at),
  };
}

function mapAlertEventRow(row: Record<string, unknown>): AlertEventRecord {
  return {
    id: String(row.id),
    dedupeKey: String(row.dedupe_key),
    eventName: String(row.event_name),
    severity: String(row.severity) as AlertSeverity,
    status: String(row.status) === 'resolved' ? 'resolved' : 'open',
    source: String(row.source),
    nodeId: row.node_id == null ? null : String(row.node_id),
    nodeName: row.node_name == null ? null : String(row.node_name),
    title: String(row.title),
    detail: String(row.detail ?? ''),
    occurrences: Number(row.occurrences ?? 1),
    deliveries: parseJsonObjectOrArray<AlertDeliveryReceipt[]>(row.deliveries, []),
    firstOccurredAt: String(row.first_occurred_at),
    lastOccurredAt: String(row.last_occurred_at),
    resolvedAt: row.resolved_at == null ? null : String(row.resolved_at),
    meta: parseJsonObject(row.meta),
  };
}

function toPublicAlertChannel(ch: AlertChannelConfig): AlertChannelConfigPublic {
  const { token, signSecret, ...rest } = ch;
  return {
    ...rest,
    hasToken: Boolean(token),
    tokenMasked: maskSecret(token ?? ''),
    hasSignSecret: Boolean(signSecret),
    signSecretMasked: maskSecret(signSecret ?? ''),
  };
}

function maskSecret(secret: string): string {
  if (!secret) return '';
  if (secret.length <= 8) return '••••••••';
  return `${secret.slice(0, 4)}••••${secret.slice(-4)}`;
}

export function normalizeVector(input: number[] | Float32Array): Float32Array {
  const vec = input instanceof Float32Array ? new Float32Array(input) : Float32Array.from(input);
  let sumSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  if (norm > 0) {
    for (let i = 0; i < vec.length; i += 1) {
      vec[i] /= norm;
    }
  }
  return vec;
}

export class RecallRepository {
  constructor(private readonly db: DatabaseSync) {}

  private reindexFts(record: MemoryRecord): void {
    this.db.prepare('DELETE FROM memories_fts WHERE memory_id = ?').run(record.id);
    const aiText = [record.aiSummary, ...record.aiTags, ...record.aiKeywords].filter(Boolean).join(' ');
    const traceText = [record.myTrace, record.counterpart ?? ''].filter(Boolean).join(' ');
    this.db
      .prepare(
        `INSERT INTO memories_fts (memory_id, title_seg, trace_seg, note_seg, ai_seg, content_seg)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        segmentForIndex(record.title),
        segmentForIndex(traceText),
        segmentForIndex(record.userNote),
        segmentForIndex(aiText),
        segmentForIndex(record.content.slice(0, 12000)),
      );
  }

  private runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK;');
      throw error;
    }
  }

  upsertMemory(input: UpsertMemoryInput): UpsertMemoryResult {
    return this.runInTransaction(() => {
      const now = new Date().toISOString();
      const derived = derivePlatformAction(input.source);
      const platform = input.platform?.trim() || derived.platform;
      const action = input.action?.trim() || derived.action;
      const counterpart = input.counterpart !== undefined ? (input.counterpart?.trim() || null) : null;
      const groupKey = input.groupKey !== undefined ? (input.groupKey?.trim() || null) : null;
      const title = input.title.trim();
      const content = input.content ?? '';
      const myTrace = input.myTrace ?? '';
      const occurredAt = input.occurredAt ?? now;
      const url = input.url ?? null;
      const incomingMeta = input.rawMeta ?? {};
      const rawMetaJson = JSON.stringify(incomingMeta);
      const effectiveExternalId =
        input.externalId !== null
          ? input.externalId
          : input.source !== 'note' && groupKey === null
            ? deriveEventFingerprint(platform, action, url, title, myTrace)
            : null;

      if (effectiveExternalId !== null) {
        let existingRow = this.db
          .prepare('SELECT * FROM memories WHERE source = ? AND external_id = ?')
          .get(input.source, effectiveExternalId) as Record<string, unknown> | undefined;

        // Canonical multi-client idempotency fallbacks
        if (!existingRow && input.source === 'v2ex_favorite') {
          const topicId = extractV2exTopicId(url, incomingMeta, effectiveExternalId);
          if (topicId) {
            existingRow = this.db
              .prepare(
                `SELECT * FROM memories
                 WHERE source = 'v2ex_favorite'
                   AND (external_id = ? OR CAST(json_extract(raw_meta, '$.topicId') AS TEXT) = ?)
                 LIMIT 1`,
              )
              .get(topicId, topicId) as Record<string, unknown> | undefined;
          }
        } else if (!existingRow && input.source === 'v2ex_reply') {
          const topicId = extractV2exTopicId(url, incomingMeta, effectiveExternalId);
          const replyAnchor =
            incomingMeta.replyAnchor != null ? String(incomingMeta.replyAnchor).trim() : '';

          if (topicId && replyAnchor) {
            existingRow = this.db
              .prepare(
                `SELECT * FROM memories
                 WHERE source = 'v2ex_reply'
                   AND CAST(json_extract(raw_meta, '$.topicId') AS TEXT) = ?
                   AND CAST(json_extract(raw_meta, '$.replyAnchor') AS TEXT) = ?
                 LIMIT 1`,
              )
              .get(topicId, replyAnchor) as Record<string, unknown> | undefined;
          }

          if (!existingRow && myTrace.trim()) {
            const normTrace = normalizeCompareText(myTrace);
            const candidates = url
              ? (this.db
                  .prepare(`SELECT * FROM memories WHERE source = 'v2ex_reply' AND url = ?`)
                  .all(url) as Array<Record<string, unknown>>)
              : topicId
                ? (this.db
                    .prepare(
                      `SELECT * FROM memories
                       WHERE source = 'v2ex_reply'
                         AND (CAST(json_extract(raw_meta, '$.topicId') AS TEXT) = ? OR url LIKE ?)`,
                    )
                    .all(topicId, `%/t/${topicId}%`) as Array<Record<string, unknown>>)
                : [];
            existingRow = candidates.find(
              (r) => normalizeCompareText(String(r.my_trace ?? '')) === normTrace,
            );
          }
        } else if (!existingRow && input.source === 'v2ex_thank') {
          const topicId = extractV2exTopicId(url, incomingMeta, effectiveExternalId);
          const normCounterpart = (counterpart ?? '').trim().toLowerCase();
          const utcMinute = occurredAt.slice(0, 16);
          if (topicId && normCounterpart && utcMinute.length === 16) {
            const candidates = this.db
              .prepare(
                `SELECT * FROM memories
                 WHERE source = 'v2ex_thank'
                   AND LOWER(COALESCE(counterpart, '')) = ?
                   AND substr(occurred_at, 1, 16) = ?`,
              )
              .all(normCounterpart, utcMinute) as Array<Record<string, unknown>>;
            existingRow = candidates.find((r) => {
              const rMeta = parseJsonObject(r.raw_meta);
              const rTopic = extractV2exTopicId(
                r.url == null ? null : String(r.url),
                rMeta,
                r.external_id == null ? null : String(r.external_id),
              );
              return rTopic === topicId;
            });
          }
        } else if (!existingRow && input.source === 'github_star') {
          if (url) {
            existingRow = this.db
              .prepare(
                `SELECT * FROM memories WHERE source = 'github_star' AND LOWER(url) = LOWER(?) LIMIT 1`,
              )
              .get(url) as Record<string, unknown> | undefined;
          }
          if (!existingRow && title) {
            existingRow = this.db
              .prepare(
                `SELECT * FROM memories WHERE source = 'github_star' AND LOWER(title) = LOWER(?) LIMIT 1`,
              )
              .get(title) as Record<string, unknown> | undefined;
          }
        }

        if (existingRow) {
          const existing = mapMemoryRow(existingRow);

          // Keep canonical external_id (never downgrade e.g. topicId:replyAnchor -> hash)
          let nextExternalId = existing.externalId ?? effectiveExternalId;
          if (effectiveExternalId && existing.externalId !== effectiveExternalId) {
            if (input.source === 'v2ex_reply') {
              const existingCanonical = /^\d+:reply\d+$/.test(existing.externalId ?? '');
              const incomingCanonical = /^\d+:reply\d+$/.test(effectiveExternalId);
              if (incomingCanonical || !existingCanonical) {
                nextExternalId = effectiveExternalId;
              }
            } else if (!existing.externalId) {
              nextExternalId = effectiveExternalId;
            }
          }

          // Monotonic non-downgrading merge
          const nextUserNote = existing.userNote || input.userNote || '';
          const nextContent =
            content && (!existing.content || content.length >= existing.content.length)
              ? content
              : existing.content;
          const nextMyTrace =
            myTrace && (!existing.myTrace || myTrace.length >= existing.myTrace.length)
              ? myTrace
              : existing.myTrace;
          const nextUrl = url ?? existing.url;
          const nextTitle = title || existing.title;
          const nextCounterpart =
            counterpart !== null && counterpart !== '' ? counterpart : existing.counterpart;
          const nextGroupKey = groupKey ?? existing.groupKey;

          // Prevent timestamp jitter across clients
          const existingMs = Date.parse(existing.occurredAt);
          const incomingMs = Date.parse(occurredAt);
          const incomingTimeText =
            typeof incomingMeta.timeText === 'string' ? incomingMeta.timeText.trim() : '';
          let keepExistingTime = false;
          if (!Number.isNaN(existingMs) && !Number.isNaN(incomingMs)) {
            if (
              isRelativeTimeText(incomingTimeText) &&
              Math.abs(incomingMs - existingMs) <= 15 * 60_000
            ) {
              keepExistingTime = true;
            } else if (
              isDateOnlyTimeText(incomingTimeText) &&
              toShanghaiDay(existing.occurredAt) === toShanghaiDay(occurredAt)
            ) {
              keepExistingTime = true;
            }
          }
          const nextOccurredAt = keepExistingTime ? existing.occurredAt : occurredAt;

          const mergedMeta = mergeRawMetaMonotonic(existing.rawMeta, incomingMeta);
          if (keepExistingTime && existing.rawMeta.timeText) {
            mergedMeta.timeText = existing.rawMeta.timeText;
          }
          const mergedMetaJson = JSON.stringify(mergedMeta);

          const contentChanged =
            existing.title !== nextTitle ||
            existing.content !== nextContent ||
            existing.myTrace !== nextMyTrace ||
            existing.counterpart !== nextCounterpart;

          const nextEnrichedAt = contentChanged ? null : existing.enrichedAt;
          const metaChanged = JSON.stringify(existing.rawMeta) !== mergedMetaJson;
          const occurredChanged = existing.occurredAt !== nextOccurredAt;
          const taxChanged =
            existing.platform !== platform ||
            existing.action !== action ||
            existing.groupKey !== nextGroupKey;
          const extChanged = existing.externalId !== nextExternalId;

          if (
            !contentChanged &&
            !metaChanged &&
            !occurredChanged &&
            !taxChanged &&
            !extChanged &&
            existing.url === nextUrl
          ) {
            this.db.prepare('UPDATE memories SET synced_at = ? WHERE id = ?').run(now, existing.id);
            return { record: { ...existing, syncedAt: now }, action: 'unchanged' };
          }

          this.db
            .prepare(
              `UPDATE memories
               SET external_id = ?, platform = ?, action = ?, counterpart = ?, group_key = ?,
                   url = ?, title = ?, content = ?, my_trace = ?, user_note = ?,
                   occurred_at = ?, synced_at = ?, updated_at = ?, enriched_at = ?, raw_meta = ?
               WHERE id = ?`,
            )
            .run(
              nextExternalId,
              platform,
              action,
              nextCounterpart,
              nextGroupKey,
              nextUrl,
              nextTitle,
              nextContent,
              nextMyTrace,
              nextUserNote,
              nextOccurredAt,
              now,
              now,
              nextEnrichedAt,
              mergedMetaJson,
              existing.id,
            );

          const updated = this.getMemoryById(existing.id)!;
          this.reindexFts(updated);
          return { record: updated, action: 'updated' };
        }
      } else if (groupKey !== null) {
        // Group-window upsert (e.g. agent_chat / wechat sessions without per-message externalId)
        const existingRow = this.db
          .prepare(
            'SELECT * FROM memories WHERE platform = ? AND group_key = ? ORDER BY occurred_at DESC LIMIT 1',
          )
          .get(platform, groupKey) as Record<string, unknown> | undefined;

        if (existingRow) {
          const existing = mapMemoryRow(existingRow);
          const nextUserNote = existing.userNote || input.userNote || '';
          const nextContent = !content
            ? existing.content
            : !existing.content
              ? content
              : existing.content.includes(content)
                ? existing.content
                : `${existing.content}\n\n${content}`;
          const nextMyTrace = !myTrace
            ? existing.myTrace
            : !existing.myTrace
              ? myTrace
              : existing.myTrace.includes(myTrace)
                ? existing.myTrace
                : `${existing.myTrace}\n\n${myTrace}`;
          const nextUrl = url ?? existing.url;
          const nextCounterpart = counterpart ?? existing.counterpart;
          const nextTitle = title || existing.title;
          const nextOccurredAt = occurredAt > existing.occurredAt ? occurredAt : existing.occurredAt;
          const nextTags = Array.from(new Set([...existing.aiTags, ...(input.aiTags ?? [])])).slice(
            0,
            30,
          );
          const mergedMeta = { ...existing.rawMeta, ...incomingMeta };
          const mergedMetaJson = JSON.stringify(mergedMeta);

          const contentChanged =
            existing.title !== nextTitle ||
            existing.content !== nextContent ||
            existing.myTrace !== nextMyTrace ||
            existing.counterpart !== nextCounterpart;
          const metaChanged = JSON.stringify(existing.rawMeta) !== mergedMetaJson;
          const tagsChanged = JSON.stringify(existing.aiTags) !== JSON.stringify(nextTags);
          const occurredChanged = existing.occurredAt !== nextOccurredAt;
          const taxChanged = existing.action !== action;

          if (
            !contentChanged &&
            !metaChanged &&
            !tagsChanged &&
            !occurredChanged &&
            !taxChanged &&
            existing.url === nextUrl
          ) {
            this.db.prepare('UPDATE memories SET synced_at = ? WHERE id = ?').run(now, existing.id);
            return { record: { ...existing, syncedAt: now }, action: 'unchanged' };
          }

          const nextEnrichedAt = contentChanged ? null : existing.enrichedAt;

          this.db
            .prepare(
              `UPDATE memories
               SET action = ?, counterpart = ?, url = ?, title = ?, content = ?,
                   my_trace = ?, user_note = ?, ai_tags = ?,
                   occurred_at = ?, synced_at = ?, updated_at = ?, enriched_at = ?, raw_meta = ?
               WHERE id = ?`,
            )
            .run(
              action,
              nextCounterpart,
              nextUrl,
              nextTitle,
              nextContent,
              nextMyTrace,
              nextUserNote,
              JSON.stringify(nextTags),
              nextOccurredAt,
              now,
              now,
              nextEnrichedAt,
              mergedMetaJson,
              existing.id,
            );

          const updated = this.getMemoryById(existing.id)!;
          this.reindexFts(updated);
          return { record: updated, action: 'updated' };
        }
      }

      const id = crypto.randomUUID();
      const aiTagsJson = JSON.stringify(input.aiTags ?? []);
      const aiKeywordsJson = JSON.stringify(input.aiKeywords ?? []);
      const userNote = input.userNote ?? '';
      const aiSummary = input.aiSummary ?? '';

      this.db
        .prepare(
          `INSERT INTO memories (
             id, source, platform, action, counterpart, group_key,
             external_id, url, title, content, my_trace, user_note,
             ai_summary, ai_tags, ai_keywords, occurred_at, synced_at, updated_at, enriched_at, raw_meta
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.source,
          platform,
          action,
          counterpart,
          groupKey,
          effectiveExternalId,
          url,
          title,
          content,
          myTrace,
          userNote,
          aiSummary,
          aiTagsJson,
          aiKeywordsJson,
          occurredAt,
          now,
          now,
          null,
          rawMetaJson,
        );

      const record = this.getMemoryById(id)!;
      this.reindexFts(record);
      return { record, action: 'inserted' };
    });
  }

  ingestEvents(
    events: IngestEvent[],
    options?: { skipSyncLog?: boolean },
  ): {
    accepted: number;
    inserted: number;
    updated: number;
    items: MemoryRecord[];
  } {
    let inserted = 0;
    let updated = 0;
    const items: MemoryRecord[] = [];
    const changed: Array<{ record: MemoryRecord; changeType: 'added' | 'updated' }> = [];

    for (const ev of events) {
      const source: MemorySource = ev.source ?? deriveSourceFromPlatformAction(ev.platform, ev.action);
      const result = this.upsertMemory({
        source,
        platform: ev.platform,
        action: ev.action,
        counterpart: ev.counterpart ?? null,
        groupKey: ev.groupKey ?? null,
        externalId: ev.externalId ?? null,
        url: ev.url?.trim() || null,
        title: ev.title,
        content: ev.content ?? '',
        myTrace: ev.myTrace ?? '',
        userNote: ev.userNote ?? '',
        aiTags: ev.tags ?? [],
        occurredAt: ev.occurredAt || new Date().toISOString(),
        rawMeta: ev.rawMeta ?? {},
      });
      if (result.action === 'inserted') {
        inserted += 1;
        changed.push({ record: result.record, changeType: 'added' });
      } else if (result.action === 'updated') {
        updated += 1;
        changed.push({ record: result.record, changeType: 'updated' });
      }
      items.push(result.record);
    }

    if (!options?.skipSyncLog && changed.length > 0) {
      const platforms = new Set(changed.map((c) => c.record.platform));
      const connector = platforms.size === 1 ? Array.from(platforms)[0] : 'ingest';
      const run = this.createSyncRun(connector, 'edge');
      for (const entry of changed) {
        this.recordSyncRunItem(run.id, entry.record, entry.changeType);
      }
      this.finishSyncRun(run.id, {
        status: 'success',
        itemsFetched: events.length,
        itemsAdded: inserted,
        itemsUpdated: updated,
      });
    }

    return {
      accepted: events.length,
      inserted,
      updated,
      items,
    };
  }

  createNote(input: CreateNoteInput): MemoryRecord {
    const derivedTitle =
      input.title?.trim() ||
      input.content
        .split(/\r?\n/)
        .map((line) => line.replace(/^#+\s*/, '').trim())
        .find(Boolean)
        ?.slice(0, 60) ||
      '随手记';

    const { record } = this.upsertMemory({
      source: 'note',
      externalId: null,
      url: input.url?.trim() || null,
      title: derivedTitle,
      content: input.content,
      myTrace: '',
      userNote: '',
      aiTags: input.tags ?? [],
      occurredAt: input.occurredAt || new Date().toISOString(),
      rawMeta: { createdManually: true },
    });
    return record;
  }

  updateMemory(id: string, patch: UpdateMemoryInput): MemoryRecord | null {
    return this.runInTransaction(() => {
      const existing = this.getMemoryById(id);
      if (!existing) return null;

      const now = new Date().toISOString();
      const nextTitle = patch.title !== undefined ? patch.title.trim() : existing.title;
      const nextContent = patch.content !== undefined ? patch.content : existing.content;
      const nextUserNote = patch.userNote !== undefined ? patch.userNote : existing.userNote;
      const nextUrl = patch.url !== undefined ? patch.url : existing.url;
      const nextTags = patch.aiTags !== undefined ? patch.aiTags : existing.aiTags;

      this.db
        .prepare(
          `UPDATE memories
           SET title = ?, content = ?, user_note = ?, url = ?, ai_tags = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(nextTitle, nextContent, nextUserNote, nextUrl, JSON.stringify(nextTags), now, id);

      const updated = this.getMemoryById(id)!;
      this.reindexFts(updated);
      return updated;
    });
  }

  saveEnrichment(
    id: string,
    data: { aiSummary: string; aiTags: string[]; aiKeywords: string[] },
  ): MemoryRecord | null {
    return this.runInTransaction(() => {
      const existing = this.getMemoryById(id);
      if (!existing) return null;

      const now = new Date().toISOString();
      // Merge existing manual tags with AI tags (preserving unique values)
      const mergedTags = Array.from(new Set([...existing.aiTags, ...data.aiTags])).slice(0, 12);
      const mergedKeywords = Array.from(new Set(data.aiKeywords)).slice(0, 16);

      this.db
        .prepare(
          `UPDATE memories
           SET ai_summary = ?, ai_tags = ?, ai_keywords = ?, enriched_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          data.aiSummary.trim(),
          JSON.stringify(mergedTags),
          JSON.stringify(mergedKeywords),
          now,
          now,
          id,
        );

      const updated = this.getMemoryById(id)!;
      this.reindexFts(updated);
      return updated;
    });
  }

  deleteMemory(id: string): boolean {
    return this.runInTransaction(() => {
      this.db.prepare('DELETE FROM memories_fts WHERE memory_id = ?').run(id);
      const info = this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
      return Number(info.changes) > 0;
    });
  }

  clearAllMemories(options?: { includeChats?: boolean }): {
    deletedMemories: number;
    deletedSyncRuns: number;
    deletedChats: number;
  } {
    const includeChats = options?.includeChats !== false;
    const counts = this.runInTransaction(() => {
      this.db.prepare('DELETE FROM sync_run_items').run();
      const syncInfo = this.db.prepare('DELETE FROM sync_runs').run();
      this.db.prepare('DELETE FROM memory_embeddings').run();
      this.db.prepare('DELETE FROM memories_fts').run();
      const memInfo = this.db.prepare('DELETE FROM memories').run();

      let deletedChats = 0;
      if (includeChats) {
        this.db.prepare('DELETE FROM chat_messages').run();
        const chatInfo = this.db.prepare('DELETE FROM chat_sessions').run();
        deletedChats = Number(chatInfo.changes ?? 0);
      }

      return {
        deletedMemories: Number(memInfo.changes ?? 0),
        deletedSyncRuns: Number(syncInfo.changes ?? 0),
        deletedChats,
      };
    });

    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // Safe no-op on in-memory DBs
    }

    return counts;
  }

  getMemoryById(id: string): MemoryRecord | null {
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapMemoryRow(row) : null;
  }

  hasExternalMemory(source: MemorySource, externalId: string): boolean {
    const row = this.db
      .prepare('SELECT 1 AS ok FROM memories WHERE source = ? AND external_id = ?')
      .get(source, externalId) as Record<string, unknown> | undefined;
    return Boolean(row);
  }

  getExternalMemory(source: MemorySource, externalId: string): MemoryRecord | null {
    const row = this.db
      .prepare('SELECT * FROM memories WHERE source = ? AND external_id = ?')
      .get(source, externalId) as Record<string, unknown> | undefined;
    return row ? mapMemoryRow(row) : null;
  }

  listMemories(options: ListMemoriesOptions = {}): MemoryRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options.sources && options.sources.length > 0) {
      clauses.push(`source IN (${options.sources.map(() => '?').join(',')})`);
      params.push(...options.sources);
    }
    if (options.platforms && options.platforms.length > 0) {
      clauses.push(`platform IN (${options.platforms.map(() => '?').join(',')})`);
      params.push(...options.platforms);
    }
    if (options.actions && options.actions.length > 0) {
      clauses.push(`action IN (${options.actions.map(() => '?').join(',')})`);
      params.push(...options.actions);
    }
    if (options.fromDate) {
      clauses.push('occurred_at >= ?');
      params.push(options.fromDate);
    }
    const normalizedTo = normalizeToDate(options.toDate);
    if (normalizedTo) {
      clauses.push('occurred_at <= ?');
      params.push(normalizedTo);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const offset = Math.max(options.offset ?? 0, 0);

    const rows = this.db
      .prepare(
        `SELECT * FROM memories ${whereSql} ORDER BY occurred_at DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Array<Record<string, unknown>>;

    return rows.map(mapMemoryRow);
  }

  queryTimeline(options: TimelineQueryOptions = {}): TimelineResponse {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options.sources && options.sources.length > 0) {
      clauses.push(`source IN (${options.sources.map(() => '?').join(',')})`);
      params.push(...options.sources);
    }
    if (options.platforms && options.platforms.length > 0) {
      clauses.push(`platform IN (${options.platforms.map(() => '?').join(',')})`);
      params.push(...options.platforms);
    }
    if (options.actions && options.actions.length > 0) {
      clauses.push(`action IN (${options.actions.map(() => '?').join(',')})`);
      params.push(...options.actions);
    }
    if (options.from) {
      clauses.push('occurred_at >= ?');
      params.push(options.from.trim());
    }
    const normalizedTo = normalizeToDate(options.to);
    if (normalizedTo) {
      clauses.push('occurred_at <= ?');
      params.push(normalizedTo);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
    const offset = Math.max(options.offset ?? 0, 0);
    const granularity: TimelineGranularity = options.granularity ?? 'day';
    const prefixLen = granularity === 'year' ? 4 : granularity === 'month' ? 7 : 10;

    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM memories ${whereSql}`)
      .get(...params) as Record<string, unknown> | undefined;
    const total = Number(totalRow?.cnt ?? 0);

    const itemRows = this.db
      .prepare(`SELECT * FROM memories ${whereSql} ORDER BY occurred_at DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as Array<Record<string, unknown>>;

    const bucketRows = this.db
      .prepare(
        `SELECT substr(occurred_at, 1, ?) AS bucket_date, platform, COUNT(*) AS cnt
         FROM memories ${whereSql}
         GROUP BY bucket_date, platform
         ORDER BY bucket_date ASC`,
      )
      .all(prefixLen, ...params) as Array<Record<string, unknown>>;

    const bucketMap = new Map<string, TimelineBucketCount>();
    for (const row of bucketRows) {
      const date = String(row.bucket_date ?? '');
      if (!date) continue;
      const platform = String(row.platform ?? 'note');
      const cnt = Number(row.cnt ?? 0);
      const existing = bucketMap.get(date) ?? { date, count: 0, byPlatform: {} };
      existing.count += cnt;
      existing.byPlatform[platform] = (existing.byPlatform[platform] ?? 0) + cnt;
      bucketMap.set(date, existing);
    }

    const yearRows = this.db
      .prepare(`SELECT DISTINCT substr(occurred_at, 1, 4) AS yr FROM memories`)
      .all() as Array<Record<string, unknown>>;
    const yearSet = new Set<number>([new Date().getFullYear()]);
    for (const row of yearRows) {
      const parsed = Number.parseInt(String(row.yr ?? ''), 10);
      if (Number.isFinite(parsed) && parsed >= 1970 && parsed <= 9999) {
        yearSet.add(parsed);
      }
    }
    const availableYears = Array.from(yearSet).sort((a, b) => b - a);

    return {
      items: itemRows.map(mapMemoryRow),
      total,
      buckets: Array.from(bucketMap.values()),
      availableYears,
    };
  }

  listUnenrichedMemories(limit = 20): MemoryRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM memories WHERE enriched_at IS NULL ORDER BY occurred_at DESC LIMIT ?`,
      )
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map(mapMemoryRow);
  }

  listMemoriesMissingEmbedding(model: string, limit = 20): MemoryRecord[] {
    const rows = this.db
      .prepare(
        `SELECT m.* FROM memories m
         LEFT JOIN memory_embeddings e ON e.memory_id = m.id AND e.model = ?
         WHERE e.memory_id IS NULL
         ORDER BY m.occurred_at DESC
         LIMIT ?`,
      )
      .all(model, limit) as Array<Record<string, unknown>>;
    return rows.map(mapMemoryRow);
  }

  saveEmbedding(memoryId: string, model: string, rawVector: number[] | Float32Array): void {
    const normalized = normalizeVector(rawVector);
    const bytes = new Uint8Array(normalized.buffer, normalized.byteOffset, normalized.byteLength);
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO memory_embeddings (memory_id, model, dimensions, vector, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(memory_id) DO UPDATE SET
           model = excluded.model,
           dimensions = excluded.dimensions,
           vector = excluded.vector,
           updated_at = excluded.updated_at`,
      )
      .run(memoryId, model, normalized.length, bytes, now);
  }

  getAllEmbeddings(model?: string): EmbeddingRow[] {
    const rows = (
      model
        ? this.db
            .prepare('SELECT memory_id, model, dimensions, vector FROM memory_embeddings WHERE model = ?')
            .all(model)
        : this.db
            .prepare('SELECT memory_id, model, dimensions, vector FROM memory_embeddings')
            .all()
    ) as Array<Record<string, unknown>>;

    return rows.map((row) => {
      const rawBytes = row.vector as Uint8Array;
      const copy = new Uint8Array(rawBytes.byteLength);
      copy.set(rawBytes);
      return {
        memoryId: String(row.memory_id),
        model: String(row.model),
        dimensions: Number(row.dimensions),
        vector: new Float32Array(copy.buffer),
      };
    });
  }

  getStats(): {
    totalMemories: number;
    bySource: Record<MemorySource, number>;
    byPlatform: Record<string, number>;
    pendingEnrichment: number;
    embeddedCount: number;
  } {
    const bySource: Record<MemorySource, number> = {
      github_star: 0,
      v2ex_favorite: 0,
      v2ex_reply: 0,
      v2ex_thank: 0,
      note: 0,
    };

    const grouped = this.db
      .prepare('SELECT source, COUNT(*) AS cnt FROM memories GROUP BY source')
      .all() as Array<Record<string, unknown>>;

    let totalMemories = 0;
    for (const row of grouped) {
      const src = String(row.source) as MemorySource;
      const cnt = Number(row.cnt ?? 0);
      totalMemories += cnt;
      if (MEMORY_SOURCES.includes(src)) {
        bySource[src] = cnt;
      }
    }

    const byPlatform: Record<string, number> = {};
    const platformRows = this.db
      .prepare('SELECT platform, COUNT(*) AS cnt FROM memories GROUP BY platform')
      .all() as Array<Record<string, unknown>>;
    for (const row of platformRows) {
      byPlatform[String(row.platform)] = Number(row.cnt ?? 0);
    }

    const pendingRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM memories WHERE enriched_at IS NULL')
      .get() as Record<string, unknown>;
    const embeddedRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM memory_embeddings')
      .get() as Record<string, unknown>;

    return {
      totalMemories,
      bySource,
      byPlatform,
      pendingEnrichment: Number(pendingRow?.cnt ?? 0),
      embeddedCount: Number(embeddedRow?.cnt ?? 0),
    };
  }

  getSettings(): AppSettings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Array<
      Record<string, unknown>
    >;
    const map = new Map<string, string>();
    for (const row of rows) {
      map.set(String(row.key), String(row.value));
    }

    const parseSection = <T extends object>(key: string, fallback: T): T => {
      const raw = map.get(key);
      if (!raw) return { ...fallback };
      try {
        return { ...fallback, ...(JSON.parse(raw) as Partial<T>) };
      } catch {
        return { ...fallback };
      }
    };

    const ai = parseSection('ai', DEFAULT_SETTINGS.ai);
    const githubRaw = parseSection('github', DEFAULT_SETTINGS.github);
    const github = {
      ...githubRaw,
      syncMode: githubRaw.syncMode === 'interval' ? ('interval' as const) : ('cron' as const),
      syncIntervalMinutes: Math.max(
        1,
        Math.min(10080, Math.floor(Number(githubRaw.syncIntervalMinutes) || 360)),
      ),
    };
    const v2exRaw = parseSection('v2ex', DEFAULT_SETTINGS.v2ex);
    const v2ex = {
      ...v2exRaw,
      syncMode: v2exRaw.syncMode === 'interval' ? ('interval' as const) : ('cron' as const),
      syncIntervalMinutes: Math.max(
        1,
        Math.min(10080, Math.floor(Number(v2exRaw.syncIntervalMinutes) || 240)),
      ),
    };
    const edge = parseSection('edge', DEFAULT_SETTINGS.edge);
    const proxy = parseSection('proxy', DEFAULT_SETTINGS.proxy);
    const alertsRaw = parseSection<AlertSettings>('alerts', DEFAULT_SETTINGS.alerts);
    const alerts: AlertSettings = {
      enabled: Boolean(alertsRaw.enabled),
      offlineGraceSeconds: Number.isFinite(Number(alertsRaw.offlineGraceSeconds))
        ? Number(alertsRaw.offlineGraceSeconds)
        : DEFAULT_SETTINGS.alerts.offlineGraceSeconds,
      cooldownMinutes: Number.isFinite(Number(alertsRaw.cooldownMinutes))
        ? Number(alertsRaw.cooldownMinutes)
        : DEFAULT_SETTINGS.alerts.cooldownMinutes,
      channels: Array.isArray(alertsRaw.channels) ? alertsRaw.channels : [],
    };

    // Sync Edge auth token from env var if explicitly supplied, or generate on first boot
    const envEdgeToken = process.env.EDGE_AUTH_TOKEN?.trim();
    if (envEdgeToken && envEdgeToken !== edge.authToken) {
      edge.authToken = envEdgeToken;
      this.db
        .prepare(
          `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .run('edge', JSON.stringify(edge), new Date().toISOString());
    } else if (!edge.authToken) {
      edge.authToken = `rc_${crypto.randomBytes(18).toString('hex')}`;
      this.db
        .prepare(
          `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .run('edge', JSON.stringify(edge), new Date().toISOString());
    }

    return { ai, github, v2ex, edge, proxy, alerts };
  }

  getPublicSettings(): AppSettingsPublic {
    const s = this.getSettings();
    return {
      ai: {
        baseUrl: s.ai.baseUrl,
        chatModel: s.ai.chatModel,
        summaryModel: s.ai.summaryModel,
        embeddingModel: s.ai.embeddingModel,
        embeddingSameAsChat: s.ai.embeddingSameAsChat !== false,
        embeddingBaseUrl: s.ai.embeddingBaseUrl ?? '',
        enabled: s.ai.enabled,
        hasApiKey: Boolean(s.ai.apiKey),
        apiKeyMasked: maskSecret(s.ai.apiKey),
        hasEmbeddingApiKey: Boolean(s.ai.embeddingApiKey),
        embeddingApiKeyMasked: maskSecret(s.ai.embeddingApiKey),
      },
      github: {
        username: s.github.username,
        syncMode: s.github.syncMode,
        syncIntervalMinutes: s.github.syncIntervalMinutes,
        syncCron: s.github.syncCron,
        fetchReadme: s.github.fetchReadme,
        enabled: s.github.enabled,
        hasToken: Boolean(s.github.token),
        tokenMasked: maskSecret(s.github.token),
      },
      v2ex: {
        username: s.v2ex.username,
        syncMode: s.v2ex.syncMode,
        syncIntervalMinutes: s.v2ex.syncIntervalMinutes,
        syncCron: s.v2ex.syncCron,
        fetchFirstPageReplies: s.v2ex.fetchFirstPageReplies,
        syncThanks: s.v2ex.syncThanks,
        enabled: s.v2ex.enabled,
        hasPat: Boolean(s.v2ex.pat),
        patMasked: maskSecret(s.v2ex.pat),
        hasCookie: Boolean(s.v2ex.cookie),
        cookieMasked: maskSecret(s.v2ex.cookie),
      },
      edge: s.edge,
      proxy: {
        mode: s.proxy.mode,
        protocol: s.proxy.protocol,
        host: s.proxy.host,
        port: s.proxy.port,
        username: s.proxy.username,
        hasPassword: Boolean(s.proxy.password),
        passwordMasked: maskSecret(s.proxy.password),
        effectiveProxyUrl: maskProxyUrl(resolveEffectiveProxyUrl(s.proxy)),
      },
      alerts: {
        enabled: s.alerts.enabled,
        offlineGraceSeconds: s.alerts.offlineGraceSeconds,
        cooldownMinutes: s.alerts.cooldownMinutes,
        channels: s.alerts.channels.map(toPublicAlertChannel),
      },
    };
  }

  saveSettings(partial: PartialAppSettings): AppSettings {
    const current = this.getSettings();
    const now = new Date().toISOString();

    const saveSection = (key: string, value: unknown) => {
      this.db
        .prepare(
          `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .run(key, JSON.stringify(value), now);
    };

    const next: AppSettings = {
      ai: { ...current.ai },
      github: { ...current.github },
      v2ex: { ...current.v2ex },
      edge: { ...current.edge },
      proxy: { ...current.proxy },
      alerts: {
        ...current.alerts,
        channels: current.alerts.channels.map((ch) => ({ ...ch })),
      },
    };

    if (partial.ai) {
      if (partial.ai.baseUrl !== undefined) next.ai.baseUrl = partial.ai.baseUrl;
      if (partial.ai.apiKey !== undefined && partial.ai.apiKey !== '' && !partial.ai.apiKey.includes('••••')) {
        next.ai.apiKey = partial.ai.apiKey;
      }
      if (partial.ai.chatModel !== undefined) next.ai.chatModel = partial.ai.chatModel;
      if (partial.ai.summaryModel !== undefined) next.ai.summaryModel = partial.ai.summaryModel;
      if (partial.ai.embeddingModel !== undefined) next.ai.embeddingModel = partial.ai.embeddingModel;
      if (partial.ai.embeddingSameAsChat !== undefined) {
        next.ai.embeddingSameAsChat = partial.ai.embeddingSameAsChat;
      }
      if (partial.ai.embeddingBaseUrl !== undefined) {
        next.ai.embeddingBaseUrl = partial.ai.embeddingBaseUrl;
      }
      if (
        partial.ai.embeddingApiKey !== undefined &&
        partial.ai.embeddingApiKey !== '' &&
        !partial.ai.embeddingApiKey.includes('••••')
      ) {
        next.ai.embeddingApiKey = partial.ai.embeddingApiKey;
      }
      if (partial.ai.enabled !== undefined) next.ai.enabled = partial.ai.enabled;
      saveSection('ai', next.ai);
    }

    if (partial.github) {
      if (partial.github.token !== undefined && partial.github.token !== '' && !partial.github.token.includes('••••')) {
        next.github.token = partial.github.token;
      }
      if (partial.github.username !== undefined) next.github.username = partial.github.username;
      if (partial.github.syncMode !== undefined) next.github.syncMode = partial.github.syncMode;
      if (partial.github.syncIntervalMinutes !== undefined) {
        next.github.syncIntervalMinutes = Math.max(
          1,
          Math.min(10080, Math.floor(partial.github.syncIntervalMinutes)),
        );
      }
      if (partial.github.syncCron !== undefined) next.github.syncCron = partial.github.syncCron;
      if (partial.github.fetchReadme !== undefined) next.github.fetchReadme = partial.github.fetchReadme;
      if (partial.github.enabled !== undefined) next.github.enabled = partial.github.enabled;
      saveSection('github', next.github);
    }

    if (partial.v2ex) {
      if (partial.v2ex.pat !== undefined && partial.v2ex.pat !== '' && !partial.v2ex.pat.includes('••••')) {
        next.v2ex.pat = partial.v2ex.pat;
      }
      if (partial.v2ex.cookie !== undefined && partial.v2ex.cookie !== '' && !partial.v2ex.cookie.includes('••••')) {
        next.v2ex.cookie = partial.v2ex.cookie;
      }
      if (partial.v2ex.username !== undefined) next.v2ex.username = partial.v2ex.username;
      if (partial.v2ex.syncMode !== undefined) next.v2ex.syncMode = partial.v2ex.syncMode;
      if (partial.v2ex.syncIntervalMinutes !== undefined) {
        next.v2ex.syncIntervalMinutes = Math.max(
          1,
          Math.min(10080, Math.floor(partial.v2ex.syncIntervalMinutes)),
        );
      }
      if (partial.v2ex.syncCron !== undefined) next.v2ex.syncCron = partial.v2ex.syncCron;
      if (partial.v2ex.fetchFirstPageReplies !== undefined) {
        next.v2ex.fetchFirstPageReplies = partial.v2ex.fetchFirstPageReplies;
      }
      if (partial.v2ex.syncThanks !== undefined) next.v2ex.syncThanks = partial.v2ex.syncThanks;
      if (partial.v2ex.enabled !== undefined) next.v2ex.enabled = partial.v2ex.enabled;
      saveSection('v2ex', next.v2ex);
    }

    if (partial.edge?.authToken) {
      next.edge.authToken = partial.edge.authToken;
      saveSection('edge', next.edge);
    }

    if (partial.proxy) {
      if (partial.proxy.mode !== undefined) next.proxy.mode = partial.proxy.mode;
      if (partial.proxy.protocol !== undefined) next.proxy.protocol = partial.proxy.protocol;
      if (partial.proxy.host !== undefined) next.proxy.host = partial.proxy.host;
      if (partial.proxy.port !== undefined) next.proxy.port = partial.proxy.port;
      if (partial.proxy.username !== undefined) next.proxy.username = partial.proxy.username;
      if (
        partial.proxy.password !== undefined &&
        partial.proxy.password !== '' &&
        !partial.proxy.password.includes('••••')
      ) {
        next.proxy.password = partial.proxy.password;
      }
      saveSection('proxy', next.proxy);
    }

    if (partial.alerts) {
      if (partial.alerts.enabled !== undefined) next.alerts.enabled = partial.alerts.enabled;
      if (partial.alerts.offlineGraceSeconds !== undefined) {
        next.alerts.offlineGraceSeconds = partial.alerts.offlineGraceSeconds;
      }
      if (partial.alerts.cooldownMinutes !== undefined) {
        next.alerts.cooldownMinutes = partial.alerts.cooldownMinutes;
      }
      if (partial.alerts.channels !== undefined) {
        const existingById = new Map(current.alerts.channels.map((ch) => [ch.id, ch]));
        next.alerts.channels = partial.alerts.channels.map((incoming) => {
          const prev = existingById.get(incoming.id);
          const nextToken =
            incoming.token !== undefined && incoming.token !== '' && !incoming.token.includes('••••')
              ? incoming.token
              : prev?.token;
          const nextSecret =
            incoming.signSecret !== undefined &&
            incoming.signSecret !== '' &&
            !incoming.signSecret.includes('••••')
              ? incoming.signSecret
              : prev?.signSecret;
          return {
            ...incoming,
            ...(nextToken !== undefined ? { token: nextToken } : {}),
            ...(nextSecret !== undefined ? { signSecret: nextSecret } : {}),
          };
        });
      }
      saveSection('alerts', next.alerts);
    }

    return next;
  }

  createSyncRun(
    connector: string,
    mode: SyncRunRecord['mode'],
    initialStatus: 'running' | 'queued' = 'running',
  ): SyncRunRecord {
    const id = crypto.randomUUID();
    const startedAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sync_runs (id, connector, mode, status, started_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(id, connector, mode, initialStatus, startedAt);
    return {
      id,
      connector,
      mode,
      status: initialStatus,
      itemsFetched: 0,
      itemsAdded: 0,
      itemsUpdated: 0,
      cursor: null,
      error: null,
      startedAt,
      finishedAt: null,
    };
  }

  getSyncRunById(id: string): SyncRunRecord | null {
    const row = this.db.prepare('SELECT * FROM sync_runs WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapSyncRunRow(row) : null;
  }

  markSyncRunRunning(id: string): SyncRunRecord | null {
    const startedAt = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE sync_runs
         SET status = 'running', started_at = ?, error = NULL, finished_at = NULL
         WHERE id = ?`,
      )
      .run(startedAt, id);
    return this.getSyncRunById(id);
  }

  updateSyncRunProgress(
    id: string,
    progress: { itemsFetched: number; itemsAdded: number; itemsUpdated: number },
  ): void {
    this.db
      .prepare(
        `UPDATE sync_runs
         SET items_fetched = MAX(items_fetched, ?),
             items_added = MAX(items_added, ?),
             items_updated = MAX(items_updated, ?)
         WHERE id = ? AND status IN ('running', 'queued')`,
      )
      .run(progress.itemsFetched, progress.itemsAdded, progress.itemsUpdated, id);
  }

  cleanupOrphanedSyncRuns(): number {
    const stuck = this.db
      .prepare(`SELECT * FROM sync_runs WHERE status IN ('running', 'queued')`)
      .all() as Array<Record<string, unknown>>;

    if (stuck.length === 0) return 0;
    const now = new Date().toISOString();

    for (const row of stuck) {
      const id = String(row.id);
      const countRows = this.db
        .prepare(
          `SELECT change_type, COUNT(*) AS cnt FROM sync_run_items WHERE run_id = ? GROUP BY change_type`,
        )
        .all(id) as Array<Record<string, unknown>>;

      let addedCount = 0;
      let updatedCount = 0;
      for (const cr of countRows) {
        if (String(cr.change_type) === 'added') addedCount = Number(cr.cnt ?? 0);
        else if (String(cr.change_type) === 'updated') updatedCount = Number(cr.cnt ?? 0);
      }

      const nextAdded = Math.max(Number(row.items_added ?? 0), addedCount);
      const nextUpdated = Math.max(Number(row.items_updated ?? 0), updatedCount);
      const nextFetched = Math.max(Number(row.items_fetched ?? 0), nextAdded + nextUpdated);

      this.db
        .prepare(
          `UPDATE sync_runs
           SET status = 'cancelled',
               items_fetched = ?,
               items_added = ?,
               items_updated = ?,
               error = ?,
               finished_at = ?
           WHERE id = ?`,
        )
        .run(
          nextFetched,
          nextAdded,
          nextUpdated,
          '服务重启，上次未完成的同步已终止',
          now,
          id,
        );
    }

    return stuck.length;
  }

  finishSyncRun(
    id: string,
    result: {
      status: 'success' | 'error' | 'cancelled';
      itemsFetched: number;
      itemsAdded: number;
      itemsUpdated: number;
      cursor?: string | null;
      error?: string | null;
    },
  ): SyncRunRecord | null {
    const existing = this.getSyncRunById(id);
    if (!existing) return null;

    // Never overwrite an explicit cancellation with a late success
    const effectiveStatus =
      existing.status === 'cancelled' && result.status === 'success'
        ? 'cancelled'
        : result.status;
    const effectiveError =
      existing.status === 'cancelled' && result.status === 'success'
        ? existing.error
        : (result.error ?? null);
    const effectiveCursor =
      effectiveStatus === 'cancelled' && result.cursor === undefined
        ? existing.cursor
        : (result.cursor ?? null);
    const finishedAt = existing.finishedAt && effectiveStatus === 'cancelled'
      ? existing.finishedAt
      : new Date().toISOString();

    this.db
      .prepare(
        `UPDATE sync_runs
         SET status = ?, items_fetched = ?, items_added = ?, items_updated = ?,
             cursor = ?, error = ?, finished_at = ?
         WHERE id = ?`,
      )
      .run(
        effectiveStatus,
        result.itemsFetched,
        result.itemsAdded,
        result.itemsUpdated,
        effectiveCursor,
        effectiveError,
        finishedAt,
        id,
      );
    return this.getSyncRunById(id);
  }

  getLatestSyncCursor(connector: string): string | null {
    const row = this.db
      .prepare(
        `SELECT cursor FROM sync_runs
         WHERE connector = ? AND status = 'success' AND cursor IS NOT NULL
         ORDER BY finished_at DESC LIMIT 1`,
      )
      .get(connector) as Record<string, unknown> | undefined;
    return row?.cursor ? String(row.cursor) : null;
  }

  recordSyncRunItem(
    runId: string,
    record: MemoryRecord,
    changeType: 'added' | 'updated',
  ): SyncRunItemRecord {
    const id = crypto.randomUUID();
    const syncedAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sync_run_items (
           id, run_id, memory_id, source, platform, action, change_type,
           title, url, occurred_at, synced_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        runId,
        record.id,
        record.source,
        record.platform,
        record.action,
        changeType,
        record.title,
        record.url,
        record.occurredAt,
        syncedAt,
      );

    const addInc = changeType === 'added' ? 1 : 0;
    const updInc = changeType === 'updated' ? 1 : 0;
    this.db
      .prepare(
        `UPDATE sync_runs
         SET items_added = items_added + ?,
             items_updated = items_updated + ?,
             items_fetched = MAX(items_fetched, items_added + items_updated + 1)
         WHERE id = ?`,
      )
      .run(addInc, updInc, runId);

    return {
      id,
      runId,
      memoryId: record.id,
      source: record.source,
      platform: record.platform,
      action: record.action,
      changeType,
      title: record.title,
      url: record.url,
      occurredAt: record.occurredAt,
      syncedAt,
    };
  }

  getSyncRunDetail(runId: string): SyncRunDetailResponse | null {
    const runRow = this.db.prepare('SELECT * FROM sync_runs WHERE id = ?').get(runId) as
      | Record<string, unknown>
      | undefined;
    if (!runRow) return null;

    const itemRows = this.db
      .prepare(
        `SELECT * FROM sync_run_items WHERE run_id = ? ORDER BY occurred_at DESC, synced_at DESC`,
      )
      .all(runId) as Array<Record<string, unknown>>;

    return {
      run: mapSyncRunRow(runRow),
      items: itemRows.map(mapSyncRunItemRow),
    };
  }

  listSyncConnectors(): string[] {
    const rows = this.db
      .prepare('SELECT DISTINCT connector FROM sync_runs ORDER BY connector ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => String(r.connector)).filter(Boolean);
  }

  listSyncRuns(connector?: string, limit = 20, offset = 0): SyncRunRecord[] {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const safeOffset = Math.max(offset, 0);
    const rows = (
      connector
        ? this.db
            .prepare(
              'SELECT * FROM sync_runs WHERE connector = ? ORDER BY started_at DESC LIMIT ? OFFSET ?',
            )
            .all(connector, safeLimit, safeOffset)
        : this.db
            .prepare('SELECT * FROM sync_runs ORDER BY started_at DESC LIMIT ? OFFSET ?')
            .all(safeLimit, safeOffset)
    ) as Array<Record<string, unknown>>;
    return rows.map(mapSyncRunRow);
  }

  createChatSession(title = '新对话'): ChatSession {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO chat_sessions (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
      )
      .run(id, title, now, now);
    return { id, title, createdAt: now, updatedAt: now };
  }

  listChatSessions(limit = 50): ChatSession[] {
    const rows = this.db
      .prepare('SELECT * FROM chat_sessions ORDER BY updated_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));
  }

  deleteChatSession(id: string): boolean {
    const info = this.db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(id);
    return Number(info.changes) > 0;
  }

  updateChatSessionTitle(id: string, title: string): void {
    this.db
      .prepare('UPDATE chat_sessions SET title = ?, updated_at = ? WHERE id = ?')
      .run(title.slice(0, 80), new Date().toISOString(), id);
  }

  addChatMessage(
    sessionId: string,
    role: 'user' | 'assistant',
    content: string,
    citations: ChatCitation[] = [],
  ): ChatMessage {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO chat_messages (id, session_id, role, content, citations, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, sessionId, role, content, JSON.stringify(citations), now);
    this.db
      .prepare('UPDATE chat_sessions SET updated_at = ? WHERE id = ?')
      .run(now, sessionId);
    return { id, sessionId, role, content, citations, createdAt: now };
  }

  listChatMessages(sessionId: string): ChatMessage[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM chat_messages WHERE session_id = ? ORDER BY created_at ASC',
      )
      .all(sessionId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      sessionId: String(row.session_id),
      role: String(row.role) as 'user' | 'assistant',
      content: String(row.content),
      citations: parseJsonObjectOrArray<ChatCitation[]>(row.citations, []),
      createdAt: String(row.created_at),
    }));
  }

  /** Helper used by lexical search to run safe FTS5 BM25 queries with filters */
  searchLexicalIds(
    ftsQuery: string,
    options: {
      sources?: MemorySource[];
      platforms?: string[];
      actions?: string[];
      fromDate?: string;
      toDate?: string;
      limit: number;
    },
  ): Array<{ memory: MemoryRecord; bm25Score: number }> {
    const clauses: string[] = ['memories_fts MATCH ?'];
    const params: Array<string | number> = [ftsQuery];

    if (options.sources && options.sources.length > 0) {
      clauses.push(`m.source IN (${options.sources.map(() => '?').join(',')})`);
      params.push(...options.sources);
    }
    if (options.platforms && options.platforms.length > 0) {
      clauses.push(`m.platform IN (${options.platforms.map(() => '?').join(',')})`);
      params.push(...options.platforms);
    }
    if (options.actions && options.actions.length > 0) {
      clauses.push(`m.action IN (${options.actions.map(() => '?').join(',')})`);
      params.push(...options.actions);
    }
    if (options.fromDate) {
      clauses.push('m.occurred_at >= ?');
      params.push(options.fromDate);
    }
    const normalizedTo = normalizeToDate(options.toDate);
    if (normalizedTo) {
      clauses.push('m.occurred_at <= ?');
      params.push(normalizedTo);
    }

    const rows = this.db
      .prepare(
        `SELECT m.*, bm25(memories_fts, 0.0, 5.0, 4.0, 4.0, 3.0, 1.0) AS rank_score
         FROM memories_fts
         JOIN memories m ON m.id = memories_fts.memory_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY rank_score ASC
         LIMIT ?`,
      )
      .all(...params, options.limit) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      memory: mapMemoryRow(row),
      bm25Score: Number(row.rank_score ?? 0),
    }));
  }

  getMemoriesByIds(ids: string[]): MemoryRecord[] {
    if (ids.length === 0) return [];
    const rows = this.db
      .prepare(`SELECT * FROM memories WHERE id IN (${ids.map(() => '?').join(',')})`)
      .all(...ids) as Array<Record<string, unknown>>;
    return rows.map(mapMemoryRow);
  }

  // Known Edge Nodes
  upsertKnownEdgeNode(input: {
    nodeId: string;
    name: string;
    capabilities: string[];
  }): KnownEdgeNodeRecord {
    const now = new Date().toISOString();
    const existing = this.db
      .prepare('SELECT * FROM edge_nodes WHERE node_id = ?')
      .get(input.nodeId) as Record<string, unknown> | undefined;

    if (existing) {
      this.db
        .prepare(
          `UPDATE edge_nodes
           SET name = ?, capabilities = ?, status = 'online', last_seen_at = ?, disconnected_at = NULL
           WHERE node_id = ?`,
        )
        .run(
          input.name || String(existing.name),
          JSON.stringify(input.capabilities),
          now,
          input.nodeId,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO edge_nodes (
             node_id, name, capabilities, status, auth_status, last_auth_error,
             monitor_enabled, first_seen_at, last_seen_at, disconnected_at
           ) VALUES (?, ?, ?, 'online', 'unknown', NULL, 1, ?, ?, NULL)`,
        )
        .run(input.nodeId, input.name || input.nodeId, JSON.stringify(input.capabilities), now, now);
    }

    const row = this.db
      .prepare('SELECT * FROM edge_nodes WHERE node_id = ?')
      .get(input.nodeId) as Record<string, unknown>;
    return mapKnownEdgeNodeRow(row);
  }

  touchKnownEdgeNode(nodeId: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(`UPDATE edge_nodes SET status = 'online', last_seen_at = ? WHERE node_id = ?`)
      .run(now, nodeId);
  }

  markEdgeNodeDisconnected(nodeId: string): KnownEdgeNodeRecord | null {
    const now = new Date().toISOString();
    this.db
      .prepare(`UPDATE edge_nodes SET status = 'offline', disconnected_at = ? WHERE node_id = ?`)
      .run(now, nodeId);
    const row = this.db
      .prepare('SELECT * FROM edge_nodes WHERE node_id = ?')
      .get(nodeId) as Record<string, unknown> | undefined;
    return row ? mapKnownEdgeNodeRow(row) : null;
  }

  updateEdgeNodeAuth(
    nodeId: string,
    authStatus: 'valid' | 'invalid' | 'unknown',
    error?: string | null,
  ): KnownEdgeNodeRecord | null {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE edge_nodes SET auth_status = ?, last_auth_error = ?, last_seen_at = ? WHERE node_id = ?`,
      )
      .run(authStatus, error ?? null, now, nodeId);
    const row = this.db
      .prepare('SELECT * FROM edge_nodes WHERE node_id = ?')
      .get(nodeId) as Record<string, unknown> | undefined;
    return row ? mapKnownEdgeNodeRow(row) : null;
  }

  setEdgeNodeMonitor(nodeId: string, monitorEnabled: boolean): KnownEdgeNodeRecord | null {
    this.db
      .prepare('UPDATE edge_nodes SET monitor_enabled = ? WHERE node_id = ?')
      .run(monitorEnabled ? 1 : 0, nodeId);
    const row = this.db
      .prepare('SELECT * FROM edge_nodes WHERE node_id = ?')
      .get(nodeId) as Record<string, unknown> | undefined;
    return row ? mapKnownEdgeNodeRow(row) : null;
  }

  updateEdgeNodeName(nodeId: string, name: string): KnownEdgeNodeRecord | null {
    this.db
      .prepare('UPDATE edge_nodes SET name = ? WHERE node_id = ?')
      .run(name, nodeId);
    const row = this.db
      .prepare('SELECT * FROM edge_nodes WHERE node_id = ?')
      .get(nodeId) as Record<string, unknown> | undefined;
    return row ? mapKnownEdgeNodeRow(row) : null;
  }

  deleteKnownEdgeNode(nodeId: string): boolean {
    const info = this.db.prepare('DELETE FROM edge_nodes WHERE node_id = ?').run(nodeId);
    return Number(info.changes) > 0;
  }

  listKnownEdgeNodes(): KnownEdgeNodeRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM edge_nodes ORDER BY status DESC, last_seen_at DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapKnownEdgeNodeRow);
  }

  getKnownEdgeNode(nodeId: string): KnownEdgeNodeRecord | null {
    const row = this.db
      .prepare('SELECT * FROM edge_nodes WHERE node_id = ?')
      .get(nodeId) as Record<string, unknown> | undefined;
    return row ? mapKnownEdgeNodeRow(row) : null;
  }

  // Alerts
  recordOrUpdateAlert(input: {
    dedupeKey: string;
    eventName: string;
    severity: AlertSeverity;
    source: string;
    nodeId?: string | null;
    nodeName?: string | null;
    title: string;
    detail: string;
    meta?: Record<string, unknown>;
    cooldownMinutes?: number;
  }): { alert: AlertEventRecord; isNew: boolean; shouldNotify: boolean } {
    const now = new Date().toISOString();
    const nowMs = Date.parse(now);
    const cooldownMs = Math.max(input.cooldownMinutes ?? 15, 0) * 60_000;

    const existingRow = this.db
      .prepare(
        `SELECT * FROM alert_events WHERE dedupe_key = ? AND status = 'open' ORDER BY last_occurred_at DESC LIMIT 1`,
      )
      .get(input.dedupeKey) as Record<string, unknown> | undefined;

    if (existingRow) {
      const existing = mapAlertEventRow(existingRow);
      const lastSentMs = existing.deliveries.reduce((max, d) => {
        const ms = Date.parse(d.sentAt);
        return !Number.isNaN(ms) && ms > max ? ms : max;
      }, 0);
      const shouldNotify = lastSentMs === 0 || nowMs - lastSentMs >= cooldownMs;
      const mergedMeta = { ...existing.meta, ...(input.meta ?? {}) };

      this.db
        .prepare(
          `UPDATE alert_events
           SET event_name = ?, severity = ?, source = ?, node_id = ?, node_name = ?,
               title = ?, detail = ?, occurrences = occurrences + 1,
               last_occurred_at = ?, meta = ?
           WHERE id = ?`,
        )
        .run(
          input.eventName,
          input.severity,
          input.source,
          input.nodeId ?? existing.nodeId,
          input.nodeName ?? existing.nodeName,
          input.title,
          input.detail,
          now,
          JSON.stringify(mergedMeta),
          existing.id,
        );

      return {
        alert: this.getAlertById(existing.id)!,
        isNew: false,
        shouldNotify,
      };
    }

    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO alert_events (
           id, dedupe_key, event_name, severity, status, source, node_id, node_name,
           title, detail, occurrences, deliveries, first_occurred_at, last_occurred_at, resolved_at, meta
         ) VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, 1, '[]', ?, ?, NULL, ?)`,
      )
      .run(
        id,
        input.dedupeKey,
        input.eventName,
        input.severity,
        input.source,
        input.nodeId ?? null,
        input.nodeName ?? null,
        input.title,
        input.detail,
        now,
        now,
        JSON.stringify(input.meta ?? {}),
      );

    return {
      alert: this.getAlertById(id)!,
      isNew: true,
      shouldNotify: true,
    };
  }

  listAlerts(options?: {
    status?: AlertStatus;
    severity?: AlertSeverity;
    eventName?: string;
    limit?: number;
    offset?: number;
  }): AlertEventRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (options?.status) {
      clauses.push('status = ?');
      params.push(options.status);
    }
    if (options?.severity) {
      clauses.push('severity = ?');
      params.push(options.severity);
    }
    if (options?.eventName) {
      clauses.push('event_name = ?');
      params.push(options.eventName);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
    const offset = Math.max(options?.offset ?? 0, 0);

    const rows = this.db
      .prepare(
        `SELECT * FROM alert_events ${whereSql} ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, last_occurred_at DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Array<Record<string, unknown>>;

    return rows.map(mapAlertEventRow);
  }

  getAlertById(id: string): AlertEventRecord | null {
    const row = this.db.prepare('SELECT * FROM alert_events WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapAlertEventRow(row) : null;
  }

  getOpenAlertsCount(): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM alert_events WHERE status = 'open'`)
      .get() as Record<string, unknown> | undefined;
    return Number(row?.cnt ?? 0);
  }

  updateAlertDeliveries(id: string, deliveries: AlertDeliveryReceipt[]): AlertEventRecord | null {
    this.db
      .prepare('UPDATE alert_events SET deliveries = ? WHERE id = ?')
      .run(JSON.stringify(deliveries), id);
    return this.getAlertById(id);
  }

  resolveAlert(id: string, status: AlertStatus = 'resolved'): AlertEventRecord | null {
    const resolvedAt = status === 'resolved' ? new Date().toISOString() : null;
    this.db
      .prepare('UPDATE alert_events SET status = ?, resolved_at = ? WHERE id = ?')
      .run(status, resolvedAt, id);
    return this.getAlertById(id);
  }

  resolveAlertsByDedupeKey(dedupeKey: string): number {
    const now = new Date().toISOString();
    const info = this.db
      .prepare(
        `UPDATE alert_events SET status = 'resolved', resolved_at = ? WHERE dedupe_key = ? AND status = 'open'`,
      )
      .run(now, dedupeKey);
    return Number(info.changes ?? 0);
  }

  resolveAllAlerts(): number {
    const now = new Date().toISOString();
    const info = this.db
      .prepare(`UPDATE alert_events SET status = 'resolved', resolved_at = ? WHERE status = 'open'`)
      .run(now);
    return Number(info.changes ?? 0);
  }

  deleteAlert(id: string): boolean {
    const info = this.db.prepare('DELETE FROM alert_events WHERE id = ?').run(id);
    return Number(info.changes ?? 0) > 0;
  }

  deleteResolvedAlerts(): number {
    const info = this.db.prepare(`DELETE FROM alert_events WHERE status = 'resolved'`).run();
    return Number(info.changes ?? 0);
  }

  // Metrics helpers
  getMemoryCountsBySourceAndPlatform(): Array<{ source: string; platform: string; count: number }> {
    const rows = this.db
      .prepare('SELECT source, platform, COUNT(*) AS cnt FROM memories GROUP BY source, platform')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      source: String(r.source),
      platform: String(r.platform),
      count: Number(r.cnt ?? 0),
    }));
  }

  getSyncRunMetrics(): {
    counts: Array<{ connector: string; status: string; count: number }>;
    lastSuccess: Array<{ connector: string; finishedAt: string }>;
    lastDuration: Array<{ connector: string; durationSeconds: number }>;
  } {
    const countRows = this.db
      .prepare('SELECT connector, status, COUNT(*) AS cnt FROM sync_runs GROUP BY connector, status')
      .all() as Array<Record<string, unknown>>;

    const successRows = this.db
      .prepare(
        `SELECT connector, MAX(finished_at) AS finished_at
         FROM sync_runs
         WHERE status = 'success' AND finished_at IS NOT NULL
         GROUP BY connector`,
      )
      .all() as Array<Record<string, unknown>>;

    const durationRows = this.db
      .prepare(
        `SELECT connector, started_at, finished_at
         FROM sync_runs
         WHERE finished_at IS NOT NULL
         ORDER BY finished_at DESC`,
      )
      .all() as Array<Record<string, unknown>>;

    const seenConnectors = new Set<string>();
    const lastDuration: Array<{ connector: string; durationSeconds: number }> = [];
    for (const r of durationRows) {
      const connector = String(r.connector);
      if (seenConnectors.has(connector)) continue;
      seenConnectors.add(connector);
      const start = Date.parse(String(r.started_at));
      const end = Date.parse(String(r.finished_at));
      if (!Number.isNaN(start) && !Number.isNaN(end) && end >= start) {
        lastDuration.push({ connector, durationSeconds: (end - start) / 1000 });
      }
    }

    return {
      counts: countRows.map((r) => ({
        connector: String(r.connector),
        status: String(r.status),
        count: Number(r.cnt ?? 0),
      })),
      lastSuccess: successRows.map((r) => ({
        connector: String(r.connector),
        finishedAt: String(r.finished_at),
      })),
      lastDuration,
    };
  }

  getAlertMetrics(): {
    open: Array<{ severity: string; eventName: string; count: number }>;
    occurrences: Array<{ severity: string; eventName: string; count: number }>;
  } {
    const openRows = this.db
      .prepare(
        `SELECT severity, event_name, COUNT(*) AS cnt
         FROM alert_events
         WHERE status = 'open'
         GROUP BY severity, event_name`,
      )
      .all() as Array<Record<string, unknown>>;

    const occRows = this.db
      .prepare(
        `SELECT severity, event_name, SUM(occurrences) AS total
         FROM alert_events
         GROUP BY severity, event_name`,
      )
      .all() as Array<Record<string, unknown>>;

    return {
      open: openRows.map((r) => ({
        severity: String(r.severity),
        eventName: String(r.event_name),
        count: Number(r.cnt ?? 0),
      })),
      occurrences: occRows.map((r) => ({
        severity: String(r.severity),
        eventName: String(r.event_name),
        count: Number(r.total ?? 0),
      })),
    };
  }
}

function parseJsonObjectOrArray<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
