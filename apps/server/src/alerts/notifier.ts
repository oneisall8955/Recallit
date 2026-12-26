import crypto from 'node:crypto';
import type {
  AlertChannelConfig,
  AlertDeliveryReceipt,
  AlertEventRecord,
  AlertSeverity,
} from '@recall/shared';
import type { RecallRepository } from '../db/repository.js';
import type { MetricsRegistry } from '../metrics/prometheus.js';
import { createProxiedFetch } from '../net/proxy.js';

export interface AlertTemplateContext {
  alertId: string;
  title: string;
  eventName: string;
  detail: string;
  severity: AlertSeverity;
  source: string;
  nodeId: string;
  nodeName: string;
  timestamp: string;
  localTime: string;
}

export function formatShanghaiTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
    .format(date)
    .replace(/\//g, '-');
}

function buildPlaceholderLookup(ctx: AlertTemplateContext): Record<string, string> {
  return {
    alertId: ctx.alertId,
    title: ctx.title,
    eventName: ctx.eventName,
    event: ctx.eventName,
    event_name: ctx.eventName,
    detail: ctx.detail,
    message: ctx.detail,
    content: ctx.detail,
    severity: ctx.severity,
    source: ctx.source,
    nodeId: ctx.nodeId,
    nodeName: ctx.nodeName,
    timestamp: ctx.timestamp,
    localTime: ctx.localTime,
  };
}

const PLACEHOLDER_REGEX = /\$\{([a-zA-Z0-9_]+)\}/g;

export function renderPlainTemplate(template: string, ctx: AlertTemplateContext): string {
  const lookup = buildPlaceholderLookup(ctx);
  return template.replace(PLACEHOLDER_REGEX, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(lookup, key) ? lookup[key] : match,
  );
}

export function renderJsonTemplate(template: string, ctx: AlertTemplateContext): string {
  const lookup = buildPlaceholderLookup(ctx);
  return template.replace(PLACEHOLDER_REGEX, (match, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(lookup, key)) return match;
    return JSON.stringify(lookup[key]).slice(1, -1);
  });
}

export function renderUrlTemplate(template: string, ctx: AlertTemplateContext): string {
  const lookup = buildPlaceholderLookup(ctx);
  return template.replace(PLACEHOLDER_REGEX, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(lookup, key) ? encodeURIComponent(lookup[key]) : match,
  );
}

function alertToContext(alert: AlertEventRecord): AlertTemplateContext {
  return {
    alertId: alert.id,
    title: alert.title,
    eventName: alert.eventName,
    detail: alert.detail,
    severity: alert.severity,
    source: alert.source,
    nodeId: alert.nodeId ?? '',
    nodeName: alert.nodeName ?? '',
    timestamp: alert.lastOccurredAt,
    localTime: formatShanghaiTime(alert.lastOccurredAt),
  };
}

const DEFAULT_TITLE_TEMPLATE = '[Recall · ${severity}] ${title}';
const DEFAULT_MESSAGE_TEMPLATE =
  '事件: ${eventName}\n来源: ${source}\n节点: ${nodeName}\n时间: ${localTime}\n详情: ${detail}';
const DEFAULT_WEBHOOK_BODY = JSON.stringify(
  {
    alertId: '${alertId}',
    title: '${title}',
    eventName: '${eventName}',
    severity: '${severity}',
    source: '${source}',
    nodeName: '${nodeName}',
    localTime: '${localTime}',
    detail: '${detail}',
  },
  null,
  2,
);

export interface SendChannelResult {
  receipt: AlertDeliveryReceipt;
  responsePreview?: string;
}

export async function sendAlertToChannel(
  channel: AlertChannelConfig,
  alert: AlertEventRecord,
  fetchImpl: typeof fetch,
): Promise<SendChannelResult> {
  const started = Date.now();
  const sentAt = new Date().toISOString();
  const ctx = alertToContext(alert);
  const titleText = renderPlainTemplate(channel.titleTemplate?.trim() || DEFAULT_TITLE_TEMPLATE, ctx);
  const messageText = renderPlainTemplate(
    channel.messageTemplate?.trim() || DEFAULT_MESSAGE_TEMPLATE,
    ctx,
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);

  try {
    let targetUrl = '';
    let method: 'GET' | 'POST' = 'POST';
    const headers = new Headers();
    let body: string | undefined;

    if (channel.type === 'gotify') {
      const base = channel.url.trim().replace(/\/+$/, '');
      if (!base) throw new Error('Gotify Server URL 不能为空');
      targetUrl = base.endsWith('/message') ? base : `${base}/message`;
      headers.set('Content-Type', 'application/json');
      if (channel.token?.trim()) {
        headers.set('X-Gotify-Key', channel.token.trim());
      }
      body = JSON.stringify({
        title: titleText,
        message: messageText,
        priority: channel.priority ?? 8,
      });
    } else if (channel.type === 'feishu') {
      targetUrl = channel.url.trim();
      if (!targetUrl) throw new Error('飞书 Webhook URL 不能为空');
      headers.set('Content-Type', 'application/json');
      const payload: Record<string, unknown> = {
        msg_type: 'post',
        content: {
          post: {
            zh_cn: {
              title: titleText,
              content: [[{ tag: 'text', text: messageText }]],
            },
          },
        },
      };
      if (channel.signSecret?.trim()) {
        const tsSec = Math.floor(Date.now() / 1000);
        const sign = crypto
          .createHmac('sha256', `${tsSec}\n${channel.signSecret.trim()}`)
          .update('')
          .digest('base64');
        payload.timestamp = String(tsSec);
        payload.sign = sign;
      }
      body = JSON.stringify(payload);
    } else if (channel.type === 'dingtalk') {
      const rawUrl = channel.url.trim();
      if (!rawUrl) throw new Error('钉钉 Webhook URL 不能为空');
      const urlObj = new URL(rawUrl);
      if (channel.signSecret?.trim()) {
        const tsMs = Date.now();
        const sign = crypto
          .createHmac('sha256', channel.signSecret.trim())
          .update(`${tsMs}\n${channel.signSecret.trim()}`)
          .digest('base64');
        urlObj.searchParams.set('timestamp', String(tsMs));
        urlObj.searchParams.set('sign', sign);
      }
      targetUrl = urlObj.toString();
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify({
        msgtype: 'markdown',
        markdown: {
          title: titleText,
          text: `### ${titleText}\n\n${messageText.replace(/\n/g, '  \n')}`,
        },
      });
    } else {
      // Custom HTTP webhook (GET / POST)
      if (!channel.url.trim()) throw new Error('Webhook URL 不能为空');
      method = channel.method === 'GET' ? 'GET' : 'POST';
      const renderedUrl = renderUrlTemplate(channel.url.trim(), ctx);
      const urlObj = new URL(renderedUrl);
      for (const kv of channel.queryParams ?? []) {
        if (!kv.key.trim()) continue;
        urlObj.searchParams.set(kv.key.trim(), renderPlainTemplate(kv.value, ctx));
      }
      targetUrl = urlObj.toString();

      for (const kv of channel.headers ?? []) {
        if (!kv.key.trim()) continue;
        headers.set(kv.key.trim(), renderPlainTemplate(kv.value, ctx));
      }
      if (method === 'POST') {
        if (!headers.has('content-type')) {
          headers.set('Content-Type', 'application/json');
        }
        const tpl = channel.bodyJson?.trim() || DEFAULT_WEBHOOK_BODY;
        body = renderJsonTemplate(tpl, ctx);
      }
    }

    const res = await fetchImpl(targetUrl, {
      method,
      headers,
      body,
      signal: controller.signal,
    });
    const text = await res.text().catch(() => '');
    const latencyMs = Date.now() - started;
    const ok = res.ok;

    return {
      receipt: {
        channelId: channel.id,
        channelName: channel.name,
        channelType: channel.type,
        ok,
        status: res.status,
        latencyMs,
        ...(ok ? {} : { error: `HTTP ${res.status}: ${text.slice(0, 200)}` }),
        sentAt,
      },
      responsePreview: text.slice(0, 300),
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    return {
      receipt: {
        channelId: channel.id,
        channelName: channel.name,
        channelType: channel.type,
        ok: false,
        latencyMs,
        error: err instanceof Error ? err.message : String(err),
        sentAt,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface EmitAlertInput {
  dedupeKey: string;
  eventName: string;
  severity: AlertSeverity;
  source: string;
  nodeId?: string | null;
  nodeName?: string | null;
  title: string;
  detail: string;
  meta?: Record<string, unknown>;
  forceNotify?: boolean;
}

export class AlertService {
  private readonly customFetch?: typeof fetch;
  private metrics?: MetricsRegistry;

  constructor(
    private readonly repo: RecallRepository,
    options?: { metrics?: MetricsRegistry; fetchImpl?: typeof fetch },
  ) {
    this.metrics = options?.metrics;
    this.customFetch = options?.fetchImpl;
  }

  setMetrics(metrics: MetricsRegistry): void {
    this.metrics = metrics;
  }

  private getFetchForChannel(channel: AlertChannelConfig): typeof fetch {
    if (this.customFetch) return this.customFetch;
    if (channel.useProxy) {
      return createProxiedFetch(() => this.repo.getSettings().proxy);
    }
    return fetch;
  }

  async emitAlert(input: EmitAlertInput): Promise<{
    alert: AlertEventRecord;
    isNew: boolean;
    notified: boolean;
  }> {
    const alertSettings = this.repo.getSettings().alerts;
    const { alert, isNew, shouldNotify } = this.repo.recordOrUpdateAlert({
      dedupeKey: input.dedupeKey,
      eventName: input.eventName,
      severity: input.severity,
      source: input.source,
      nodeId: input.nodeId ?? null,
      nodeName: input.nodeName ?? null,
      title: input.title,
      detail: input.detail,
      meta: input.meta,
      cooldownMinutes: alertSettings.cooldownMinutes,
    });

    const canSend =
      alertSettings.enabled &&
      input.severity !== 'info' &&
      (input.forceNotify || shouldNotify) &&
      alertSettings.channels.some((ch) => ch.enabled);

    if (!canSend) {
      return { alert, isNew, notified: false };
    }

    const updated = await this.dispatchToEnabledChannels(alert, alertSettings.channels);
    return { alert: updated, isNew, notified: true };
  }

  async notifyExistingAlert(alertId: string): Promise<AlertEventRecord | null> {
    const alert = this.repo.getAlertById(alertId);
    if (!alert) return null;
    const channels = this.repo.getSettings().alerts.channels;
    return this.dispatchToEnabledChannels(alert, channels);
  }

  private async dispatchToEnabledChannels(
    alert: AlertEventRecord,
    channels: AlertChannelConfig[],
  ): Promise<AlertEventRecord> {
    const enabled = channels.filter((ch) => ch.enabled);
    if (enabled.length === 0) return alert;

    const results = await Promise.all(
      enabled.map((ch) => sendAlertToChannel(ch, alert, this.getFetchForChannel(ch))),
    );
    const receipts = results.map((r) => r.receipt);
    for (const rc of receipts) {
      this.metrics?.recordAlertNotification(rc.channelType, rc.ok);
    }

    const merged = [...alert.deliveries, ...receipts].slice(-50);
    return this.repo.updateAlertDeliveries(alert.id, merged) ?? alert;
  }

  async testChannel(channel: AlertChannelConfig): Promise<{
    ok: boolean;
    receipt: AlertDeliveryReceipt;
    responsePreview?: string;
  }> {
    const now = new Date().toISOString();
    const sampleAlert: AlertEventRecord = {
      id: `test_${crypto.randomUUID().slice(0, 8)}`,
      dedupeKey: 'test:channel',
      eventName: 'alert_channel_test',
      severity: 'warning',
      status: 'open',
      source: 'hub_test',
      nodeId: 'test-node',
      nodeName: 'Recall Hub 测试节点',
      title: '告警通道连通性测试',
      detail: '这是一条来自 Recall · 留痕 的测试告警。\n如果你收到此消息，说明通知通道与占位符配置正常。',
      occurrences: 1,
      deliveries: [],
      firstOccurredAt: now,
      lastOccurredAt: now,
      resolvedAt: null,
      meta: { test: true },
    };

    const result = await sendAlertToChannel(
      channel,
      sampleAlert,
      this.getFetchForChannel(channel),
    );
    this.metrics?.recordAlertNotification(result.receipt.channelType, result.receipt.ok);
    return {
      ok: result.receipt.ok,
      receipt: result.receipt,
      responsePreview: result.responsePreview,
    };
  }
}
