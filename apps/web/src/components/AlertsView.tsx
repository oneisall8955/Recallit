import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  RefreshCw,
  Loader2,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Info,
  Radio,
  Trash2,
  Send,
  Plus,
  Pencil,
  Copy,
  Check,
  ExternalLink,
  Activity,
  X,
  Save,
  RotateCcw,
} from 'lucide-react';
import type {
  AlertChannelConfig,
  AlertChannelConfigPublic,
  AlertChannelType,
  AlertDeliveryReceipt,
  AlertEventRecord,
  AlertKeyValue,
  AlertSeverity,
  AlertStatus,
  KnownEdgeNodeRecord,
} from '@recall/shared';
import { api } from '../lib/api';
import { formatDateTimeFull, formatRelativeTime } from '../lib/meta';

interface AlertsViewProps {
  refreshToken: number;
  onDataChanged: () => void;
  onSuccess: (msg: string) => void;
  onError: (msg: string) => void;
}

type AlertsSubTab = 'events' | 'channels';

const PLACEHOLDERS = [
  { token: '${title}', desc: '告警标题' },
  { token: '${eventName}', desc: '事件名' },
  { token: '${detail}', desc: '详细报错' },
  { token: '${severity}', desc: '级别' },
  { token: '${source}', desc: '来源' },
  { token: '${nodeName}', desc: '节点名' },
  { token: '${localTime}', desc: '本地时间' },
  { token: '${timestamp}', desc: 'ISO时间' },
  { token: '${alertId}', desc: '告警ID' },
];

const CHANNEL_TYPE_LABELS: Record<AlertChannelType, { label: string; badgeClass: string }> = {
  gotify: {
    label: 'Gotify',
    badgeClass:
      'bg-sky-50 text-sky-800 border-sky-200/80 dark:bg-sky-500/12 dark:text-sky-300 dark:border-sky-500/25',
  },
  feishu: {
    label: '飞书机器人',
    badgeClass:
      'bg-indigo-50 text-indigo-800 border-indigo-200/80 dark:bg-indigo-500/12 dark:text-indigo-300 dark:border-indigo-500/25',
  },
  dingtalk: {
    label: '钉钉机器人',
    badgeClass:
      'bg-amber-50 text-amber-800 border-amber-200/80 dark:bg-amber-500/12 dark:text-amber-300 dark:border-amber-500/25',
  },
  webhook: {
    label: '自定义 HTTP',
    badgeClass:
      'bg-emerald-50 text-emerald-800 border-emerald-200/80 dark:bg-emerald-500/12 dark:text-emerald-300 dark:border-emerald-500/25',
  },
};

const DEFAULT_WEBHOOK_BODY = JSON.stringify(
  {
    title: '${title}',
    event: '${eventName}',
    severity: '${severity}',
    source: '${source}',
    node: '${nodeName}',
    message: '${detail}',
    time: '${localTime}',
  },
  null,
  2
);

function generateChannelId(): string {
  return `ch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function CopyPill({ value, desc }: { value: string; desc?: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // ignore
    }
  };
  return (
    <button
      type="button"
      onClick={handleCopy}
      title={desc ? `点击复制 ${value}（${desc}）` : `点击复制 ${value}`}
      className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-[var(--bg-surface)] hover:border-amber-500/50 px-2 py-1 text-[11px] transition-colors cursor-pointer"
    >
      <code className="font-mono text-amber-700 dark:text-amber-400">{value}</code>
      {desc && <span className="text-ink-muted text-[10px]">{desc}</span>}
      {copied && <Check className="h-3 w-3 text-emerald-500" />}
    </button>
  );
}

function CopyButton({ value, label = '复制' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  };
  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-hairline bg-[var(--bg-surface)] text-[11px] font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer shrink-0"
    >
      {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
      {copied ? '已复制' : label}
    </button>
  );
}

function SeverityBadge({ severity }: { severity: AlertSeverity }) {
  if (severity === 'error') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium border bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25">
        <AlertCircle className="h-3 w-3" />
        错误
      </span>
    );
  }
  if (severity === 'warning') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium border bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/25">
        <AlertTriangle className="h-3 w-3" />
        警告
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium border bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/25">
      <Info className="h-3 w-3" />
      信息
    </span>
  );
}

export function AlertsView({
  refreshToken,
  onDataChanged,
  onSuccess,
  onError,
}: AlertsViewProps) {
  const [subTab, setSubTab] = useState<AlertsSubTab>('events');
  const [loading, setLoading] = useState(true);
  const [alerts, setAlerts] = useState<AlertEventRecord[]>([]);
  const [openCount, setOpenCount] = useState(0);
  const [knownNodes, setKnownNodes] = useState<KnownEdgeNodeRecord[]>([]);

  // Filters
  const [statusFilter, setStatusFilter] = useState<'all' | AlertStatus>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | AlertSeverity>('all');
  const [eventQuery, setEventQuery] = useState('');

  // Alert Settings & Channels
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [offlineGraceSeconds, setOfflineGraceSeconds] = useState('60');
  const [cooldownMinutes, setCooldownMinutes] = useState('15');
  const [channels, setChannels] = useState<AlertChannelConfigPublic[]>([]);
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [testingChannelId, setTestingChannelId] = useState<string | null>(null);
  const [channelTestResults, setChannelTestResults] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});

  // Busy actions
  const [busyAlertId, setBusyAlertId] = useState<string | null>(null);
  const [expandedDetailIds, setExpandedDetailIds] = useState<Record<string, boolean>>({});

  // Channel Add/Edit Modal
  const [channelModalOpen, setChannelModalOpen] = useState(false);
  const [editingChannelId, setEditingChannelId] = useState<string | null>(null);
  const [chName, setChName] = useState('');
  const [chType, setChType] = useState<AlertChannelType>('gotify');
  const [chEnabled, setChEnabled] = useState(true);
  const [chUseProxy, setChUseProxy] = useState(false);
  const [chUrl, setChUrl] = useState('');
  const [chToken, setChToken] = useState('');
  const [chHasToken, setChHasToken] = useState(false);
  const [chTokenMasked, setChTokenMasked] = useState('');
  const [chSignSecret, setChSignSecret] = useState('');
  const [chHasSignSecret, setChHasSignSecret] = useState(false);
  const [chSignSecretMasked, setChSignSecretMasked] = useState('');
  const [chPriority, setChPriority] = useState('8');
  const [chMethod, setChMethod] = useState<'GET' | 'POST'>('POST');
  const [chQueryParams, setChQueryParams] = useState<AlertKeyValue[]>([]);
  const [chHeaders, setChHeaders] = useState<AlertKeyValue[]>([]);
  const [chBodyJson, setChBodyJson] = useState(DEFAULT_WEBHOOK_BODY);
  const [chTitleTemplate, setChTitleTemplate] = useState('[Recall] ${title}');
  const [chMessageTemplate, setChMessageTemplate] = useState(
    '事件: ${eventName}\n来源: ${source} (${nodeName})\n时间: ${localTime}\n详情: ${detail}'
  );
  const [savingChannel, setSavingChannel] = useState(false);

  const loadAlerts = useCallback(async () => {
    try {
      const [alertsRes, settingsRes] = await Promise.all([
        api.getAlerts({ limit: 150 }),
        api.getSettings(),
      ]);
      setAlerts(alertsRes.alerts);
      setOpenCount(alertsRes.openCount);
      setKnownNodes(alertsRes.knownNodes);

      if (settingsRes.alerts) {
        setAlertsEnabled(Boolean(settingsRes.alerts.enabled));
        setOfflineGraceSeconds(String(settingsRes.alerts.offlineGraceSeconds ?? 60));
        setCooldownMinutes(String(settingsRes.alerts.cooldownMinutes ?? 15));
        setChannels(settingsRes.alerts.channels ?? []);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : '加载事件告警失败');
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    loadAlerts();
  }, [loadAlerts, refreshToken]);

  const filteredAlerts = useMemo(() => {
    const q = eventQuery.trim().toLowerCase();
    return alerts.filter((a) => {
      if (statusFilter !== 'all' && a.status !== statusFilter) return false;
      if (severityFilter !== 'all' && a.severity !== severityFilter) return false;
      if (q) {
        return (
          a.eventName.toLowerCase().includes(q) ||
          a.title.toLowerCase().includes(q) ||
          a.detail.toLowerCase().includes(q) ||
          (a.nodeName ?? '').toLowerCase().includes(q) ||
          a.source.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [alerts, statusFilter, severityFilter, eventQuery]);

  const onlineNodesCount = useMemo(
    () => knownNodes.filter((n) => n.status === 'online').length,
    [knownNodes]
  );

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3456';
  const hostPort = origin.replace(/^https?:\/\//, '');
  const prometheusSnippet = `scrape_configs:\n  - job_name: 'recall'\n    scrape_interval: 30s\n    metrics_path: /metrics\n    static_configs:\n      - targets: ['${hostPort}']`;

  const handleToggleNodeMonitor = async (node: KnownEdgeNodeRecord) => {
    try {
      await api.updateEdgeNode(node.nodeId, { monitorEnabled: !node.monitorEnabled });
      onSuccess(`${node.name} 离线告警已${!node.monitorEnabled ? '开启' : '关闭'}`);
      loadAlerts();
    } catch (err) {
      onError(err instanceof Error ? err.message : '更新节点监控失败');
    }
  };

  const handleRemoveNode = async (node: KnownEdgeNodeRecord) => {
    try {
      await api.deleteEdgeNode(node.nodeId);
      onSuccess(`已移除节点 ${node.name}`);
      loadAlerts();
      onDataChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : '移除节点失败');
    }
  };

  const handleResolveToggle = async (alert: AlertEventRecord) => {
    setBusyAlertId(alert.id);
    try {
      const next: AlertStatus = alert.status === 'open' ? 'resolved' : 'open';
      await api.resolveAlert(alert.id, next);
      onSuccess(next === 'resolved' ? '告警已标为已解决' : '告警已重新开启');
      await loadAlerts();
      onDataChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : '更新告警状态失败');
    } finally {
      setBusyAlertId(null);
    }
  };

  const handleRenotify = async (alert: AlertEventRecord) => {
    setBusyAlertId(alert.id);
    try {
      const res = await api.renotifyAlert(alert.id);
      const okCount = res.deliveries.filter((d: AlertDeliveryReceipt) => d.ok).length;
      onSuccess(`已重推通知（成功 ${okCount} / ${res.deliveries.length} 个通道）`);
      loadAlerts();
    } catch (err) {
      onError(err instanceof Error ? err.message : '重推通知失败');
    } finally {
      setBusyAlertId(null);
    }
  };

  const handleDeleteAlert = async (alert: AlertEventRecord) => {
    setBusyAlertId(alert.id);
    try {
      await api.deleteAlert(alert.id);
      onSuccess('已删除该条告警');
      await loadAlerts();
      onDataChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : '删除告警失败');
    } finally {
      setBusyAlertId(null);
    }
  };

  const handleResolveAll = async () => {
    try {
      const res = await api.resolveAllAlerts();
      onSuccess(`已将 ${res.resolvedCount} 条未解决告警标为已解决`);
      await loadAlerts();
      onDataChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : '批量解决失败');
    }
  };

  const handleDeleteResolved = async () => {
    try {
      const res = await api.deleteResolvedAlerts();
      onSuccess(`已清理 ${res.deletedCount} 条已解决告警`);
      loadAlerts();
    } catch (err) {
      onError(err instanceof Error ? err.message : '清理失败');
    }
  };

  const buildPreservedChannelsPayload = (list: AlertChannelConfigPublic[]): AlertChannelConfig[] =>
    list.map((ch) => ({
      id: ch.id,
      name: ch.name,
      type: ch.type,
      enabled: ch.enabled,
      useProxy: ch.useProxy,
      url: ch.url,
      token: ch.hasToken ? ch.tokenMasked : '',
      signSecret: ch.hasSignSecret ? ch.signSecretMasked : '',
      priority: ch.priority,
      method: ch.method,
      queryParams: ch.queryParams,
      headers: ch.headers,
      bodyJson: ch.bodyJson,
      titleTemplate: ch.titleTemplate,
      messageTemplate: ch.messageTemplate,
    }));

  const handleSaveGlobalRules = async () => {
    setSavingGlobal(true);
    try {
      const updated = await api.saveSettings({
        alerts: {
          enabled: alertsEnabled,
          offlineGraceSeconds: Math.max(5, Number(offlineGraceSeconds) || 60),
          cooldownMinutes: Math.max(0, Number(cooldownMinutes) || 15),
          channels: buildPreservedChannelsPayload(channels),
        },
      });
      if (updated.alerts) {
        setChannels(updated.alerts.channels);
      }
      onSuccess('全局告警规则已保存');
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存全局规则失败');
    } finally {
      setSavingGlobal(false);
    }
  };

  const openAddChannelModal = () => {
    setEditingChannelId(null);
    setChName('');
    setChType('gotify');
    setChEnabled(true);
    setChUseProxy(false);
    setChUrl('');
    setChToken('');
    setChHasToken(false);
    setChTokenMasked('');
    setChSignSecret('');
    setChHasSignSecret(false);
    setChSignSecretMasked('');
    setChPriority('8');
    setChMethod('POST');
    setChQueryParams([]);
    setChHeaders([]);
    setChBodyJson(DEFAULT_WEBHOOK_BODY);
    setChTitleTemplate('[Recall] ${title}');
    setChMessageTemplate(
      '事件: ${eventName}\n来源: ${source} (${nodeName})\n时间: ${localTime}\n详情: ${detail}'
    );
    setChannelModalOpen(true);
  };

  const openEditChannelModal = (ch: AlertChannelConfigPublic) => {
    setEditingChannelId(ch.id);
    setChName(ch.name);
    setChType(ch.type);
    setChEnabled(ch.enabled);
    setChUseProxy(Boolean(ch.useProxy));
    setChUrl(ch.url);
    setChToken('');
    setChHasToken(ch.hasToken);
    setChTokenMasked(ch.tokenMasked);
    setChSignSecret('');
    setChHasSignSecret(ch.hasSignSecret);
    setChSignSecretMasked(ch.signSecretMasked);
    setChPriority(String(ch.priority ?? 8));
    setChMethod(ch.method ?? 'POST');
    setChQueryParams(ch.queryParams ? ch.queryParams.map((kv) => ({ ...kv })) : []);
    setChHeaders(ch.headers ? ch.headers.map((kv) => ({ ...kv })) : []);
    setChBodyJson(ch.bodyJson ?? DEFAULT_WEBHOOK_BODY);
    setChTitleTemplate(ch.titleTemplate ?? '[Recall] ${title}');
    setChMessageTemplate(
      ch.messageTemplate ??
        '事件: ${eventName}\n来源: ${source} (${nodeName})\n时间: ${localTime}\n详情: ${detail}'
    );
    setChannelModalOpen(true);
  };

  const handleSaveChannelModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chName.trim() || !chUrl.trim() || savingChannel) return;
    setSavingChannel(true);
    try {
      const targetId = editingChannelId ?? generateChannelId();
      const nextChannel: AlertChannelConfig = {
        id: targetId,
        name: chName.trim(),
        type: chType,
        enabled: chEnabled,
        useProxy: chUseProxy,
        url: chUrl.trim(),
        token: chToken.trim() ? chToken.trim() : chHasToken ? chTokenMasked : '',
        signSecret: chSignSecret.trim()
          ? chSignSecret.trim()
          : chHasSignSecret
          ? chSignSecretMasked
          : '',
        ...(chType === 'gotify' ? { priority: Math.min(10, Math.max(1, Number(chPriority) || 8)) } : {}),
        ...(chType === 'webhook'
          ? {
              method: chMethod,
              queryParams: chQueryParams.filter((kv) => kv.key.trim()),
              headers: chHeaders.filter((kv) => kv.key.trim()),
              ...(chMethod === 'POST' ? { bodyJson: chBodyJson } : {}),
            }
          : {}),
        titleTemplate: chTitleTemplate,
        messageTemplate: chMessageTemplate,
      };

      const existingPayload = buildPreservedChannelsPayload(channels);
      const nextList = editingChannelId
        ? existingPayload.map((c) => (c.id === editingChannelId ? nextChannel : c))
        : [...existingPayload, nextChannel];

      const updated = await api.saveSettings({
        alerts: {
          enabled: alertsEnabled,
          offlineGraceSeconds: Math.max(5, Number(offlineGraceSeconds) || 60),
          cooldownMinutes: Math.max(0, Number(cooldownMinutes) || 15),
          channels: nextList,
        },
      });
      if (updated.alerts) setChannels(updated.alerts.channels);
      setChannelModalOpen(false);
      onSuccess(editingChannelId ? '告警通道已更新' : '已添加告警通道');
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存告警通道失败');
    } finally {
      setSavingChannel(false);
    }
  };

  const handleToggleChannelEnabled = async (ch: AlertChannelConfigPublic) => {
    try {
      const payload = buildPreservedChannelsPayload(channels).map((c) =>
        c.id === ch.id ? { ...c, enabled: !c.enabled } : c
      );
      const updated = await api.saveSettings({
        alerts: {
          enabled: alertsEnabled,
          offlineGraceSeconds: Math.max(5, Number(offlineGraceSeconds) || 60),
          cooldownMinutes: Math.max(0, Number(cooldownMinutes) || 15),
          channels: payload,
        },
      });
      if (updated.alerts) setChannels(updated.alerts.channels);
      onSuccess(`${ch.name} 已${!ch.enabled ? '启用' : '停用'}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '切换通道状态失败');
    }
  };

  const handleDeleteChannel = async (ch: AlertChannelConfigPublic) => {
    try {
      const payload = buildPreservedChannelsPayload(channels).filter((c) => c.id !== ch.id);
      const updated = await api.saveSettings({
        alerts: {
          enabled: alertsEnabled,
          offlineGraceSeconds: Math.max(5, Number(offlineGraceSeconds) || 60),
          cooldownMinutes: Math.max(0, Number(cooldownMinutes) || 15),
          channels: payload,
        },
      });
      if (updated.alerts) setChannels(updated.alerts.channels);
      onSuccess(`已删除通道 ${ch.name}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '删除通道失败');
    }
  };

  const handleTestChannel = async (ch: AlertChannelConfigPublic) => {
    setTestingChannelId(ch.id);
    try {
      const payload = buildPreservedChannelsPayload([ch])[0];
      const res = await api.testAlertChannel(payload);
      setChannelTestResults((prev) => ({
        ...prev,
        [ch.id]: {
          ok: res.ok,
          text: res.ok
            ? `发送成功 · HTTP ${res.status ?? 200} · ${res.latencyMs}ms${res.responsePreview ? ` · ${res.responsePreview.slice(0, 60)}` : ''}`
            : `发送失败 · ${res.latencyMs}ms · ${res.error ?? res.responsePreview ?? '未知错误'}`,
        },
      }));
    } catch (err) {
      setChannelTestResults((prev) => ({
        ...prev,
        [ch.id]: {
          ok: false,
          text: err instanceof Error ? err.message : '测试发送失败',
        },
      }));
    } finally {
      setTestingChannelId(null);
    }
  };

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto px-4 py-20 flex items-center justify-center gap-2 text-sm text-ink-muted">
        <Loader2 className="h-4 w-4 animate-spin text-amber-500" />
        正在加载事件告警中心…
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7 space-y-5 pb-24 md:pb-12">
      {/* Header */}
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-ink">事件告警</h1>
            <span
              className={`inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-0.5 rounded-full border ${
                openCount > 0
                  ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25'
                  : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
              }`}
            >
              未解决 {openCount}
            </span>
            <span className="inline-flex items-center gap-1.5 text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-[var(--bg-subtle)] text-ink-secondary border border-hairline">
              已知节点在线 {onlineNodesCount}/{knownNodes.length}
            </span>
          </div>
          <p className="text-sm text-ink-muted">
            集中监控边缘节点掉线、V2EX 授权失效、同步/AI 报错，并推送至 Gotify / 飞书 / 钉钉 / 自定义 Webhook
          </p>
        </div>

        <button
          type="button"
          onClick={loadAlerts}
          className="inline-flex items-center gap-1.5 rounded-xl border border-hairline bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          刷新
        </button>
      </header>

      {/* Top Strip: Known Edge Nodes + Prometheus /metrics */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
        {/* Known Edge Nodes Health */}
        <div className="surface-card rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-ink">
              <Radio className="h-4 w-4 text-emerald-500" />
              已知边缘节点监控
            </div>
            <span className="text-[11px] font-mono text-ink-muted">
              宽限 {offlineGraceSeconds}s
            </span>
          </div>

          {knownNodes.length === 0 ? (
            <p className="text-xs text-ink-muted py-4 text-center rounded-xl border border-dashed border-hairline">
              暂无已注册的边缘节点。客户端上线后将自动加入离线监控。
            </p>
          ) : (
            <div className="space-y-2 max-h-48 overflow-y-auto pr-0.5">
              {knownNodes.map((node) => {
                const online = node.status === 'online';
                return (
                  <div
                    key={node.nodeId}
                    className="rounded-xl border border-hairline bg-[var(--bg-canvas)]/70 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`h-2 w-2 rounded-full shrink-0 ${
                            online ? 'bg-emerald-500 animate-pulse' : 'bg-rose-500'
                          }`}
                        />
                        <span className="text-xs font-semibold text-ink truncate">{node.name}</span>
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded-md border font-medium ${
                            online
                              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                              : 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25'
                          }`}
                        >
                          {online ? '在线' : '已掉线'}
                        </span>
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded-md border ${
                            node.authStatus === 'valid'
                              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20'
                              : node.authStatus === 'invalid'
                              ? 'bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/25'
                              : 'bg-[var(--bg-subtle)] text-ink-muted border-hairline'
                          }`}
                        >
                          授权: {node.authStatus === 'valid' ? '正常' : node.authStatus === 'unknown' ? '未检测' : '异常'}
                        </span>
                      </div>
                      <p className="text-[10.5px] font-mono text-ink-muted truncate">
                        最后心跳 {formatRelativeTime(node.lastSeenAt)}
                        {node.lastAuthError ? ` · ${node.lastAuthError}` : ''}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <label className="inline-flex items-center gap-1 text-[11px] text-ink-secondary cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={node.monitorEnabled}
                          onChange={() => handleToggleNodeMonitor(node)}
                          className="accent-amber-500 h-3.5 w-3.5"
                        />
                        离线告警
                      </label>
                      <button
                        type="button"
                        onClick={() => handleRemoveNode(node)}
                        className="text-[11px] text-ink-muted hover:text-rose-600 px-1.5 py-0.5 rounded hover:bg-rose-500/10 cursor-pointer"
                      >
                        移除
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Prometheus /metrics Card */}
        <div className="surface-card rounded-2xl p-4 space-y-2.5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-ink">
              <Activity className="h-4 w-4 text-amber-500" />
              Prometheus 监控指标 (/metrics)
            </div>
            <div className="flex items-center gap-1.5">
              <CopyButton value={prometheusSnippet} label="复制配置" />
              <a
                href="/metrics"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-hairline bg-[var(--bg-surface)] text-[11px] font-medium text-ink-secondary hover:text-amber-600 dark:hover:text-amber-400"
              >
                <ExternalLink className="h-3 w-3" />
                打开 /metrics
              </a>
            </div>
          </div>

          <pre className="rounded-xl bg-[#17181c] text-[#e8e5df] p-3 text-[11px] font-mono overflow-x-auto border border-[#282b34] leading-relaxed flex-1">
            <code>{prometheusSnippet}</code>
          </pre>
        </div>
      </section>

      {/* Sub-tabs */}
      <nav className="inline-flex rounded-2xl border border-hairline bg-[var(--bg-elevated)] p-1 gap-1">
        <button
          type="button"
          onClick={() => setSubTab('events')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium transition-all cursor-pointer ${
            subTab === 'events'
              ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
              : 'text-ink-secondary hover:text-ink border border-transparent'
          }`}
        >
          <Bell className="h-3.5 w-3.5" />
          告警事件
          {openCount > 0 && (
            <span className="font-mono text-[10px] px-1.5 rounded-full bg-rose-500 text-white">
              {openCount}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setSubTab('channels')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium transition-all cursor-pointer ${
            subTab === 'channels'
              ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
              : 'text-ink-secondary hover:text-ink border border-transparent'
          }`}
        >
          <Send className="h-3.5 w-3.5" />
          告警通道与规则
          <span className="font-mono text-[10px] px-1.5 rounded-full bg-[var(--bg-subtle)] text-ink-muted border border-hairline">
            {channels.length}
          </span>
        </button>
      </nav>

      {/* Sub-tab 1: Incident Feed */}
      {subTab === 'events' && (
        <section className="space-y-3.5 animate-fade-in">
          {/* Filters & Bulk actions */}
          <div className="surface-card rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: '全部' },
                  { id: 'open', label: '未解决' },
                  { id: 'resolved', label: '已解决' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStatusFilter(opt.id)}
                  className={`px-2.5 py-1 rounded-full text-[11.5px] border transition-colors cursor-pointer ${
                    statusFilter === opt.id
                      ? 'bg-stone-900 text-white border-stone-900 dark:bg-stone-100 dark:text-stone-900 dark:border-stone-100'
                      : 'border-hairline text-ink-secondary hover:text-ink'
                  }`}
                >
                  {opt.label}
                </button>
              ))}

              <span className="h-4 w-px bg-[var(--border-hairline)] mx-0.5 hidden sm:inline-block" />

              {(
                [
                  { id: 'all', label: '全部级别' },
                  { id: 'error', label: '错误' },
                  { id: 'warning', label: '警告' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSeverityFilter(opt.id)}
                  className={`px-2.5 py-1 rounded-full text-[11.5px] border transition-colors cursor-pointer ${
                    severityFilter === opt.id
                      ? 'bg-amber-500/15 border-amber-500/45 text-amber-800 dark:text-amber-300'
                      : 'border-hairline text-ink-secondary hover:text-ink'
                  }`}
                >
                  {opt.label}
                </button>
              ))}

              <input
                type="text"
                value={eventQuery}
                onChange={(e) => setEventQuery(e.target.value)}
                placeholder="筛选事件名 / 节点 / 报错…"
                className="rounded-lg border border-hairline bg-[var(--bg-canvas)] px-2.5 py-1 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60 w-44"
              />
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleResolveAll}
                disabled={openCount === 0}
                className="px-2.5 py-1 rounded-lg border border-hairline text-[11.5px] font-medium text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-45"
              >
                全部标为已解决
              </button>
              <button
                type="button"
                onClick={handleDeleteResolved}
                className="px-2.5 py-1 rounded-lg border border-hairline text-[11.5px] font-medium text-ink-muted hover:text-rose-600 hover:bg-rose-500/10 cursor-pointer"
              >
                清理已解决
              </button>
            </div>
          </div>

          {/* Event Cards */}
          {filteredAlerts.length === 0 ? (
            <div className="surface-card rounded-2xl py-16 text-center space-y-2">
              <div className="mx-auto h-11 w-11 rounded-2xl bg-emerald-500/10 flex items-center justify-center text-emerald-500">
                <CheckCircle2 className="h-5 w-5" />
              </div>
              <p className="text-sm font-medium text-ink">当前没有匹配的告警事件</p>
              <p className="text-xs text-ink-muted">所有节点与同步任务状态正常。</p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredAlerts.map((alert) => {
                const isOpen = alert.status === 'open';
                const expanded = Boolean(expandedDetailIds[alert.id]);
                const isLongDetail = alert.detail.length > 220 || alert.detail.split('\n').length > 4;

                return (
                  <article
                    key={alert.id}
                    className={`surface-card rounded-2xl p-4 space-y-2.5 ${
                      !isOpen ? 'opacity-80' : ''
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <SeverityBadge severity={alert.severity} />
                        <code className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-ink-secondary border border-hairline">
                          {alert.eventName}
                        </code>
                        <span className="text-[11px] text-ink-muted">
                          {alert.source}
                          {alert.nodeName ? ` · ${alert.nodeName}` : ''}
                        </span>
                        {alert.occurrences > 1 && (
                          <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded-md bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/20">
                            ×{alert.occurrences} 次
                          </span>
                        )}
                        <span
                          className={`text-[10.5px] px-1.5 py-0.5 rounded-full border font-medium ${
                            isOpen
                              ? 'bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/25'
                              : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                          }`}
                        >
                          {isOpen ? '未解决' : '已解决'}
                        </span>
                      </div>
                      <span className="text-[11px] font-mono text-ink-muted">
                        {formatDateTimeFull(alert.lastOccurredAt)}
                      </span>
                    </div>

                    <h3 className="text-[14.5px] font-semibold text-ink leading-snug">
                      {alert.title}
                    </h3>

                    {alert.detail && (
                      <div className="space-y-1">
                        <pre
                          className={`rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-[12px] font-mono text-ink-secondary whitespace-pre-wrap break-words leading-relaxed ${
                            isLongDetail && !expanded ? 'max-h-24 overflow-hidden' : ''
                          }`}
                        >
                          {alert.detail}
                        </pre>
                        {isLongDetail && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedDetailIds((prev) => ({
                                ...prev,
                                [alert.id]: !prev[alert.id],
                              }))
                            }
                            className="text-[11px] text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                          >
                            {expanded ? '收起详情' : '展开完整详情'}
                          </button>
                        )}
                      </div>
                    )}

                    {/* Delivery Receipts */}
                    {alert.deliveries && alert.deliveries.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-ink-muted">推送回执：</span>
                        {alert.deliveries.map((d, idx) => (
                          <span
                            key={`${d.channelId}-${idx}`}
                            title={d.error || (d.status ? `HTTP ${d.status}` : undefined)}
                            className={`inline-flex items-center gap-1 text-[10.5px] font-mono px-2 py-0.5 rounded-full border ${
                              d.ok
                                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                                : 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/25'
                            }`}
                          >
                            {d.ok ? '✓' : '✗'} {d.channelName || d.channelType}
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="pt-2 border-t border-hairline/70 flex flex-wrap items-center justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={busyAlertId === alert.id}
                        onClick={() => handleResolveToggle(alert)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-hairline text-[11.5px] font-medium text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-50"
                      >
                        {isOpen ? (
                          <>
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                            标为已解决
                          </>
                        ) : (
                          <>
                            <RotateCcw className="h-3.5 w-3.5 text-amber-500" />
                            重新开启
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={busyAlertId === alert.id}
                        onClick={() => handleRenotify(alert)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-hairline text-[11.5px] font-medium text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-50"
                      >
                        <Send className="h-3.5 w-3.5 text-sky-500" />
                        重推通知
                      </button>
                      <button
                        type="button"
                        disabled={busyAlertId === alert.id}
                        onClick={() => handleDeleteAlert(alert)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium text-ink-muted hover:text-rose-600 hover:bg-rose-500/10 cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        删除
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Sub-tab 2: Channels & Rules */}
      {subTab === 'channels' && (
        <section className="space-y-4 animate-fade-in">
          {/* Global Rules */}
          <div className="surface-card rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-ink">全局告警规则</h2>
                <p className="text-xs text-ink-muted">
                  控制外部通知总开关、节点掉线判定宽限时间及同类告警冷却去重周期
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={alertsEnabled}
                  onChange={(e) => setAlertsEnabled(e.target.checked)}
                  className="accent-amber-500 h-4 w-4"
                />
                启用外部告警推送
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1.5">
                <span className="text-[11.5px] font-medium text-ink-secondary">
                  节点掉线判定宽限（秒）
                </span>
                <input
                  type="number"
                  min={5}
                  value={offlineGraceSeconds}
                  onChange={(e) => setOfflineGraceSeconds(e.target.value)}
                  className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink focus:outline-none focus:border-amber-500/60"
                />
              </label>
              <label className="block space-y-1.5">
                <span className="text-[11.5px] font-medium text-ink-secondary">
                  同类告警冷却时间（分钟）
                </span>
                <input
                  type="number"
                  min={0}
                  value={cooldownMinutes}
                  onChange={(e) => setCooldownMinutes(e.target.value)}
                  className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink focus:outline-none focus:border-amber-500/60"
                />
              </label>
            </div>

            <button
              type="button"
              onClick={handleSaveGlobalRules}
              disabled={savingGlobal}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 text-xs font-medium cursor-pointer disabled:opacity-50"
            >
              {savingGlobal ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              保存全局规则
            </button>
          </div>

          {/* Placeholder Quick-Copy Bar */}
          <div className="surface-card rounded-2xl p-4 space-y-2">
            <p className="text-xs font-semibold text-ink">
              `${'{'}占位符${'}'}` 速查栏
              <span className="text-ink-muted font-normal ml-1.5">点击即可复制，JSON Body 自动安全转义，GET URL 自动编码</span>
            </p>
            <div className="flex flex-wrap gap-1.5">
              {PLACEHOLDERS.map((p) => (
                <CopyPill key={p.token} value={p.token} desc={p.desc} />
              ))}
            </div>
          </div>

          {/* Channels List */}
          <div className="surface-card rounded-2xl p-5 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-ink">外部通知通道 ({channels.length})</h2>
              <button
                type="button"
                onClick={openAddChannelModal}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 text-xs font-medium cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                新增通道
              </button>
            </div>

            {channels.length === 0 ? (
              <p className="text-xs text-ink-muted py-8 text-center rounded-xl border border-dashed border-hairline">
                暂未配置外部通知通道。支持 Gotify、飞书机器人、钉钉机器人与自定义 HTTP (GET / POST)。
              </p>
            ) : (
              <div className="space-y-2.5">
                {channels.map((ch) => {
                  const typeMeta = CHANNEL_TYPE_LABELS[ch.type];
                  const testRes = channelTestResults[ch.id];
                  return (
                    <div
                      key={ch.id}
                      className="rounded-xl border border-hairline bg-[var(--bg-canvas)]/70 p-3.5 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span
                            className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${typeMeta.badgeClass}`}
                          >
                            {typeMeta.label}
                          </span>
                          <span className="text-xs font-semibold text-ink truncate">{ch.name}</span>
                          {ch.type === 'webhook' && (
                            <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-ink-muted border border-hairline">
                              {ch.method ?? 'POST'}
                            </span>
                          )}
                          {ch.useProxy && (
                            <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-ink-muted border border-hairline">
                              走代理
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <label className="inline-flex items-center gap-1 text-[11px] text-ink-secondary cursor-pointer mr-1">
                            <input
                              type="checkbox"
                              checked={ch.enabled}
                              onChange={() => handleToggleChannelEnabled(ch)}
                              className="accent-emerald-500 h-3.5 w-3.5"
                            />
                            启用
                          </label>
                          <button
                            type="button"
                            disabled={testingChannelId === ch.id}
                            onClick={() => handleTestChannel(ch)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-hairline bg-[var(--bg-surface)] text-[11.5px] font-medium text-ink-secondary hover:text-ink cursor-pointer disabled:opacity-50"
                          >
                            {testingChannelId === ch.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Send className="h-3 w-3 text-amber-500" />
                            )}
                            测试发送
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditChannelModal(ch)}
                            className="p-1.5 rounded-lg text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] cursor-pointer"
                            title="编辑通道"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteChannel(ch)}
                            className="p-1.5 rounded-lg text-ink-muted hover:text-rose-600 hover:bg-rose-500/10 cursor-pointer"
                            title="删除通道"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <p className="text-[11px] font-mono text-ink-muted truncate">{ch.url}</p>

                      {testRes && (
                        <div
                          className={`rounded-lg px-2.5 py-1.5 text-[11px] border ${
                            testRes.ok
                              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-800 dark:text-emerald-300'
                              : 'bg-rose-500/10 border-rose-500/25 text-rose-800 dark:text-rose-300'
                          }`}
                        >
                          {testRes.text}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Channel Add / Edit Modal */}
      {channelModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center pt-[6vh] px-4 bg-stone-950/45 backdrop-blur-[2px] overflow-y-auto pb-10 animate-fade-in"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !savingChannel) setChannelModalOpen(false);
          }}
        >
          <form
            onSubmit={handleSaveChannelModal}
            className="w-full max-w-2xl animate-scale-in rounded-2xl border border-hairline bg-[var(--bg-surface)] shadow-2xl overflow-hidden my-auto"
          >
            <div className="px-5 py-3.5 border-b border-hairline flex items-center justify-between">
              <h3 className="text-sm font-semibold text-ink">
                {editingChannelId ? '编辑告警通道' : '新增告警通道'}
              </h3>
              <button
                type="button"
                onClick={() => setChannelModalOpen(false)}
                className="p-1 rounded-lg text-ink-muted hover:text-ink hover:bg-[var(--bg-subtle)] cursor-pointer"
                aria-label="关闭"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[72vh] overflow-y-auto">
              {/* Type selector */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {(['gotify', 'feishu', 'dingtalk', 'webhook'] as const).map((t) => {
                  const active = chType === t;
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setChType(t)}
                      className={`px-3 py-2 rounded-xl border text-xs font-medium transition-all cursor-pointer ${
                        active
                          ? 'bg-stone-900 text-white border-stone-900 dark:bg-stone-100 dark:text-stone-900 dark:border-stone-100'
                          : 'border-hairline bg-[var(--bg-canvas)] text-ink-secondary hover:text-ink'
                      }`}
                    >
                      {CHANNEL_TYPE_LABELS[t].label}
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1.5">
                  <span className="text-[11.5px] font-medium text-ink-secondary">通道名称</span>
                  <input
                    type="text"
                    required
                    value={chName}
                    onChange={(e) => setChName(e.target.value)}
                    placeholder="例如 个人手机 Gotify"
                    className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs text-ink focus:outline-none focus:border-amber-500/60"
                  />
                </label>

                <div className="flex items-end gap-5 pb-2">
                  <label className="inline-flex items-center gap-1.5 text-xs text-ink-secondary cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={chEnabled}
                      onChange={(e) => setChEnabled(e.target.checked)}
                      className="accent-emerald-500 h-4 w-4"
                    />
                    启用
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-xs text-ink-secondary cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={chUseProxy}
                      onChange={(e) => setChUseProxy(e.target.checked)}
                      className="accent-teal-500 h-4 w-4"
                    />
                    走服务端代理
                  </label>
                </div>
              </div>

              <label className="block space-y-1.5">
                <span className="text-[11.5px] font-medium text-ink-secondary">
                  {chType === 'gotify'
                    ? 'Gotify Server URL'
                    : chType === 'webhook'
                    ? '请求 URL（支持 ${title} 等占位符）'
                    : 'Webhook URL'}
                </span>
                <input
                  type="text"
                  required
                  value={chUrl}
                  onChange={(e) => setChUrl(e.target.value)}
                  placeholder={
                    chType === 'gotify'
                      ? 'https://gotify.example.com'
                      : chType === 'feishu'
                      ? 'https://open.feishu.cn/open-apis/bot/v2/hook/...'
                      : chType === 'dingtalk'
                      ? 'https://oapi.dingtalk.com/robot/send?access_token=...'
                      : 'https://notify.example.com/push?title=${title}&msg=${detail}'
                  }
                  className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink focus:outline-none focus:border-amber-500/60"
                />
              </label>

              {/* Gotify fields */}
              {chType === 'gotify' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="block space-y-1.5 sm:col-span-2">
                    <span className="text-[11.5px] font-medium text-ink-secondary">App Token</span>
                    <input
                      type="password"
                      value={chToken}
                      onChange={(e) => setChToken(e.target.value)}
                      placeholder={
                        chHasToken
                          ? `已保存 (${chTokenMasked})，留空不修改`
                          : 'Axxxxxxxxxxxx'
                      }
                      className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink focus:outline-none focus:border-amber-500/60"
                    />
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-[11.5px] font-medium text-ink-secondary">
                      Priority (1-10)
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={chPriority}
                      onChange={(e) => setChPriority(e.target.value)}
                      className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink focus:outline-none focus:border-amber-500/60"
                    />
                  </label>
                </div>
              )}

              {/* Feishu / DingTalk Sign Secret */}
              {(chType === 'feishu' || chType === 'dingtalk') && (
                <label className="block space-y-1.5">
                  <span className="text-[11.5px] font-medium text-ink-secondary">
                    {chType === 'feishu' ? '签名密钥 (Secret，可选)' : '加签密钥 (Secret，可选)'}
                  </span>
                  <input
                    type="password"
                    value={chSignSecret}
                    onChange={(e) => setChSignSecret(e.target.value)}
                    placeholder={
                      chHasSignSecret
                        ? `已保存 (${chSignSecretMasked})，留空不修改`
                        : '未开启加签可留空'
                    }
                    className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink focus:outline-none focus:border-amber-500/60"
                  />
                </label>
              )}

              {/* Title & Message Template for Gotify / Feishu / DingTalk */}
              {chType !== 'webhook' && (
                <div className="space-y-3">
                  <label className="block space-y-1.5">
                    <span className="text-[11.5px] font-medium text-ink-secondary">
                      标题模板（支持 `${'{'}title${'}'}` 等）
                    </span>
                    <input
                      type="text"
                      value={chTitleTemplate}
                      onChange={(e) => setChTitleTemplate(e.target.value)}
                      className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink focus:outline-none focus:border-amber-500/60"
                    />
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-[11.5px] font-medium text-ink-secondary">消息正文模板</span>
                    <textarea
                      rows={4}
                      value={chMessageTemplate}
                      onChange={(e) => setChMessageTemplate(e.target.value)}
                      className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink focus:outline-none focus:border-amber-500/60 resize-y"
                    />
                  </label>
                </div>
              )}

              {/* Custom Webhook GET/POST */}
              {chType === 'webhook' && (
                <div className="space-y-4">
                  <div className="flex items-center gap-2">
                    <span className="text-[11.5px] font-medium text-ink-secondary">请求方法</span>
                    <div className="inline-flex rounded-xl border border-hairline bg-[var(--bg-canvas)] p-0.5">
                      {(['GET', 'POST'] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setChMethod(m)}
                          className={`px-3 py-1 rounded-lg text-xs font-mono font-medium cursor-pointer ${
                            chMethod === m
                              ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
                              : 'text-ink-secondary hover:text-ink border border-transparent'
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Query Params */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11.5px] font-medium text-ink-secondary">
                        Query 参数（自动 URL 编码）
                      </span>
                      <button
                        type="button"
                        onClick={() => setChQueryParams((prev) => [...prev, { key: '', value: '' }])}
                        className="text-[11px] font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                      >
                        + 添加参数
                      </button>
                    </div>
                    {chQueryParams.map((kv, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={kv.key}
                          onChange={(e) =>
                            setChQueryParams((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, key: e.target.value } : row))
                            )
                          }
                          placeholder="参数名"
                          className="w-1/3 rounded-lg border border-hairline bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs font-mono text-ink"
                        />
                        <input
                          type="text"
                          value={kv.value}
                          onChange={(e) =>
                            setChQueryParams((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, value: e.target.value } : row))
                            )
                          }
                          placeholder="值（如 ${title}）"
                          className="flex-1 rounded-lg border border-hairline bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs font-mono text-ink"
                        />
                        <button
                          type="button"
                          onClick={() => setChQueryParams((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1.5 text-ink-muted hover:text-rose-500 cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* Headers */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11.5px] font-medium text-ink-secondary">Headers 请求头</span>
                      <button
                        type="button"
                        onClick={() => setChHeaders((prev) => [...prev, { key: '', value: '' }])}
                        className="text-[11px] font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                      >
                        + 添加请求头
                      </button>
                    </div>
                    {chHeaders.map((kv, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={kv.key}
                          onChange={(e) =>
                            setChHeaders((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, key: e.target.value } : row))
                            )
                          }
                          placeholder="Header 名 (如 Authorization)"
                          className="w-2/5 rounded-lg border border-hairline bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs font-mono text-ink"
                        />
                        <input
                          type="text"
                          value={kv.value}
                          onChange={(e) =>
                            setChHeaders((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, value: e.target.value } : row))
                            )
                          }
                          placeholder="Header 值"
                          className="flex-1 rounded-lg border border-hairline bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs font-mono text-ink"
                        />
                        <button
                          type="button"
                          onClick={() => setChHeaders((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1.5 text-ink-muted hover:text-rose-500 cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* JSON Body (POST only) */}
                  {chMethod === 'POST' && (
                    <label className="block space-y-1.5">
                      <span className="text-[11.5px] font-medium text-ink-secondary">
                        JSON Body（占位符自动进行 JSON 字符串转义）
                      </span>
                      <textarea
                        rows={7}
                        value={chBodyJson}
                        onChange={(e) => setChBodyJson(e.target.value)}
                        className="w-full rounded-xl border border-hairline bg-[#17181c] text-[#e8e5df] px-3 py-2.5 text-xs font-mono focus:outline-none focus:border-amber-500/70 resize-y border-[#282b34]"
                      />
                    </label>
                  )}
                </div>
              )}

              {/* Quick Placeholder Copy inside Modal */}
              <div className="space-y-1.5 pt-1 border-t border-hairline">
                <span className="text-[11px] text-ink-muted">点击复制常用占位符：</span>
                <div className="flex flex-wrap gap-1.5">
                  {PLACEHOLDERS.slice(0, 7).map((p) => (
                    <CopyPill key={p.token} value={p.token} />
                  ))}
                </div>
              </div>
            </div>

            <div className="px-5 py-3 border-t border-hairline bg-[var(--bg-subtle)]/40 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={savingChannel}
                onClick={() => setChannelModalOpen(false)}
                className="px-3.5 py-1.5 rounded-xl border border-hairline text-xs font-medium text-ink-secondary hover:text-ink cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!chName.trim() || !chUrl.trim() || savingChannel}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                {savingChannel ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                保存通道
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
