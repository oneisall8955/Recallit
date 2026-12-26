import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';

export interface ToastItem {
  id: number;
  kind: 'success' | 'error' | 'info';
  message: string;
}

interface ToastContainerProps {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
}

export function ToastContainer({ toasts, onDismiss }: ToastContainerProps) {
  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-20 right-4 z-50 flex flex-col gap-2 md:bottom-5 md:right-5 pointer-events-none">
      {toasts.map((t) => {
        const icon =
          t.kind === 'success' ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
          ) : t.kind === 'error' ? (
            <AlertCircle className="h-4 w-4 text-rose-500 shrink-0" />
          ) : (
            <Info className="h-4 w-4 text-amber-500 shrink-0" />
          );

        return (
          <div
            key={t.id}
            className="pointer-events-auto animate-scale-in flex items-center gap-2.5 rounded-xl border border-hairline bg-[var(--bg-surface)] px-3.5 py-2.5 text-sm text-ink shadow-lg shadow-stone-900/10 dark:shadow-black/40 max-w-sm"
          >
            {icon}
            <span className="leading-snug flex-1">{t.message}</span>
            <button
              onClick={() => onDismiss(t.id)}
              className="text-ink-muted hover:text-ink transition-colors p-0.5 cursor-pointer"
              aria-label="关闭提示"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
