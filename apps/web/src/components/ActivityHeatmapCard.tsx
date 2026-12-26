import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, Box, Grid3X3, RotateCcw, Loader2 } from 'lucide-react';
import type { TimelineBucketCount } from '@recall/shared';
import { getPlatformMeta, pad2 } from '../lib/meta';

export type HeatmapPeriod = 'rolling' | number;
type HeatmapViewMode = '2d' | '3d';
type HeatmapPaletteId = 'green' | 'blue' | 'amber' | 'violet';

interface ActivityHeatmapCardProps {
  buckets: TimelineBucketCount[];
  availableYears: number[];
  period: HeatmapPeriod;
  onChangePeriod: (p: HeatmapPeriod) => void;
  selectedDate: string | null;
  onSelectDate: (date: string | null) => void;
  loading?: boolean;
  dark?: boolean;
}

interface PaletteDef {
  id: HeatmapPaletteId;
  label: string;
  light: [string, string, string, string, string];
  dark: [string, string, string, string, string];
}

const PALETTES: PaletteDef[] = [
  {
    id: 'green',
    label: '绿色 · GitHub',
    light: ['#ebedf0', '#9be9a8', '#40c463', '#30a14e', '#216e39'],
    dark: ['#1e222a', '#0e4429', '#006d32', '#26a641', '#39d353'],
  },
  {
    id: 'blue',
    label: '蓝色 · 海洋',
    light: ['#ebedf0', '#bfdbfe', '#60a5fa', '#2563eb', '#1e40af'],
    dark: ['#1e222a', '#172554', '#1d4ed8', '#3b82f6', '#93c5fd'],
  },
  {
    id: 'amber',
    label: '琥珀 · 留痕',
    light: ['#eceae5', '#fde68a', '#fbbf24', '#d97706', '#92400e'],
    dark: ['#1f2126', '#451a03', '#b45309', '#f59e0b', '#fcd34d'],
  },
  {
    id: 'violet',
    label: '紫罗兰',
    light: ['#ebedf0', '#ddd6fe', '#a78bfa', '#7c3aed', '#4c1d95'],
    dark: ['#1e222a', '#2e1065', '#5b21b6', '#8b5cf6', '#c4b5fd'],
  },
];

const WEEKDAYS_FULL = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const num = parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function shadeHex(hex: string, factor: number): string {
  const [r, g, b] = hexToRgb(hex);
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const nr = clamp(r * factor);
  const ng = clamp(g * factor);
  const nb = clamp(b * factor);
  return `#${nr.toString(16).padStart(2, '0')}${ng.toString(16).padStart(2, '0')}${nb.toString(16).padStart(2, '0')}`;
}

function formatDateKeyLocal(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseDateKeyLocal(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function formatZhDate(dateStr: string): string {
  const d = parseDateKeyLocal(dateStr);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function formatZhDateWithWeekday(dateStr: string): string {
  const d = parseDateKeyLocal(dateStr);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAYS_FULL[d.getDay()] ?? ''}`;
}

function getLevel(count: number, maxCount: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  if (maxCount <= 1) return 2;
  const ratio = count / maxCount;
  if (ratio >= 0.75) return 4;
  if (ratio >= 0.45) return 3;
  if (ratio >= 0.2) return 2;
  return 1;
}

interface GridCell {
  date: string;
  count: number;
  byPlatform: Record<string, number>;
  inRange: boolean;
  month: number;
  day: number;
  level: 0 | 1 | 2 | 3 | 4;
}

interface HoverInfo {
  cell: GridCell;
  x: number;
  y: number;
}

function readStoredViewMode(): HeatmapViewMode {
  try {
    const v = localStorage.getItem('recall-heatmap-view');
    if (v === '2d' || v === '3d') return v;
  } catch {
    // ignore
  }
  return '2d';
}

function readStoredPalette(): HeatmapPaletteId {
  try {
    const v = localStorage.getItem('recall-heatmap-palette') as HeatmapPaletteId | null;
    if (v && PALETTES.some((p) => p.id === v)) return v;
  } catch {
    // ignore
  }
  return 'green';
}

export function ActivityHeatmapCard({
  buckets,
  availableYears,
  period,
  onChangePeriod,
  selectedDate,
  onSelectDate,
  loading = false,
  dark: darkProp,
}: ActivityHeatmapCardProps) {
  const [viewMode, setViewMode] = useState<HeatmapViewMode>(readStoredViewMode);
  const [paletteId, setPaletteId] = useState<HeatmapPaletteId>(readStoredPalette);
  const [observedDark, setObservedDark] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : false
  );
  const [hoverInfo, setHoverInfo] = useState<HoverInfo | null>(null);

  const cardRef = useRef<HTMLDivElement>(null);
  const scroll2dRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (darkProp !== undefined) return;
    const check = () => setObservedDark(document.documentElement.classList.contains('dark'));
    check();
    const obs = new MutationObserver(check);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, [darkProp]);

  const isDark = darkProp ?? observedDark;

  const changeViewMode = (mode: HeatmapViewMode) => {
    setViewMode(mode);
    setHoverInfo(null);
    try {
      localStorage.setItem('recall-heatmap-view', mode);
    } catch {
      // ignore
    }
  };

  const changePalette = (id: HeatmapPaletteId) => {
    setPaletteId(id);
    try {
      localStorage.setItem('recall-heatmap-palette', id);
    } catch {
      // ignore
    }
  };

  const paletteDef = useMemo(
    () => PALETTES.find((p) => p.id === paletteId) ?? PALETTES[0],
    [paletteId]
  );
  const colors = isDark ? paletteDef.dark : paletteDef.light;

  const bucketMap = useMemo(() => {
    const map = new Map<string, { count: number; byPlatform: Record<string, number> }>();
    for (const b of buckets) {
      map.set(b.date, { count: b.count, byPlatform: b.byPlatform ?? {} });
    }
    return map;
  }, [buckets]);

  // Build 53-week x 7-day grid (Monday-first: row 0 = Mon, row 6 = Sun)
  const grid = useMemo(() => {
    let rangeStart: Date;
    let rangeEnd: Date;

    if (period === 'rolling') {
      const today = new Date();
      rangeEnd = new Date(today.getFullYear(), today.getMonth(), today.getDate());
      rangeStart = new Date(rangeEnd);
      rangeStart.setDate(rangeStart.getDate() - 364);
    } else {
      rangeStart = new Date(period, 0, 1);
      rangeEnd = new Date(period, 11, 31);
    }

    const startKey = formatDateKeyLocal(rangeStart);
    const endKey = formatDateKeyLocal(rangeEnd);

    // Pad start backward to Monday
    const paddedStart = new Date(rangeStart);
    const startOffset = (paddedStart.getDay() + 6) % 7; // Mon=0..Sun=6
    paddedStart.setDate(paddedStart.getDate() - startOffset);

    // Pad end forward to Sunday
    const paddedEnd = new Date(rangeEnd);
    const endOffset = 6 - ((paddedEnd.getDay() + 6) % 7);
    paddedEnd.setDate(paddedEnd.getDate() + endOffset);

    let maxCount = 0;
    let activeDays = 0;
    let totalCount = 0;

    const rawDays: Array<{ date: string; d: Date; inRange: boolean; count: number; byPlatform: Record<string, number> }> = [];
    const cursor = new Date(paddedStart);
    while (cursor <= paddedEnd) {
      const key = formatDateKeyLocal(cursor);
      const inRange = key >= startKey && key <= endKey;
      const b = inRange ? bucketMap.get(key) : undefined;
      const count = b?.count ?? 0;
      if (inRange) {
        totalCount += count;
        if (count > 0) activeDays += 1;
        if (count > maxCount) maxCount = count;
      }
      rawDays.push({
        date: key,
        d: new Date(cursor),
        inRange,
        count,
        byPlatform: b?.byPlatform ?? {},
      });
      cursor.setDate(cursor.getDate() + 1);
    }

    const weeks: GridCell[][] = [];
    for (let i = 0; i < rawDays.length; i += 7) {
      const week = rawDays.slice(i, i + 7).map((item) => ({
        date: item.date,
        count: item.count,
        byPlatform: item.byPlatform,
        inRange: item.inRange,
        month: item.d.getMonth() + 1,
        day: item.d.getDate(),
        level: getLevel(item.count, maxCount),
      }));
      weeks.push(week);
    }

    // Month labels above columns where a new month begins
    const monthLabels: Array<{ col: number; label: string }> = [];
    let lastMonthKey = '';
    for (let col = 0; col < weeks.length; col++) {
      const firstInRange = weeks[col].find((c) => c.inRange);
      if (!firstInRange) continue;
      const monthKey = firstInRange.date.slice(0, 7);
      if (monthKey !== lastMonthKey) {
        // Avoid crowded label on first column if the next column starts a new month too
        const nextColHasDiffMonth =
          col === 0 &&
          weeks[1]?.some((c) => c.inRange && c.date.slice(0, 7) !== monthKey);
        if (!nextColHasDiffMonth) {
          monthLabels.push({ col, label: `${firstInRange.month}月` });
        }
        lastMonthKey = monthKey;
      }
    }

    return {
      weeks,
      monthLabels,
      maxCount,
      activeDays,
      totalCount,
      startKey,
      endKey,
    };
  }, [period, bucketMap]);

  // Auto-scroll 2D grid to right edge on mobile / initial render
  useEffect(() => {
    if (viewMode === '2d' && scroll2dRef.current) {
      scroll2dRef.current.scrollLeft = scroll2dRef.current.scrollWidth;
    }
  }, [viewMode, period]);

  const handleCellEnter = (cell: GridCell, e: React.MouseEvent<SVGElement>) => {
    if (!cell.inRange || !cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    setHoverInfo({
      cell,
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    });
  };

  const handleCellMove = (e: React.MouseEvent<SVGElement>) => {
    if (!cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    setHoverInfo((prev) =>
      prev ? { ...prev, x: e.clientX - rect.left, y: e.clientY - rect.top } : null
    );
  };

  // Selected day breakdown data
  const selectedDayInfo = useMemo(() => {
    if (!selectedDate) return null;
    const entry = bucketMap.get(selectedDate) ?? { count: 0, byPlatform: {} };
    const githubCount = entry.byPlatform.github ?? 0;
    const v2exCount = entry.byPlatform.v2ex ?? 0;
    const otherCount = Math.max(0, entry.count - githubCount - v2exCount);
    return {
      date: selectedDate,
      count: entry.count,
      byPlatform: entry.byPlatform,
      githubCount,
      v2exCount,
      otherCount,
    };
  }, [selectedDate, bucketMap]);

  // 2D SVG geometry
  const CELL = 12;
  const GAP = 3;
  const STEP = CELL + GAP;
  const LEFT_PAD = 24;
  const TOP_PAD = 20;
  const svg2dWidth = LEFT_PAD + grid.weeks.length * STEP + 2;
  const svg2dHeight = TOP_PAD + 7 * STEP + 2;

  // 3D Isometric SVG geometry
  const iso = useMemo(() => {
    const ux = 7.4;
    const uy = 3.9;
    const vx = 6.4;
    const vy = 3.5;
    const g = 0.11;
    const maxH = 46;
    const minActiveH = 8;
    const baseH = 2.5;

    const numWeeks = grid.weeks.length;
    const project = (u: number, v: number, z: number): [number, number] => [
      u * ux - v * vx,
      u * uy + v * vy - z,
    ];

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    const updateBounds = (pt: [number, number]) => {
      if (pt[0] < minX) minX = pt[0];
      if (pt[0] > maxX) maxX = pt[0];
      if (pt[1] < minY) minY = pt[1];
      if (pt[1] > maxY) maxY = pt[1];
    };

    // Include base corners + tallest headroom
    for (const [u, v, z] of [
      [0, 0, 0],
      [numWeeks, 0, 0],
      [0, 7, 0],
      [numWeeks, 7, 0],
      [0, 0, minActiveH + maxH + 14],
      [numWeeks, 0, minActiveH + maxH + 14],
      [0, 7, minActiveH + maxH + 14],
    ] as Array<[number, number, number]>) {
      updateBounds(project(u, v, z));
    }

    const padX = 24;
    const padTop = 22;
    const padBottom = 18;
    const originX = -minX + padX;
    const originY = -minY + padTop;
    const width = maxX - minX + padX * 2;
    const height = maxY - minY + padTop + padBottom;

    const toStr = (u: number, v: number, z: number) => {
      const [px, py] = project(u, v, z);
      return `${(originX + px).toFixed(1)},${(originY + py).toFixed(1)}`;
    };

    return {
      width,
      height,
      g,
      maxH,
      minActiveH,
      baseH,
      toStr,
    };
  }, [grid.weeks.length]);

  const tooltipLeft = hoverInfo
    ? Math.min(Math.max(12, hoverInfo.x + 14), Math.max(12, (cardRef.current?.clientWidth ?? 600) - 210))
    : 0;
  const tooltipTop = hoverInfo ? Math.max(12, hoverInfo.y - 84) : 0;

  return (
    <section
      ref={cardRef}
      className="surface-card relative rounded-2xl p-4 sm:p-5 space-y-4 shadow-[0_1px_2px_rgba(28,25,23,0.03)] overflow-visible"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <CalendarDays className="h-4 w-4 text-amber-600 dark:text-amber-400" />
            <h2 className="text-[15px] font-semibold text-ink tracking-tight">贡献热力图</h2>
            {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-ink-muted" />}
          </div>
          <p className="text-xs text-ink-muted">
            可用历史范围内的每日记忆与留痕活动（点击格子聚焦当日明细）。
          </p>
        </div>

        <select
          value={period === 'rolling' ? 'rolling' : String(period)}
          onChange={(e) => {
            const val = e.target.value;
            setHoverInfo(null);
            onChangePeriod(val === 'rolling' ? 'rolling' : Number(val));
          }}
          aria-label="热力图时间范围"
          className="rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-ink focus:outline-none focus:border-amber-500/60 cursor-pointer"
        >
          <option value="rolling">最近一年</option>
          {availableYears.map((yr) => (
            <option key={yr} value={String(yr)}>
              {yr} 年
            </option>
          ))}
        </select>
      </div>

      {/* Stats & 2D/3D Toggle Row */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="inline-flex rounded-xl border border-hairline bg-[var(--bg-canvas)] p-0.5">
          <button
            type="button"
            onClick={() => changeViewMode('2d')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer ${
              viewMode === '2d'
                ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
                : 'text-ink-secondary hover:text-ink border border-transparent'
            }`}
          >
            <Grid3X3 className="h-3.5 w-3.5" />
            2D
          </button>
          <button
            type="button"
            onClick={() => changeViewMode('3d')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer ${
              viewMode === '3d'
                ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
                : 'text-ink-secondary hover:text-ink border border-transparent'
            }`}
          >
            <Box className="h-3.5 w-3.5" />
            3D
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-ink font-mono tabular-nums">
              {grid.activeDays.toLocaleString()} 个活跃日
            </span>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] border border-hairline text-ink-secondary tabular-nums">
              共 {grid.totalCount.toLocaleString()} 条记录
            </span>
          </div>
          <span className="text-[11px] font-mono text-ink-muted tabular-nums">
            {formatZhDate(grid.startKey)} – {formatZhDate(grid.endKey)}
          </span>
        </div>
      </div>

      {/* Heatmap Canvas */}
      {viewMode === '2d' ? (
        <div
          ref={scroll2dRef}
          onMouseLeave={() => setHoverInfo(null)}
          className="overflow-x-auto pb-1 -mx-1 px-1"
        >
          <svg
            viewBox={`0 0 ${svg2dWidth} ${svg2dHeight}`}
            className="w-full min-w-[700px] h-auto block mx-auto select-none"
            role="img"
            aria-label="每日记忆贡献 2D 热力图"
          >
            {/* Month Labels */}
            {grid.monthLabels.map((m) => (
              <text
                key={`${m.col}-${m.label}`}
                x={LEFT_PAD + m.col * STEP}
                y={12}
                className="fill-[var(--text-muted)] text-[10px]"
              >
                {m.label}
              </text>
            ))}

            {/* Weekday Labels (Mon, Wed, Fri) */}
            {(
              [
                { row: 0, label: '一' },
                { row: 2, label: '三' },
                { row: 4, label: '五' },
              ] as const
            ).map((w) => (
              <text
                key={w.row}
                x={0}
                y={TOP_PAD + w.row * STEP + 9.5}
                className="fill-[var(--text-muted)] text-[10px]"
              >
                {w.label}
              </text>
            ))}

            {/* Cells */}
            {grid.weeks.map((week, col) =>
              week.map((cell, row) => {
                if (!cell.inRange) return null;
                const isSelected = selectedDate === cell.date;
                const isHovered = hoverInfo?.cell.date === cell.date;
                const x = LEFT_PAD + col * STEP;
                const y = TOP_PAD + row * STEP;
                return (
                  <rect
                    key={cell.date}
                    x={x}
                    y={y}
                    width={CELL}
                    height={CELL}
                    rx={2.5}
                    fill={colors[cell.level]}
                    stroke={
                      isSelected
                        ? isDark
                          ? '#f5f2eb'
                          : '#1c1917'
                        : isHovered
                        ? isDark
                          ? '#a8a59d'
                          : '#57534e'
                        : isDark
                        ? 'rgba(255,255,255,0.03)'
                        : 'rgba(28,25,23,0.04)'
                    }
                    strokeWidth={isSelected ? 1.8 : isHovered ? 1.1 : 0.7}
                    className="cursor-pointer transition-opacity"
                    onMouseEnter={(e) => handleCellEnter(cell, e)}
                    onMouseMove={handleCellMove}
                    onClick={() => onSelectDate(isSelected ? null : cell.date)}
                  />
                );
              })
            )}
          </svg>
        </div>
      ) : (
        <div
          onMouseLeave={() => setHoverInfo(null)}
          className="overflow-x-auto pb-1 -mx-1 px-1"
        >
          <svg
            viewBox={`0 0 ${iso.width.toFixed(1)} ${iso.height.toFixed(1)}`}
            className="w-full min-w-[560px] max-h-[340px] h-auto block mx-auto select-none"
            role="img"
            aria-label="每日记忆贡献 3D 等距天际线热力图"
          >
            {grid.weeks.map((week, u) =>
              week.map((cell, v) => {
                if (!cell.inRange) return null;
                const h =
                  cell.count > 0
                    ? iso.minActiveH + Math.round((cell.count / Math.max(1, grid.maxCount)) * iso.maxH)
                    : iso.baseH;
                const baseColor = colors[cell.level];
                const topColor = baseColor;
                const leftColor = shadeHex(baseColor, isDark ? 0.84 : 0.9);
                const rightColor = shadeHex(baseColor, isDark ? 0.68 : 0.8);

                const u0 = u + iso.g;
                const u1 = u + 1 - iso.g;
                const v0 = v + iso.g;
                const v1 = v + 1 - iso.g;

                const topPoints = [
                  iso.toStr(u0, v0, h),
                  iso.toStr(u1, v0, h),
                  iso.toStr(u1, v1, h),
                  iso.toStr(u0, v1, h),
                ].join(' ');

                // Left-front face (along v1 edge)
                const leftPoints = [
                  iso.toStr(u0, v1, h),
                  iso.toStr(u1, v1, h),
                  iso.toStr(u1, v1, 0),
                  iso.toStr(u0, v1, 0),
                ].join(' ');

                // Right-front face (along u1 edge)
                const rightPoints = [
                  iso.toStr(u1, v0, h),
                  iso.toStr(u1, v1, h),
                  iso.toStr(u1, v1, 0),
                  iso.toStr(u1, v0, 0),
                ].join(' ');

                const isSelected = selectedDate === cell.date;
                const isHovered = hoverInfo?.cell.date === cell.date;
                const strokeColor = isSelected
                  ? isDark
                    ? '#f5f2eb'
                    : '#1c1917'
                  : isHovered
                  ? isDark
                    ? 'rgba(245,242,235,0.8)'
                    : 'rgba(28,25,23,0.6)'
                  : isDark
                  ? 'rgba(0,0,0,0.22)'
                  : 'rgba(28,25,23,0.06)';
                const strokeW = isSelected ? 1.3 : isHovered ? 0.9 : 0.35;

                return (
                  <g
                    key={cell.date}
                    className="cursor-pointer"
                    onMouseEnter={(e) => handleCellEnter(cell, e)}
                    onMouseMove={handleCellMove}
                    onClick={() => onSelectDate(isSelected ? null : cell.date)}
                  >
                    <polygon points={leftPoints} fill={leftColor} stroke={strokeColor} strokeWidth={strokeW} strokeLinejoin="round" />
                    <polygon points={rightPoints} fill={rightColor} stroke={strokeColor} strokeWidth={strokeW} strokeLinejoin="round" />
                    <polygon points={topPoints} fill={topColor} stroke={strokeColor} strokeWidth={strokeW} strokeLinejoin="round" />
                  </g>
                );
              })
            )}
          </svg>
        </div>
      )}

      {/* Floating Tooltip */}
      {hoverInfo && (
        <div
          className="pointer-events-none absolute z-20 min-w-[172px] max-w-[220px] rounded-xl border border-hairline bg-[var(--bg-surface)] px-3 py-2 shadow-lg shadow-stone-950/15 dark:shadow-black/50 space-y-1 text-xs animate-fade-in"
          style={{ left: `${tooltipLeft}px`, top: `${tooltipTop}px` }}
        >
          <p className="font-medium text-ink leading-tight">
            {formatZhDateWithWeekday(hoverInfo.cell.date)}
          </p>
          <p className="font-mono text-[11.5px] font-semibold text-amber-700 dark:text-amber-400">
            {hoverInfo.cell.count} 条记忆
          </p>
          {Object.keys(hoverInfo.cell.byPlatform).length > 0 && (
            <div className="pt-1 border-t border-hairline/70 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[10.5px] text-ink-secondary">
              {Object.entries(hoverInfo.cell.byPlatform)
                .filter(([, cnt]) => cnt > 0)
                .sort((a, b) => b[1] - a[1])
                .map(([plat, cnt]) => {
                  const meta = getPlatformMeta(plat);
                  return (
                    <span key={plat} className="inline-flex items-center gap-1">
                      <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
                      <span>{meta.shortLabel}</span>
                      <span className="font-mono text-ink">{cnt}</span>
                    </span>
                  );
                })}
            </div>
          )}
        </div>
      )}

      {/* Footer Legend & Palette Selector */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1 text-[11px] text-ink-muted">
        <div className="flex items-center gap-2">
          <span>配色</span>
          <div className="flex items-center gap-1" aria-hidden="true">
            {[1, 2, 3, 4].map((lvl) => (
              <span
                key={lvl}
                className="h-2.5 w-2.5 rounded-[3px] border border-black/5 dark:border-white/10"
                style={{ backgroundColor: colors[lvl] }}
              />
            ))}
          </div>
          <select
            value={paletteId}
            onChange={(e) => changePalette(e.target.value as HeatmapPaletteId)}
            aria-label="热力图配色"
            className="rounded-lg border border-hairline bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] text-ink focus:outline-none focus:border-amber-500/60 cursor-pointer"
          >
            {PALETTES.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1.5">
          <span>低</span>
          <div className="flex items-center gap-1">
            {[0, 1, 2, 3, 4].map((lvl) => (
              <span
                key={lvl}
                className="h-2.5 w-2.5 rounded-[3px] border border-black/5 dark:border-white/10"
                style={{ backgroundColor: colors[lvl] }}
              />
            ))}
          </div>
          <span>高</span>
        </div>
      </div>

      {/* Selected Day Breakdown Strip */}
      {selectedDayInfo && (
        <div className="rounded-xl border border-amber-500/35 bg-amber-500/8 dark:bg-amber-500/10 p-3.5 space-y-2.5 animate-fade-in">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-ink">当日明细</span>
              <span className="text-xs font-medium text-amber-800 dark:text-amber-300">
                {formatZhDateWithWeekday(selectedDayInfo.date)}
              </span>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-[var(--bg-surface)] border border-amber-500/25 text-ink">
                共 {selectedDayInfo.count} 条
              </span>
            </div>
            <button
              type="button"
              onClick={() => onSelectDate(null)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-hairline bg-[var(--bg-surface)] text-[11px] font-medium text-ink-secondary hover:text-ink cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              返回全部日期
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-lg border border-hairline bg-[var(--bg-surface)] px-3 py-2">
              <p className="text-[10.5px] text-ink-muted flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                GitHub Star
              </p>
              <p className="text-base font-mono font-semibold text-ink mt-0.5 tabular-nums">
                {selectedDayInfo.githubCount}
              </p>
            </div>
            <div className="rounded-lg border border-hairline bg-[var(--bg-surface)] px-3 py-2">
              <p className="text-[10.5px] text-ink-muted flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />
                V2EX 互动
              </p>
              <p className="text-base font-mono font-semibold text-ink mt-0.5 tabular-nums">
                {selectedDayInfo.v2exCount}
              </p>
            </div>
            <div className="rounded-lg border border-hairline bg-[var(--bg-surface)] px-3 py-2">
              <p className="text-[10.5px] text-ink-muted flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />
                随手记 / 其他
              </p>
              <p className="text-base font-mono font-semibold text-ink mt-0.5 tabular-nums">
                {selectedDayInfo.otherCount}
              </p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
