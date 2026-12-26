import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  History,
  RefreshCw,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Clock,
  ExternalLink,
  Star,
  Bookmark,
  MessageSquare,
  Heart,
  PenLine,
  Bot,
  MessageCircle,
  Layers,
  ChevronRight,
  Database,
  Square,
  Hourglass,
  Ban,
} from 'lucide-react';
import type { SyncRunItemRecord, SyncRunRecord } from '@recall/shared';
import { api } from '../lib/api';
import { formatDateTimeFull, formatDurationMs, getActionVisual, getPlatformMeta, pad2 } from '../lib/meta';

interface SyncHistoryViewProps {
  refreshToken: number;
  onSelectMemory: (id: string) => void;
  onError: (msg: string) => void;
}

const CONNECTOR_LABELS: Record<string, { label: string; dotClass: string }> = {
  github: { label: 'GitHub Stars', dotClass: 'bg-amber-500' },
  github_star: { label: 'GitHub Stars', dotClass: 'bg-amber-500' },
  v2ex: { label: 'V2EX', dotClass: 'bg-sky-500' },
  agent_chat: { label: 'Agent 对话', dotClass: 'bg-teal-500' },
  wechat: { label: '微信', dotClass: 'bg-emerald-500' },
  ingest: { label: '边缘推送', dotClass: 'bg-indigo-500' },
  note: { label: '随手记', dotClass: 'bg-indigo-500' },
};

export function getConnectorDisplay(connector: string) {
  const key = connector.toLowerCase();
  return (
    CONNECTOR_LABELS[key] ?? {
      label: connector,
      dotClass: 'bg-stone-500',
    }
  );
}

function getModeLabel(mode: SyncRunRecord['mode']) {
  switch (mode) {
    case 'incremental':
      return '增量';
    case 'full':
      return '全量';
    case 'edge':
      return '边缘推送';
    default:
      return mode;
  }
}

function getStatusMeta(status: SyncRunRecord['status']) {
  switch (status) {
    case 'success':
      return {
        label: '成功',
        pillClass:
          'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/25',
      };
    case 'error':
      return {
        label: '失败',
        pillClass: 'bg-rose-500/12 text-rose-700 dark:text-rose-400 border-rose-500/25',
      };
    case 'running':
      return {
        label: '同步中',
        pillClass: 'bg-sky-500/12 text-sky-700 dark:text-sky-400 border-sky-500/30',
      };
    case 'queued':
      return {
        label: '排队等待中',
        pillClass: 'bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/30',
      };
    case 'cancelled':
      return {
        label: '已停止',
        pillClass: 'bg-stone-500/12 text-stone-600 dark:text-stone-300 border-stone-400/30',
      };
  }
}

function StatusIcon({ status }: { status: SyncRunRecord['status'] }) {
  switch (status) {
    case 'success':
      return <CheckCircle2 className="h-3 w-3" />;
    case 'error':
      return <AlertCircle className="h-3 w-3" />;
    case 'running':
      return <Loader2 className="h-3 w-3 animate-spin" />;
    case 'queued':
      return <Hourglass className="h-3 w-3" />;
    case 'cancelled':
      return <Ban className="h-3 w-3" />;
  }
}

function formatRunTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function ItemActionIcon({ item }: { item: SyncRunItemRecord }) {
  const visual = getActionVisual({
    source: item.source,
    platform: item.platform,
    action: item.action,
    counterpart: null,
  });
  switch (visual.kind) {
    case 'github_star':
      return <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-500/80" />;
    case 'v2ex_favorite':
      return <Bookmark className="h-3.5 w-3.5 text-sky-500 fill-sky-500/80" />;
    case 'v2ex_reply':
      return <MessageSquare className="h-3.5 w-3.5 text-emerald-500" />;
    case 'v2ex_thank':
      return <Heart className="h-3.5 w-3.5 text-rose-500 fill-rose-500/80" />;
    case 'agent_chat':
      return <Bot className="h-3.5 w-3.5 text-teal-500" />;
    case 'wechat':
      return <MessageCircle className="h-3.5 w-3.5 text-emerald-500" />;
    case 'note':
      return <PenLine className="h-3.5 w-3.5 text-indigo-500" />;
    default:
      return <Layers className="h-3.5 w-3.5 text-stone-500" />;
  }
}

export function SyncHistoryView({
  refreshToken,
  onSelectMemory,
  onError,
}: SyncHistoryViewProps) {
  const [runs, setRuns] = useState<SyncRunRecord[]>([]);
  const [connectors, setConnectors] = useState<string[]>([]);
  const [selectedConnector, setSelectedConnector] = useState<string>('');
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [selectedRun, setSelectedRun] = useState<SyncRunRecord | null>(null);
  const [items, setItems] = useState<SyncRunItemRecord[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [stoppingId, setStoppingId] = useState<string | null>(null);

  const loadRuns = useCallback(
    async (connectorFilter: string, silent = false) => {
      if (!silent) setLoadingRuns(true);
      try {
        const res = await api.getSyncRuns({
          connector: connectorFilter || undefined,
          limit: 60,
          offset: 0,
        });
        setRuns(res.runs);
        setConnectors(res.connectors);
        setSelectedRunId((prev) => {
          if (prev && res.runs.some((r) => r.id === prev)) return prev;
          return res.runs[0]?.id ?? null;
        });
      } catch (err) {
        if (!silent) onError(err instanceof Error ? err.message : '加载同步记录失败');
      } finally {
        if (!silent) setLoadingRuns(false);
      }
    },
    [onError]
  );

  const loadDetail = useCallback(
    async (runId: string, silent = false) => {
      if (!silent) setLoadingDetail(true);
      try {
        const res = await api.getSyncRunDetail(runId);
        setSelectedRun(res.run);
        setItems(res.items);
      } catch (err) {
        if (!silent) onError(err instanceof Error ? err.message : '加载批次明细失败');
      } finally {
        if (!silent) setLoadingDetail(false);
      }
    },
    [onError]
  );

  useEffect(() => {
    loadRuns(selectedConnector);
  }, [loadRuns, selectedConnector, refreshToken]);

  useEffect(() => {
    if (!selectedRunId) {
      setSelectedRun(null);
      setItems([]);
      return;
    }
    loadDetail(selectedRunId);
  }, [selectedRunId, loadDetail, refreshToken]);

  const hasActiveRun = useMemo(
    () => runs.some((r) => r.status === 'running' || r.status === 'queued'),
    [runs]
  );

  // Auto-poll while any run is running or queued
  useEffect(() => {
    if (!hasActiveRun) return;
    const timer = setInterval(() => {
      loadRuns(selectedConnector, true);
      if (selectedRunId) {
        loadDetail(selectedRunId, true);
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [hasActiveRun, loadRuns, loadDetail, selectedConnector, selectedRunId]);

  const handleStopRun = async (e: React.MouseEvent | null, runId: string) => {
    e?.stopPropagation();
    if (stoppingId) return;
    setStoppingId(runId);
    try {
      const { run } = await api.stopSyncRun(runId);
      setRuns((prev) => prev.map((r) => (r.id === run.id ? run : r)));
      if (selectedRunId === run.id) {
        setSelectedRun(run);
        loadDetail(run.id, true);
      }
      loadRuns(selectedConnector, true);
    } catch (err) {
      onError(err instanceof Error ? err.message : '停止同步任务失败');
    } finally {
      setStoppingId(null);
    }
  };

  const filterOptions = useMemo(() => {
    const merged = Array.from(new Set(connectors));
    return merged.map((id) => ({ id, ...getConnectorDisplay(id) }));
  }, [connectors]);

  const activeRun = selectedRun ?? runs.find((r) => r.id === selectedRunId) ?? null;

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7 space-y-5 pb-24 md:pb-10">
      {/* Header */}
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-ink">同步记录</h1>
            {hasActiveRun && (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-sky-500/12 text-sky-700 dark:text-sky-400 border border-sky-500/25">
                <Loader2 className="h-3 w-3 animate-spin" />
                实时刷新中
              </span>
            )}
          </div>
          <p className="text-sm text-ink-muted mt-0.5">
            按站点与批次追溯每次同步的时间、状态，以及该时刻新增或更新的每一条记忆明细
          </p>
        </div>
        <button
          onClick={() => loadRuns(selectedConnector)}
          disabled={loadingRuns}
          className="inline-flex items-center gap-1.5 rounded-xl border border-hairline bg-[var(--bg-surface)] hover:border-[var(--border-strong)] px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loadingRuns ? 'animate-spin' : ''}`} />
          刷新记录
        </button>
      </header>

      {/* Connector / Site Filter Pills */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          onClick={() => setSelectedConnector('')}
          className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
            selectedConnector === ''
              ? 'bg-stone-900 text-white border-stone-900 dark:bg-stone-100 dark:text-stone-900 dark:border-stone-100'
              : 'border-hairline bg-[var(--bg-surface)] text-ink-secondary hover:text-ink'
          }`}
        >
          全部来源
        </button>
        {filterOptions.map((opt) => {
          const active = selectedConnector === opt.id;
          return (
            <button
              key={opt.id}
              onClick={() => setSelectedConnector(opt.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                active
                  ? 'bg-amber-500/15 border-amber-500/45 text-amber-800 dark:text-amber-300'
                  : 'border-hairline bg-[var(--bg-surface)] text-ink-secondary hover:text-ink'
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${opt.dotClass}`} />
              {opt.label}
            </button>
          );
        })}
      </div>

      {/* Master-Detail Grid */}
      {loadingRuns && runs.length === 0 ? (
        <div className="surface-card rounded-2xl py-20 flex items-center justify-center gap-2 text-sm text-ink-muted">
          <Loader2 className="h-4 w-4 animate-spin text-amber-500" />
          正在加载同步历史…
        </div>
      ) : runs.length === 0 ? (
        <div className="surface-card rounded-2xl py-16 px-6 text-center space-y-2.5">
          <div className="mx-auto h-11 w-11 rounded-2xl bg-[var(--bg-subtle)] flex items-center justify-center text-ink-muted">
            <History className="h-5 w-5" />
          </div>
          <h3 className="text-sm font-semibold text-ink">暂无同步记录</h3>
          <p className="text-xs text-ink-muted max-w-md mx-auto leading-relaxed">
            触发一次 GitHub / V2EX 同步，或通过桌面端、浏览器插件与开放 API 推送事件后，这里会完整记录每次变更明细。
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Left: Sync Run List */}
          <div className="lg:col-span-5 space-y-2.5">
            {runs.map((run) => {
              const meta = getConnectorDisplay(run.connector);
              const selected = run.id === selectedRunId;
              const statusMeta = getStatusMeta(run.status);
              const isActive = run.status === 'running' || run.status === 'queued';

              return (
                <div
                  key={run.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedRunId(run.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedRunId(run.id);
                    }
                  }}
                  className={`w-full text-left rounded-2xl p-3.5 border transition-all cursor-pointer space-y-2 ${
                    selected
                      ? 'bg-[var(--bg-surface)] border-amber-500/60 shadow-sm ring-1 ring-amber-500/20'
                      : 'bg-[var(--bg-surface)] border-hairline hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={`h-2 w-2 rounded-full shrink-0 ${meta.dotClass}`} />
                      <span className="text-xs font-semibold text-ink truncate">{meta.label}</span>
                      <span className="text-[10.5px] px-1.5 py-0.5 rounded-md bg-[var(--bg-subtle)] text-ink-muted border border-hairline shrink-0">
                        {getModeLabel(run.mode)}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium border ${statusMeta.pillClass}`}
                      >
                        <StatusIcon status={run.status} />
                        {statusMeta.label}
                      </span>
                      {isActive && (
                        <button
                          type="button"
                          onClick={(e) => handleStopRun(e, run.id)}
                          disabled={stoppingId === run.id}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium border border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {stoppingId === run.id ? (
                            <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          ) : (
                            <Square className="h-2.5 w-2.5 fill-current" />
                          )}
                          {run.status === 'queued' ? '取消排队' : '停止'}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                    <span className="inline-flex items-center gap-1 text-ink-muted">
                      <Clock className="h-3 w-3" />
                      {formatRunTimestamp(run.startedAt)}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-emerald-600 dark:text-emerald-400">+{run.itemsAdded} 新增</span>
                      <span className="text-amber-600 dark:text-amber-400">~{run.itemsUpdated} 更新</span>
                      <span className="text-ink-muted">
                        {run.status === 'queued' ? '等待中' : formatDurationMs(run.startedAt, run.finishedAt)}
                      </span>
                    </div>
                  </div>

                  {run.error && (
                    <div
                      className={`rounded-lg px-2.5 py-1.5 text-[11px] line-clamp-2 break-words border ${
                        run.status === 'cancelled'
                          ? 'bg-stone-500/8 border-stone-400/25 text-ink-secondary'
                          : 'bg-rose-500/8 border-rose-500/20 text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      {run.error}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Right: Itemized Sync Detail Panel */}
          <div className="lg:col-span-7 surface-card rounded-2xl overflow-hidden lg:sticky lg:top-5">
            {!activeRun ? (
              <div className="py-16 text-center text-xs text-ink-muted">
                请从左侧选择一个同步批次查看明细。
              </div>
            ) : (
              <>
                <div className="px-5 py-4 border-b border-hairline bg-[var(--bg-elevated)]/60 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`h-2.5 w-2.5 rounded-full ${getConnectorDisplay(activeRun.connector).dotClass}`}
                      />
                      <h2 className="text-sm font-semibold text-ink">
                        {getConnectorDisplay(activeRun.connector).label} · {getModeLabel(activeRun.mode)}
                      </h2>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium border ${
                          getStatusMeta(activeRun.status).pillClass
                        }`}
                      >
                        <StatusIcon status={activeRun.status} />
                        {getStatusMeta(activeRun.status).label}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono text-ink-muted">
                        {formatRunTimestamp(activeRun.startedAt)}
                      </span>
                      {(activeRun.status === 'running' || activeRun.status === 'queued') && (
                        <button
                          type="button"
                          onClick={() => handleStopRun(null, activeRun.id)}
                          disabled={stoppingId === activeRun.id}
                          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-medium bg-rose-600 hover:bg-rose-700 text-white transition-colors cursor-pointer disabled:opacity-60"
                        >
                          {stoppingId === activeRun.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Square className="h-3 w-3 fill-current" />
                          )}
                          {activeRun.status === 'queued' ? '取消排队' : '停止同步'}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs text-ink-secondary">
                    <span className="inline-flex items-center gap-1">
                      <Database className="h-3.5 w-3.5 text-ink-muted" />
                      拉取 <strong className="font-mono text-ink">{activeRun.itemsFetched}</strong>
                    </span>
                    <span className="text-emerald-600 dark:text-emerald-400 font-mono">
                      +{activeRun.itemsAdded} 新增
                    </span>
                    <span className="text-amber-600 dark:text-amber-400 font-mono">
                      ~{activeRun.itemsUpdated} 更新
                    </span>
                    <span className="text-ink-muted font-mono">
                      耗时 {activeRun.status === 'queued' ? '排队中' : formatDurationMs(activeRun.startedAt, activeRun.finishedAt)}
                    </span>
                  </div>

                  {activeRun.error && (
                    <div
                      className={`rounded-xl px-3 py-2 text-xs flex items-start gap-2 border ${
                        activeRun.status === 'cancelled'
                          ? 'bg-stone-500/8 border-stone-400/25 text-ink-secondary'
                          : 'bg-rose-500/10 border-rose-500/25 text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      {activeRun.status === 'cancelled' ? (
                        <Ban className="h-4 w-4 shrink-0 mt-0.5 text-stone-500" />
                      ) : (
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                      )}
                      <span className="break-words">{activeRun.error}</span>
                    </div>
                  )}
                </div>

                <div className="max-h-[calc(100vh-260px)] overflow-y-auto divide-y divide-[var(--border-hairline)]">
                  {loadingDetail && items.length === 0 ? (
                    <div className="py-14 flex items-center justify-center gap-2 text-xs text-ink-muted">
                      <Loader2 className="h-4 w-4 animate-spin text-amber-500" />
                      正在读取本次同步明细…
                    </div>
                  ) : items.length === 0 ? (
                    <div className="py-14 px-6 text-center space-y-1">
                      <p className="text-sm font-medium text-ink">
                        {activeRun.status === 'queued'
                          ? '该任务正在排队等待前序同步完成'
                          : activeRun.status === 'running'
                          ? '同步正在进行中，明细将实时写入…'
                          : '该批次没有记录到单条明细'}
                      </p>
                      <p className="text-xs text-ink-muted">
                        {activeRun.status === 'queued' || activeRun.status === 'running'
                          ? '你可以随时点击右上角按钮停止或取消。'
                          : '可能是增量检查后无新增数据，或该同步发生在启用明细记录之前。'}
                      </p>
                    </div>
                  ) : (
                    items.map((item) => {
                      const platformMeta = getPlatformMeta(item.platform);
                      const isAdded = item.changeType === 'added';
                      const canOpen = Boolean(item.memoryId);

                      return (
                        <div
                          key={item.id}
                          role={canOpen ? 'button' : undefined}
                          tabIndex={canOpen ? 0 : undefined}
                          onClick={() => item.memoryId && onSelectMemory(item.memoryId)}
                          onKeyDown={(e) => {
                            if (item.memoryId && (e.key === 'Enter' || e.key === ' ')) {
                              e.preventDefault();
                              onSelectMemory(item.memoryId);
                            }
                          }}
                          className={`px-5 py-3.5 flex items-start gap-3 transition-colors ${
                            canOpen
                              ? 'hover:bg-[var(--bg-subtle)]/55 cursor-pointer group'
                              : 'opacity-85'
                          }`}
                        >
                          <div className="h-7 w-7 rounded-lg bg-[var(--bg-subtle)] border border-hairline flex items-center justify-center shrink-0 mt-0.5">
                            <ItemActionIcon item={item} />
                          </div>

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`text-[10.5px] font-medium px-1.5 py-0.5 rounded-md border ${
                                  isAdded
                                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border-emerald-500/25'
                                    : 'bg-amber-500/12 text-amber-700 dark:text-amber-400 border-amber-500/25'
                                }`}
                              >
                                {isAdded ? '新增' : '更新'}
                              </span>
                              <span
                                className={`text-[10.5px] px-1.5 py-0.5 rounded-full border ${platformMeta.badgeClass}`}
                              >
                                {platformMeta.shortLabel} · {item.action}
                              </span>
                              <span className="text-[10.5px] font-mono text-ink-muted">
                                发生于 {formatDateTimeFull(item.occurredAt)}
                              </span>
                            </div>

                            <p className="text-[13.5px] font-medium text-ink leading-snug group-hover:text-amber-800 dark:group-hover:text-amber-300 transition-colors break-words">
                              {item.title}
                            </p>
                          </div>

                          <div className="flex items-center gap-1 shrink-0 mt-1">
                            {item.url && (
                              <a
                                href={item.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="p-1 rounded-md text-ink-muted hover:text-amber-600 dark:hover:text-amber-400"
                                title="打开原文"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                            )}
                            {canOpen && (
                              <ChevronRight className="h-4 w-4 text-ink-muted group-hover:text-ink transition-colors" />
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
