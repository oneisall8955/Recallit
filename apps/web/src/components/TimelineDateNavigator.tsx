import { useMemo, useState } from 'react';
import { Calendar, ChevronDown, ChevronUp, RotateCcw, SlidersHorizontal } from 'lucide-react';
import type { TimelineBucketCount } from '@recall/shared';
import {
  ACTION_OPTIONS,
  computeQuickPreset,
  getMonthRange,
  getYearRange,
  pad2,
  PLATFORM_OPTIONS,
  type QuickPresetId,
} from '../lib/meta';

interface TimelineDateNavigatorProps {
  availableYears: number[];
  selectedYear: number | null;
  selectedMonth: number | null;
  fromDate: string;
  toDate: string;
  monthBuckets: TimelineBucketCount[];
  dayBuckets: TimelineBucketCount[];
  selectedPlatforms: string[];
  selectedActions: string[];
  totalCount: number;
  loading: boolean;
  onSelectYear: (year: number | null) => void;
  onSelectMonth: (month: number | null) => void;
  onDateRangeChange: (from: string, to: string, clearSelection?: boolean) => void;
  onApplyPreset: (preset: QuickPresetId) => void;
  onTogglePlatform: (platform: string) => void;
  onToggleAction: (action: string) => void;
  onClearAll: () => void;
}

const PRESETS: Array<{ id: QuickPresetId; label: string }> = [
  { id: 'today', label: '今天' },
  { id: '7d', label: '近 7 天' },
  { id: '30d', label: '近 30 天' },
  { id: 'month', label: '本月' },
  { id: 'year', label: '今年' },
  { id: 'all', label: '全部时间' },
];

const WEEKDAY_SHORT = ['一', '二', '三', '四', '五', '六', '日'];

export function TimelineDateNavigator({
  availableYears,
  selectedYear,
  selectedMonth,
  fromDate,
  toDate,
  monthBuckets,
  dayBuckets,
  selectedPlatforms,
  selectedActions,
  totalCount,
  loading,
  onSelectYear,
  onSelectMonth,
  onDateRangeChange,
  onApplyPreset,
  onTogglePlatform,
  onToggleAction,
  onClearAll,
}: TimelineDateNavigatorProps) {
  const [showFilters, setShowFilters] = useState(true);
  const [rangeAnchor, setRangeAnchor] = useState<string | null>(null);

  const hasAnyFilter = Boolean(
    selectedYear || fromDate || toDate || selectedPlatforms.length > 0 || selectedActions.length > 0
  );

  // Determine which year to visualize in the 12-month strip
  const visualYear = selectedYear ?? (availableYears[0] ?? new Date().getFullYear());

  // Build 12-month counts map from monthBuckets
  const monthCounts = useMemo(() => {
    const map = new Map<number, { count: number; byPlatform: Record<string, number> }>();
    for (let m = 1; m <= 12; m++) {
      map.set(m, { count: 0, byPlatform: {} });
    }
    for (const b of monthBuckets) {
      if (b.date.startsWith(`${visualYear}-`)) {
        const m = Number(b.date.slice(5, 7));
        if (m >= 1 && m <= 12) {
          map.set(m, { count: b.count, byPlatform: b.byPlatform ?? {} });
        }
      }
    }
    return map;
  }, [monthBuckets, visualYear]);

  const maxMonthCount = useMemo(() => {
    let max = 0;
    monthCounts.forEach((v) => {
      if (v.count > max) max = v.count;
    });
    return max;
  }, [monthCounts]);

  // Build day counts map when a month is selected
  const dayCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of dayBuckets) {
      map.set(b.date, b.count);
    }
    return map;
  }, [dayBuckets]);

  const maxDayCount = useMemo(() => {
    let max = 0;
    dayCounts.forEach((v) => {
      if (v > max) max = v;
    });
    return max;
  }, [dayCounts]);

  // Calendar grid cells for selectedYear + selectedMonth
  const calendarData = useMemo(() => {
    if (!selectedYear || !selectedMonth) return null;
    const { days } = getMonthRange(selectedYear, selectedMonth);
    const firstDayJs = new Date(selectedYear, selectedMonth - 1, 1).getDay(); // 0=Sun..6=Sat
    const leadingBlanks = (firstDayJs + 6) % 7; // Monday-first
    const cells: Array<{ date: string; day: number; count: number } | null> = [];
    for (let i = 0; i < leadingBlanks; i++) cells.push(null);
    for (let d = 1; d <= days; d++) {
      const dateStr = `${selectedYear}-${pad2(selectedMonth)}-${pad2(d)}`;
      cells.push({ date: dateStr, day: d, count: dayCounts.get(dateStr) ?? 0 });
    }
    return { cells, days };
  }, [selectedYear, selectedMonth, dayCounts]);

  const handleDayClick = (dateStr: string) => {
    if (!rangeAnchor) {
      // Single day selection, ready for second click to create a range
      setRangeAnchor(dateStr);
      onDateRangeChange(dateStr, dateStr);
    } else if (rangeAnchor === dateStr) {
      // Clicking the same day again resets to the whole month
      setRangeAnchor(null);
      if (selectedYear && selectedMonth) {
        const mr = getMonthRange(selectedYear, selectedMonth);
        onDateRangeChange(mr.from, mr.to);
      }
    } else {
      const [start, end] = rangeAnchor < dateStr ? [rangeAnchor, dateStr] : [dateStr, rangeAnchor];
      setRangeAnchor(null);
      onDateRangeChange(start, end);
    }
  };

  const activePresetId = useMemo<QuickPresetId | null>(() => {
    if (!fromDate && !toDate && !selectedYear) return 'all';
    for (const p of PRESETS) {
      if (p.id === 'all') continue;
      const r = computeQuickPreset(p.id);
      if (r.from === fromDate && r.to === toDate) return p.id;
    }
    return null;
  }, [fromDate, toDate, selectedYear]);

  return (
    <section className="surface-card rounded-2xl p-3.5 sm:p-4 space-y-3.5 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
      {/* Row 1: Year Pills + Quick Presets + Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted mr-1">
            <Calendar className="h-3.5 w-3.5" />
            年份
          </span>
          <button
            onClick={() => {
              setRangeAnchor(null);
              onSelectYear(null);
            }}
            className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              selectedYear === null && !fromDate && !toDate
                ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900'
                : 'bg-[var(--bg-subtle)] text-ink-secondary hover:text-ink'
            }`}
          >
            全部
          </button>
          {availableYears.map((yr) => {
            const isSelected = selectedYear === yr;
            return (
              <button
                key={yr}
                onClick={() => {
                  setRangeAnchor(null);
                  if (isSelected && selectedMonth === null) {
                    onSelectYear(null);
                  } else {
                    onSelectYear(yr);
                  }
                }}
                className={`px-2.5 py-1 rounded-lg text-xs font-mono font-medium transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900'
                    : 'bg-[var(--bg-subtle)] text-ink-secondary hover:text-ink'
                }`}
              >
                {yr}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[11px] text-ink-muted font-mono tabular-nums">
            {loading ? '检索中…' : `共 ${totalCount.toLocaleString()} 条`}
          </span>
          {hasAnyFilter && (
            <button
              onClick={() => {
                setRangeAnchor(null);
                onClearAll();
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              重置
            </button>
          )}
          <button
            onClick={() => setShowFilters((v) => !v)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-ink-secondary hover:text-ink bg-[var(--bg-subtle)] transition-colors cursor-pointer"
          >
            <SlidersHorizontal className="h-3 w-3" />
            筛选
            {showFilters ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
        </div>
      </div>

      {/* Row 2: 12-Month Interactive Activity Strip */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[11px] text-ink-muted px-0.5">
          <span>
            <span className="font-mono font-medium text-ink-secondary">{visualYear}</span> 年月度活动密度
            {selectedMonth ? ` · 已聚焦 ${selectedMonth} 月` : ' · 点击任意月份展开日历'}
          </span>
          {selectedMonth !== null && (
            <button
              onClick={() => {
                setRangeAnchor(null);
                onSelectMonth(null);
                const yrRange = getYearRange(visualYear);
                onDateRangeChange(yrRange.from, yrRange.to);
              }}
              className="text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
            >
              查看整年
            </button>
          )}
        </div>
        <div className="grid grid-cols-6 sm:grid-cols-12 gap-1.5">
          {Array.from({ length: 12 }, (_, idx) => {
            const month = idx + 1;
            const info = monthCounts.get(month) ?? { count: 0, byPlatform: {} };
            const pct = maxMonthCount > 0 ? Math.max(info.count > 0 ? 18 : 0, Math.round((info.count / maxMonthCount) * 100)) : 0;
            const active = selectedYear === visualYear && selectedMonth === month;

            return (
              <button
                key={month}
                onClick={() => {
                  setRangeAnchor(null);
                  if (active) {
                    onSelectMonth(null);
                    const yrRange = getYearRange(visualYear);
                    onDateRangeChange(yrRange.from, yrRange.to);
                  } else {
                    if (selectedYear !== visualYear) onSelectYear(visualYear);
                    onSelectMonth(month);
                  }
                }}
                title={`${visualYear}年${month}月 · ${info.count} 条记录`}
                className={`group flex flex-col items-center gap-1 rounded-xl border px-1.5 py-2 transition-all cursor-pointer ${
                  active
                    ? 'border-amber-500/60 bg-amber-500/10 dark:bg-amber-500/15 shadow-xs'
                    : info.count > 0
                    ? 'border-hairline bg-[var(--bg-canvas)]/70 hover:border-[var(--border-strong)] hover:bg-[var(--bg-subtle)]/70'
                    : 'border-hairline/60 bg-transparent hover:bg-[var(--bg-subtle)]/40 opacity-65 hover:opacity-100'
                }`}
              >
                <div className="w-full h-7 flex items-end justify-center">
                  <div
                    className={`w-full max-w-[20px] rounded-t-md transition-all duration-300 ${
                      active
                        ? 'bg-amber-500'
                        : info.count > 0
                        ? 'bg-stone-700/75 group-hover:bg-amber-500/80 dark:bg-stone-300/70 dark:group-hover:bg-amber-400'
                        : 'bg-[var(--border-hairline)] h-[3px]'
                    }`}
                    style={info.count > 0 ? { height: `${pct}%` } : undefined}
                  />
                </div>
                <span
                  className={`text-[11px] leading-none font-medium ${
                    active ? 'text-amber-700 dark:text-amber-300' : 'text-ink-secondary'
                  }`}
                >
                  {month}月
                </span>
                <span
                  className={`text-[10px] leading-none font-mono tabular-nums ${
                    active
                      ? 'text-amber-700/80 dark:text-amber-300/80'
                      : info.count > 0
                      ? 'text-ink-muted'
                      : 'text-ink-muted/50'
                  }`}
                >
                  {info.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Expandable Day Strip / Mini Calendar Heatmap when a month is selected */}
      {calendarData && selectedYear && selectedMonth && (
        <div className="rounded-xl border border-hairline bg-[var(--bg-canvas)]/70 p-3 space-y-2 animate-fade-in">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="font-medium text-ink-secondary">
              {selectedYear}年{selectedMonth}月 日历热力图
              <span className="text-ink-muted font-normal ml-1.5">
                {rangeAnchor
                  ? `已选起点 ${rangeAnchor.slice(5)}，再点一天选区间（同天取消）`
                  : '点击单日筛选，连续点击两天选择日期区间'}
              </span>
            </span>
            {fromDate && toDate && (
              <span className="font-mono text-[10.5px] px-2 py-0.5 rounded-md bg-amber-500/12 text-amber-800 dark:text-amber-300 border border-amber-500/25">
                {fromDate === toDate ? fromDate : `${fromDate} ~ ${toDate}`}
              </span>
            )}
          </div>

          <div className="grid grid-cols-7 gap-1 text-center">
            {WEEKDAY_SHORT.map((w) => (
              <div key={w} className="text-[10px] text-ink-muted py-0.5">
                {w}
              </div>
            ))}
            {calendarData.cells.map((cell, i) => {
              if (!cell) return <div key={`blank-${i}`} />;
              const inRange = Boolean(
                fromDate && toDate && cell.date >= fromDate && cell.date <= toDate
              );
              const isEdge = cell.date === fromDate || cell.date === toDate;
              const isSingleDayActive = fromDate === toDate && cell.date === fromDate;
              const intensity =
                cell.count === 0
                  ? 0
                  : maxDayCount <= 1
                  ? 2
                  : cell.count / maxDayCount >= 0.75
                  ? 4
                  : cell.count / maxDayCount >= 0.45
                  ? 3
                  : cell.count / maxDayCount >= 0.2
                  ? 2
                  : 1;

              const heatClass =
                isEdge || isSingleDayActive
                  ? 'bg-amber-500 text-white border-amber-600 font-semibold shadow-xs'
                  : inRange
                  ? 'bg-amber-500/20 text-amber-900 dark:text-amber-200 border-amber-500/35'
                  : intensity === 0
                  ? 'bg-[var(--bg-surface)] text-ink-muted border-hairline hover:border-[var(--border-strong)]'
                  : intensity === 1
                  ? 'bg-emerald-500/15 text-ink border-emerald-500/25 hover:border-emerald-500/60'
                  : intensity === 2
                  ? 'bg-emerald-500/30 text-ink border-emerald-500/35 hover:border-emerald-500/70'
                  : intensity === 3
                  ? 'bg-emerald-500/50 text-emerald-950 dark:text-white border-emerald-500/50'
                  : 'bg-emerald-600 text-white border-emerald-700';

              return (
                <button
                  key={cell.date}
                  onClick={() => handleDayClick(cell.date)}
                  title={`${cell.date} · ${cell.count} 条记录`}
                  className={`h-8 rounded-lg border text-[11px] font-mono tabular-nums flex flex-col items-center justify-center transition-all cursor-pointer ${heatClass} ${
                    rangeAnchor === cell.date ? 'ring-2 ring-amber-400/70' : ''
                  }`}
                >
                  <span className="leading-none">{cell.day}</span>
                  {cell.count > 0 && (
                    <span
                      className={`text-[9px] leading-none mt-0.5 ${
                        isEdge || intensity === 4 ? 'opacity-90' : 'opacity-65'
                      }`}
                    >
                      {cell.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Collapsible Date Range Inputs, Quick Presets & Platform/Action Chips */}
      {showFilters && (
        <div className="pt-2.5 border-t border-hairline space-y-2.5">
          {/* Quick Presets + Explicit YYYY-MM-DD Range */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {PRESETS.map((preset) => {
                const active = activePresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    onClick={() => {
                      setRangeAnchor(null);
                      onApplyPreset(preset.id);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[11.5px] font-medium border transition-colors cursor-pointer ${
                      active
                        ? 'bg-amber-500/12 border-amber-500/40 text-amber-800 dark:text-amber-300'
                        : 'bg-transparent border-hairline text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)]/70'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <label className="inline-flex items-center gap-1.5 text-ink-muted">
                <span className="text-[11px] shrink-0">开始</span>
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => {
                    setRangeAnchor(null);
                    onDateRangeChange(e.target.value, toDate, true);
                  }}
                  aria-label="开始日期"
                  className="rounded-lg border border-hairline bg-[var(--bg-canvas)] px-2 py-1 text-[11.5px] font-mono text-ink focus:outline-none focus:border-amber-500/60"
                />
              </label>
              <span className="text-ink-muted">~</span>
              <label className="inline-flex items-center gap-1.5 text-ink-muted">
                <span className="text-[11px] shrink-0">结束</span>
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => {
                    setRangeAnchor(null);
                    onDateRangeChange(fromDate, e.target.value, true);
                  }}
                  aria-label="结束日期"
                  className="rounded-lg border border-hairline bg-[var(--bg-canvas)] px-2 py-1 text-[11.5px] font-mono text-ink focus:outline-none focus:border-amber-500/60"
                />
              </label>
            </div>
          </div>

          {/* Platform & Action Chips */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-ink-muted mr-0.5">平台</span>
              <button
                onClick={() => selectedPlatforms.forEach((p) => onTogglePlatform(p))}
                className={`px-2 py-0.5 rounded-full text-[11.5px] border transition-colors cursor-pointer ${
                  selectedPlatforms.length === 0
                    ? 'bg-stone-900 text-white border-stone-900 dark:bg-stone-100 dark:text-stone-900 dark:border-stone-100'
                    : 'border-hairline text-ink-secondary hover:text-ink'
                }`}
              >
                全部
              </button>
              {PLATFORM_OPTIONS.map((p) => {
                const active = selectedPlatforms.includes(p.id);
                return (
                  <button
                    key={p.id}
                    onClick={() => onTogglePlatform(p.id)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11.5px] border transition-colors cursor-pointer ${
                      active
                        ? p.chipActiveClass
                        : 'border-hairline text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)]/60'
                    }`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${p.dotClass}`} />
                    {p.label}
                  </button>
                );
              })}
            </div>

            <div className="hidden sm:block h-4 w-px bg-[var(--border-hairline)]" />

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-ink-muted mr-0.5">动作</span>
              {ACTION_OPTIONS.map((a) => {
                const active = selectedActions.includes(a.id);
                return (
                  <button
                    key={a.id}
                    onClick={() => onToggleAction(a.id)}
                    className={`px-2 py-0.5 rounded-full text-[11.5px] border transition-colors cursor-pointer ${
                      active
                        ? 'bg-stone-900 text-white border-stone-900 dark:bg-stone-100 dark:text-stone-900 dark:border-stone-100'
                        : 'border-hairline text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)]/60'
                    }`}
                  >
                    {a.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
