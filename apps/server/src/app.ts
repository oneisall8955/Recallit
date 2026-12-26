import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import {
  AlertChannelConfigSchema,
  AlertSeveritySchema,
  AlertStatusSchema,
  CreateNoteSchema,
  IngestBatchSchema,
  MEMORY_SOURCES,
  PartialAppSettingsSchema,
  ProxyModeSchema,
  ProxyProtocolSchema,
  SearchRequestSchema,
  TimelineGranularitySchema,
  UpdateMemorySchema,
  type HealthStats,
  type MemorySource,
  type SyncRunsListResponse,
} from '@recall/shared';
import { AlertService } from './alerts/notifier.js';
import { chatCompletion, createEmbedding } from './ai/client.js';
import { runRecallChat } from './ai/chat.js';
import { MemoryEnricher } from './ai/enricher.js';
import { testGitHubConnection } from './connectors/github.js';
import { testV2exConnection } from './connectors/v2ex.js';
import { RecallRepository } from './db/repository.js';
import { EdgeGateway } from './edge/gateway.js';
import { MetricsRegistry, renderPrometheusMetrics } from './metrics/prometheus.js';
import { createProxiedFetch, testProxyConnectivity } from './net/proxy.js';
import { SyncScheduler } from './scheduler/index.js';
import { hybridSearch } from './search/hybrid.js';
import { SyncCoordinator } from './sync/coordinator.js';

export interface CreateAppOptions {
  webDistDir?: string;
  offlineGraceMs?: number;
}

export interface RecallAppBundle {
  app: Hono;
  repo: RecallRepository;
  enricher: MemoryEnricher;
  edgeGateway: EdgeGateway;
  coordinator: SyncCoordinator;
  scheduler: SyncScheduler;
  alertService: AlertService;
  metrics: MetricsRegistry;
}

const APP_VERSION = '0.1.0';

const ChatRequestSchema = z.object({
  sessionId: z.string().trim().min(1).optional(),
  message: z.string().trim().min(1, '消息不能为空').max(4000),
});

const SyncBodySchema = z
  .object({
    full: z.boolean().optional(),
    preferEdge: z.boolean().optional(),
    queueIfBusy: z.boolean().optional(),
  })
  .optional();

const EnrichBodySchema = z
  .object({
    limit: z.number().int().min(1).max(100).optional(),
  })
  .optional();

const ClearAllMemoriesSchema = z.object({
  confirm: z.literal(true),
  includeChats: z.boolean().optional(),
});

const AlertReportBodySchema = z.object({
  eventName: z.string().trim().min(1).max(120),
  severity: AlertSeveritySchema.default('error'),
  source: z.string().trim().min(1).max(120).optional(),
  nodeId: z.string().trim().max(120).optional(),
  nodeName: z.string().trim().max(200).optional(),
  title: z.string().trim().min(1).max(300),
  detail: z.string().max(20000).default(''),
  authValid: z.boolean().optional(),
  meta: z.record(z.unknown()).optional(),
});

const PatchAlertBodySchema = z.object({
  status: AlertStatusSchema,
});

const PatchEdgeNodeBodySchema = z.object({
  monitorEnabled: z.boolean().optional(),
  name: z.string().trim().min(1).max(200).optional(),
});

const TestAiBodySchema = z
  .object({
    baseUrl: z.string().trim().max(500).optional(),
    apiKey: z.string().trim().max(500).optional(),
    chatModel: z.string().trim().max(200).optional(),
    summaryModel: z.string().trim().max(200).optional(),
    embeddingModel: z.string().trim().max(200).optional(),
    embeddingSameAsChat: z.boolean().optional(),
    embeddingBaseUrl: z.string().trim().max(500).optional(),
    embeddingApiKey: z.string().trim().max(500).optional(),
  })
  .optional();

const TestGitHubBodySchema = z
  .object({
    token: z.string().trim().max(500).optional(),
  })
  .optional();

const TestV2exBodySchema = z
  .object({
    pat: z.string().trim().max(500).optional(),
    cookie: z.string().trim().max(8000).optional(),
    username: z.string().trim().max(100).optional(),
  })
  .optional();

const TestProxyBodySchema = z
  .object({
    mode: ProxyModeSchema.optional(),
    protocol: ProxyProtocolSchema.optional(),
    host: z.string().trim().max(300).optional(),
    port: z.number().int().min(0).max(65535).optional(),
    username: z.string().trim().max(200).optional(),
    password: z.string().max(500).optional(),
    targetUrl: z.string().trim().url().max(1000).optional(),
  })
  .optional();

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function parseCsv(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const values = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return values.length > 0 ? values : undefined;
}

function parseSourcesCsv(raw: string | undefined): MemorySource[] | undefined {
  const values = parseCsv(raw);
  if (!values) return undefined;
  const valid = values.filter((v): v is MemorySource =>
    (MEMORY_SOURCES as readonly string[]).includes(v),
  );
  return valid.length > 0 ? valid : undefined;
}

function parsePositiveInt(raw: string | undefined, fallback: number, max: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(n, max);
}

function pickSecret(override: string | undefined, fallback: string): string {
  if (override !== undefined && override !== '' && !override.includes('••••')) {
    return override;
  }
  return fallback;
}

async function readJsonOrUndefined(req: Request): Promise<unknown> {
  const text = await req.text();
  if (!text.trim()) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function isValidEdgeToken(candidate: string | null | undefined, expected: string): boolean {
  if (!candidate || !expected) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createApp(db: DatabaseSync, options: CreateAppOptions = {}): RecallAppBundle {
  const repo = new RecallRepository(db);
  const cleanedOrphans = repo.cleanupOrphanedSyncRuns();
  if (cleanedOrphans > 0) {
    console.log(`[Recall] Cleaned up ${cleanedOrphans} orphaned sync run(s) on startup.`);
  }
  const metrics = new MetricsRegistry();
  const alertService = new AlertService(repo, { metrics });
  const enricher = new MemoryEnricher(repo, alertService);

  const triggerEnrich = () => {
    const s = repo.getSettings();
    if (s.ai.enabled && s.ai.apiKey) {
      void enricher.runBatch(20);
    }
  };

  const edgeGateway = new EdgeGateway(repo, triggerEnrich, {
    alertService,
    offlineGraceMs: options.offlineGraceMs,
  });
  const coordinator = new SyncCoordinator(repo, {
    edgeGateway,
    alertService,
    onNewItems: triggerEnrich,
  });
  const scheduler = new SyncScheduler(repo, enricher, edgeGateway, coordinator);

  const app = new Hono();

  app.use('*', async (c, next) => {
    await next();
    if (c.req.path !== '/metrics' && c.req.path.startsWith('/api/')) {
      metrics.recordHttpRequest(c.req.method, c.req.path, c.res.status);
    }
  });

  app.use('/api/*', cors());

  app.onError((err, c) => {
    console.error('[Server] Unhandled error:', err);
    return c.json({ error: err.message || '服务器内部错误' }, 500);
  });

  // Prometheus Metrics
  app.get('/metrics', (c) => {
    const body = renderPrometheusMetrics(repo, edgeGateway, coordinator, metrics, APP_VERSION);
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  });

  // Health & Stats
  app.get('/api/health', (c) => {
    const stats = repo.getStats();
    const payload: HealthStats = {
      ok: true,
      version: APP_VERSION,
      totalMemories: stats.totalMemories,
      bySource: stats.bySource,
      byPlatform: stats.byPlatform,
      pendingEnrichment: stats.pendingEnrichment,
      embeddedCount: stats.embeddedCount,
      connectedEdgeNodes: edgeGateway.getConnectedNodes().length,
      openAlertsCount: repo.getOpenAlertsCount(),
    };
    return c.json(payload);
  });

  // Timeline
  app.get('/api/timeline', (c) => {
    const rawGranularity = c.req.query('granularity');
    const parsedGranularity = TimelineGranularitySchema.safeParse(rawGranularity || 'day');
    if (!parsedGranularity.success) {
      return c.json({ error: '无效的 granularity 参数，支持 day / month / year' }, 400);
    }

    const from = c.req.query('from') || undefined;
    const to = c.req.query('to') || undefined;
    const platforms = parseCsv(c.req.query('platforms'));
    const actions = parseCsv(c.req.query('actions'));
    const sources = parseSourcesCsv(c.req.query('sources'));
    const limit = parsePositiveInt(c.req.query('limit'), 50, 500) || 50;
    const offset = parsePositiveInt(c.req.query('offset'), 0, 1_000_000);

    const response = repo.queryTimeline({
      from,
      to,
      granularity: parsedGranularity.data,
      platforms,
      actions,
      sources,
      limit,
      offset,
    });
    return c.json(response);
  });

  // Memories CRUD
  app.get('/api/memories', (c) => {
    const items = repo.listMemories({
      sources: parseSourcesCsv(c.req.query('sources')),
      platforms: parseCsv(c.req.query('platforms')),
      actions: parseCsv(c.req.query('actions')),
      fromDate: c.req.query('from') || c.req.query('fromDate') || undefined,
      toDate: c.req.query('to') || c.req.query('toDate') || undefined,
      limit: parsePositiveInt(c.req.query('limit'), 50, 200) || 50,
      offset: parsePositiveInt(c.req.query('offset'), 0, 1_000_000),
    });
    return c.json({ items });
  });

  app.get('/api/memories/:id', (c) => {
    const item = repo.getMemoryById(c.req.param('id'));
    if (!item) return c.json({ error: '记忆条目不存在' }, 404);
    return c.json({ item });
  });

  app.post('/api/memories/clear-all', async (c) => {
    const body = await readJsonOrUndefined(c.req.raw);
    const parsed = ClearAllMemoriesSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: '请确认清空操作（需要传入 { confirm: true }）' }, 400);
    }
    coordinator.stopAll();
    const counts = repo.clearAllMemories({ includeChats: parsed.data.includeChats });
    return c.json({ ok: true, ...counts });
  });

  app.post('/api/memories/note', async (c) => {
    const body = await readJsonOrUndefined(c.req.raw);
    const parsed = CreateNoteSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '请求参数无效' }, 400);
    }
    const item = repo.createNote(parsed.data);
    triggerEnrich();
    return c.json({ item }, 201);
  });

  app.patch('/api/memories/:id', async (c) => {
    const body = await readJsonOrUndefined(c.req.raw);
    const parsed = UpdateMemorySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '请求参数无效' }, 400);
    }
    const item = repo.updateMemory(c.req.param('id'), parsed.data);
    if (!item) return c.json({ error: '记忆条目不存在' }, 404);
    return c.json({ item });
  });

  app.delete('/api/memories/:id', (c) => {
    const deleted = repo.deleteMemory(c.req.param('id'));
    if (!deleted) return c.json({ error: '记忆条目不存在' }, 404);
    return c.json({ ok: true });
  });

  // Open Activity/Event Ingestion API (agent_chat, wechat, custom collectors)
  app.post('/api/ingest/events', async (c) => {
    const body = await readJsonOrUndefined(c.req.raw);
    const parsed = IngestBatchSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message || '事件数据格式无效', issues: parsed.error.issues },
        400,
      );
    }

    const result = repo.ingestEvents(parsed.data.events);
    if (result.inserted > 0) {
      triggerEnrich();
    }
    return c.json(result);
  });

  // Hybrid Search
  app.post('/api/search', async (c) => {
    const body = await readJsonOrUndefined(c.req.raw);
    const parsed = SearchRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '搜索参数无效' }, 400);
    }
    const result = await hybridSearch(repo, parsed.data);
    return c.json(result);
  });

  // AI Recall Chat
  app.get('/api/chat/sessions', (c) => {
    return c.json({ sessions: repo.listChatSessions(100) });
  });

  app.get('/api/chat/sessions/:id', (c) => {
    const id = c.req.param('id');
    const session = repo.listChatSessions(200).find((s) => s.id === id);
    if (!session) return c.json({ error: '会话不存在' }, 404);
    const messages = repo.listChatMessages(id);
    return c.json({ session, messages });
  });

  app.delete('/api/chat/sessions/:id', (c) => {
    const deleted = repo.deleteChatSession(c.req.param('id'));
    if (!deleted) return c.json({ error: '会话不存在' }, 404);
    return c.json({ ok: true });
  });

  app.post('/api/chat', async (c) => {
    const body = await readJsonOrUndefined(c.req.raw);
    const parsed = ChatRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '消息内容无效' }, 400);
    }

    const encoder = new TextEncoder();
    const signal = c.req.raw.signal;

    const stream = new ReadableStream({
      async start(controller) {
        const emit = (event: unknown) => {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          } catch {
            // Client disconnected
          }
        };

        try {
          await runRecallChat(repo, {
            sessionId: parsed.data.sessionId,
            userMessage: parsed.data.message,
            signal,
            emit,
          });
        } catch (err) {
          emit({
            type: 'error',
            message: err instanceof Error ? err.message : String(err),
          });
        } finally {
          try {
            controller.close();
          } catch {
            // Already closed
          }
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  });

  // Settings
  app.get('/api/settings', (c) => {
    return c.json(repo.getPublicSettings());
  });

  app.put('/api/settings', async (c) => {
    const body = await readJsonOrUndefined(c.req.raw);
    const parsed = PartialAppSettingsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '配置参数无效' }, 400);
    }
    repo.saveSettings(parsed.data);
    scheduler.reload();
    return c.json(repo.getPublicSettings());
  });

  app.post('/api/settings/test-ai', async (c) => {
    const body = await readJsonOrUndefined(c.req.raw);
    const parsed = TestAiBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: '参数格式错误' }, 400);
    }

    const saved = repo.getSettings().ai;
    const overrides = parsed.data ?? {};
    const effective = {
      baseUrl: overrides.baseUrl || saved.baseUrl,
      apiKey: pickSecret(overrides.apiKey, saved.apiKey),
      chatModel: overrides.chatModel || saved.chatModel,
      summaryModel: overrides.summaryModel || saved.summaryModel,
      embeddingModel:
        overrides.embeddingModel !== undefined ? overrides.embeddingModel : saved.embeddingModel,
      embeddingSameAsChat:
        overrides.embeddingSameAsChat !== undefined
          ? overrides.embeddingSameAsChat
          : saved.embeddingSameAsChat !== false,
      embeddingBaseUrl:
        overrides.embeddingBaseUrl !== undefined
          ? overrides.embeddingBaseUrl
          : saved.embeddingBaseUrl,
      embeddingApiKey: pickSecret(overrides.embeddingApiKey, saved.embeddingApiKey),
      enabled: true,
    };

    const proxiedFetch = createProxiedFetch(() => repo.getSettings().proxy);
    let chatOk: boolean | undefined;
    let chatReply: string | undefined;
    let chatError: string | undefined;
    let embeddingOk: boolean | undefined;
    let embeddingDims: number | undefined;
    let embeddingError: string | undefined;

    if (effective.apiKey || !effective.embeddingModel.trim()) {
      try {
        const reply = await chatCompletion(
          effective,
          [{ role: 'user', content: '请只回复 OK' }],
          { model: effective.chatModel, maxTokens: 16, temperature: 0, fetchImpl: proxiedFetch },
        );
        chatOk = true;
        chatReply = reply.trim();
      } catch (err) {
        chatOk = false;
        chatError = err instanceof Error ? err.message : String(err);
      }
    }

    if (effective.embeddingModel.trim()) {
      try {
        const vec = await createEmbedding(
          effective,
          'Recall embedding connectivity check',
          proxiedFetch,
        );
        embeddingOk = true;
        embeddingDims = vec.length;
      } catch (err) {
        embeddingOk = false;
        embeddingError = err instanceof Error ? err.message : String(err);
      }
    }

    const errors: string[] = [];
    if (chatError) errors.push(`Chat: ${chatError}`);
    if (embeddingError) errors.push(`Embedding: ${embeddingError}`);
    const ranAny = chatOk !== undefined || embeddingOk !== undefined;
    const ok = ranAny && chatOk !== false && embeddingOk !== false;

    return c.json({
      ok,
      ...(chatOk !== undefined ? { chatOk } : {}),
      ...(chatReply !== undefined ? { chatReply } : {}),
      ...(chatError !== undefined ? { chatError } : {}),
      ...(embeddingOk !== undefined ? { embeddingOk } : {}),
      ...(embeddingDims !== undefined ? { embeddingDims } : {}),
      ...(embeddingError !== undefined ? { embeddingError } : {}),
      ...(errors.length > 0 ? { error: errors.join('；') } : {}),
    });
  });

  app.post('/api/settings/test-github', async (c) => {
    const body = await readJsonOrUndefined(c.req.raw);
    const parsed = TestGitHubBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: '参数格式错误' }, 400);
    }

    const saved = repo.getSettings().github;
    const token = pickSecret(parsed.data?.token, saved.token);

    try {
      const proxiedFetch = createProxiedFetch(() => repo.getSettings().proxy);
      const info = await testGitHubConnection(token, proxiedFetch);
      return c.json({
        ok: true,
        login: info.login,
        name: info.name ?? undefined,
      });
    } catch (err) {
      return c.json({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/settings/test-v2ex', async (c) => {
    const body = await readJsonOrUndefined(c.req.raw);
    const parsed = TestV2exBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, viaPat: false, viaCookie: false, error: '参数格式错误' }, 400);
    }

    const saved = repo.getSettings().v2ex;
    const overrides = parsed.data ?? {};
    const proxiedFetch = createProxiedFetch(() => repo.getSettings().proxy);
    const result = await testV2exConnection(
      {
        pat: pickSecret(overrides.pat, saved.pat),
        cookie: pickSecret(overrides.cookie, saved.cookie),
        username: overrides.username !== undefined ? overrides.username : saved.username,
      },
      proxiedFetch,
    );
    return c.json(result);
  });

  app.post('/api/settings/test-proxy', async (c) => {
    const body = await readJsonOrUndefined(c.req.raw);
    const parsed = TestProxyBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          effectiveProxy: null,
          latencyMs: 0,
          error: parsed.error.issues[0]?.message || '代理参数格式错误',
        },
        400,
      );
    }

    const saved = repo.getSettings().proxy;
    const overrides = parsed.data ?? {};
    const effective = {
      mode: overrides.mode ?? saved.mode,
      protocol: overrides.protocol ?? saved.protocol,
      host: overrides.host !== undefined ? overrides.host : saved.host,
      port: overrides.port !== undefined ? overrides.port : saved.port,
      username: overrides.username !== undefined ? overrides.username : saved.username,
      password: pickSecret(overrides.password, saved.password),
    };
    const result = await testProxyConnectivity(effective, overrides.targetUrl);
    return c.json(result);
  });

  // Sync & Enrichment
  app.get('/api/sync/status', (c) => {
    return c.json({
      runs: repo.listSyncRuns(undefined, 30),
      enrichment: enricher.getStatus(),
      edgeNodes: edgeGateway.getConnectedNodes(),
    });
  });

  app.get('/api/sync/runs', (c) => {
    const connector = c.req.query('connector') || undefined;
    const limit = parsePositiveInt(c.req.query('limit'), 50, 200) || 50;
    const offset = parsePositiveInt(c.req.query('offset'), 0, 1_000_000);
    const payload: SyncRunsListResponse = {
      runs: repo.listSyncRuns(connector, limit, offset),
      connectors: repo.listSyncConnectors(),
    };
    return c.json(payload);
  });

  app.get('/api/sync/runs/:id', (c) => {
    const detail = repo.getSyncRunDetail(c.req.param('id'));
    if (!detail) return c.json({ error: '同步记录不存在' }, 404);
    return c.json(detail);
  });

  app.post('/api/sync/runs/:id/stop', (c) => {
    const run = coordinator.stopRun(c.req.param('id'));
    if (!run) return c.json({ error: '同步记录不存在' }, 404);
    return c.json({ ok: true, run });
  });

  app.post('/api/sync/:connector/stop', (c) => {
    const connector = c.req.param('connector');
    if (connector !== 'github' && connector !== 'github_star' && connector !== 'v2ex') {
      return c.json({ error: `不支持的连接器: ${connector}` }, 400);
    }
    const runs = coordinator.stopConnector(connector);
    return c.json({ ok: true, runs });
  });

  app.post('/api/sync/:connector', async (c) => {
    const connector = c.req.param('connector');
    if (connector !== 'github' && connector !== 'v2ex') {
      return c.json({ error: `不支持的连接器: ${connector}` }, 400);
    }

    const body = await readJsonOrUndefined(c.req.raw);
    const parsed = SyncBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: '同步参数无效' }, 400);
    }

    try {
      const result = coordinator.trigger(connector, {
        full: Boolean(parsed.data?.full),
        preferEdge: Boolean(parsed.data?.preferEdge),
        queueIfBusy: Boolean(parsed.data?.queueIfBusy),
      });
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post('/api/enrich/run', async (c) => {
    const body = await readJsonOrUndefined(c.req.raw);
    const parsed = EnrichBodySchema.safeParse(body);
    const limit = parsed.success ? (parsed.data?.limit ?? 20) : 20;
    const status = await enricher.runBatch(limit);
    return c.json({ status });
  });

  // Event Alerts & Known Edge Nodes
  app.get('/api/alerts', (c) => {
    const rawStatus = c.req.query('status');
    const rawSeverity = c.req.query('severity');
    const status = rawStatus === 'open' || rawStatus === 'resolved' ? rawStatus : undefined;
    const severity =
      rawSeverity === 'error' || rawSeverity === 'warning' || rawSeverity === 'info'
        ? rawSeverity
        : undefined;
    const eventName = c.req.query('eventName') || undefined;
    const limit = parsePositiveInt(c.req.query('limit'), 100, 500) || 100;
    const offset = parsePositiveInt(c.req.query('offset'), 0, 1_000_000);

    return c.json({
      alerts: repo.listAlerts({ status, severity, eventName, limit, offset }),
      openCount: repo.getOpenAlertsCount(),
      knownNodes: repo.listKnownEdgeNodes(),
    });
  });

  app.post('/api/alerts/report', async (c) => {
    const authHeader = c.req.header('authorization') || c.req.header('Authorization');
    if (authHeader) {
      const provided = authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : authHeader.trim();
      const expected = repo.getSettings().edge.authToken;
      if (!isValidEdgeToken(provided, expected)) {
        return c.json({ error: 'Invalid edge auth token' }, 401);
      }
    }

    const body = await readJsonOrUndefined(c.req.raw);
    const parsed = AlertReportBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '告警上报参数无效' }, 400);
    }

    const d = parsed.data;
    const nodeId = d.nodeId || undefined;
    const nodeName =
      d.nodeName || (nodeId ? repo.getKnownEdgeNode(nodeId)?.name : undefined) || nodeId;

    if (typeof d.authValid === 'boolean' && nodeId) {
      repo.updateEdgeNodeAuth(nodeId, d.authValid ? 'valid' : 'invalid', d.authValid ? null : d.detail);
      if (d.authValid) {
        repo.resolveAlertsByDedupeKey(`edge_auth_expired:${nodeId}`);
        repo.resolveAlertsByDedupeKey(`edge_cloudflare_blocked:${nodeId}`);
      }
    }

    if (d.severity === 'info') {
      return c.json({ ok: true, skipped: true });
    }

    const dedupeKey = nodeId ? `${d.eventName}:${nodeId}` : d.eventName;
    const result = await alertService.emitAlert({
      dedupeKey,
      eventName: d.eventName,
      severity: d.severity,
      source: d.source || 'external',
      nodeId: nodeId ?? null,
      nodeName: nodeName ?? null,
      title: d.title,
      detail: d.detail,
      meta: d.meta,
    });
    return c.json({ ok: true, ...result });
  });

  app.post('/api/alerts/resolve-all', (c) => {
    const resolved = repo.resolveAllAlerts();
    return c.json({ ok: true, resolved, resolvedCount: resolved });
  });

  app.delete('/api/alerts/resolved', (c) => {
    const deleted = repo.deleteResolvedAlerts();
    return c.json({ ok: true, deleted, deletedCount: deleted });
  });

  app.post('/api/alerts/channels/test', async (c) => {
    const rawBody = await readJsonOrUndefined(c.req.raw);
    const body =
      rawBody && typeof rawBody === 'object' && 'channel' in (rawBody as Record<string, unknown>)
        ? (rawBody as Record<string, unknown>).channel
        : rawBody;
    const parsed = AlertChannelConfigSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          latencyMs: 0,
          error: parsed.error.issues[0]?.message || '通道配置无效',
        },
        400,
      );
    }

    const incoming = parsed.data;
    const saved = repo.getSettings().alerts.channels.find((ch) => ch.id === incoming.id);
    const effective = {
      ...incoming,
      token: pickSecret(incoming.token, saved?.token ?? ''),
      signSecret: pickSecret(incoming.signSecret, saved?.signSecret ?? ''),
    };
    const result = await alertService.testChannel(effective);
    return c.json({
      ok: result.ok,
      status: result.receipt.status,
      latencyMs: result.receipt.latencyMs,
      responsePreview: result.responsePreview,
      ...(result.receipt.error ? { error: result.receipt.error } : {}),
      receipt: result.receipt,
    });
  });

  app.patch('/api/alerts/:id', async (c) => {
    const body = await readJsonOrUndefined(c.req.raw);
    const parsed = PatchAlertBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: '无效的状态参数' }, 400);
    }
    const alert = repo.resolveAlert(c.req.param('id'), parsed.data.status);
    if (!alert) return c.json({ error: '告警记录不存在' }, 404);
    return c.json({ ok: true, alert });
  });

  app.post('/api/alerts/:id/notify', async (c) => {
    const alert = await alertService.notifyExistingAlert(c.req.param('id'));
    if (!alert) return c.json({ error: '告警记录不存在' }, 404);
    return c.json({ ok: true, alert, deliveries: alert.deliveries });
  });

  app.delete('/api/alerts/:id', (c) => {
    const deleted = repo.deleteAlert(c.req.param('id'));
    if (!deleted) return c.json({ error: '告警记录不存在' }, 404);
    return c.json({ ok: true });
  });

  app.patch('/api/edge/nodes/:nodeId', async (c) => {
    const body = await readJsonOrUndefined(c.req.raw);
    const parsed = PatchEdgeNodeBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: '参数无效' }, 400);
    }
    const nodeId = c.req.param('nodeId');
    let node = repo.getKnownEdgeNode(nodeId);
    if (!node) return c.json({ error: '节点不存在' }, 404);
    if (parsed.data.monitorEnabled !== undefined) {
      node = repo.setEdgeNodeMonitor(nodeId, parsed.data.monitorEnabled) ?? node;
    }
    if (parsed.data.name !== undefined) {
      node = repo.updateEdgeNodeName(nodeId, parsed.data.name) ?? node;
    }
    return c.json({ ok: true, node });
  });

  app.delete('/api/edge/nodes/:nodeId', (c) => {
    const deleted = repo.deleteKnownEdgeNode(c.req.param('nodeId'));
    if (!deleted) return c.json({ error: '节点不存在' }, 404);
    return c.json({ ok: true });
  });

  // Static web assets & SPA fallback
  if (options.webDistDir) {
    const rootDir = path.resolve(options.webDistDir);
    const indexHtmlPath = path.join(rootDir, 'index.html');

    app.get('*', async (c, next) => {
      const reqPath = c.req.path;
      if (
        reqPath === '/api' ||
        reqPath.startsWith('/api/') ||
        reqPath === '/ws' ||
        reqPath.startsWith('/ws/') ||
        reqPath === '/metrics'
      ) {
        return next();
      }

      let decoded = '';
      try {
        decoded = decodeURIComponent(reqPath).replace(/^\/+/, '');
      } catch {
        return c.text('Bad Request', 400);
      }

      const candidate = path.resolve(rootDir, decoded || 'index.html');
      const isInsideRoot =
        candidate === rootDir || candidate.startsWith(rootDir + path.sep);

      if (isInsideRoot && decoded && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const ext = path.extname(candidate).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        const data = fs.readFileSync(candidate);
        const cacheControl = reqPath.startsWith('/assets/')
          ? 'public, max-age=31536000, immutable'
          : 'no-cache';
        return new Response(data, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Cache-Control': cacheControl,
          },
        });
      }

      if (fs.existsSync(indexHtmlPath)) {
        const html = fs.readFileSync(indexHtmlPath);
        return new Response(html, {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-cache',
          },
        });
      }

      const devHintHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Recall · 留痕 — 后端服务运行中</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #fafaf9; color: #1c1917; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; }
    .card { max-width: 520px; background: #fff; border: 1px solid #e7e5e4; border-radius: 16px; padding: 28px 32px; box-shadow: 0 4px 20px rgba(0,0,0,0.04); }
    h1 { margin: 0 0 12px; font-size: 20px; }
    p { margin: 8px 0; font-size: 14px; line-height: 1.6; color: #57534e; }
    code { background: #f5f5f4; padding: 2px 6px; border-radius: 6px; font-size: 13px; color: #1c1917; }
    a { color: #b45309; text-decoration: none; font-weight: 500; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Recall · 留痕后端已启动</h1>
    <p>未找到已构建的前端静态文件（<code>${indexHtmlPath.replace(/</g, '&lt;')}</code>）。</p>
    <p>开发模式请访问：<a href="http://127.0.0.1:5173">http://127.0.0.1:5173</a></p>
    <p>或运行 <code>pnpm build</code> 后刷新本页面即可使用单端口一体模式。</p>
  </div>
</body>
</html>`;
      return new Response(devHintHtml, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        },
      });
    });
  }

  return { app, repo, enricher, edgeGateway, coordinator, scheduler, alertService, metrics };
}
