import { z } from 'zod';

export const MEMORY_SOURCES = [
  'github_star',
  'v2ex_favorite',
  'v2ex_reply',
  'v2ex_thank',
  'note',
] as const;

export type MemorySource = (typeof MEMORY_SOURCES)[number];

export const MemorySourceSchema = z.enum(MEMORY_SOURCES);

export const MEMORY_SOURCE_LABELS: Record<MemorySource, string> = {
  github_star: 'GitHub Star',
  v2ex_favorite: 'V2EX 收藏',
  v2ex_reply: 'V2EX 回复',
  v2ex_thank: 'V2EX 感谢',
  note: '随手记',
};

export const SOURCE_TO_PLATFORM_ACTION: Record<
  MemorySource,
  { platform: string; action: string }
> = {
  github_star: { platform: 'github', action: 'starred' },
  v2ex_favorite: { platform: 'v2ex', action: 'favorited' },
  v2ex_reply: { platform: 'v2ex', action: 'replied' },
  v2ex_thank: { platform: 'v2ex', action: 'thanked' },
  note: { platform: 'note', action: 'noted' },
};

export interface MemoryRecord {
  id: string;
  source: MemorySource;
  platform: string;
  action: string;
  counterpart: string | null;
  groupKey: string | null;
  externalId: string | null;
  url: string | null;
  title: string;
  content: string;
  myTrace: string;
  userNote: string;
  aiSummary: string;
  aiTags: string[];
  aiKeywords: string[];
  occurredAt: string;
  syncedAt: string;
  updatedAt: string;
  enrichedAt: string | null;
  rawMeta: Record<string, unknown>;
}

export interface MemorySearchResult extends MemoryRecord {
  score: number;
  matchReason: string;
  highlights: string[];
  lexicalRank?: number;
  semanticScore?: number;
}

export const SearchModeSchema = z.enum(['hybrid', 'lexical', 'semantic']);
export type SearchMode = z.infer<typeof SearchModeSchema>;

export const SearchRequestSchema = z.object({
  query: z.string().trim().max(500).default(''),
  mode: SearchModeSchema.default('hybrid'),
  sources: z.array(MemorySourceSchema).optional(),
  platforms: z.array(z.string().trim().min(1).max(60)).optional(),
  actions: z.array(z.string().trim().min(1).max(60)).optional(),
  fromDate: z.string().optional(),
  toDate: z.string().optional(),
  limit: z.number().int().min(1).max(100).default(20),
});
export type SearchRequest = z.infer<typeof SearchRequestSchema>;

export const IngestEventSchema = z.object({
  platform: z.string().trim().min(1).max(60),
  action: z.string().trim().min(1).max(60),
  source: MemorySourceSchema.optional(),
  externalId: z.string().trim().min(1).max(300).optional(),
  url: z.string().trim().max(2000).optional().or(z.literal('')),
  title: z.string().trim().min(1).max(300),
  content: z.string().max(100000).optional(),
  myTrace: z.string().max(50000).optional(),
  userNote: z.string().max(20000).optional(),
  counterpart: z.string().trim().max(200).optional(),
  groupKey: z.string().trim().min(1).max(300).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
  occurredAt: z.string().optional(),
  rawMeta: z.record(z.unknown()).optional(),
});
export type IngestEvent = z.infer<typeof IngestEventSchema>;

export const IngestBatchSchema = z.object({
  events: z.array(IngestEventSchema).min(1).max(200),
});
export type IngestBatch = z.infer<typeof IngestBatchSchema>;

export const TimelineGranularitySchema = z.enum(['day', 'month', 'year']);
export type TimelineGranularity = z.infer<typeof TimelineGranularitySchema>;

export interface TimelineBucketCount {
  date: string;
  count: number;
  byPlatform: Record<string, number>;
}

export interface TimelineResponse {
  items: MemoryRecord[];
  total: number;
  buckets: TimelineBucketCount[];
  availableYears: number[];
}

export interface SearchResponse {
  results: MemorySearchResult[];
  modeUsed: SearchMode;
  fallbackReason?: string;
  total: number;
  tookMs: number;
}

export const CreateNoteSchema = z.object({
  title: z.string().trim().max(300).optional(),
  content: z.string().trim().min(1, '内容不能为空').max(50000),
  url: z.string().trim().max(2000).optional().or(z.literal('')),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  occurredAt: z.string().optional(),
});
export type CreateNoteInput = z.infer<typeof CreateNoteSchema>;

export const UpdateMemorySchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  content: z.string().max(50000).optional(),
  userNote: z.string().max(20000).optional(),
  url: z.string().trim().max(2000).nullable().optional(),
  aiTags: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
});
export type UpdateMemoryInput = z.infer<typeof UpdateMemorySchema>;

export interface AiSettings {
  baseUrl: string;
  apiKey: string;
  chatModel: string;
  summaryModel: string;
  embeddingModel: string;
  embeddingSameAsChat: boolean;
  embeddingBaseUrl: string;
  embeddingApiKey: string;
  enabled: boolean;
}

export const SyncScheduleModeSchema = z.enum(['interval', 'cron']);
export type SyncScheduleMode = z.infer<typeof SyncScheduleModeSchema>;

export interface GitHubSettings {
  token: string;
  username: string;
  syncMode: SyncScheduleMode;
  syncIntervalMinutes: number;
  syncCron: string;
  fetchReadme: boolean;
  enabled: boolean;
}

export interface V2exSettings {
  pat: string;
  cookie: string;
  username: string;
  syncMode: SyncScheduleMode;
  syncIntervalMinutes: number;
  syncCron: string;
  fetchFirstPageReplies: boolean;
  syncThanks: boolean;
  enabled: boolean;
}

export const ProxyModeSchema = z.enum(['system', 'custom', 'direct']);
export type ProxyMode = z.infer<typeof ProxyModeSchema>;

export const ProxyProtocolSchema = z.enum(['http', 'https', 'socks5', 'socks5h']);
export type ProxyProtocol = z.infer<typeof ProxyProtocolSchema>;

export interface ProxySettings {
  mode: ProxyMode;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username: string;
  password: string;
}

export const AlertSeveritySchema = z.enum(['error', 'warning', 'info']);
export type AlertSeverity = z.infer<typeof AlertSeveritySchema>;

export const AlertStatusSchema = z.enum(['open', 'resolved']);
export type AlertStatus = z.infer<typeof AlertStatusSchema>;

export const AlertChannelTypeSchema = z.enum(['gotify', 'feishu', 'dingtalk', 'webhook']);
export type AlertChannelType = z.infer<typeof AlertChannelTypeSchema>;

export const AlertKeyValueSchema = z.object({
  key: z.string().trim().max(200),
  value: z.string().max(4000),
});
export type AlertKeyValue = z.infer<typeof AlertKeyValueSchema>;

export interface AlertDeliveryReceipt {
  channelId: string;
  channelName: string;
  channelType: AlertChannelType;
  ok: boolean;
  status?: number;
  latencyMs: number;
  error?: string;
  sentAt: string;
}

export interface AlertEventRecord {
  id: string;
  dedupeKey: string;
  eventName: string;
  severity: AlertSeverity;
  status: AlertStatus;
  source: string;
  nodeId: string | null;
  nodeName: string | null;
  title: string;
  detail: string;
  occurrences: number;
  deliveries: AlertDeliveryReceipt[];
  firstOccurredAt: string;
  lastOccurredAt: string;
  resolvedAt: string | null;
  meta: Record<string, unknown>;
}

export interface KnownEdgeNodeRecord {
  nodeId: string;
  name: string;
  capabilities: string[];
  status: 'online' | 'offline';
  authStatus: 'unknown' | 'valid' | 'invalid';
  lastAuthError: string | null;
  monitorEnabled: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  disconnectedAt: string | null;
}

export interface AlertChannelConfig {
  id: string;
  name: string;
  type: AlertChannelType;
  enabled: boolean;
  useProxy?: boolean;
  url: string;
  token?: string;
  signSecret?: string;
  priority?: number;
  method?: 'GET' | 'POST';
  queryParams?: AlertKeyValue[];
  headers?: AlertKeyValue[];
  bodyJson?: string;
  titleTemplate?: string;
  messageTemplate?: string;
}

export interface AlertChannelConfigPublic
  extends Omit<AlertChannelConfig, 'token' | 'signSecret'> {
  hasToken: boolean;
  tokenMasked: string;
  hasSignSecret: boolean;
  signSecretMasked: string;
}

export interface AlertSettings {
  enabled: boolean;
  offlineGraceSeconds: number;
  cooldownMinutes: number;
  channels: AlertChannelConfig[];
}

export interface AlertSettingsPublic extends Omit<AlertSettings, 'channels'> {
  channels: AlertChannelConfigPublic[];
}

export const AlertChannelConfigSchema = z.object({
  id: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(120),
  type: AlertChannelTypeSchema,
  enabled: z.boolean().default(true),
  useProxy: z.boolean().optional(),
  url: z.string().trim().max(2000),
  token: z.string().max(1000).optional(),
  signSecret: z.string().max(1000).optional(),
  priority: z.number().int().min(0).max(10).optional(),
  method: z.enum(['GET', 'POST']).optional(),
  queryParams: z.array(AlertKeyValueSchema).max(30).optional(),
  headers: z.array(AlertKeyValueSchema).max(30).optional(),
  bodyJson: z.string().max(20000).optional(),
  titleTemplate: z.string().max(500).optional(),
  messageTemplate: z.string().max(4000).optional(),
});

export interface EdgeSettings {
  authToken: string;
}

export interface AppSettings {
  ai: AiSettings;
  github: GitHubSettings;
  v2ex: V2exSettings;
  edge: EdgeSettings;
  proxy: ProxySettings;
  alerts: AlertSettings;
}

export const PartialAppSettingsSchema = z.object({
  ai: z
    .object({
      baseUrl: z.string().trim().max(500).optional(),
      apiKey: z.string().trim().max(500).optional(),
      chatModel: z.string().trim().max(200).optional(),
      summaryModel: z.string().trim().max(200).optional(),
      embeddingModel: z.string().trim().max(200).optional(),
      embeddingSameAsChat: z.boolean().optional(),
      embeddingBaseUrl: z.string().trim().max(500).optional(),
      embeddingApiKey: z.string().trim().max(500).optional(),
      enabled: z.boolean().optional(),
    })
    .optional(),
  github: z
    .object({
      token: z.string().trim().max(500).optional(),
      username: z.string().trim().max(100).optional(),
      syncMode: SyncScheduleModeSchema.optional(),
      syncIntervalMinutes: z.number().int().min(1).max(10080).optional(),
      syncCron: z.string().trim().max(100).optional(),
      fetchReadme: z.boolean().optional(),
      enabled: z.boolean().optional(),
    })
    .optional(),
  v2ex: z
    .object({
      pat: z.string().trim().max(500).optional(),
      cookie: z.string().trim().max(8000).optional(),
      username: z.string().trim().max(100).optional(),
      syncMode: SyncScheduleModeSchema.optional(),
      syncIntervalMinutes: z.number().int().min(1).max(10080).optional(),
      syncCron: z.string().trim().max(100).optional(),
      fetchFirstPageReplies: z.boolean().optional(),
      syncThanks: z.boolean().optional(),
      enabled: z.boolean().optional(),
    })
    .optional(),
  edge: z
    .object({
      authToken: z.string().trim().max(200).optional(),
    })
    .optional(),
  proxy: z
    .object({
      mode: ProxyModeSchema.optional(),
      protocol: ProxyProtocolSchema.optional(),
      host: z.string().trim().max(300).optional(),
      port: z.number().int().min(0).max(65535).optional(),
      username: z.string().trim().max(200).optional(),
      password: z.string().max(500).optional(),
    })
    .optional(),
  alerts: z
    .object({
      enabled: z.boolean().optional(),
      offlineGraceSeconds: z.number().int().min(0).max(3600).optional(),
      cooldownMinutes: z.number().int().min(0).max(1440).optional(),
      channels: z.array(AlertChannelConfigSchema).max(30).optional(),
    })
    .optional(),
});
export type PartialAppSettings = z.infer<typeof PartialAppSettingsSchema>;

export interface AppSettingsPublic {
  ai: Omit<AiSettings, 'apiKey' | 'embeddingApiKey'> & {
    hasApiKey: boolean;
    apiKeyMasked: string;
    hasEmbeddingApiKey: boolean;
    embeddingApiKeyMasked: string;
  };
  github: Omit<GitHubSettings, 'token'> & { hasToken: boolean; tokenMasked: string };
  v2ex: Omit<V2exSettings, 'pat' | 'cookie'> & {
    hasPat: boolean;
    patMasked: string;
    hasCookie: boolean;
    cookieMasked: string;
  };
  edge: EdgeSettings;
  proxy: Omit<ProxySettings, 'password'> & {
    hasPassword: boolean;
    passwordMasked: string;
    effectiveProxyUrl: string | null;
  };
  alerts: AlertSettingsPublic;
}

export interface SyncRunRecord {
  id: string;
  connector: string;
  mode: 'incremental' | 'full' | 'edge';
  status: 'queued' | 'running' | 'success' | 'error' | 'cancelled';
  itemsFetched: number;
  itemsAdded: number;
  itemsUpdated: number;
  cursor: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export type SyncTriggerDisposition =
  | 'started'
  | 'already_running'
  | 'queued'
  | 'already_queued';

export interface TriggerSyncResponse {
  run: SyncRunRecord;
  disposition: SyncTriggerDisposition;
  message: string;
}

export interface SyncRunItemRecord {
  id: string;
  runId: string;
  memoryId: string | null;
  source: MemorySource;
  platform: string;
  action: string;
  changeType: 'added' | 'updated';
  title: string;
  url: string | null;
  occurredAt: string;
  syncedAt: string;
}

export interface SyncRunDetailResponse {
  run: SyncRunRecord;
  items: SyncRunItemRecord[];
}

export interface SyncRunsListResponse {
  runs: SyncRunRecord[];
  connectors: string[];
}

export interface EnrichmentStatus {
  running: boolean;
  pendingCount: number;
  embeddedCount: number;
  totalCount: number;
  processedInBatch: number;
  lastError: string | null;
}

export interface EdgeNodeInfo {
  nodeId: string;
  name: string;
  capabilities: string[];
  connectedAt: string;
  lastHeartbeat: string;
}

export interface EdgeBatchItem {
  source: MemorySource;
  platform?: string;
  action?: string;
  counterpart?: string | null;
  groupKey?: string | null;
  externalId: string;
  url?: string;
  title: string;
  content?: string;
  myTrace?: string;
  occurredAt: string;
  rawMeta?: Record<string, unknown>;
}

export type EdgeMessage =
  | {
      type: 'hello';
      nodeId: string;
      name: string;
      capabilities: string[];
    }
  | {
      type: 'heartbeat';
      ts: number;
    }
  | {
      type: 'heartbeat_ack';
      ts: number;
    }
  | {
      type: 'sync_command';
      runId: string;
      connector: 'v2ex';
      mode: 'incremental' | 'full';
      cursor: string | null;
      options?: {
        fetchFirstPageReplies?: boolean;
        syncThanks?: boolean;
      };
    }
  | {
      type: 'sync_batch';
      runId: string;
      connector: string;
      items: EdgeBatchItem[];
    }
  | {
      type: 'sync_complete';
      runId: string;
      connector: string;
      cursor: string | null;
      itemsFetched: number;
    }
  | {
      type: 'sync_error';
      runId: string;
      connector: string;
      error: string;
    }
  | {
      type: 'sync_cancel';
      runId: string;
      connector: string;
    }
  | {
      type: 'edge_alert';
      nodeId?: string;
      nodeName?: string;
      eventName: string;
      severity: AlertSeverity;
      source?: string;
      title: string;
      detail: string;
      authValid?: boolean;
      meta?: Record<string, unknown>;
    };

export interface ChatCitation {
  memoryId: string;
  title: string;
  source: MemorySource;
  url?: string | null;
  occurredAt?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  content: string;
  citations: ChatCitation[];
  createdAt: string;
}

export interface HealthStats {
  ok: true;
  version: string;
  totalMemories: number;
  bySource: Record<MemorySource, number>;
  byPlatform?: Record<string, number>;
  pendingEnrichment: number;
  embeddedCount: number;
  connectedEdgeNodes: number;
  openAlertsCount?: number;
}
