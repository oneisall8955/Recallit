import { Moon, Sun } from 'lucide-react';

interface ThemeToggleProps {
  dark: boolean;
  onToggle: () => void;
  compact?: boolean;
}

export function ThemeToggle({ dark, onToggle, compact = false }: ThemeToggleProps) {
  return (
    <button
      onClick={onToggle}
      title={dark ? '切换到浅色模式' : '切换到深色模式'}
      className={`inline-flex items-center justify-center gap-2 rounded-lg border border-hairline bg-[var(--bg-surface)] text-ink-secondary hover:text-ink hover:border-[var(--border-strong)] transition-colors cursor-pointer ${
        compact ? 'h-8 w-8' : 'px-2.5 py-1.5 text-xs font-medium'
      }`}
    >
      {dark ? <Sun className="h-3.5 w-3.5 text-amber-400" /> : <Moon className="h-3.5 w-3.5 text-stone-500" />}
      {!compact && <span>{dark ? '深色' : '浅色'}</span>}
    </button>
  );
}
