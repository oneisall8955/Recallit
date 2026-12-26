import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Star,
  Bookmark,
  MessageSquare,
  Heart,
  PenLine,
  Bot,
  MessageCircle,
  Sparkles,
  ExternalLink,
  Loader2,
  Plus,
  ChevronDown,
  ChevronUp,
  Layers,
  StickyNote,
} from 'lucide-react';
import type { MemoryRecord, TimelineBucketCount } from '@recall/shared';
import { api } from '../lib/api';
import {
  computeQuickPreset,
  extractUrls,
  formatDateGroupHeader,
  formatStarCount,
  formatTimeHHmm,
  getActionVisual,
  getMonthRange,
  getPlatformMeta,
  getYearRange,
  LANGUAGE_COLORS,
  toLocalDateKey,
  type QuickPresetId,
} from '../lib/meta';
import { TimelineDateNavigator } from './TimelineDateNavigator';
import { ActivityHeatmapCard, type HeatmapPeriod } from './ActivityHeatmapCard';
import { MarkdownRenderer } from './MarkdownRenderer';

interface TimelineViewProps {
  refreshToken: number;
  onSelectMemory: (id: string) => void;
  onNoteCreated: (item: MemoryRecord) => void;
  onGoSettings: () => void;
  onError: (msg: string) => void;
}

const PAGE_SIZE = 40;

function ActionNodeIcon({ kind }: { kind: ReturnType<typeof getActionVisual>['kind'] }) {
  switch (kind) {
    case 'github_star':
      return <Star className="h-3.5 w-3.5 fill-current" />;
    case 'v2ex_favorite':
      return <Bookmark className="h-3.5 w-3.5 fill-current" />;
    case 'v2ex_reply':
      return <MessageSquare className="h-3.5 w-3.5" />;
    case 'v2ex_thank':
      return <Heart className="h-3.5 w-3.5 fill-current" />;
    case 'note':
      return <PenLine className="h-3.5 w-3.5" />;
    case 'agent_chat':
      return <Bot className="h-3.5 w-3.5" />;
    case 'wechat':
      return <MessageCircle className="h-3.5 w-3.5" />;
    default:
      return <Layers className="h-3.5 w-3.5" />;
  }
}

function renderTraceWithLinks(text: string) {
  const regex = /(https?:\/\/[^\s<>)"'\]，。！？；：]+)/g;
  const parts = text.split(regex);
  return parts.map((part, i) => {
    if (/^https?:\/\//.test(part)) {
      const display = part.replace(/^https?:\/\/(www\.)?/, '').slice(0, 56);
      return (
        <a
          key={i}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="inline-flex items-center gap-0.5 text-amber-700 dark:text-amber-400 underline decoration-amber-500/40 hover:decoration-current break-all"
        >
          {display}
          {part.length > 64 ? '…' : ''}
          <ExternalLink className="h-2.5 w-2.5 shrink-0 inline" />
        </a>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

export function TimelineView({
  refreshToken,
  onSelectMemory,
  onNoteCreated,
  onGoSettings,
  onError,
}: TimelineViewProps) {
  const [items, setItems] = useState<MemoryRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [availableYears, setAvailableYears] = useState<number[]>([new Date().getFullYear()]);
  const [monthBuckets, setMonthBuckets] = useState<TimelineBucketCount[]>([]);
  const [dayBuckets, setDayBuckets] = useState<TimelineBucketCount[]>([]);
  const [heatmapPeriod, setHeatmapPeriod] = useState<HeatmapPeriod>('rolling');
  const [heatmapBuckets, setHeatmapBuckets] = useState<TimelineBucketCount[]>([]);
  const [heatmapLoading, setHeatmapLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  // Date & filter state
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const [selectedMonth, setSelectedMonth] = useState<number | null>(null);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>([]);
  const [selectedActions, setSelectedActions] = useState<string[]>([]);

  // Inline Quick Note bar
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [noteTags, setNoteTags] = useState('');
  const [noteSaving, setNoteSaving] = useState(false);

  const loadMonthBuckets = useCallback(
    async (yearForBuckets: number | null) => {
      try {
        const range = yearForBuckets ? getYearRange(yearForBuckets) : {};
        const res = await api.timeline({
          ...range,
          granularity: 'month',
          platforms: selectedPlatforms.length ? selectedPlatforms : undefined,
          actions: selectedActions.length ? selectedActions : undefined,
          limit: 1,
          offset: 0,
        });
        setMonthBuckets(res.buckets);
        if (res.availableYears.length > 0) setAvailableYears(res.availableYears);
      } catch {
        // non-fatal background bucket load
      }
    },
    [selectedPlatforms, selectedActions]
  );

  const loadTimeline = useCallback(
    async (offset = 0, append = false) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      try {
        const res = await api.timeline({
          from: fromDate || undefined,
          to: toDate || undefined,
          granularity: 'day',
          platforms: selectedPlatforms.length ? selectedPlatforms : undefined,
          actions: selectedActions.length ? selectedActions : undefined,
          limit: PAGE_SIZE,
          offset,
        });
        setItems((prev) => (append ? [...prev, ...res.items] : res.items));
        setTotal(res.total);
        if (res.availableYears.length > 0) {
          setAvailableYears(res.availableYears);
        }
        if (selectedYear && selectedMonth) {
          setDayBuckets(res.buckets);
        } else if (!append) {
          setDayBuckets(res.buckets);
        }
      } catch (err) {
        onError(err instanceof Error ? err.message : '加载时间线失败');
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [fromDate, toDate, selectedPlatforms, selectedActions, selectedYear, selectedMonth, onError]
  );

  // Load main feed whenever filters or refreshToken change
  useEffect(() => {
    loadTimeline(0, false);
  }, [loadTimeline, refreshToken]);

  // Load monthly distribution buckets for the active/latest year
  useEffect(() => {
    const visualYear = selectedYear ?? availableYears[0] ?? new Date().getFullYear();
    loadMonthBuckets(visualYear);
  }, [selectedYear, loadMonthBuckets, refreshToken]);

  // Dedicated day-bucket refresh for the whole selected month so the calendar heatmap stays populated even when a single day is clicked
  useEffect(() => {
    if (!selectedYear || !selectedMonth) return;
    const mr = getMonthRange(selectedYear, selectedMonth);
    api
      .timeline({
        from: mr.from,
        to: mr.to,
        granularity: 'day',
        platforms: selectedPlatforms.length ? selectedPlatforms : undefined,
        actions: selectedActions.length ? selectedActions : undefined,
        limit: 1,
        offset: 0,
      })
      .then((res) => setDayBuckets(res.buckets))
      .catch(() => {});
  }, [selectedYear, selectedMonth, selectedPlatforms, selectedActions, refreshToken]);

  // Dedicated heatmap fetch (independent of single-day fromDate/toDate selection)
  useEffect(() => {
    let cancelled = false;
    let pFrom: string;
    let pTo: string;
    if (heatmapPeriod === 'rolling') {
      const today = new Date();
      const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
      const start = new Date(end);
      start.setDate(start.getDate() - 364);
      pFrom = toLocalDateKey(start.toISOString());
      pTo = toLocalDateKey(end.toISOString());
    } else {
      const r = getYearRange(heatmapPeriod);
      pFrom = r.from;
      pTo = r.to;
    }

    setHeatmapLoading(true);
    api
      .timeline({
        from: pFrom,
        to: pTo,
        granularity: 'day',
        platforms: selectedPlatforms.length ? selectedPlatforms : undefined,
        actions: selectedActions.length ? selectedActions : undefined,
        limit: 1,
        offset: 0,
      })
      .then((res) => {
        if (cancelled) return;
        setHeatmapBuckets(res.buckets);
        if (res.availableYears.length > 0) setAvailableYears(res.availableYears);
      })
      .catch(() => {
        // non-fatal background heatmap load
      })
      .finally(() => {
        if (!cancelled) setHeatmapLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [heatmapPeriod, selectedPlatforms, selectedActions, refreshToken]);

  const handleSelectYear = (year: number | null) => {
    setSelectedYear(year);
    setSelectedMonth(null);
    setHeatmapPeriod(year === null ? 'rolling' : year);
    if (year === null) {
      setFromDate('');
      setToDate('');
    } else {
      const r = getYearRange(year);
      setFromDate(r.from);
      setToDate(r.to);
    }
  };

  const handleChangeHeatmapPeriod = (p: HeatmapPeriod) => {
    setHeatmapPeriod(p);
    if (p === 'rolling') {
      setSelectedYear(null);
      setSelectedMonth(null);
      setFromDate('');
      setToDate('');
    } else {
      setSelectedYear(p);
      setSelectedMonth(null);
      const r = getYearRange(p);
      setFromDate(r.from);
      setToDate(r.to);
    }
  };

  const selectedSingleDate = fromDate && fromDate === toDate ? fromDate : null;

  const handleSelectHeatmapDate = (date: string | null) => {
    if (date) {
      setFromDate(date);
      setToDate(date);
      const [y, m] = date.split('-').map(Number);
      if (y && m) {
        setSelectedYear(y);
        setSelectedMonth(m);
      }
    } else {
      setSelectedMonth(null);
      if (heatmapPeriod === 'rolling') {
        setSelectedYear(null);
        setFromDate('');
        setToDate('');
      } else {
        setSelectedYear(heatmapPeriod);
        const r = getYearRange(heatmapPeriod);
        setFromDate(r.from);
        setToDate(r.to);
      }
    }
  };

  const handleSelectMonth = (month: number | null) => {
    setSelectedMonth(month);
    const targetYear = selectedYear ?? availableYears[0] ?? new Date().getFullYear();
    if (month === null) {
      const yr = getYearRange(targetYear);
      setFromDate(yr.from);
      setToDate(yr.to);
    } else {
      setSelectedYear(targetYear);
      const mr = getMonthRange(targetYear, month);
      setFromDate(mr.from);
      setToDate(mr.to);
    }
  };

  const handleDateRangeChange = (from: string, to: string, clearSelection = false) => {
    setFromDate(from);
    setToDate(to);
    if (clearSelection) {
      setSelectedYear(null);
      setSelectedMonth(null);
    }
  };

  const handleApplyPreset = (preset: QuickPresetId) => {
    const r = computeQuickPreset(preset);
    setFromDate(r.from);
    setToDate(r.to);
    const now = new Date();
    if (preset === 'year') {
      setSelectedYear(now.getFullYear());
      setSelectedMonth(null);
    } else if (preset === 'month') {
      setSelectedYear(now.getFullYear());
      setSelectedMonth(now.getMonth() + 1);
    } else {
      setSelectedYear(null);
      setSelectedMonth(null);
    }
  };

  const handleTogglePlatform = (platform: string) => {
    setSelectedPlatforms((prev) =>
      prev.includes(platform) ? prev.filter((p) => p !== platform) : [...prev, platform]
    );
  };

  const handleToggleAction = (action: string) => {
    setSelectedActions((prev) =>
      prev.includes(action) ? prev.filter((a) => a !== action) : [...prev, action]
    );
  };

  const handleClearAll = () => {
    setSelectedYear(null);
    setSelectedMonth(null);
    setFromDate('');
    setToDate('');
    setSelectedPlatforms([]);
    setSelectedActions([]);
  };

  const handleInlineNoteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteText.trim() || noteSaving) return;
    setNoteSaving(true);
    try {
      const tags = noteTags
        .split(/[,，\s]+/)
        .map((t) => t.trim().replace(/^#/, ''))
        .filter(Boolean);
      const { item } = await api.createNote({
        content: noteText.trim(),
        tags: tags.length ? tags : undefined,
      });
      setNoteText('');
      setNoteTags('');
      setNoteOpen(false);
      onNoteCreated(item);
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存随手记失败');
    } finally {
      setNoteSaving(false);
    }
  };

  // Group items by local YYYY-MM-DD
  const groupedDays = useMemo(() => {
    const groups: Array<{ dateKey: string; items: MemoryRecord[] }> = [];
    const map = new Map<string, MemoryRecord[]>();
    for (const item of items) {
      const key = toLocalDateKey(item.occurredAt);
      let list = map.get(key);
      if (!list) {
        list = [];
        map.set(key, list);
        groups.push({ dateKey: key, items: list });
      }
      list.push(item);
    }
    return groups;
  }, [items]);

  const hasMore = items.length < total;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7 space-y-5 pb-24 md:pb-10">
      {/* Page Header */}
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">行为时间线</h1>
          <p className="text-sm text-ink-muted mt-0.5">
            按年、月、日回看你的 GitHub Star、V2EX 互动痕迹、随手记与多端记忆流
          </p>
        </div>
        <button
          onClick={() => setNoteOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-xl border border-hairline bg-[var(--bg-surface)] hover:border-[var(--border-strong)] px-3 py-1.5 text-xs font-medium text-ink transition-colors cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5 text-indigo-500" />
          快速记录
          {noteOpen ? <ChevronUp className="h-3.5 w-3.5 text-ink-muted" /> : <ChevronDown className="h-3.5 w-3.5 text-ink-muted" />}
        </button>
      </header>

      {/* Collapsible Inline Quick Note Bar */}
      {noteOpen && (
        <form
          onSubmit={handleInlineNoteSubmit}
          className="surface-card rounded-2xl p-3.5 space-y-2.5 animate-scale-in"
        >
          <textarea
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            rows={3}
            autoFocus
            placeholder="记下此刻的想法、看到的链接或项目灵感（支持 Markdown，Ctrl+Enter 保存）…"
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') handleInlineNoteSubmit(e);
            }}
            className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60 resize-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <input
              type="text"
              value={noteTags}
              onChange={(e) => setNoteTags(e.target.value)}
              placeholder="可选标签（空格或逗号分隔）"
              className="flex-1 min-w-[160px] rounded-lg border border-hairline bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setNoteOpen(false)}
                className="px-2.5 py-1.5 rounded-lg text-xs text-ink-secondary hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                收起
              </button>
              <button
                type="submit"
                disabled={!noteText.trim() || noteSaving}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 disabled:opacity-50 cursor-pointer"
              >
                {noteSaving && <Loader2 className="h-3 w-3 animate-spin" />}
                写入时间线
              </button>
            </div>
          </div>
        </form>
      )}

      {/* GitHub-style 2D / 3D Activity Heatmap */}
      <ActivityHeatmapCard
        buckets={heatmapBuckets}
        availableYears={availableYears}
        period={heatmapPeriod}
        onChangePeriod={handleChangeHeatmapPeriod}
        selectedDate={selectedSingleDate}
        onSelectDate={handleSelectHeatmapDate}
        loading={heatmapLoading}
      />

      {/* Signature Year / Month / Day Range Navigator */}
      <TimelineDateNavigator
        availableYears={availableYears}
        selectedYear={selectedYear}
        selectedMonth={selectedMonth}
        fromDate={fromDate}
        toDate={toDate}
        monthBuckets={monthBuckets}
        dayBuckets={dayBuckets}
        selectedPlatforms={selectedPlatforms}
        selectedActions={selectedActions}
        totalCount={total}
        loading={loading}
        onSelectYear={handleSelectYear}
        onSelectMonth={handleSelectMonth}
        onDateRangeChange={handleDateRangeChange}
        onApplyPreset={handleApplyPreset}
        onTogglePlatform={handleTogglePlatform}
        onToggleAction={handleToggleAction}
        onClearAll={handleClearAll}
      />

      {/* Active Range Indicator Banner */}
      {(fromDate || toDate) && (
        <div className="flex items-center justify-between px-1 text-xs text-ink-secondary">
          <span className="inline-flex items-center gap-2">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
            当前范围：
            <span className="font-mono font-medium text-ink">
              {fromDate || '最早'} ~ {toDate || '至今'}
            </span>
          </span>
        </div>
      )}

      {/* Main Feed */}
      {loading ? (
        <div className="flex flex-col items-center justify-center py-20 text-sm text-ink-muted gap-2.5">
          <Loader2 className="h-5 w-5 animate-spin text-amber-500" />
          <span>正在梳理时间线…</span>
        </div>
      ) : groupedDays.length === 0 ? (
        <div className="surface-card rounded-2xl py-16 px-6 text-center space-y-3">
          <div className="mx-auto h-11 w-11 rounded-2xl bg-[var(--bg-subtle)] flex items-center justify-center text-ink-muted">
            <Layers className="h-5 w-5" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-ink">当前条件下没有记录</h3>
            <p className="text-xs text-ink-muted max-w-md mx-auto leading-relaxed">
              你可以放宽日期或平台筛选条件，或者前往「设置与同步」接入 GitHub Stars / V2EX / 开放事件 API，也可以先记一条随手记。
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 pt-2">
            <button
              onClick={handleClearAll}
              className="px-3.5 py-1.5 rounded-lg border border-hairline text-xs font-medium text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] cursor-pointer"
            >
              清空筛选
            </button>
            <button
              onClick={onGoSettings}
              className="px-3.5 py-1.5 rounded-lg bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 text-xs font-medium cursor-pointer"
            >
              去配置同步源
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-7">
          {groupedDays.map((group) => (
            <div key={group.dateKey} className="space-y-3">
              {/* Sticky Date Group Header */}
              <div className="sticky top-[52px] md:top-0 z-10 py-2 bg-[var(--bg-canvas)]/92 backdrop-blur-md flex items-center justify-between border-b border-hairline/70">
                <h2 className="text-[13.5px] font-semibold text-ink tracking-tight">
                  {formatDateGroupHeader(group.dateKey)}
                </h2>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-ink-secondary border border-hairline">
                  {group.items.length} 个动作
                </span>
              </div>

              {/* Vertical Rail & Events */}
              <div className="relative pl-12 sm:pl-[92px] space-y-3.5">
                {/* Rail line */}
                <div
                  className="absolute top-3 bottom-3 left-[18px] sm:left-[68px] w-px bg-[var(--border-hairline)]"
                  aria-hidden="true"
                />

                {group.items.map((item) => {
                  const visual = getActionVisual(item);
                  const platformMeta = getPlatformMeta(item.platform);
                  const time = formatTimeHHmm(item.occurredAt);
                  const lang = typeof item.rawMeta?.language === 'string' ? item.rawMeta.language : null;
                  const stars = formatStarCount(item.rawMeta?.stars ?? item.rawMeta?.stargazers_count);
                  const nodeTitle =
                    typeof item.rawMeta?.nodeTitle === 'string'
                      ? item.rawMeta.nodeTitle
                      : typeof item.rawMeta?.node === 'string'
                      ? item.rawMeta.node
                      : null;
                  const traceUrls =
                    visual.kind === 'v2ex_thank' ? extractUrls(item.myTrace) : [];

                  return (
                    <article key={item.id} className="relative group">
                      {/* Time stamp (left of rail on desktop) */}
                      <span className="hidden sm:block absolute -left-[92px] top-3.5 w-[46px] text-right text-[11px] font-mono text-ink-muted tabular-nums">
                        {time}
                      </span>

                      {/* Color-coded node on rail */}
                      <div
                        className={`absolute -left-[44px] sm:-left-[38px] top-2.5 h-7 w-7 rounded-full flex items-center justify-center transition-transform group-hover:scale-105 ${visual.nodeClass}`}
                      >
                        <ActionNodeIcon kind={visual.kind} />
                      </div>

                      {/* Event Card */}
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => onSelectMemory(item.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onSelectMemory(item.id);
                          }
                        }}
                        className="surface-card rounded-2xl p-4 transition-all hover:border-[var(--border-strong)] hover:shadow-sm cursor-pointer space-y-2.5"
                      >
                        {/* Top Metadata Row */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className={`text-xs font-semibold ${visual.labelClass}`}>
                              {visual.verb}
                            </span>
                            <span className="sm:hidden text-[10.5px] font-mono text-ink-muted">
                              {time}
                            </span>
                            {visual.kind === 'github_star' && lang && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-ink-secondary">
                                <span
                                  className="h-2 w-2 rounded-full"
                                  style={{ backgroundColor: LANGUAGE_COLORS[lang] ?? '#94a3b8' }}
                                />
                                {lang}
                              </span>
                            )}
                            {visual.kind === 'github_star' && stars && (
                              <span className="inline-flex items-center gap-0.5 text-[11px] font-mono text-amber-700 dark:text-amber-400 bg-amber-500/10 px-1.5 py-0.5 rounded-md">
                                ★ {stars}
                              </span>
                            )}
                            {nodeTitle && (
                              <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-ink-secondary border border-hairline">
                                {nodeTitle}
                              </span>
                            )}
                            {(visual.kind === 'agent_chat' ||
                              visual.kind === 'wechat' ||
                              visual.kind === 'custom') && (
                              <span
                                className={`text-[10.5px] px-2 py-0.5 rounded-full border font-medium ${platformMeta.badgeClass}`}
                              >
                                {item.platform} · {item.action}
                              </span>
                            )}
                          </div>

                          {item.url && (
                            <a
                              href={item.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="opacity-65 hover:opacity-100 text-ink-muted hover:text-amber-600 dark:hover:text-amber-400 p-1 rounded-md transition-opacity"
                              title="打开外部链接"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          )}
                        </div>

                        {/* Title */}
                        <h3 className="text-[15px] font-semibold text-ink leading-snug group-hover:text-amber-800 dark:group-hover:text-amber-300 transition-colors">
                          {item.title}
                        </h3>

                        {/* V2EX Thanked Reply Highlight Card */}
                        {visual.kind === 'v2ex_thank' && item.myTrace && (
                          <div className="rounded-xl border border-rose-200/80 dark:border-rose-500/25 bg-rose-50/75 dark:bg-rose-500/8 px-3.5 py-2.5 space-y-1.5">
                            <p className="text-[11px] font-medium text-rose-700/90 dark:text-rose-300/90">
                              被感谢的回复{item.counterpart ? ` · @${item.counterpart}` : ''}
                            </p>
                            <p className="text-[13px] leading-relaxed text-ink whitespace-pre-wrap break-words">
                              {renderTraceWithLinks(item.myTrace)}
                            </p>
                            {traceUrls.length > 0 && (
                              <div className="flex flex-wrap gap-1.5 pt-0.5">
                                {traceUrls.map((u) => (
                                  <a
                                    key={u}
                                    href={u}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="inline-flex items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded-md bg-white/80 dark:bg-stone-900/60 border border-rose-200/70 dark:border-rose-500/25 text-rose-800 dark:text-rose-200 hover:border-rose-400"
                                  >
                                    <ExternalLink className="h-2.5 w-2.5" />
                                    {u.replace(/^https?:\/\/(github\.com\/|www\.)?/, '').slice(0, 40)}
                                  </a>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        {/* V2EX Reply Callout */}
                        {visual.kind === 'v2ex_reply' && item.myTrace && (
                          <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-500/25 bg-emerald-50/65 dark:bg-emerald-500/8 px-3.5 py-2.5 space-y-1">
                            <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                              我当时的回复
                            </p>
                            <p className="text-[13px] leading-relaxed text-ink whitespace-pre-wrap break-words line-clamp-4">
                              {renderTraceWithLinks(item.myTrace)}
                            </p>
                          </div>
                        )}

                        {/* Generic myTrace for other platforms (e.g. agent_chat / wechat) */}
                        {visual.kind !== 'v2ex_thank' &&
                          visual.kind !== 'v2ex_reply' &&
                          item.myTrace && (
                            <div className="rounded-xl border border-hairline bg-[var(--bg-subtle)]/55 px-3 py-2 text-[12.5px] text-ink-secondary leading-relaxed line-clamp-3 whitespace-pre-wrap">
                              {item.myTrace}
                            </div>
                          )}

                        {/* AI Summary or Content Snippet */}
                        {visual.kind === 'note' && item.content ? (
                          <div className="relative max-h-48 overflow-hidden rounded-lg">
                            <MarkdownRenderer content={item.content} className="text-[13.5px]" />
                            {item.content.length > 260 && (
                              <div
                                className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-[var(--bg-surface)] to-transparent"
                                aria-hidden="true"
                              />
                            )}
                          </div>
                        ) : item.aiSummary ? (
                          <p className="text-[13px] text-ink-secondary leading-relaxed flex items-start gap-1.5">
                            <Sparkles className="h-3.5 w-3.5 text-amber-500 shrink-0 mt-1" />
                            <span className="line-clamp-3">{item.aiSummary}</span>
                          </p>
                        ) : (
                          item.content &&
                          visual.kind !== 'v2ex_thank' && (
                            <p className="text-[13px] text-ink-secondary leading-relaxed line-clamp-2 whitespace-pre-line">
                              {item.content.replace(/[#`*>`]+/g, '').trim()}
                            </p>
                          )
                        )}

                        {/* Personal User Note badge */}
                        {item.userNote && (
                          <div className="inline-flex items-start gap-1.5 rounded-lg bg-amber-500/10 border border-amber-500/20 px-2.5 py-1 text-[11.5px] text-amber-900 dark:text-amber-200 max-w-full">
                            <StickyNote className="h-3 w-3 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                            <span className="truncate">批注：{item.userNote}</span>
                          </div>
                        )}

                        {/* Tags */}
                        {item.aiTags.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            {item.aiTags.slice(0, 6).map((tag) => (
                              <span
                                key={tag}
                                className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-ink-muted border border-hairline/70"
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          ))}

          {/* Load More */}
          {hasMore && (
            <div className="flex justify-center pt-2">
              <button
                onClick={() => loadTimeline(items.length, true)}
                disabled={loadingMore}
                className="inline-flex items-center gap-2 rounded-xl border border-hairline bg-[var(--bg-surface)] hover:border-[var(--border-strong)] px-5 py-2 text-xs font-medium text-ink transition-colors cursor-pointer disabled:opacity-60"
              >
                {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                加载更多 ({items.length} / {total})
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
