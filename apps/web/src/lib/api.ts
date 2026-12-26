import type {
  AlertChannelConfig,
  AlertDeliveryReceipt,
  AlertEventRecord,
  AlertSeverity,
  AlertStatus,
  AppSettingsPublic,
  ChatCitation,
  ChatMessage,
  ChatSession,
  CreateNoteInput,
  EdgeNodeInfo,
  EnrichmentStatus,
  HealthStats,
  KnownEdgeNodeRecord,
  MemoryRecord,
  PartialAppSettings,
  ProxySettings,
  SearchRequest,
  SearchResponse,
  SyncRunDetailResponse,
  SyncRunRecord,
  SyncRunsListResponse,
  TimelineGranularity,
  TimelineResponse,
  TriggerSyncResponse,
  UpdateMemoryInput,
} from '@recall/shared';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });

  if (!res.ok) {
    let message = `请求失败 (${res.status})`;
    try {
      const data = await res.json();
      if (data?.error) message = String(data.error);
      else if (data?.message) message = String(data.message);
    } catch {
      const text = await res.text().catch(() => '');
      if (text) message = text.slice(0, 200);
    }
    throw new ApiError(message, res.status);
  }

  return res.json() as Promise<T>;
}

export interface TimelineQueryParams {
  from?: string;
  to?: string;
  granularity?: TimelineGranularity;
  platforms?: string[];
  actions?: string[];
  sources?: string[];
  limit?: number;
  offset?: number;
}

export interface SyncStatusResponse {
  runs: SyncRunRecord[];
  enrichment: EnrichmentStatus;
  edgeNodes: EdgeNodeInfo[];
}

export interface AiTestResponse {
  ok: boolean;
  chatOk?: boolean;
  chatReply?: string;
  chatError?: string;
  embeddingOk?: boolean;
  embeddingDims?: number;
  embeddingError?: string;
  error?: string;
}

export interface GitHubTestResponse {
  ok: boolean;
  login?: string;
  name?: string;
  error?: string;
}

export interface V2exTestResponse {
  ok: boolean;
  username?: string;
  viaPat: boolean;
  viaCookie: boolean;
  error?: string;
}

export interface ProxyTestResponse {
  ok: boolean;
  effectiveProxy: string | null;
  status?: number;
  latencyMs: number;
  error?: string;
}

export type ChatStreamEvent =
  | { type: 'session'; sessionId?: string; title?: string; session?: ChatSession }
  | { type: 'status'; message: string }
  | { type: 'delta'; text: string }
  | { type: 'citations'; citations: ChatCitation[] }
  | { type: 'done'; messageId?: string }
  | { type: 'error'; message: string };

export interface AlertsListResponse {
  alerts: AlertEventRecord[];
  openCount: number;
  knownNodes: KnownEdgeNodeRecord[];
}

export interface AlertChannelTestResponse {
  ok: boolean;
  status?: number;
  latencyMs: number;
  responsePreview?: string;
  error?: string;
}

export const api = {
  health: () => requestJson<HealthStats>('/api/health'),

  timeline: (params: TimelineQueryParams) => {
    const qs = new URLSearchParams();
    if (params.from) qs.set('from', params.from);
    if (params.to) qs.set('to', params.to);
    if (params.granularity) qs.set('granularity', params.granularity);
    if (params.platforms?.length) qs.set('platforms', params.platforms.join(','));
    if (params.actions?.length) qs.set('actions', params.actions.join(','));
    if (params.sources?.length) qs.set('sources', params.sources.join(','));
    if (params.limit != null) qs.set('limit', String(params.limit));
    if (params.offset != null) qs.set('offset', String(params.offset));
    const queryStr = qs.toString();
    return requestJson<TimelineResponse>(`/api/timeline${queryStr ? `?${queryStr}` : ''}`);
  },

  listMemories: (params?: {
    sources?: string[];
    platforms?: string[];
    actions?: string[];
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.sources?.length) qs.set('sources', params.sources.join(','));
    if (params?.platforms?.length) qs.set('platforms', params.platforms.join(','));
    if (params?.actions?.length) qs.set('actions', params.actions.join(','));
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.limit != null) qs.set('limit', String(params.limit));
    if (params?.offset != null) qs.set('offset', String(params.offset));
    const q = qs.toString();
    return requestJson<{ items: MemoryRecord[] }>(`/api/memories${q ? `?${q}` : ''}`);
  },

  getMemory: (id: string) =>
    requestJson<{ item: MemoryRecord }>(`/api/memories/${encodeURIComponent(id)}`),

  createNote: (input: CreateNoteInput) =>
    requestJson<{ item: MemoryRecord }>('/api/memories/note', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateMemory: (id: string, input: UpdateMemoryInput) =>
    requestJson<{ item: MemoryRecord }>(`/api/memories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  deleteMemory: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/memories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  clearAllMemories: (includeChats = true) =>
    requestJson<{
      ok: boolean;
      deletedMemories: number;
      deletedSyncRuns: number;
      deletedChats: number;
    }>('/api/memories/clear-all', {
      method: 'POST',
      body: JSON.stringify({ confirm: true, includeChats }),
    }),

  search: (input: SearchRequest) =>
    requestJson<SearchResponse>('/api/search', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  listChatSessions: () => requestJson<{ sessions: ChatSession[] }>('/api/chat/sessions'),

  getChatSession: (id: string) =>
    requestJson<{ session: ChatSession; messages: ChatMessage[] }>(
      `/api/chat/sessions/${encodeURIComponent(id)}`
    ),

  deleteChatSession: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/chat/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  streamChat: async (
    payload: { sessionId?: string; message: string },
    onEvent: (event: ChatStreamEvent) => void,
    signal?: AbortSignal
  ) => {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!res.ok) {
      let msg = `对话请求失败 (${res.status})`;
      try {
        const data = await res.json();
        if (data?.error) msg = String(data.error);
      } catch {
        // ignore
      }
      throw new ApiError(msg, res.status);
    }

    if (!res.body) {
      throw new ApiError('服务端未返回流式响应', 500);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const chunks = buffer.split(/\r?\n\r?\n/);
      buffer = chunks.pop() ?? '';

      for (const chunk of chunks) {
        const lines = chunk.split(/\r?\n/);
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const raw = line.slice(5).trim();
          if (!raw || raw === '[DONE]') continue;
          let parsed: ChatStreamEvent;
          try {
            parsed = JSON.parse(raw) as ChatStreamEvent;
          } catch {
            // ignore malformed JSON chunk only
            continue;
          }
          onEvent(parsed);
        }
      }
    }
  },

  getSettings: () => requestJson<AppSettingsPublic>('/api/settings'),

  saveSettings: (patch: PartialAppSettings) =>
    requestJson<AppSettingsPublic>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  testAi: (override?: PartialAppSettings['ai']) =>
    requestJson<AiTestResponse>('/api/settings/test-ai', {
      method: 'POST',
      body: JSON.stringify(override ?? {}),
    }),

  testGitHub: (override?: PartialAppSettings['github']) =>
    requestJson<GitHubTestResponse>('/api/settings/test-github', {
      method: 'POST',
      body: JSON.stringify(override ?? {}),
    }),

  testV2ex: (override?: PartialAppSettings['v2ex']) =>
    requestJson<V2exTestResponse>('/api/settings/test-v2ex', {
      method: 'POST',
      body: JSON.stringify(override ?? {}),
    }),

  testProxy: (payload: Partial<ProxySettings> & { targetUrl?: string }) =>
    requestJson<ProxyTestResponse>('/api/settings/test-proxy', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  syncStatus: () => requestJson<SyncStatusResponse>('/api/sync/status'),

  getSyncRuns: (params?: { connector?: string; limit?: number; offset?: number }) => {
    const qs = new URLSearchParams();
    if (params?.connector) qs.set('connector', params.connector);
    if (params?.limit != null) qs.set('limit', String(params.limit));
    if (params?.offset != null) qs.set('offset', String(params.offset));
    const q = qs.toString();
    return requestJson<SyncRunsListResponse>(`/api/sync/runs${q ? `?${q}` : ''}`);
  },

  getSyncRunDetail: (runId: string) =>
    requestJson<SyncRunDetailResponse>(`/api/sync/runs/${encodeURIComponent(runId)}`),

  triggerSync: (
    connector: 'github' | 'v2ex',
    options?: { full?: boolean; preferEdge?: boolean; queueIfBusy?: boolean }
  ) =>
    requestJson<TriggerSyncResponse>(`/api/sync/${connector}`, {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    }),

  stopSyncRun: (runId: string) =>
    requestJson<{ ok: boolean; run: SyncRunRecord }>(
      `/api/sync/runs/${encodeURIComponent(runId)}/stop`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    ),

  stopConnectorSync: (connector: 'github' | 'v2ex') =>
    requestJson<{ ok: boolean; runs: SyncRunRecord[] }>(`/api/sync/${connector}/stop`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  runEnrich: () =>
    requestJson<{ status: EnrichmentStatus }>('/api/enrich/run', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getAlerts: (params?: { status?: AlertStatus; severity?: AlertSeverity; eventName?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.severity) qs.set('severity', params.severity);
    if (params?.eventName) qs.set('eventName', params.eventName);
    if (params?.limit != null) qs.set('limit', String(params.limit));
    const q = qs.toString();
    return requestJson<AlertsListResponse>(`/api/alerts${q ? `?${q}` : ''}`);
  },

  reportAlert: (payload: {
    nodeId?: string;
    nodeName?: string;
    eventName: string;
    severity: AlertSeverity;
    source?: string;
    title: string;
    detail: string;
    authValid?: boolean;
    meta?: Record<string, unknown>;
  }) =>
    requestJson<{ ok: boolean; alert?: AlertEventRecord }>('/api/alerts/report', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  resolveAlert: (id: string, status: AlertStatus) =>
    requestJson<{ ok: boolean; alert: AlertEventRecord }>(
      `/api/alerts/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }
    ),

  resolveAllAlerts: () =>
    requestJson<{ ok: boolean; resolvedCount: number }>('/api/alerts/resolve-all', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  deleteAlert: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/alerts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  deleteResolvedAlerts: () =>
    requestJson<{ ok: boolean; deletedCount: number }>('/api/alerts/resolved', {
      method: 'DELETE',
    }),

  renotifyAlert: (id: string) =>
    requestJson<{ ok: boolean; deliveries: AlertDeliveryReceipt[] }>(
      `/api/alerts/${encodeURIComponent(id)}/notify`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    ),

  testAlertChannel: (channel: AlertChannelConfig) =>
    requestJson<AlertChannelTestResponse>('/api/alerts/channels/test', {
      method: 'POST',
      body: JSON.stringify({ channel }),
    }),

  updateEdgeNode: (nodeId: string, patch: { monitorEnabled?: boolean; name?: string }) =>
    requestJson<{ ok: boolean; node: KnownEdgeNodeRecord }>(
      `/api/edge/nodes/${encodeURIComponent(nodeId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  deleteEdgeNode: (nodeId: string) =>
    requestJson<{ ok: boolean }>(`/api/edge/nodes/${encodeURIComponent(nodeId)}`, {
      method: 'DELETE',
    }),
};
