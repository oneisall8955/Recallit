import crypto from 'node:crypto';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { WSContext } from 'hono/ws';
import type { AlertChannelConfig, AlertEventRecord } from '@recall/shared';
import {
  AlertService,
  renderJsonTemplate,
  renderUrlTemplate,
  sendAlertToChannel,
  type AlertTemplateContext,
} from '../src/alerts/notifier.js';
import { createApp } from '../src/app.js';
import { syncGitHubStars } from '../src/connectors/github.js';
import { runMigrations } from '../src/db/index.js';
import { RecallRepository } from '../src/db/repository.js';
import { EdgeGateway } from '../src/edge/gateway.js';
import { MetricsRegistry, renderPrometheusMetrics } from '../src/metrics/prometheus.js';
import { SyncCoordinator } from '../src/sync/coordinator.js';

function createTestDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  runMigrations(db);
  return { db, repo: new RecallRepository(db) };
}

function listenOnEphemeral(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') resolve(addr.port);
      else reject(new Error('No ephemeral port'));
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  if ('closeAllConnections' in server && typeof server.closeAllConnections === 'function') {
    server.closeAllConnections();
  }
  return new Promise((resolve) => server.close(() => resolve()));
}

describe('Alerts, external notifiers, edge offline monitoring & Prometheus /metrics', () => {
  it('renderJsonTemplate escapes quotes/newlines safely and renderUrlTemplate encodes query values', () => {
    const ctx: AlertTemplateContext = {
      alertId: 'alert-1',
      title: 'Edge "WIN-PC" 掉线',
      eventName: 'edge_node_offline',
      detail: '第一行错误\n第二行 "quoted" \\ slash',
      severity: 'error',
      source: 'edge_gateway',
      nodeId: 'win-1',
      nodeName: '办公电脑',
      timestamp: '2026-12-26T09:50:00.000Z',
      localTime: '2026-12-26 17:50:00',
    };

    const jsonRendered = renderJsonTemplate(
      '{"title":"${title}","event":"${eventName}","detail":"${detail}"}',
      ctx,
    );
    const parsed = JSON.parse(jsonRendered) as { title: string; event: string; detail: string };
    expect(parsed.title).toBe('Edge "WIN-PC" 掉线');
    expect(parsed.event).toBe('edge_node_offline');
    expect(parsed.detail).toBe('第一行错误\n第二行 "quoted" \\ slash');

    const urlRendered = renderUrlTemplate(
      'https://notify.test/send?title=${title}&detail=${detail}',
      ctx,
    );
    expect(urlRendered).toContain(encodeURIComponent(ctx.title));
    expect(urlRendered).toContain(encodeURIComponent(ctx.detail));
  });

  it('delivers Gotify, Feishu (HMAC sign), DingTalk (timestamp+sign), Custom GET & Custom POST JSON to local HTTP receiver', async () => {
    interface CapturedReq {
      method: string;
      url: string;
      headers: http.IncomingHttpHeaders;
      body: string;
    }
    const received: CapturedReq[] = [];

    const receiver = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        received.push({
          method: req.method || 'GET',
          url: req.url || '/',
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
        res.end(JSON.stringify({ ok: true, id: 1 }));
      });
    });

    const port = await listenOnEphemeral(receiver);
    const base = `http://127.0.0.1:${port}`;

    const sampleAlert: AlertEventRecord = {
      id: 'al-test-1',
      dedupeKey: 'github_sync_failed',
      eventName: 'github_sync_failed',
      severity: 'error',
      status: 'open',
      source: 'github',
      nodeId: null,
      nodeName: null,
      title: 'GitHub 同步失败',
      detail: 'HTTP 401\nBad credentials "token"',
      occurrences: 1,
      deliveries: [],
      firstOccurredAt: '2026-12-26T09:50:00.000Z',
      lastOccurredAt: '2026-12-26T09:50:00.000Z',
      resolvedAt: null,
      meta: {},
    };

    try {
      // 1. Gotify
      const gotify: AlertChannelConfig = {
        id: 'ch-gotify',
        name: 'Gotify',
        type: 'gotify',
        enabled: true,
        url: `${base}/gotify`,
        token: 'gtfy_secret_token',
        priority: 8,
      };
      const r1 = await sendAlertToChannel(gotify, sampleAlert, fetch);
      expect(r1.receipt.ok).toBe(true);
      expect(r1.receipt.status).toBe(200);

      // 2. Feishu (HMAC-SHA256 sign)
      const feishuSecret = 'feishu-secret-xyz';
      const feishu: AlertChannelConfig = {
        id: 'ch-feishu',
        name: '飞书',
        type: 'feishu',
        enabled: true,
        url: `${base}/feishu`,
        signSecret: feishuSecret,
      };
      const r2 = await sendAlertToChannel(feishu, sampleAlert, fetch);
      expect(r2.receipt.ok).toBe(true);

      // 3. DingTalk (timestamp + URL-encoded HMAC-SHA256 sign)
      const dingSecret = 'ding-secret-xyz';
      const dingtalk: AlertChannelConfig = {
        id: 'ch-ding',
        name: '钉钉',
        type: 'dingtalk',
        enabled: true,
        url: `${base}/dingtalk`,
        signSecret: dingSecret,
      };
      const r3 = await sendAlertToChannel(dingtalk, sampleAlert, fetch);
      expect(r3.receipt.ok).toBe(true);

      // 4. Custom GET with rendered URL + queryParams
      const whGet: AlertChannelConfig = {
        id: 'ch-get',
        name: 'Custom GET',
        type: 'webhook',
        enabled: true,
        method: 'GET',
        url: `${base}/custom-get/\${eventName}`,
        queryParams: [{ key: 'msg', value: '${title}' }],
        headers: [{ key: 'X-Custom-Source', value: 'recall' }],
      };
      const r4 = await sendAlertToChannel(whGet, sampleAlert, fetch);
      expect(r4.receipt.ok).toBe(true);

      // 5. Custom POST JSON with rendered bodyJson
      const whPost: AlertChannelConfig = {
        id: 'ch-post',
        name: 'Custom POST',
        type: 'webhook',
        enabled: true,
        method: 'POST',
        url: `${base}/custom-post`,
        headers: [{ key: 'Authorization', value: 'Bearer my-hook-token' }],
        bodyJson: '{"title":"${title}","event":"${eventName}","detail":"${detail}"}',
      };
      const r5 = await sendAlertToChannel(whPost, sampleAlert, fetch);
      expect(r5.receipt.ok).toBe(true);

      expect(received).toHaveLength(5);

      // Assert Gotify X-Gotify-Key
      const gotifyReq = received[0];
      expect(gotifyReq.url).toBe('/gotify/message');
      expect(gotifyReq.headers['x-gotify-key']).toBe('gtfy_secret_token');

      // Assert Feishu HMAC-SHA256 sign
      const feishuBody = JSON.parse(received[1].body) as { timestamp: string; sign: string };
      const expectedFeishuSign = crypto
        .createHmac('sha256', `${feishuBody.timestamp}\n${feishuSecret}`)
        .update('')
        .digest('base64');
      expect(feishuBody.sign).toBe(expectedFeishuSign);

      // Assert DingTalk timestamp + HMAC-SHA256 sign
      const dingUrl = new URL(received[2].url, base);
      const dingTs = dingUrl.searchParams.get('timestamp')!;
      const dingSign = dingUrl.searchParams.get('sign')!;
      const expectedDingSign = crypto
        .createHmac('sha256', dingSecret)
        .update(`${dingTs}\n${dingSecret}`)
        .digest('base64');
      expect(dingSign).toBe(expectedDingSign);

      // Assert Custom GET
      expect(received[3].method).toBe('GET');
      expect(received[3].url).toContain('/custom-get/github_sync_failed');
      expect(new URL(received[3].url, base).searchParams.get('msg')).toBe('GitHub 同步失败');
      expect(received[3].headers['x-custom-source']).toBe('recall');

      // Assert Custom POST valid JSON even with newlines & quotes
      expect(received[4].method).toBe('POST');
      expect(received[4].headers.authorization).toBe('Bearer my-hook-token');
      const postJson = JSON.parse(received[4].body) as { title: string; event: string; detail: string };
      expect(postJson.title).toBe('GitHub 同步失败');
      expect(postJson.event).toBe('github_sync_failed');
      expect(postJson.detail).toBe('HTTP 401\nBad credentials "token"');
    } finally {
      await closeServer(receiver);
    }
  });

  it('tracks known Edge node offline/reconnect lifecycle and auto-resolves edge_node_offline', async () => {
    const { db, repo } = createTestDb();
    const alerts = new AlertService(repo);
    const gateway = new EdgeGateway(repo, undefined, { alertService: alerts, offlineGraceMs: 40 });

    const ws1 = { send: () => {} } as unknown as WSContext;
    const h1 = gateway.registerSocket(ws1, 'n1');
    h1.handleMessage(JSON.stringify({ type: 'hello', nodeId: 'win-edge', name: 'Office PC', capabilities: ['v2ex'] }));

    expect(repo.listKnownEdgeNodes().find((n) => n.nodeId === 'win-edge')?.status).toBe('online');

    // Disconnect -> wait past 40ms grace -> emits edge_node_offline
    h1.handleClose();
    await new Promise((r) => setTimeout(r, 90));

    const openAlerts = repo.listAlerts({ status: 'open' });
    const offlineAlert = openAlerts.find((a) => a.eventName === 'edge_node_offline');
    expect(offlineAlert).toBeDefined();
    expect(repo.listKnownEdgeNodes().find((n) => n.nodeId === 'win-edge')?.status).toBe('offline');

    // Reconnect -> auto-resolves edge_node_offline
    const ws2 = { send: () => {} } as unknown as WSContext;
    const h2 = gateway.registerSocket(ws2, 'n2');
    h2.handleMessage(JSON.stringify({ type: 'hello', nodeId: 'win-edge', name: 'Office PC', capabilities: ['v2ex'] }));

    expect(repo.getAlertById(offlineAlert!.id)?.status).toBe('resolved');
    expect(repo.listKnownEdgeNodes().find((n) => n.nodeId === 'win-edge')?.status).toBe('online');

    db.close();
  });

  it('supports POST /api/alerts/report auth recovery auto-resolve, cooldown dedupe, GitHub sync failure alert, and GET /metrics', async () => {
    const { db } = createTestDb();
    const { app, repo, scheduler } = createApp(db);

    repo.saveSettings({
      github: { token: 'ghp_bad', username: 'octo', enabled: true },
      alerts: { enabled: true, offlineGraceSeconds: 60, cooldownMinutes: 15, channels: [] },
    });

    // 1. Report edge_auth_expired twice -> deduplicates with occurrences = 2
    const r1 = await app.request('/api/alerts/report', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        nodeId: 'win-edge',
        nodeName: 'Office PC',
        eventName: 'edge_auth_expired',
        severity: 'warning',
        source: 'edge_desktop',
        title: 'V2EX Cookie 已失效',
        detail: '需要重新登录',
        authValid: false,
      }),
    });
    expect(r1.status).toBe(200);
    await app.request('/api/alerts/report', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        nodeId: 'win-edge',
        nodeName: 'Office PC',
        eventName: 'edge_auth_expired',
        severity: 'warning',
        source: 'edge_desktop',
        title: 'V2EX Cookie 已失效',
        detail: '再次检测到失效',
        authValid: false,
      }),
    });
    const expiredAlert = repo.listAlerts({ status: 'open' }).find((a) => a.eventName === 'edge_auth_expired')!;
    expect(expiredAlert.occurrences).toBe(2);

    // 2. Auth recovered (authValid: true) -> auto-resolves edge_auth_expired
    await app.request('/api/alerts/report', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        nodeId: 'win-edge',
        nodeName: 'Office PC',
        eventName: 'edge_auth_recovered',
        severity: 'info',
        source: 'edge_desktop',
        title: 'V2EX 已恢复登录',
        detail: 'ok',
        authValid: true,
      }),
    });
    expect(repo.getAlertById(expiredAlert.id)?.status).toBe('resolved');

    // 3. Failed GitHub sync via SyncCoordinator emits github_sync_failed
    const alertService = new AlertService(repo);
    const coordinator = new SyncCoordinator(repo, {
      alertService,
      githubRunner: async (r, opts) =>
        syncGitHubStars(r, {
          ...opts,
          fetchImpl: async () => new Response('Server Error', { status: 500 }),
        }),
    });
    coordinator.trigger('github', { full: false });
    await new Promise((r) => setTimeout(r, 40));
    expect(repo.listAlerts({ status: 'open' }).some((a) => a.eventName === 'github_sync_failed')).toBe(true);

    // 4. GET /metrics returns valid Prometheus 0.0.4 text with all key metrics
    const metricsRegistry = new MetricsRegistry();
    metricsRegistry.recordAlertNotification('gotify', true);
    const promText = renderPrometheusMetrics(repo, new EdgeGateway(repo), coordinator, metricsRegistry);
    expect(promText).toContain('recall_up 1');
    expect(promText).toContain('recall_memories_total');
    expect(promText).toContain('recall_edge_node_online');
    expect(promText).toContain('recall_alerts_open_total');
    expect(promText).toContain('recall_alert_notifications_sent_total');

    const httpMetrics = await app.request('/metrics');
    expect(httpMetrics.status).toBe(200);
    expect(httpMetrics.headers.get('content-type')).toContain('text/plain');
    const body = await httpMetrics.text();
    expect(body).toContain('recall_up 1');
    expect(body).toContain('recall_http_requests_total');

    scheduler.stop();
    db.close();
  });
});
