import { useCallback, useEffect, useState } from 'react';
import {
  Github,
  Globe,
  Sparkles,
  Radio,
  Copy,
  Check,
  Save,
  RefreshCw,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Terminal,
  Database,
  Layers,
  Clock,
  Zap,
  Webhook,
  Network,
  Monitor,
  Puzzle,
  Square,
  Hourglass,
  ListPlus,
  Trash2,
  AlertTriangle,
  X,
} from 'lucide-react';
import type {
  AppSettingsPublic,
  HealthStats,
  PartialAppSettings,
  ProxyMode,
  ProxyProtocol,
  SyncRunRecord,
  SyncScheduleMode,
} from '@recall/shared';
import { api, type AiTestResponse, type SyncStatusResponse, type V2exTestResponse } from '../lib/api';
import { formatRelativeTime } from '../lib/meta';
import { getConnectorDisplay } from './SyncHistoryView';

type SettingsTab = 'github' | 'v2ex' | 'ai' | 'proxy' | 'edge' | 'data';

const VALID_SETTINGS_TABS: SettingsTab[] = ['github', 'v2ex', 'ai', 'proxy', 'edge', 'data'];

function getInitialSettingsTab(): SettingsTab {
  try {
    const saved = sessionStorage.getItem('recall-settings-tab') as SettingsTab | null;
    if (saved && VALID_SETTINGS_TABS.includes(saved)) return saved;
  } catch {
    // ignore
  }
  return 'github';
}

interface SettingsViewProps {
  onSuccess: (msg: string) => void;
  onError: (msg: string) => void;
  onDataChanged: () => void;
  onOpenHistory: () => void;
  onOpenNotes: () => void;
}

const AI_PRESETS = [
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    chatModel: 'gpt-4o-mini',
    summaryModel: 'gpt-4o-mini',
    embeddingModel: 'text-embedding-3-small',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    chatModel: 'deepseek-chat',
    summaryModel: 'deepseek-chat',
    embeddingModel: '',
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    chatModel: 'Qwen/Qwen2.5-7B-Instruct',
    summaryModel: 'Qwen/Qwen2.5-7B-Instruct',
    embeddingModel: 'BAAI/bge-m3',
  },
  {
    id: 'gemini',
    label: 'Gemini (兼容)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    chatModel: 'gemini-2.0-flash',
    summaryModel: 'gemini-2.0-flash',
    embeddingModel: 'text-embedding-004',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    chatModel: 'openai/gpt-4o-mini',
    summaryModel: 'openai/gpt-4o-mini',
    embeddingModel: 'openai/text-embedding-3-small',
  },
];

const EMBEDDING_PRESETS = [
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow (BAAI/bge-m3)',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'BAAI/bge-m3',
  },
  {
    id: 'openai',
    label: 'OpenAI (text-embedding-3-small)',
    baseUrl: 'https://api.openai.com/v1',
    model: 'text-embedding-3-small',
  },
  {
    id: 'jina',
    label: 'Jina AI (jina-embeddings-v3)',
    baseUrl: 'https://api.jina.ai/v1',
    model: 'jina-embeddings-v3',
  },
  {
    id: 'ollama',
    label: 'Ollama 本地 (bge-m3)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'bge-m3',
  },
];

function CopyButton({ value, label = '复制' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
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

export function SettingsView({
  onSuccess,
  onError,
  onDataChanged,
  onOpenHistory,
  onOpenNotes,
}: SettingsViewProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(getInitialSettingsTab);
  const [health, setHealth] = useState<HealthStats | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatusResponse | null>(null);
  const [settings, setSettings] = useState<AppSettingsPublic | null>(null);
  const [loading, setLoading] = useState(true);

  const handleSelectTab = (tab: SettingsTab) => {
    setActiveTab(tab);
    try {
      sessionStorage.setItem('recall-settings-tab', tab);
    } catch {
      // ignore
    }
  };

  // Draft form state (secrets stay empty unless user wants to replace them)
  const [ghToken, setGhToken] = useState('');
  const [ghUsername, setGhUsername] = useState('');
  const [ghSyncMode, setGhSyncMode] = useState<SyncScheduleMode>('cron');
  const [ghIntervalMinutes, setGhIntervalMinutes] = useState<number>(360);
  const [ghCron, setGhCron] = useState('');
  const [ghFetchReadme, setGhFetchReadme] = useState(true);
  const [ghEnabled, setGhEnabled] = useState(false);

  const [v2exUsername, setV2exUsername] = useState('');
  const [v2exPat, setV2exPat] = useState('');
  const [v2exCookie, setV2exCookie] = useState('');
  const [v2exSyncMode, setV2exSyncMode] = useState<SyncScheduleMode>('cron');
  const [v2exIntervalMinutes, setV2exIntervalMinutes] = useState<number>(240);
  const [v2exCron, setV2exCron] = useState('');
  const [v2exReplies, setV2exReplies] = useState(true);
  const [v2exThanks, setV2exThanks] = useState(true);
  const [v2exEnabled, setV2exEnabled] = useState(false);

  const [aiBaseUrl, setAiBaseUrl] = useState('');
  const [aiApiKey, setAiApiKey] = useState('');
  const [aiChatModel, setAiChatModel] = useState('');
  const [aiSummaryModel, setAiSummaryModel] = useState('');
  const [aiEmbeddingModel, setAiEmbeddingModel] = useState('');
  const [aiEmbeddingSameAsChat, setAiEmbeddingSameAsChat] = useState(true);
  const [aiEmbeddingBaseUrl, setAiEmbeddingBaseUrl] = useState('');
  const [aiEmbeddingApiKey, setAiEmbeddingApiKey] = useState('');
  const [aiEnabled, setAiEnabled] = useState(false);

  const [proxyMode, setProxyMode] = useState<ProxyMode>('system');
  const [proxyProtocol, setProxyProtocol] = useState<ProxyProtocol>('http');
  const [proxyHost, setProxyHost] = useState('');
  const [proxyPort, setProxyPort] = useState('7890');
  const [proxyUsername, setProxyUsername] = useState('');
  const [proxyPassword, setProxyPassword] = useState('');

  // Busy & test results
  const [savingSection, setSavingSection] = useState<string | null>(null);
  const [syncingKey, setSyncingKey] = useState<string | null>(null);
  const [ghTestMsg, setGhTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [v2exTestResult, setV2exTestResult] = useState<V2exTestResponse | null>(null);
  const [aiTestResult, setAiTestResult] = useState<AiTestResponse | null>(null);
  const [proxyTestMsg, setProxyTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [enriching, setEnriching] = useState(false);
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null);
  const [clearModalOpen, setClearModalOpen] = useState(false);
  const [clearIncludeChats, setClearIncludeChats] = useState(true);
  const [clearingAll, setClearingAll] = useState(false);

  const applyPublicSettings = (s: AppSettingsPublic) => {
    setSettings(s);
    setGhUsername(s.github.username);
    setGhSyncMode(s.github.syncMode === 'interval' ? 'interval' : 'cron');
    setGhIntervalMinutes(s.github.syncIntervalMinutes || 360);
    setGhCron(s.github.syncCron);
    setGhFetchReadme(s.github.fetchReadme);
    setGhEnabled(s.github.enabled);

    setV2exUsername(s.v2ex.username);
    setV2exSyncMode(s.v2ex.syncMode === 'interval' ? 'interval' : 'cron');
    setV2exIntervalMinutes(s.v2ex.syncIntervalMinutes || 240);
    setV2exCron(s.v2ex.syncCron);
    setV2exReplies(s.v2ex.fetchFirstPageReplies);
    setV2exThanks(s.v2ex.syncThanks);
    setV2exEnabled(s.v2ex.enabled);

    setAiBaseUrl(s.ai.baseUrl);
    setAiChatModel(s.ai.chatModel);
    setAiSummaryModel(s.ai.summaryModel);
    setAiEmbeddingModel(s.ai.embeddingModel);
    setAiEmbeddingSameAsChat(s.ai.embeddingSameAsChat !== false);
    setAiEmbeddingBaseUrl(s.ai.embeddingBaseUrl ?? '');
    setAiEnabled(s.ai.enabled);

    if (s.proxy) {
      setProxyMode(s.proxy.mode);
      setProxyProtocol(s.proxy.protocol);
      setProxyHost(s.proxy.host);
      setProxyPort(String(s.proxy.port || 7890));
      setProxyUsername(s.proxy.username);
    }
  };

  const loadAll = useCallback(async () => {
    try {
      const [h, s, st] = await Promise.all([api.health(), api.getSettings(), api.syncStatus()]);
      setHealth(h);
      applyPublicSettings(s);
      setSyncStatus(st);
    } catch (err) {
      onError(err instanceof Error ? err.message : '加载设置失败');
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Refresh syncStatus periodically while enrichment or any sync run is running/queued
  useEffect(() => {
    const active =
      syncStatus?.enrichment?.running ||
      syncStatus?.runs?.some((r) => r.status === 'running' || r.status === 'queued');
    if (!active) return;
    const timer = setInterval(() => {
      Promise.all([api.health(), api.syncStatus()])
        .then(([h, st]) => {
          setHealth(h);
          setSyncStatus(st);
        })
        .catch(() => {});
    }, 2000);
    return () => clearInterval(timer);
  }, [syncStatus]);

  const savePatch = async (section: string, patch: PartialAppSettings, clearSecrets?: () => void) => {
    setSavingSection(section);
    try {
      const updated = await api.saveSettings(patch);
      applyPublicSettings(updated);
      clearSecrets?.();
      onSuccess('设置已保存并热重载调度器');
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存设置失败');
    } finally {
      setSavingSection(null);
    }
  };

  const handleTestGitHub = async () => {
    setGhTestMsg(null);
    setSavingSection('gh-test');
    try {
      const res = await api.testGitHub({
        ...(ghToken.trim() ? { token: ghToken.trim() } : {}),
        username: ghUsername.trim() || undefined,
      });
      if (res.ok) {
        setGhTestMsg({
          ok: true,
          text: `连接成功：${res.login ?? ''}${res.name ? ` (${res.name})` : ''}`,
        });
      } else {
        setGhTestMsg({ ok: false, text: res.error ?? '连接失败' });
      }
    } catch (err) {
      setGhTestMsg({ ok: false, text: err instanceof Error ? err.message : '测试失败' });
    } finally {
      setSavingSection(null);
    }
  };

  const handleTestV2ex = async () => {
    setV2exTestResult(null);
    setSavingSection('v2ex-test');
    try {
      const res = await api.testV2ex({
        username: v2exUsername.trim() || undefined,
        ...(v2exPat.trim() ? { pat: v2exPat.trim() } : {}),
        ...(v2exCookie.trim() ? { cookie: v2exCookie.trim() } : {}),
      });
      setV2exTestResult(res);
    } catch (err) {
      setV2exTestResult({
        ok: false,
        viaPat: false,
        viaCookie: false,
        error: err instanceof Error ? err.message : '检测失败',
      });
    } finally {
      setSavingSection(null);
    }
  };

  const handleTestAi = async () => {
    setAiTestResult(null);
    setSavingSection('ai-test');
    try {
      const res = await api.testAi({
        baseUrl: aiBaseUrl.trim() || undefined,
        ...(aiApiKey.trim() ? { apiKey: aiApiKey.trim() } : {}),
        chatModel: aiChatModel.trim() || undefined,
        summaryModel: aiSummaryModel.trim() || undefined,
        embeddingModel: aiEmbeddingModel.trim() || undefined,
        embeddingSameAsChat: aiEmbeddingSameAsChat,
        ...(aiEmbeddingSameAsChat
          ? {}
          : {
              embeddingBaseUrl: aiEmbeddingBaseUrl.trim(),
              ...(aiEmbeddingApiKey.trim() ? { embeddingApiKey: aiEmbeddingApiKey.trim() } : {}),
            }),
      });
      setAiTestResult(res);
    } catch (err) {
      setAiTestResult({ ok: false, error: err instanceof Error ? err.message : '测试失败' });
    } finally {
      setSavingSection(null);
    }
  };

  const handleTestProxy = async () => {
    setProxyTestMsg(null);
    if (proxyMode === 'custom' && !proxyHost.trim()) {
      setProxyTestMsg({ ok: false, text: '请先填写代理主机地址 (Host)，再测试连通性。' });
      return;
    }
    setSavingSection('proxy-test');
    try {
      const parsedPort = Number(proxyPort);
      const res = await api.testProxy({
        mode: proxyMode,
        protocol: proxyProtocol,
        host: proxyHost.trim(),
        port: Number.isFinite(parsedPort) ? parsedPort : 0,
        username: proxyUsername.trim(),
        ...(proxyPassword.length > 0 ? { password: proxyPassword } : {}),
      });
      if (res.ok) {
        setProxyTestMsg({
          ok: true,
          text: `连通正常 · HTTP ${res.status ?? 200} · ${res.latencyMs}ms · 出口：${res.effectiveProxy || '直连'}`,
        });
      } else {
        setProxyTestMsg({
          ok: false,
          text: `测试失败 (${res.latencyMs}ms · ${res.effectiveProxy || '直连'})：${res.error ?? '未知错误'}`,
        });
      }
    } catch (err) {
      setProxyTestMsg({ ok: false, text: err instanceof Error ? err.message : '测试代理失败' });
    } finally {
      setSavingSection(null);
    }
  };

  const handleSync = async (
    connector: 'github' | 'v2ex',
    key: string,
    opts?: { full?: boolean; preferEdge?: boolean; queueIfBusy?: boolean }
  ) => {
    setSyncingKey(key);
    try {
      const { run, disposition, message } = await api.triggerSync(connector, opts);
      const label = connector === 'github' ? 'GitHub Stars' : 'V2EX';
      if (run.status === 'error') {
        onError(`${label} 同步失败：${run.error ?? '未知错误'}`);
      } else if (disposition === 'already_running' || disposition === 'already_queued') {
        onSuccess(message || `${label} 任务已存在`);
      } else if (disposition === 'queued') {
        onSuccess(message || `${label} 已加入等待队列`);
      } else {
        onSuccess(
          message ||
            `${label} 同步${run.status === 'running' ? '已启动，正在后台抓取…' : `完成：新增 ${run.itemsAdded}，更新 ${run.itemsUpdated}`}`
        );
      }
      await loadAll();
      onDataChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : '触发同步失败');
    } finally {
      setSyncingKey(null);
    }
  };

  const handleStopRun = async (runId: string) => {
    if (stoppingRunId) return;
    setStoppingRunId(runId);
    try {
      await api.stopSyncRun(runId);
      onSuccess('已发送停止指令');
      await loadAll();
      onDataChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : '停止同步失败');
    } finally {
      setStoppingRunId(null);
    }
  };

  const handleClearAll = async () => {
    if (clearingAll) return;
    setClearingAll(true);
    try {
      const res = await api.clearAllMemories(clearIncludeChats);
      setClearModalOpen(false);
      onSuccess(
        `已清空 ${res.deletedMemories} 条记忆、${res.deletedSyncRuns} 条同步记录${
          clearIncludeChats ? `与 ${res.deletedChats} 个对话` : ''
        }（所有配置已保留）`
      );
      await loadAll();
      onDataChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : '清空记忆库失败');
    } finally {
      setClearingAll(false);
    }
  };

  const ghRuns = (syncStatus?.runs ?? []).filter(
    (r) => (r.connector === 'github_star' || r.connector === 'github') && (r.status === 'running' || r.status === 'queued')
  );
  const ghActiveRun = ghRuns.find((r) => r.status === 'running') ?? null;
  const ghQueuedRun = ghRuns.find((r) => r.status === 'queued') ?? null;

  const v2exRuns = (syncStatus?.runs ?? []).filter(
    (r) => r.connector === 'v2ex' && (r.status === 'running' || r.status === 'queued')
  );
  const v2exActiveRun = v2exRuns.find((r) => r.status === 'running') ?? null;
  const v2exQueuedRun = v2exRuns.find((r) => r.status === 'queued') ?? null;

  const handleRunEnrich = async () => {
    setEnriching(true);
    try {
      const { status } = await api.runEnrich();
      setSyncStatus((prev) => (prev ? { ...prev, enrichment: status } : prev));
      onSuccess(`已启动 AI 摘要与向量生成（待处理 ${status.pendingCount} 条）`);
    } catch (err) {
      onError(err instanceof Error ? err.message : '启动批处理失败');
    } finally {
      setEnriching(false);
    }
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3456';
  const wsOrigin = origin.replace(/^http/, 'ws');
  const edgeToken = settings?.edge.authToken || '<YOUR_EDGE_TOKEN>';
  const edgeCmd = `$env:RECALL_HUB_URL="${wsOrigin}/ws/edge"; $env:RECALL_EDGE_TOKEN="${edgeToken}"; $env:V2EX_USERNAME="${v2exUsername.trim() || 'your_username'}"; $env:V2EX_COOKIE="A2=..."; node apps/server/dist/edge/agent.js`;
  const ingestCurl = `curl -X POST ${origin}/api/ingest/events \\
  -H "Content-Type: application/json" \\
  -d '{
    "events": [
      {
        "platform": "agent_chat",
        "action": "chatted",
        "groupKey": "claude-code-2026-12-26",
        "counterpart": "Claude Code",
        "title": "排查 Recall 混合检索 FTS5 标点转义",
        "content": "讨论了 C++、rust-proxy 等包含特殊符号的查询安全转义方案...",
        "myTrace": "要求使用双引号 phrase 包装并用 Intl.Segmenter 分词",
        "tags": ["sqlite", "fts5", "search"]
      }
    ]
  }'`;

  if (loading) {
    return (
      <div className="max-w-4xl mx-auto px-4 py-20 flex items-center justify-center gap-2 text-sm text-ink-muted">
        <Loader2 className="h-4 w-4 animate-spin text-amber-500" />
        正在加载设置…
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7 space-y-6 pb-24 md:pb-12">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">设置与同步</h1>
          <p className="text-sm text-ink-muted mt-0.5">
            管理数据源授权、AI 模型接入、边缘节点与开放事件写入 API
          </p>
        </div>
        <button
          onClick={loadAll}
          className="inline-flex items-center gap-1.5 rounded-xl border border-hairline bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          刷新状态
        </button>
      </header>

      {/* Overview Stats Cards */}
      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <StatCard
          label="记忆总量"
          value={health?.totalMemories ?? 0}
          icon={<Database className="h-4 w-4 text-amber-500" />}
          hint={`GitHub ${health?.bySource.github_star ?? 0} · V2EX ${
            (health?.bySource.v2ex_favorite ?? 0) +
            (health?.bySource.v2ex_reply ?? 0) +
            (health?.bySource.v2ex_thank ?? 0)
          }`}
        />
        <StatCard
          label="向量已索引"
          value={health?.embeddedCount ?? 0}
          icon={<Zap className="h-4 w-4 text-emerald-500" />}
          hint={`待 AI 丰富 ${syncStatus?.enrichment.pendingCount ?? health?.pendingEnrichment ?? 0} 条`}
        />
        <StatCard
          label="在线边缘节点"
          value={syncStatus?.edgeNodes.length ?? health?.connectedEdgeNodes ?? 0}
          icon={<Radio className="h-4 w-4 text-sky-500" />}
          hint={(syncStatus?.edgeNodes.length ?? 0) > 0 ? '可用于代理抓取 V2EX' : '暂无节点连接'}
        />
        <StatCard
          label="随手记"
          value={health?.bySource.note ?? 0}
          icon={<Layers className="h-4 w-4 text-indigo-500" />}
          hint="点击查看与管理 →"
          onClick={onOpenNotes}
        />
        <StatCard
          label="同步记录"
          value={syncStatus?.runs.length ?? 0}
          icon={
            syncStatus?.runs.some((r) => r.status === 'running' || r.status === 'queued') ? (
              <Loader2 className="h-4 w-4 text-sky-500 animate-spin" />
            ) : (
              <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400" />
            )
          }
          highlight={
            syncStatus?.runs.some((r) => r.status === 'running')
              ? '同步中'
              : syncStatus?.runs.some((r) => r.status === 'queued')
              ? '排队中'
              : undefined
          }
          hint={
            syncStatus?.runs[0]
              ? `最近: ${getConnectorDisplay(syncStatus.runs[0].connector).label} · +${syncStatus.runs[0].itemsAdded} / ~${syncStatus.runs[0].itemsUpdated}`
              : '查看同步明细 →'
          }
          onClick={onOpenHistory}
        />
      </section>

      {/* Module Tabs */}
      <nav
        aria-label="设置模块"
        className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-hairline bg-[var(--bg-elevated)] p-1.5"
      >
        {(
          [
            {
              id: 'github' as const,
              label: 'GitHub',
              icon: Github,
              dotClass: ghActiveRun
                ? 'bg-sky-500 animate-pulse'
                : ghQueuedRun
                ? 'bg-amber-500'
                : settings?.github.hasToken
                ? 'bg-emerald-500'
                : 'bg-stone-300 dark:bg-stone-600',
              badge: ghActiveRun ? '同步中' : ghQueuedRun ? '排队' : null,
            },
            {
              id: 'v2ex' as const,
              label: 'V2EX',
              icon: Globe,
              dotClass: v2exActiveRun
                ? 'bg-sky-500 animate-pulse'
                : v2exQueuedRun
                ? 'bg-amber-500'
                : settings?.v2ex.hasCookie || settings?.v2ex.hasPat
                ? 'bg-emerald-500'
                : 'bg-stone-300 dark:bg-stone-600',
              badge: v2exActiveRun ? '同步中' : v2exQueuedRun ? '排队' : null,
            },
            {
              id: 'ai' as const,
              label: 'AI 与向量',
              icon: Sparkles,
              dotClass:
                settings?.ai.enabled && (settings?.ai.hasApiKey || settings?.ai.hasEmbeddingApiKey)
                  ? 'bg-amber-500'
                  : 'bg-stone-300 dark:bg-stone-600',
              badge: syncStatus?.enrichment.running ? '索引中' : null,
            },
            {
              id: 'proxy' as const,
              label: '网络代理',
              icon: Network,
              dotClass:
                settings?.proxy.effectiveProxyUrl
                  ? 'bg-teal-500'
                  : 'bg-stone-300 dark:bg-stone-600',
              badge: settings?.proxy.mode === 'custom' ? '自定义' : null,
            },
            {
              id: 'edge' as const,
              label: '边缘节点 & API',
              icon: Terminal,
              dotClass:
                (syncStatus?.edgeNodes.length ?? 0) > 0
                  ? 'bg-emerald-500 animate-pulse'
                  : 'bg-stone-300 dark:bg-stone-600',
              badge:
                (syncStatus?.edgeNodes.length ?? 0) > 0
                  ? `${syncStatus?.edgeNodes.length} 在线`
                  : null,
            },
            {
              id: 'data' as const,
              label: '数据管理',
              icon: Trash2,
              dotClass: 'bg-rose-400/80',
              badge: null,
            },
          ]
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => handleSelectTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-medium transition-all cursor-pointer ${
                active
                  ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
                  : 'text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)]/70 border border-transparent'
              }`}
            >
              <Icon
                className={`h-3.5 w-3.5 ${
                  active ? 'text-amber-600 dark:text-amber-400' : 'text-ink-muted'
                }`}
              />
              <span>{tab.label}</span>
              <span className={`h-1.5 w-1.5 rounded-full ${tab.dotClass}`} />
              {tab.badge && (
                <span className="text-[10px] font-mono px-1.5 py-0.2 rounded-md bg-[var(--bg-subtle)] text-ink-secondary border border-hairline">
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* GitHub Stars */}
      {activeTab === 'github' && (
      <section className="surface-card rounded-2xl p-5 space-y-4 animate-fade-in">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="h-8 w-8 rounded-xl bg-amber-500/12 text-amber-600 dark:text-amber-400 flex items-center justify-center">
              <Github className="h-4.5 w-4.5" />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-ink">GitHub Stars 同步</h2>
              <p className="text-xs text-ink-muted">增量拉取已 Star 项目并可选截取 README 摘要</p>
            </div>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer select-none">
            <input
              type="checkbox"
              checked={ghEnabled}
              onChange={(e) => setGhEnabled(e.target.checked)}
              className="accent-amber-500 h-4 w-4"
            />
            启用定时同步
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="GitHub Personal Access Token">
            <input
              type="password"
              value={ghToken}
              onChange={(e) => setGhToken(e.target.value)}
              placeholder={
                settings?.github.hasToken
                  ? `已保存 (${settings.github.tokenMasked})，留空不修改`
                  : 'ghp_xxxxxxxxxxxx'
              }
              className="form-input w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60 font-mono"
            />
          </Field>
          <Field label="用户名（可选，留空按 Token 识别）">
            <input
              type="text"
              value={ghUsername}
              onChange={(e) => setGhUsername(e.target.value)}
              placeholder="例如 octocat"
              className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
            />
          </Field>
          <div className="sm:col-span-2">
            <SyncScheduleField
              mode={ghSyncMode}
              onModeChange={setGhSyncMode}
              intervalMinutes={ghIntervalMinutes}
              onIntervalMinutesChange={setGhIntervalMinutes}
              cron={ghCron}
              onCronChange={setGhCron}
              accent="amber"
            />
          </div>
          <div className="sm:col-span-2 flex items-center">
            <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer select-none">
              <input
                type="checkbox"
                checked={ghFetchReadme}
                onChange={(e) => setGhFetchReadme(e.target.checked)}
                className="accent-amber-500 h-4 w-4"
              />
              同时抓取仓库 README（显著提升搜索命中率）
            </label>
          </div>
        </div>

        {ghTestMsg && <InlineStatus ok={ghTestMsg.ok} text={ghTestMsg.text} />}

        {(ghActiveRun || ghQueuedRun) && (
          <ActiveSyncBanner
            activeRun={ghActiveRun}
            queuedRun={ghQueuedRun}
            stoppingRunId={stoppingRunId}
            onStop={handleStopRun}
            onQueue={!ghQueuedRun ? () => handleSync('github', 'gh-queue', { full: ghActiveRun?.mode !== 'full', queueIfBusy: true }) : undefined}
          />
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            onClick={() =>
              savePatch(
                'github',
                {
                  github: {
                    ...(ghToken.trim() ? { token: ghToken.trim() } : {}),
                    username: ghUsername.trim(),
                    syncMode: ghSyncMode,
                    syncIntervalMinutes: Math.max(1, Math.min(10080, Math.floor(ghIntervalMinutes || 360))),
                    syncCron: ghCron.trim(),
                    fetchReadme: ghFetchReadme,
                    enabled: ghEnabled,
                  },
                },
                () => setGhToken('')
              )
            }
            disabled={savingSection === 'github'}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            {savingSection === 'github' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            保存配置
          </button>
          <button
            onClick={handleTestGitHub}
            disabled={savingSection === 'gh-test'}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-hairline text-xs font-medium text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            {savingSection === 'gh-test' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            测试连接
          </button>
          <button
            onClick={() => handleSync('github', 'gh-inc', { full: false })}
            disabled={syncingKey !== null}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300 text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            {syncingKey === 'gh-inc' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            增量同步
          </button>
          <button
            onClick={() => handleSync('github', 'gh-full', { full: true })}
            disabled={syncingKey !== null}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-hairline text-xs font-medium text-ink-secondary hover:text-ink cursor-pointer disabled:opacity-50"
          >
            {syncingKey === 'gh-full' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            全量同步
          </button>
        </div>
      </section>
      )}

      {/* V2EX Multi-Auth */}
      {activeTab === 'v2ex' && (
      <section className="surface-card rounded-2xl p-5 space-y-4 animate-fade-in">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="h-8 w-8 rounded-xl bg-sky-500/12 text-sky-600 dark:text-sky-400 flex items-center justify-center">
              <Globe className="h-4.5 w-4.5" />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-ink">V2EX 多方式授权并存</h2>
              <p className="text-xs text-ink-muted">
                同时支持 API v2 PAT 与 Web Cookie（A2/A2O），同步收藏、回复与「发送谢意」记录
              </p>
            </div>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer select-none">
            <input
              type="checkbox"
              checked={v2exEnabled}
              onChange={(e) => setV2exEnabled(e.target.checked)}
              className="accent-sky-500 h-4 w-4"
            />
            启用定时同步
          </label>
        </div>

        <div className="rounded-xl bg-sky-50/70 dark:bg-sky-500/8 border border-sky-200/70 dark:border-sky-500/20 px-3.5 py-2.5 text-[11.5px] text-ink-secondary leading-relaxed">
          <strong className="text-ink">Cookie 获取提示：</strong>
          登录 v2ex.com（支持普通账号或 Solana 钱包登录）→ 按 <code className="px-1 rounded bg-[var(--bg-subtle)]">F12</code> 打开 DevTools → 切换到 <code className="px-1 rounded bg-[var(--bg-subtle)]">Network</code> → 刷新页面点击任意文档请求 → 复制请求头中的 <code className="px-1 rounded bg-[var(--bg-subtle)]">Cookie</code>（包含 <code className="px-1 rounded bg-[var(--bg-subtle)]">A2=...</code> 或 <code className="px-1 rounded bg-[var(--bg-subtle)]">A2O=...</code>）。
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="V2EX 用户名" className="sm:col-span-2">
            <input
              type="text"
              value={v2exUsername}
              onChange={(e) => setV2exUsername(e.target.value)}
              placeholder="例如 Livid"
              className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-sky-500/60"
            />
          </Field>
          <div className="sm:col-span-2">
            <SyncScheduleField
              mode={v2exSyncMode}
              onModeChange={setV2exSyncMode}
              intervalMinutes={v2exIntervalMinutes}
              onIntervalMinutesChange={setV2exIntervalMinutes}
              cron={v2exCron}
              onCronChange={setV2exCron}
              accent="sky"
            />
          </div>
          <Field label="API v2 Personal Access Token (可选)">
            <input
              type="password"
              value={v2exPat}
              onChange={(e) => setV2exPat(e.target.value)}
              placeholder={
                settings?.v2ex.hasPat
                  ? `已保存 (${settings.v2ex.patMasked})，留空不修改`
                  : '在 v2ex.com/settings/tokens 生成'
              }
              className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-sky-500/60"
            />
          </Field>
          <Field label="Web Cookie (A2 / A2O，用于收藏与谢意)">
            <input
              type="password"
              value={v2exCookie}
              onChange={(e) => setV2exCookie(e.target.value)}
              placeholder={
                settings?.v2ex.hasCookie
                  ? `已保存 (${settings.v2ex.cookieMasked})，留空不修改`
                  : 'A2="2|1:0|..."; ...'
              }
              className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-sky-500/60"
            />
          </Field>
        </div>

        <div className="flex flex-wrap gap-5 pt-0.5">
          <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer select-none">
            <input
              type="checkbox"
              checked={v2exReplies}
              onChange={(e) => setV2exReplies(e.target.checked)}
              className="accent-sky-500 h-4 w-4"
            />
            抓取第 1 页回复（用于上下文与还原被感谢内容）
          </label>
          <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer select-none">
            <input
              type="checkbox"
              checked={v2exThanks}
              onChange={(e) => setV2exThanks(e.target.checked)}
              className="accent-rose-500 h-4 w-4"
            />
            同步账户余额中的「发送谢意」点赞记录
          </label>
        </div>

        {v2exTestResult && (
          <div className="rounded-xl border border-hairline bg-[var(--bg-canvas)]/80 p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-medium border ${
                  v2exTestResult.viaCookie
                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                    : settings?.v2ex.hasCookie || v2exCookie.trim()
                    ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30'
                    : 'bg-stone-500/10 text-ink-secondary border-hairline'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    v2exTestResult.viaCookie
                      ? 'bg-emerald-500'
                      : settings?.v2ex.hasCookie || v2exCookie.trim()
                      ? 'bg-rose-500'
                      : 'bg-stone-400'
                  }`}
                />
                Web 会话 (Cookie)：
                {v2exTestResult.viaCookie
                  ? `已登录${v2exTestResult.username ? ` (@${v2exTestResult.username})` : ''}`
                  : settings?.v2ex.hasCookie || v2exCookie.trim()
                  ? '未登录 / 已过期'
                  : '未配置'}
              </span>

              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-medium border ${
                  v2exTestResult.viaPat
                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                    : settings?.v2ex.hasPat || v2exPat.trim()
                    ? 'bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/30'
                    : 'bg-stone-500/10 text-ink-secondary border-hairline'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    v2exTestResult.viaPat
                      ? 'bg-emerald-500'
                      : settings?.v2ex.hasPat || v2exPat.trim()
                      ? 'bg-amber-500'
                      : 'bg-stone-400'
                  }`}
                />
                API v2 (PAT)：
                {v2exTestResult.viaPat
                  ? `有效${v2exTestResult.username ? ` (@${v2exTestResult.username})` : ''}`
                  : settings?.v2ex.hasPat || v2exPat.trim()
                  ? '无效或已限流'
                  : '未配置'}
              </span>
            </div>

            {v2exTestResult.error && (
              <div className="flex items-start gap-1.5 text-xs text-rose-700 dark:text-rose-300">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span className="break-words">{v2exTestResult.error}</span>
              </div>
            )}
          </div>
        )}

        {(v2exActiveRun || v2exQueuedRun) && (
          <ActiveSyncBanner
            activeRun={v2exActiveRun}
            queuedRun={v2exQueuedRun}
            stoppingRunId={stoppingRunId}
            onStop={handleStopRun}
            onQueue={!v2exQueuedRun ? () => handleSync('v2ex', 'v2ex-queue', { full: false, preferEdge: false, queueIfBusy: true }) : undefined}
          />
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            onClick={() =>
              savePatch(
                'v2ex',
                {
                  v2ex: {
                    username: v2exUsername.trim(),
                    ...(v2exPat.trim() ? { pat: v2exPat.trim() } : {}),
                    ...(v2exCookie.trim() ? { cookie: v2exCookie.trim() } : {}),
                    syncMode: v2exSyncMode,
                    syncIntervalMinutes: Math.max(1, Math.min(10080, Math.floor(v2exIntervalMinutes || 240))),
                    syncCron: v2exCron.trim(),
                    fetchFirstPageReplies: v2exReplies,
                    syncThanks: v2exThanks,
                    enabled: v2exEnabled,
                  },
                },
                () => {
                  setV2exPat('');
                  setV2exCookie('');
                }
              )
            }
            disabled={savingSection === 'v2ex'}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            {savingSection === 'v2ex' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            保存配置
          </button>
          <button
            onClick={handleTestV2ex}
            disabled={savingSection === 'v2ex-test'}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-hairline text-xs font-medium text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            {savingSection === 'v2ex-test' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            检测 V2EX 授权状态
          </button>
          <button
            onClick={() => handleSync('v2ex', 'v2ex-now', { full: false, preferEdge: false })}
            disabled={syncingKey !== null}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-sky-500/35 bg-sky-500/10 text-sky-800 dark:text-sky-300 text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            {syncingKey === 'v2ex-now' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            立即同步
          </button>
          <button
            onClick={() => handleSync('v2ex', 'v2ex-edge', { full: false, preferEdge: true })}
            disabled={syncingKey !== null}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-hairline text-xs font-medium text-ink-secondary hover:text-ink cursor-pointer disabled:opacity-50"
          >
            {syncingKey === 'v2ex-edge' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Radio className="h-3.5 w-3.5 text-emerald-500" />
            )}
            通过边缘节点同步
          </button>
        </div>
      </section>
      )}

      {/* AI Model Config */}
      {activeTab === 'ai' && (
      <section className="surface-card rounded-2xl p-5 space-y-4 animate-fade-in">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="h-8 w-8 rounded-xl bg-amber-500/12 text-amber-600 dark:text-amber-400 flex items-center justify-center">
              <Sparkles className="h-4.5 w-4.5" />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-ink">AI 模型配置</h2>
              <p className="text-xs text-ink-muted">
                兼容所有 OpenAI 格式接口，用于 AI 追忆对话、自动摘要打标与语义向量索引
              </p>
            </div>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-ink-secondary cursor-pointer select-none">
            <input
              type="checkbox"
              checked={aiEnabled}
              onChange={(e) => setAiEnabled(e.target.checked)}
              className="accent-amber-500 h-4 w-4"
            />
            启用 AI 能力
          </label>
        </div>

        {/* Presets */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-ink-muted mr-1">快捷预设：</span>
          {AI_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => {
                setAiBaseUrl(preset.baseUrl);
                setAiChatModel(preset.chatModel);
                setAiSummaryModel(preset.summaryModel);
                if (aiEmbeddingSameAsChat) {
                  setAiEmbeddingModel(preset.embeddingModel);
                }
                setAiEnabled(true);
              }}
              className="px-2.5 py-1 rounded-lg border border-hairline bg-[var(--bg-canvas)] text-[11.5px] font-medium text-ink-secondary hover:text-ink hover:border-amber-500/50 transition-colors cursor-pointer"
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Base URL">
            <input
              type="url"
              value={aiBaseUrl}
              onChange={(e) => setAiBaseUrl(e.target.value)}
              placeholder="https://api.openai.com/v1"
              className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
            />
          </Field>
          <Field label="API Key">
            <input
              type="password"
              value={aiApiKey}
              onChange={(e) => setAiApiKey(e.target.value)}
              placeholder={
                settings?.ai.hasApiKey
                  ? `已保存 (${settings.ai.apiKeyMasked})，留空不修改`
                  : 'sk-xxxxxxxxxxxx'
              }
              className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
            />
          </Field>
          <Field label="对话模型 (Chat Model)">
            <input
              type="text"
              value={aiChatModel}
              onChange={(e) => setAiChatModel(e.target.value)}
              placeholder="gpt-4o-mini"
              className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
            />
          </Field>
          <Field label="摘要模型 (Summary Model)">
            <input
              type="text"
              value={aiSummaryModel}
              onChange={(e) => setAiSummaryModel(e.target.value)}
              placeholder="gpt-4o-mini"
              className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
            />
          </Field>
          <div className="sm:col-span-2 space-y-2.5 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-ink-secondary">
                向量模型 (Embedding Model，可选)
              </span>
              <div className="inline-flex rounded-xl border border-hairline bg-[var(--bg-canvas)] p-0.5 gap-0.5">
                <button
                  type="button"
                  onClick={() => setAiEmbeddingSameAsChat(true)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all cursor-pointer ${
                    aiEmbeddingSameAsChat
                      ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
                      : 'text-ink-secondary hover:text-ink border border-transparent'
                  }`}
                >
                  与 Chat 模型一致
                </button>
                <button
                  type="button"
                  onClick={() => setAiEmbeddingSameAsChat(false)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all cursor-pointer ${
                    !aiEmbeddingSameAsChat
                      ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
                      : 'text-ink-secondary hover:text-ink border border-transparent'
                  }`}
                >
                  单独配置向量供应商
                </button>
              </div>
            </div>

            <input
              type="text"
              value={aiEmbeddingModel}
              onChange={(e) => setAiEmbeddingModel(e.target.value)}
              placeholder="text-embedding-3-small 或 BAAI/bge-m3（留空则仅使用 FTS5 关键词检索）"
              className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
            />

            {!aiEmbeddingSameAsChat && (
              <div className="rounded-xl border border-hairline bg-[var(--bg-canvas)]/75 p-3.5 space-y-3 animate-fade-in">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-ink-muted mr-0.5">向量供应商预设：</span>
                  {EMBEDDING_PRESETS.map((ep) => (
                    <button
                      key={ep.id}
                      type="button"
                      onClick={() => {
                        setAiEmbeddingBaseUrl(ep.baseUrl);
                        setAiEmbeddingModel(ep.model);
                      }}
                      className="px-2 py-0.5 rounded-lg border border-hairline bg-[var(--bg-surface)] text-[11px] font-medium text-ink-secondary hover:text-ink hover:border-amber-500/50 transition-colors cursor-pointer"
                    >
                      {ep.label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Field label="向量 Base URL">
                    <input
                      type="url"
                      value={aiEmbeddingBaseUrl}
                      onChange={(e) => setAiEmbeddingBaseUrl(e.target.value)}
                      placeholder="https://api.siliconflow.cn/v1"
                      className="w-full rounded-xl border border-hairline bg-[var(--bg-surface)] px-3 py-2 text-xs font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
                    />
                  </Field>
                  <Field label="向量 API Key">
                    <input
                      type="password"
                      value={aiEmbeddingApiKey}
                      onChange={(e) => setAiEmbeddingApiKey(e.target.value)}
                      placeholder={
                        settings?.ai.hasEmbeddingApiKey
                          ? `已保存 (${settings.ai.embeddingApiKeyMasked})，留空不修改`
                          : 'sk-xxxxxxxxxxxx（本地 Ollama 可留空）'
                      }
                      className="w-full rounded-xl border border-hairline bg-[var(--bg-surface)] px-3 py-2 text-xs font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
                    />
                  </Field>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Enrichment Status Bar */}
        {syncStatus && (
          <div className="rounded-xl bg-[var(--bg-subtle)]/70 border border-hairline px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-3 text-ink-secondary">
              <span>
                待生成摘要/向量：
                <strong className="font-mono text-ink ml-1">
                  {syncStatus.enrichment.pendingCount}
                </strong>
              </span>
              <span>
                已向量化：
                <strong className="font-mono text-emerald-600 dark:text-emerald-400 ml-1">
                  {syncStatus.enrichment.embeddedCount} / {syncStatus.enrichment.totalCount}
                </strong>
              </span>
              {syncStatus.enrichment.running && (
                <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  正在批处理 (已处理 {syncStatus.enrichment.processedInBatch})
                </span>
              )}
            </div>
            {syncStatus.enrichment.lastError && (
              <span className="text-[11px] text-rose-600 dark:text-rose-400 truncate max-w-xs">
                {syncStatus.enrichment.lastError}
              </span>
            )}
          </div>
        )}

        {aiTestResult && (
          <div className="rounded-xl border border-hairline bg-[var(--bg-canvas)]/80 p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-medium border ${
                  aiTestResult.chatOk ?? (aiTestResult.ok && Boolean(aiTestResult.chatReply))
                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                    : aiTestResult.chatError
                    ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30'
                    : 'bg-stone-500/10 text-ink-secondary border-hairline'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    aiTestResult.chatOk ?? (aiTestResult.ok && Boolean(aiTestResult.chatReply))
                      ? 'bg-emerald-500'
                      : aiTestResult.chatError
                      ? 'bg-rose-500'
                      : 'bg-stone-400'
                  }`}
                />
                Chat 模型：
                {aiTestResult.chatOk ?? (aiTestResult.ok && Boolean(aiTestResult.chatReply))
                  ? aiTestResult.chatReply
                    ? `正常 (${aiTestResult.chatReply.slice(0, 24)})`
                    : '正常'
                  : aiTestResult.chatError
                  ? '失败'
                  : '未测试'}
              </span>

              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-medium border ${
                  aiTestResult.embeddingOk ?? Boolean(aiTestResult.embeddingDims)
                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                    : aiTestResult.embeddingError
                    ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30'
                    : 'bg-stone-500/10 text-ink-secondary border-hairline'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    aiTestResult.embeddingOk ?? Boolean(aiTestResult.embeddingDims)
                      ? 'bg-emerald-500'
                      : aiTestResult.embeddingError
                      ? 'bg-rose-500'
                      : 'bg-stone-400'
                  }`}
                />
                向量模型：
                {aiTestResult.embeddingOk ?? Boolean(aiTestResult.embeddingDims)
                  ? `正常${aiTestResult.embeddingDims ? ` (${aiTestResult.embeddingDims} 维)` : ''}`
                  : aiTestResult.embeddingError
                  ? '失败'
                  : '未配置 / 未测试'}
              </span>
            </div>

            {aiTestResult.chatError && (
              <div className="flex items-start gap-1.5 text-xs text-rose-700 dark:text-rose-300">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span className="break-words">Chat 错误：{aiTestResult.chatError}</span>
              </div>
            )}
            {aiTestResult.embeddingError && (
              <div className="flex items-start gap-1.5 text-xs text-rose-700 dark:text-rose-300">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span className="break-words">向量错误：{aiTestResult.embeddingError}</span>
              </div>
            )}
            {!aiTestResult.chatError && !aiTestResult.embeddingError && aiTestResult.error && (
              <div className="flex items-start gap-1.5 text-xs text-rose-700 dark:text-rose-300">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span className="break-words">{aiTestResult.error}</span>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            onClick={() =>
              savePatch(
                'ai',
                {
                  ai: {
                    baseUrl: aiBaseUrl.trim(),
                    ...(aiApiKey.trim() ? { apiKey: aiApiKey.trim() } : {}),
                    chatModel: aiChatModel.trim(),
                    summaryModel: aiSummaryModel.trim(),
                    embeddingModel: aiEmbeddingModel.trim(),
                    embeddingSameAsChat: aiEmbeddingSameAsChat,
                    embeddingBaseUrl: aiEmbeddingBaseUrl.trim(),
                    ...(aiEmbeddingApiKey.trim()
                      ? { embeddingApiKey: aiEmbeddingApiKey.trim() }
                      : {}),
                    enabled: aiEnabled,
                  },
                },
                () => {
                  setAiApiKey('');
                  setAiEmbeddingApiKey('');
                }
              )
            }
            disabled={savingSection === 'ai'}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            {savingSection === 'ai' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            保存配置
          </button>
          <button
            onClick={handleTestAi}
            disabled={savingSection === 'ai-test'}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-hairline text-xs font-medium text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            {savingSection === 'ai-test' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            测试 AI 连接
          </button>
          <button
            onClick={handleRunEnrich}
            disabled={enriching || syncStatus?.enrichment.running}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300 text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            {(enriching || syncStatus?.enrichment.running) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            批量生成 AI 摘要与向量
          </button>
        </div>
      </section>
      )}

      {/* Network Proxy Settings */}
      {activeTab === 'proxy' && (
      <section className="surface-card rounded-2xl p-5 space-y-4 animate-fade-in">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="h-8 w-8 rounded-xl bg-teal-500/12 text-teal-600 dark:text-teal-400 flex items-center justify-center">
              <Network className="h-4.5 w-4.5" />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-ink">网络代理设置</h2>
              <p className="text-xs text-ink-muted">
                作用于服务端访问 GitHub、V2EX 与 AI 模型接口（本地 127.0.0.1 / localhost 自动绕过）
              </p>
            </div>
          </div>
          {settings?.proxy && (
            <span className="text-[11px] font-mono px-2.5 py-1 rounded-full bg-[var(--bg-subtle)] border border-hairline text-ink-secondary max-w-full truncate">
              当前生效：{settings.proxy.effectiveProxyUrl || '直连 (Direct)'}
            </span>
          )}
        </div>

        {/* Mode Segmented Control */}
        <div className="inline-flex flex-wrap rounded-xl border border-hairline bg-[var(--bg-canvas)] p-1 gap-1">
          {(
            [
              { id: 'system', label: '跟随系统代理（默认）' },
              { id: 'custom', label: '自定义代理' },
              { id: 'direct', label: '直连' },
            ] as const
          ).map((opt) => {
            const active = proxyMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setProxyMode(opt.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                  active
                    ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
                    : 'text-ink-secondary hover:text-ink border border-transparent'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {proxyMode === 'system' && (
          <div className="rounded-xl bg-[var(--bg-subtle)]/65 border border-hairline px-3.5 py-2.5 text-xs text-ink-secondary leading-relaxed">
            自动读取环境变量（<code className="px-1 rounded bg-[var(--bg-surface)]">HTTPS_PROXY</code> / <code className="px-1 rounded bg-[var(--bg-surface)]">HTTP_PROXY</code> / <code className="px-1 rounded bg-[var(--bg-surface)]">ALL_PROXY</code>）以及 Windows 系统代理设置。
            当前检测到：<strong className="font-mono text-ink ml-1">{settings?.proxy.effectiveProxyUrl || '未检测到系统代理（将使用直连）'}</strong>
          </div>
        )}

        {proxyMode === 'custom' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <Field label="协议" className="sm:col-span-3">
                <select
                  value={proxyProtocol}
                  onChange={(e) => setProxyProtocol(e.target.value as ProxyProtocol)}
                  className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink focus:outline-none focus:border-teal-500/60"
                >
                  <option value="http">http</option>
                  <option value="https">https</option>
                  <option value="socks5">socks5</option>
                  <option value="socks5h">socks5h (远程 DNS)</option>
                </select>
              </Field>
              <Field label="代理主机 (Host)" className="sm:col-span-6">
                <input
                  type="text"
                  value={proxyHost}
                  onChange={(e) => setProxyHost(e.target.value)}
                  placeholder="例如 127.0.0.1 或 proxy.lan"
                  className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-teal-500/60"
                />
              </Field>
              <Field label="端口 (Port)" className="sm:col-span-3">
                <input
                  type="number"
                  min={1}
                  max={65535}
                  value={proxyPort}
                  onChange={(e) => setProxyPort(e.target.value)}
                  placeholder="7890"
                  className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-teal-500/60"
                />
              </Field>
              <Field label="用户名（可选）" className="sm:col-span-6">
                <input
                  type="text"
                  value={proxyUsername}
                  onChange={(e) => setProxyUsername(e.target.value)}
                  placeholder="无需认证请留空"
                  className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-teal-500/60"
                />
              </Field>
              <Field label="密码（可选）" className="sm:col-span-6">
                <input
                  type="password"
                  value={proxyPassword}
                  onChange={(e) => setProxyPassword(e.target.value)}
                  placeholder={
                    settings?.proxy.hasPassword
                      ? `已保存 (${settings.proxy.passwordMasked})，留空不修改`
                      : '无需认证请留空'
                  }
                  className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-teal-500/60"
                />
              </Field>
            </div>
            <p className="text-[11.5px] text-ink-muted leading-relaxed">
              💡 推荐使用 <code className="px-1 rounded bg-[var(--bg-subtle)] font-mono">socks5h</code>：将域名交给代理端做远程 DNS 解析，避免本地 DNS 污染导致 V2EX / GitHub / OpenAI 连接超时。
            </p>
          </div>
        )}

        {proxyTestMsg && <InlineStatus ok={proxyTestMsg.ok} text={proxyTestMsg.text} />}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            onClick={() => {
              const parsedPort = Number(proxyPort);
              savePatch(
                'proxy',
                {
                  proxy: {
                    mode: proxyMode,
                    protocol: proxyProtocol,
                    host: proxyHost.trim(),
                    port: Number.isFinite(parsedPort) ? parsedPort : 0,
                    username: proxyUsername.trim(),
                    ...(proxyPassword.length > 0 ? { password: proxyPassword } : {}),
                  },
                },
                () => setProxyPassword('')
              );
            }}
            disabled={savingSection === 'proxy'}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            {savingSection === 'proxy' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            保存代理配置
          </button>
          <button
            onClick={handleTestProxy}
            disabled={savingSection === 'proxy-test'}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-hairline text-xs font-medium text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            {savingSection === 'proxy-test' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            测试代理连通性
          </button>
        </div>
      </section>
      )}

      {/* Edge Agent & Open Ingestion API */}
      {activeTab === 'edge' && (
      <section className="surface-card rounded-2xl p-5 space-y-4 animate-fade-in">
        <div className="flex items-center gap-2.5">
          <span className="h-8 w-8 rounded-xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
            <Terminal className="h-4.5 w-4.5" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-ink">边缘客户端 & 开放接入 API</h2>
            <p className="text-xs text-ink-muted">
              在 Windows / NAS 上运行 Edge Agent 代理访问 V2EX，或通过开放 API 写入 Agent 对话与微信记忆
            </p>
          </div>
        </div>

        {/* Edge Client Options: Desktop GUI (recommended) + Browser Extension + CLI */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/8 p-3.5 space-y-1.5 md:col-span-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                <Monitor className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                Windows 原生桌面版 GUI 客户端（推荐）
                <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-md bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30">
                  零额外运行时
                </span>
              </div>
              <code className="text-[11px] font-mono text-amber-800 dark:text-amber-300">
                apps/edge-desktop/dist/RecallEdge.exe
              </code>
            </div>
            <p className="text-[11.5px] text-ink-secondary leading-relaxed">
              原生 WPF 桌面应用，内置系统托盘、开机自启、<strong>独立网络代理</strong>（系统 / HTTP / SOCKS5 / SOCKS5h 含账号密码）、V2EX 多方式授权与<strong>彩色实时排查日志</strong>。新版已支持<strong>账号密码直连登录（含验证码 & 2FA）</strong>、<strong>剪贴板/cURL 智能导入</strong>、<strong>独立 Hub/V2EX 双状态检测</strong>和<strong>自定义图标</strong>。在仓库根目录运行 <code className="px-1 rounded bg-[var(--bg-surface)] font-mono">pnpm build:desktop</code> 即可编译生成。
            </p>
          </div>

          <div className="rounded-xl border border-hairline bg-[var(--bg-canvas)]/70 p-3 space-y-1 md:col-span-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
              <Puzzle className="h-3.5 w-3.5 text-sky-500" />
              Chrome / Edge 浏览器扩展
            </div>
            <p className="text-[11px] text-ink-muted leading-relaxed">
              直接复用浏览器已登录的 V2EX 会话（免复制 Cookie、免过 Cloudflare），并支持「一键留痕当前网页」。在 <code className="font-mono">edge://extensions</code> 加载解压缩目录 <code className="font-mono">apps/edge-extension</code> 即可使用。
            </p>
          </div>

          <div className="rounded-xl border border-hairline bg-[var(--bg-canvas)]/70 p-3 space-y-1">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
              <Terminal className="h-3.5 w-3.5 text-emerald-500" />
              命令行 CLI (NAS/Linux)
            </div>
            <p className="text-[11px] text-ink-muted leading-relaxed">
              支持无桌面环境长期守护运行，直接执行 <code className="font-mono">pnpm edge</code> 或下方命令。
            </p>
          </div>
        </div>

        {/* Auth token & live edge nodes */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3.5 py-2.5">
            <div className="min-w-0">
              <p className="text-[11px] text-ink-muted">Edge Auth Token</p>
              <code className="text-xs font-mono text-ink break-all">{edgeToken}</code>
            </div>
            <CopyButton value={edgeToken} label="复制 Token" />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-ink-secondary">
                在线边缘节点 ({syncStatus?.edgeNodes.length ?? 0})
              </span>
            </div>
            {(syncStatus?.edgeNodes.length ?? 0) === 0 ? (
              <p className="text-xs text-ink-muted rounded-xl border border-dashed border-hairline px-3.5 py-2.5">
                当前没有边缘节点在线。在可直连 V2EX 的电脑或 NAS 上运行下方命令即可上线：
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {syncStatus?.edgeNodes.map((node) => (
                  <div
                    key={node.nodeId}
                    className="rounded-xl border border-emerald-500/30 bg-emerald-500/8 px-3.5 py-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                        <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                        <span className="truncate">{node.name}</span>
                      </div>
                      <p className="text-[10.5px] font-mono text-ink-muted truncate mt-0.5">
                        {node.capabilities.join(', ')} · 心跳 {formatRelativeTime(node.lastHeartbeat)}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* One-line command */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11.5px] font-medium text-ink-secondary">
                一键启动 Edge Agent（Windows PowerShell / Linux / NAS）
              </span>
              <CopyButton value={edgeCmd} label="复制命令" />
            </div>
            <pre className="rounded-xl bg-[#17181c] text-[#e8e5df] p-3 text-[11.5px] font-mono whitespace-pre-wrap break-all border border-[#282b34] leading-relaxed">
              <code>{edgeCmd}</code>
            </pre>
          </div>
        </div>

        {/* Open Ingestion API */}
        <div className="pt-3 border-t border-hairline space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-secondary">
              <Webhook className="h-3.5 w-3.5 text-teal-500" />
              开放事件写入示例 (POST /api/ingest/events)
            </span>
            <CopyButton value={ingestCurl} label="复制 cURL" />
          </div>
          <p className="text-[11.5px] text-ink-muted leading-relaxed">
            支持任意自定义 <code className="px-1 rounded bg-[var(--bg-subtle)]">platform</code>（如 <code className="px-1 rounded bg-[var(--bg-subtle)]">agent_chat</code>、<code className="px-1 rounded bg-[var(--bg-subtle)]">wechat</code>）与 <code className="px-1 rounded bg-[var(--bg-subtle)]">groupKey</code> 自动聚合，多轮对话会合并为时间线中的一条可展开记录。
          </p>
          <pre className="rounded-xl bg-[#17181c] text-[#e8e5df] p-3 text-[11px] font-mono overflow-x-auto border border-[#282b34] leading-relaxed">
            <code>{ingestCurl}</code>
          </pre>
        </div>
      </section>
      )}

      {/* Data Management Tab */}
      {activeTab === 'data' && (
      <section className="surface-card rounded-2xl p-5 space-y-4 animate-fade-in">
        <div className="flex items-center gap-2.5">
          <span className="h-8 w-8 rounded-xl bg-rose-500/12 text-rose-600 dark:text-rose-400 flex items-center justify-center">
            <AlertTriangle className="h-4.5 w-4.5" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-ink">重置与清空记忆库</h2>
            <p className="text-xs text-ink-muted">
              彻底清理本地记忆与同步游标以便重新全量同步；所有平台凭据、AI 模型与代理配置将被安全保留
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div className="rounded-xl border border-hairline bg-[var(--bg-canvas)]/70 px-3.5 py-2.5">
            <p className="text-[11px] text-ink-muted">记忆总量</p>
            <p className="text-lg font-mono font-semibold text-ink mt-0.5">
              {(health?.totalMemories ?? 0).toLocaleString()}
            </p>
          </div>
          <div className="rounded-xl border border-hairline bg-[var(--bg-canvas)]/70 px-3.5 py-2.5">
            <p className="text-[11px] text-ink-muted">向量已索引</p>
            <p className="text-lg font-mono font-semibold text-ink mt-0.5">
              {(health?.embeddedCount ?? 0).toLocaleString()}
            </p>
          </div>
          <div className="rounded-xl border border-hairline bg-[var(--bg-canvas)]/70 px-3.5 py-2.5">
            <p className="text-[11px] text-ink-muted">同步记录批次</p>
            <p className="text-lg font-mono font-semibold text-ink mt-0.5">
              {(syncStatus?.runs.length ?? 0).toLocaleString()}
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-rose-500/25 bg-rose-500/6 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <p className="text-xs font-semibold text-rose-800 dark:text-rose-300">危险操作</p>
            <p className="text-[11.5px] text-ink-secondary">
              将停止正在运行的同步任务，并永久删除所有记忆、全文/向量索引及同步游标。
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setClearIncludeChats(true);
              setClearModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium transition-colors cursor-pointer shrink-0"
          >
            <Trash2 className="h-3.5 w-3.5" />
            清空所有记忆…
          </button>
        </div>
      </section>
      )}

      {/* Clear All Confirmation Modal */}
      {clearModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-stone-950/45 backdrop-blur-[2px] animate-fade-in"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !clearingAll) setClearModalOpen(false);
          }}
        >
          <div className="w-full max-w-md animate-scale-in rounded-2xl border border-hairline bg-[var(--bg-surface)] shadow-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-hairline flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-rose-700 dark:text-rose-400">
                <AlertTriangle className="h-4 w-4" />
                确认清空所有记忆？
              </div>
              <button
                type="button"
                disabled={clearingAll}
                onClick={() => setClearModalOpen(false)}
                className="p-1 rounded-lg text-ink-muted hover:text-ink hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-40"
                aria-label="关闭弹窗"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs leading-relaxed">
              <div className="rounded-xl bg-rose-500/8 border border-rose-500/20 p-3 space-y-1 text-ink-secondary">
                <p className="font-semibold text-rose-800 dark:text-rose-300">以下数据将被永久删除：</p>
                <ul className="list-disc pl-4 space-y-0.5">
                  <li>所有已同步的记忆与随手记（含个人批注）</li>
                  <li>FTS5 全文检索索引与向量索引</li>
                  <li>所有同步记录明细与增量同步游标</li>
                </ul>
              </div>

              <div className="rounded-xl bg-emerald-500/8 border border-emerald-500/20 p-3 space-y-1 text-ink-secondary">
                <p className="font-semibold text-emerald-800 dark:text-emerald-300">以下配置将 100% 保留：</p>
                <p>GitHub / V2EX 授权、AI 与向量供应商、网络代理及 Edge Auth Token。</p>
              </div>

              <label className="flex items-center gap-2 text-xs text-ink cursor-pointer select-none pt-0.5">
                <input
                  type="checkbox"
                  checked={clearIncludeChats}
                  onChange={(e) => setClearIncludeChats(e.target.checked)}
                  className="accent-rose-600 h-4 w-4"
                />
                同时清空 AI 追忆对话记录
              </label>
            </div>

            <div className="px-5 py-3 border-t border-hairline bg-[var(--bg-subtle)]/40 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={clearingAll}
                onClick={() => setClearModalOpen(false)}
                className="px-3.5 py-1.5 rounded-xl border border-hairline text-xs font-medium text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] cursor-pointer disabled:opacity-40"
              >
                取消
              </button>
              <button
                type="button"
                disabled={clearingAll}
                onClick={handleClearAll}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium cursor-pointer disabled:opacity-60"
              >
                {clearingAll && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                确认彻底清空
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function StatCard({
  label,
  value,
  hint,
  icon,
  highlight,
  onClick,
}: {
  label: string;
  value: number;
  hint: string;
  icon: React.ReactNode;
  highlight?: string;
  onClick?: () => void;
}) {
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="surface-card rounded-2xl p-4 space-y-1.5 text-left transition-all hover:border-amber-500/50 hover:shadow-xs cursor-pointer group w-full"
      >
        <div className="flex items-center justify-between text-xs text-ink-muted">
          <span className="group-hover:text-ink transition-colors">{label}</span>
          {icon}
        </div>
        <div className="flex items-baseline gap-2">
          <div className="text-2xl font-semibold font-mono tracking-tight text-ink tabular-nums">
            {value.toLocaleString()}
          </div>
          {highlight && (
            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-md bg-sky-500/12 text-sky-700 dark:text-sky-300 border border-sky-500/25">
              {highlight}
            </span>
          )}
        </div>
        <p className="text-[11px] text-ink-muted group-hover:text-amber-700 dark:group-hover:text-amber-400 transition-colors truncate">
          {hint}
        </p>
      </button>
    );
  }

  return (
    <div className="surface-card rounded-2xl p-4 space-y-1.5">
      <div className="flex items-center justify-between text-xs text-ink-muted">
        <span>{label}</span>
        {icon}
      </div>
      <div className="text-2xl font-semibold font-mono tracking-tight text-ink tabular-nums">
        {value.toLocaleString()}
      </div>
      <p className="text-[11px] text-ink-muted truncate">{hint}</p>
    </div>
  );
}

function Field({
  label,
  children,
  className = '',
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label className={`block space-y-1.5 ${className}`}>
      <span className="text-[11.5px] font-medium text-ink-secondary">{label}</span>
      {children}
    </label>
  );
}

function ActiveSyncBanner({
  activeRun,
  queuedRun,
  stoppingRunId,
  onStop,
  onQueue,
}: {
  activeRun: SyncRunRecord | null;
  queuedRun: SyncRunRecord | null;
  stoppingRunId: string | null;
  onStop: (runId: string) => void;
  onQueue?: () => void;
}) {
  return (
    <div className="space-y-2">
      {activeRun && (
        <div className="rounded-xl border border-sky-500/30 bg-sky-500/8 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-sky-900 dark:text-sky-200">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-500 shrink-0" />
            <span className="font-medium">
              正在{activeRun.mode === 'full' ? '全量' : '增量'}同步
            </span>
            <span className="font-mono text-[11.5px] opacity-90">
              拉取 {activeRun.itemsFetched} · +{activeRun.itemsAdded} 新增 · ~{activeRun.itemsUpdated} 更新
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {onQueue && (
              <button
                type="button"
                onClick={onQueue}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300 text-[11px] font-medium hover:bg-amber-500/20 cursor-pointer"
              >
                <ListPlus className="h-3 w-3" />
                加入排队
              </button>
            )}
            <button
              type="button"
              onClick={() => onStop(activeRun.id)}
              disabled={stoppingRunId === activeRun.id}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-medium cursor-pointer disabled:opacity-60"
            >
              {stoppingRunId === activeRun.id ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Square className="h-2.5 w-2.5 fill-current" />
              )}
              停止同步
            </button>
          </div>
        </div>
      )}

      {queuedRun && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/8 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200">
            <Hourglass className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>
              已有一个{queuedRun.mode === 'full' ? '全量' : '增量'}任务<strong>排队等待中</strong>（前序完成后自动开始）
            </span>
          </div>
          <button
            type="button"
            onClick={() => onStop(queuedRun.id)}
            disabled={stoppingRunId === queuedRun.id}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-[11px] font-medium hover:bg-rose-500/20 cursor-pointer disabled:opacity-60"
          >
            {stoppingRunId === queuedRun.id ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Square className="h-2.5 w-2.5 fill-current" />
            )}
            取消排队
          </button>
        </div>
      )}
    </div>
  );
}

function formatIntervalPreview(minutes: number): string {
  const m = Math.max(1, Math.min(10080, Math.floor(minutes || 1)));
  if (m % 1440 === 0) return `每 ${m / 1440} 天增量同步一次`;
  if (m % 60 === 0) return `每 ${m / 60} 小时增量同步一次`;
  if (m > 60) {
    const h = Math.floor(m / 60);
    const rem = m % 60;
    return `每 ${h} 小时 ${rem} 分钟增量同步一次`;
  }
  return `每 ${m} 分钟增量同步一次`;
}

const INTERVAL_PRESETS = [
  { minutes: 15, label: '15 分钟' },
  { minutes: 30, label: '30 分钟' },
  { minutes: 60, label: '1 小时' },
  { minutes: 240, label: '4 小时' },
  { minutes: 360, label: '6 小时' },
  { minutes: 1440, label: '24 小时' },
];

const CRON_PRESETS = [
  { value: '0 * * * *', label: '每小时' },
  { value: '0 */4 * * *', label: '每 4 小时' },
  { value: '0 */6 * * *', label: '每 6 小时' },
  { value: '0 4 * * *', label: '每天 04:00' },
];

function SyncScheduleField({
  mode,
  onModeChange,
  intervalMinutes,
  onIntervalMinutesChange,
  cron,
  onCronChange,
  accent = 'amber',
}: {
  mode: SyncScheduleMode;
  onModeChange: (m: SyncScheduleMode) => void;
  intervalMinutes: number;
  onIntervalMinutesChange: (v: number) => void;
  cron: string;
  onCronChange: (v: string) => void;
  accent?: 'amber' | 'sky';
}) {
  const focusCls = accent === 'sky' ? 'focus:border-sky-500/60' : 'focus:border-amber-500/60';
  const activePillCls =
    accent === 'sky'
      ? 'bg-sky-500/15 border-sky-500/45 text-sky-800 dark:text-sky-300'
      : 'bg-amber-500/15 border-amber-500/45 text-amber-800 dark:text-amber-300';

  return (
    <div className="rounded-xl border border-hairline bg-[var(--bg-canvas)]/70 p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11.5px] font-medium text-ink-secondary">定时同步策略</span>
        <div className="inline-flex rounded-lg border border-hairline bg-[var(--bg-surface)] p-0.5 gap-0.5">
          <button
            type="button"
            onClick={() => onModeChange('interval')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
              mode === 'interval'
                ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900'
                : 'text-ink-secondary hover:text-ink'
            }`}
          >
            固定间隔（每 X 分钟）
          </button>
          <button
            type="button"
            onClick={() => onModeChange('cron')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
              mode === 'cron'
                ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900'
                : 'text-ink-secondary hover:text-ink'
            }`}
          >
            Cron 表达式
          </button>
        </div>
      </div>

      {mode === 'interval' ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-secondary">
            <span>每</span>
            <input
              type="number"
              min={1}
              max={10080}
              value={intervalMinutes}
              onChange={(e) => {
                const raw = Number(e.target.value);
                if (Number.isNaN(raw)) return;
                onIntervalMinutesChange(Math.max(1, Math.min(10080, Math.floor(raw))));
              }}
              aria-label="同步间隔分钟数"
              className={`w-24 rounded-lg border border-hairline bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-mono text-ink text-center focus:outline-none ${focusCls}`}
            />
            <span>分钟执行一次</span>
            <span className="ml-auto text-[11px] text-ink-muted font-medium">
              {formatIntervalPreview(intervalMinutes)}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {INTERVAL_PRESETS.map((p) => {
              const active = intervalMinutes === p.minutes;
              return (
                <button
                  key={p.minutes}
                  type="button"
                  onClick={() => onIntervalMinutesChange(p.minutes)}
                  className={`px-2 py-0.5 rounded-md text-[11px] border transition-colors cursor-pointer ${
                    active
                      ? activePillCls
                      : 'border-hairline bg-[var(--bg-surface)] text-ink-secondary hover:text-ink'
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <input
            type="text"
            value={cron}
            onChange={(e) => onCronChange(e.target.value)}
            placeholder={accent === 'sky' ? '0 */4 * * *' : '0 */6 * * *'}
            className={`w-full rounded-lg border border-hairline bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-mono text-ink placeholder:text-ink-muted focus:outline-none ${focusCls}`}
          />
          <div className="flex flex-wrap gap-1.5">
            {CRON_PRESETS.map((p) => {
              const active = cron.trim() === p.value;
              return (
                <button
                  key={p.value}
                  type="button"
                  onClick={() => onCronChange(p.value)}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] border transition-colors cursor-pointer ${
                    active
                      ? activePillCls
                      : 'border-hairline bg-[var(--bg-surface)] text-ink-secondary hover:text-ink'
                  }`}
                >
                  <span>{p.label}</span>
                  <code className="font-mono text-[10px] opacity-70">{p.value}</code>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function InlineStatus({ ok, text }: { ok: boolean; text: string }) {
  return (
    <div
      className={`rounded-xl px-3 py-2 text-xs flex items-center gap-2 border ${
        ok
          ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-800 dark:text-emerald-300'
          : 'bg-rose-500/10 border-rose-500/25 text-rose-800 dark:text-rose-300'
      }`}
    >
      {ok ? (
        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
      ) : (
        <AlertCircle className="h-4 w-4 shrink-0 text-rose-500" />
      )}
      <span className="break-words">{text}</span>
    </div>
  );
}
