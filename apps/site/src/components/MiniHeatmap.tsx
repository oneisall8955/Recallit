import { useMemo, useRef, useState } from 'react';
import { Box, Grid3X3 } from 'lucide-react';
import type { DayBucket } from './demoData';

type PaletteId = 'green' | 'blue' | 'amber' | 'violet';
type ViewMode = '2d' | '3d';

interface MiniHeatmapProps {
  buckets: DayBucket[];
  dark: boolean;
}

const PALETTES: Record<
  PaletteId,
  { label: string; light: [string, string, string, string, string]; dark: [string, string, string, string, string] }
> = {
  green: {
    label: '绿色',
    light: ['#ebedf0', '#9be9a8', '#40c463', '#30a14e', '#216e39'],
    dark: ['#1e222a', '#0e4429', '#006d32', '#26a641', '#39d353'],
  },
  blue: {
    label: '蓝色',
    light: ['#ebedf0', '#bfdbfe', '#60a5fa', '#2563eb', '#1e40af'],
    dark: ['#1e222a', '#172554', '#1d4ed8', '#3b82f6', '#93c5fd'],
  },
  amber: {
    label: '琥珀',
    light: ['#eceae5', '#fde68a', '#fbbf24', '#d97706', '#92400e'],
    dark: ['#1f2126', '#451a03', '#b45309', '#f59e0b', '#fcd34d'],
  },
  violet: {
    label: '紫罗兰',
    light: ['#ebedf0', '#ddd6fe', '#a78bfa', '#7c3aed', '#4c1d95'],
    dark: ['#1e222a', '#2e1065', '#5b21b6', '#8b5cf6', '#c4b5fd'],
  },
};

function shadeHex(hex: string, factor: number): string {
  const num = parseInt(hex.replace('#', ''), 16);
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const r = clamp(((num >> 16) & 255) * factor);
  const g = clamp(((num >> 8) & 255) * factor);
  const b = clamp((num & 255) * factor);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function getLevel(count: number, maxCount: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  if (maxCount <= 1) return 2;
  const ratio = count / maxCount;
  if (ratio >= 0.72) return 4;
  if (ratio >= 0.45) return 3;
  if (ratio >= 0.2) return 2;
  return 1;
}

export function MiniHeatmap({ buckets, dark }: MiniHeatmapProps) {
  const [viewMode, setViewMode] = useState<ViewMode>('3d');
  const [paletteId, setPaletteId] = useState<PaletteId>('amber');
  const [hover, setHover] = useState<{ date: string; count: number; x: number; y: number } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const colors = dark ? PALETTES[paletteId].dark : PALETTES[paletteId].light;

  const data = useMemo(() => {
    // Show last 28 weeks (~196 days) so it fits cleanly inside the simulator pane
    const slice = buckets.slice(-196);
    let maxCount = 0;
    let activeDays = 0;
    let total = 0;
    for (const b of slice) {
      total += b.count;
      if (b.count > 0) activeDays += 1;
      if (b.count > maxCount) maxCount = b.count;
    }
    const weeks: Array<Array<{ date: string; count: number; level: 0 | 1 | 2 | 3 | 4 }>> = [];
    for (let i = 0; i < slice.length; i += 7) {
      weeks.push(
        slice.slice(i, i + 7).map((b) => ({
          date: b.date,
          count: b.count,
          level: getLevel(b.count, maxCount),
        }))
      );
    }
    return { weeks, maxCount, activeDays, total };
  }, [buckets]);

  const handleEnter = (date: string, count: number, e: React.MouseEvent<SVGElement>) => {
    if (!wrapRef.current) return;
    const rect = wrapRef.current.getBoundingClientRect();
    setHover({ date, count, x: e.clientX - rect.left, y: e.clientY - rect.top });
  };

  // 2D geometry
  const CELL = 12;
  const GAP = 3;
  const STEP = CELL + GAP;
  const w2d = data.weeks.length * STEP + 4;
  const h2d = 7 * STEP + 4;

  // 3D Isometric geometry
  const ux = 8.4;
  const uy = 4.4;
  const vx = 7.4;
  const vy = 4.0;
  const g = 0.12;
  const project = (u: number, v: number, z: number): [number, number] => [
    u * ux - v * vx,
    u * uy + v * vy - z,
  ];
  const minX = -7 * vx;
  const maxX = data.weeks.length * ux;
  const minY = -44;
  const maxY = data.weeks.length * uy + 7 * vy + 8;
  const originX = -minX + 12;
  const originY = -minY + 10;
  const w3d = maxX - minX + 24;
  const h3d = maxY - minY + 18;
  const pt = (u: number, v: number, z: number) => {
    const [x, y] = project(u, v, z);
    return `${(originX + x).toFixed(1)},${(originY + y).toFixed(1)}`;
  };

  return (
    <div
      ref={wrapRef}
      onMouseLeave={() => setHover(null)}
      className="relative rounded-xl border border-hairline bg-[var(--bg-canvas)]/70 p-3 space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-hairline bg-[var(--bg-surface)] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('2d')}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                viewMode === '2d'
                  ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              <Grid3X3 className="h-3 w-3" />
              2D
            </button>
            <button
              type="button"
              onClick={() => setViewMode('3d')}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                viewMode === '3d'
                  ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900'
                  : 'text-ink-secondary hover:text-ink'
              }`}
            >
              <Box className="h-3 w-3" />
              3D
            </button>
          </div>
          <span className="text-[11px] font-mono text-ink-muted tabular-nums">
            {data.activeDays} 活跃日 · {data.total} 条
          </span>
        </div>

        <div className="flex items-center gap-1">
          {(['green', 'blue', 'amber', 'violet'] as const).map((pid) => (
            <button
              key={pid}
              type="button"
              title={`切换配色：${PALETTES[pid].label}`}
              onClick={() => setPaletteId(pid)}
              className={`h-4 w-4 rounded-full border transition-transform cursor-pointer ${
                paletteId === pid
                  ? 'scale-110 ring-2 ring-offset-1 ring-stone-400 dark:ring-stone-500 border-white'
                  : 'border-black/10 opacity-75 hover:opacity-100'
              }`}
              style={{ backgroundColor: (dark ? PALETTES[pid].dark : PALETTES[pid].light)[3] }}
            />
          ))}
        </div>
      </div>

      {viewMode === '2d' ? (
        <div className="overflow-x-auto pb-0.5">
          <svg
            viewBox={`0 0 ${w2d} ${h2d}`}
            className="w-full min-w-[360px] h-auto block select-none"
            role="img"
            aria-label="2D 贡献热力图演示"
          >
            {data.weeks.map((week, col) =>
              week.map((cell, row) => (
                <rect
                  key={cell.date}
                  x={2 + col * STEP}
                  y={2 + row * STEP}
                  width={CELL}
                  height={CELL}
                  rx={2.5}
                  fill={colors[cell.level]}
                  className="cursor-pointer transition-opacity hover:opacity-80"
                  onMouseEnter={(e) => handleEnter(cell.date, cell.count, e)}
                  onMouseMove={(e) => handleEnter(cell.date, cell.count, e)}
                />
              ))
            )}
          </svg>
        </div>
      ) : (
        <div className="overflow-x-auto pb-0.5">
          <svg
            viewBox={`0 0 ${w3d.toFixed(1)} ${h3d.toFixed(1)}`}
            className="w-full min-w-[360px] max-h-[190px] h-auto block mx-auto select-none"
            role="img"
            aria-label="3D 等距天际线热力图演示"
          >
            {data.weeks.map((week, u) =>
              week.map((cell, v) => {
                const h =
                  cell.count > 0
                    ? 7 + Math.round((cell.count / Math.max(1, data.maxCount)) * 32)
                    : 2.2;
                const base = colors[cell.level];
                const left = shadeHex(base, dark ? 0.84 : 0.9);
                const right = shadeHex(base, dark ? 0.68 : 0.79);
                const u0 = u + g;
                const u1 = u + 1 - g;
                const v0 = v + g;
                const v1 = v + 1 - g;
                return (
                  <g
                    key={cell.date}
                    className="cursor-pointer"
                    onMouseEnter={(e) => handleEnter(cell.date, cell.count, e)}
                    onMouseMove={(e) => handleEnter(cell.date, cell.count, e)}
                  >
                    <polygon
                      points={[pt(u0, v1, h), pt(u1, v1, h), pt(u1, v1, 0), pt(u0, v1, 0)].join(' ')}
                      fill={left}
                      stroke={dark ? 'rgba(0,0,0,0.2)' : 'rgba(0,0,0,0.06)'}
                      strokeWidth={0.35}
                      strokeLinejoin="round"
                    />
                    <polygon
                      points={[pt(u1, v0, h), pt(u1, v1, h), pt(u1, v1, 0), pt(u1, v0, 0)].join(' ')}
                      fill={right}
                      stroke={dark ? 'rgba(0,0,0,0.2)' : 'rgba(0,0,0,0.06)'}
                      strokeWidth={0.35}
                      strokeLinejoin="round"
                    />
                    <polygon
                      points={[pt(u0, v0, h), pt(u1, v0, h), pt(u1, v1, h), pt(u0, v1, h)].join(' ')}
                      fill={base}
                      stroke={dark ? 'rgba(0,0,0,0.2)' : 'rgba(0,0,0,0.06)'}
                      strokeWidth={0.35}
                      strokeLinejoin="round"
                    />
                  </g>
                );
              })
            )}
          </svg>
        </div>
      )}

      {hover && (
        <div
          className="pointer-events-none absolute z-20 rounded-lg border border-hairline bg-[var(--bg-surface)] px-2.5 py-1.5 shadow-md text-[11px] whitespace-nowrap"
          style={{
            left: `${Math.min(Math.max(8, hover.x + 10), (wrapRef.current?.clientWidth ?? 400) - 140)}px`,
            top: `${Math.max(8, hover.y - 46)}px`,
          }}
        >
          <span className="font-mono text-ink-muted mr-2">{hover.date}</span>
          <strong className="font-mono text-amber-700 dark:text-amber-400">
            {hover.count} 条记忆
          </strong>
        </div>
      )}
    </div>
  );
}
