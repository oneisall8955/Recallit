import { Clock, PenLine, Search, Sparkles, History, Bell, Settings, Plus, Radio } from 'lucide-react';
import type { HealthStats } from '@recall/shared';
import { ThemeToggle } from './ThemeToggle';

export type NavView = 'timeline' | 'notes' | 'search' | 'chat' | 'history' | 'alerts' | 'settings';

interface SidebarProps {
  activeView: NavView;
  onSelectView: (view: NavView) => void;
  onOpenQuickNote: () => void;
  dark: boolean;
  onToggleTheme: () => void;
  health: HealthStats | null;
}

const NAV_ITEMS: Array<{
  id: NavView;
  label: string;
  shortLabel: string;
  shortcut?: string;
  icon: typeof Clock;
}> = [
  { id: 'timeline', label: '行为时间线', shortLabel: '时间线', icon: Clock },
  { id: 'notes', label: '随手记', shortLabel: '随手记', icon: PenLine },
  { id: 'search', label: '快搜', shortLabel: '快搜', shortcut: '⌘K', icon: Search },
  { id: 'chat', label: 'AI 追忆', shortLabel: '追忆', icon: Sparkles },
  { id: 'history', label: '同步记录', shortLabel: '记录', icon: History },
  { id: 'alerts', label: '事件告警', shortLabel: '告警', icon: Bell },
  { id: 'settings', label: '设置与同步', shortLabel: '设置', icon: Settings },
];

export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className="shrink-0">
      <rect width="64" height="64" rx="16" className="fill-stone-900 dark:fill-stone-100" />
      <path
        d="M20 18v28"
        strokeWidth="3.5"
        strokeLinecap="round"
        className="stroke-stone-400/60 dark:stroke-stone-500/60"
      />
      <circle cx="20" cy="21" r="4.6" fill="#f59e0b" />
      <circle cx="20" cy="34" r="3.6" fill="#10b981" />
      <circle cx="20" cy="45" r="3.6" fill="#f43f5e" />
      <path
        d="M30 21h15M30 34h12M30 45h9"
        strokeWidth="3.5"
        strokeLinecap="round"
        className="stroke-[#f5f2eb] dark:stroke-stone-900"
      />
    </svg>
  );
}

export function Sidebar({
  activeView,
  onSelectView,
  onOpenQuickNote,
  dark,
  onToggleTheme,
  health,
}: SidebarProps) {
  return (
    <>
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-[236px] md:shrink-0 flex-col border-r border-hairline bg-[var(--bg-elevated)] h-screen sticky top-0 select-none">
        {/* Brand */}
        <div className="px-4 pt-5 pb-4 flex items-center justify-between">
          <button
            onClick={() => onSelectView('timeline')}
            className="flex items-center gap-2.5 text-left cursor-pointer group"
          >
            <BrandMark size={30} />
            <div className="min-w-0">
              <div className="flex items-baseline gap-1.5">
                <span className="text-[15px] font-semibold tracking-tight text-ink">Recall</span>
                <span className="text-[11px] font-medium text-ink-muted">留痕</span>
              </div>
              <p className="text-[11px] text-ink-muted truncate leading-tight">个人记忆与痕迹引擎</p>
            </div>
          </button>
        </div>

        {/* Quick Action */}
        <div className="px-3 pb-3 space-y-2">
          <button
            onClick={onOpenQuickNote}
            className="w-full flex items-center justify-between gap-2 rounded-xl bg-stone-900 hover:bg-stone-800 dark:bg-stone-100 dark:hover:bg-white text-stone-50 dark:text-stone-900 px-3 py-2 text-[13px] font-medium transition-colors shadow-xs cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Plus className="h-4 w-4" />
              随手记
            </span>
            <kbd className="text-[10px] font-mono opacity-65 px-1.5 py-0.5 rounded bg-white/15 dark:bg-black/10">
              Alt+N
            </kbd>
          </button>
        </div>

        {/* Nav Links */}
        <nav className="flex-1 px-3 py-1 space-y-0.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onSelectView(item.id)}
                className={`w-full flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-[13.5px] transition-all cursor-pointer ${
                  active
                    ? 'bg-[var(--bg-surface)] text-ink font-medium shadow-xs border border-hairline'
                    : 'text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)]/70 border border-transparent'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={`h-4 w-4 transition-colors ${
                      active ? 'text-amber-600 dark:text-amber-400' : 'text-ink-muted'
                    }`}
                  />
                  {item.label}
                </span>
                {item.id === 'alerts' && (health?.openAlertsCount ?? 0) > 0 ? (
                  <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded-full bg-rose-500 text-white leading-none">
                    {health!.openAlertsCount! > 99 ? '99+' : health!.openAlertsCount}
                  </span>
                ) : (
                  item.shortcut && (
                    <kbd className="text-[10px] font-mono text-ink-muted bg-[var(--bg-subtle)] px-1.5 py-0.5 rounded border border-hairline">
                      {item.shortcut}
                    </kbd>
                  )
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Stats & Theme */}
        <div className="p-3 mt-auto border-t border-hairline space-y-2.5">
          {health && (
            <div className="rounded-xl bg-[var(--bg-subtle)]/70 border border-hairline px-3 py-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-ink-muted">记忆库总量</span>
                <span className="font-mono font-semibold text-ink">
                  {health.totalMemories.toLocaleString()}
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px] text-ink-muted">
                <span>向量已索引</span>
                <span className="font-mono">
                  {health.embeddedCount}/{health.totalMemories}
                </span>
              </div>
              {health.connectedEdgeNodes > 0 && (
                <div className="flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400 pt-0.5">
                  <Radio className="h-3 w-3 animate-pulse" />
                  <span>{health.connectedEdgeNodes} 个边缘节点在线</span>
                </div>
              )}
            </div>
          )}
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] text-ink-muted font-mono">
              {health ? `v${health.version}` : 'Recall'}
            </span>
            <ThemeToggle dark={dark} onToggle={onToggleTheme} />
          </div>
        </div>
      </aside>

      {/* Mobile Top Bar */}
      <header className="md:hidden sticky top-0 z-30 flex items-center justify-between px-4 py-2.5 border-b border-hairline bg-[var(--bg-canvas)]/92 backdrop-blur-md">
        <div className="flex items-center gap-2">
          <BrandMark size={24} />
          <span className="text-sm font-semibold text-ink">Recall · 留痕</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={onOpenQuickNote}
            className="inline-flex items-center gap-1 rounded-lg bg-stone-900 dark:bg-stone-100 text-stone-50 dark:text-stone-900 px-2.5 py-1.5 text-xs font-medium cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            记一条
          </button>
          <ThemeToggle dark={dark} onToggle={onToggleTheme} compact />
        </div>
      </header>

      {/* Mobile Bottom Tab Bar */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 flex items-center justify-around border-t border-hairline bg-[var(--bg-surface)]/95 backdrop-blur-md px-0.5 pt-1.5 pb-safe">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeView === item.id;
          const alertCount = item.id === 'alerts' ? health?.openAlertsCount ?? 0 : 0;
          return (
            <button
              key={item.id}
              onClick={() => onSelectView(item.id)}
              className={`relative flex flex-col items-center gap-0.5 px-1.5 py-1 rounded-lg text-[9.5px] transition-colors cursor-pointer whitespace-nowrap ${
                active ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-ink-muted'
              }`}
            >
              <Icon className="h-4 w-4" />
              {alertCount > 0 && (
                <span className="absolute top-0 right-0.5 h-3.5 min-w-[14px] px-0.5 rounded-full bg-rose-500 text-white text-[8.5px] font-mono font-semibold flex items-center justify-center leading-none">
                  {alertCount > 9 ? '9+' : alertCount}
                </span>
              )}
              <span>{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>
    </>
  );
}
