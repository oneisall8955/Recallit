import { useCallback, useEffect, useState } from 'react';
import type { HealthStats } from '@recall/shared';
import { api } from './lib/api';
import { Sidebar, type NavView } from './components/Sidebar';
import { TimelineView } from './components/TimelineView';
import { NotesView } from './components/NotesView';
import { SearchView } from './components/SearchView';
import { ChatView } from './components/ChatView';
import { SyncHistoryView } from './components/SyncHistoryView';
import { AlertsView } from './components/AlertsView';
import { SettingsView } from './components/SettingsView';
import { MemoryDetailDrawer } from './components/MemoryDetailDrawer';
import { QuickNoteModal } from './components/QuickNoteModal';
import { ToastContainer, type ToastItem } from './components/Toast';

const VALID_VIEWS: NavView[] = ['timeline', 'notes', 'search', 'chat', 'history', 'alerts', 'settings'];

function getInitialView(): NavView {
  const hash = window.location.hash.replace(/^#\/?/, '') as NavView;
  return VALID_VIEWS.includes(hash) ? hash : 'timeline';
}

export function App() {
  const [activeView, setActiveView] = useState<NavView>(getInitialView);
  const [dark, setDark] = useState<boolean>(() =>
    document.documentElement.classList.contains('dark')
  );
  const [health, setHealth] = useState<HealthStats | null>(null);
  const [selectedMemoryId, setSelectedMemoryId] = useState<string | null>(null);
  const [quickNoteOpen, setQuickNoteOpen] = useState(false);
  const [searchFocusTrigger, setSearchFocusTrigger] = useState(0);
  const [refreshToken, setRefreshToken] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const pushToast = useCallback((kind: ToastItem['kind'], message: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const handleSuccess = useCallback((msg: string) => pushToast('success', msg), [pushToast]);
  const handleError = useCallback((msg: string) => pushToast('error', msg), [pushToast]);

  const refreshHealth = useCallback(() => {
    api
      .health()
      .then(setHealth)
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshHealth();
  }, [refreshHealth, refreshToken]);

  const handleSelectView = useCallback((view: NavView) => {
    setActiveView(view);
    if (window.location.hash !== `#${view}`) {
      window.history.replaceState(null, '', `#${view}`);
    }
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const hash = window.location.hash.replace(/^#\/?/, '') as NavView;
      if (VALID_VIEWS.includes(hash)) {
        setActiveView(hash);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const toggleTheme = useCallback(() => {
    setDark((prev) => {
      const next = !prev;
      document.documentElement.classList.toggle('dark', next);
      try {
        localStorage.setItem('recall-theme', next ? 'dark' : 'light');
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  // Global keyboard shortcuts: Ctrl/Cmd+K -> Search, Alt+N -> Quick Note, Esc -> close overlays
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        handleSelectView('search');
        setSearchFocusTrigger((n) => n + 1);
      } else if (e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setQuickNoteOpen(true);
      } else if (e.key === 'Escape') {
        if (quickNoteOpen) setQuickNoteOpen(false);
        else if (selectedMemoryId) setSelectedMemoryId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSelectView, quickNoteOpen, selectedMemoryId]);

  const bumpRefresh = useCallback(() => {
    setRefreshToken((n) => n + 1);
  }, []);

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-[var(--bg-canvas)] text-ink">
      <Sidebar
        activeView={activeView}
        onSelectView={handleSelectView}
        onOpenQuickNote={() => setQuickNoteOpen(true)}
        dark={dark}
        onToggleTheme={toggleTheme}
        health={health}
      />

      <main className="flex-1 min-w-0">
        {activeView === 'timeline' && (
          <TimelineView
            refreshToken={refreshToken}
            onSelectMemory={setSelectedMemoryId}
            onNoteCreated={() => {
              handleSuccess('已写入时间线');
              bumpRefresh();
            }}
            onGoSettings={() => handleSelectView('settings')}
            onError={handleError}
          />
        )}

        {activeView === 'notes' && (
          <NotesView
            refreshToken={refreshToken}
            onSelectMemory={setSelectedMemoryId}
            onNoteMutated={(msg) => {
              handleSuccess(msg);
              bumpRefresh();
            }}
            onError={handleError}
          />
        )}

        {activeView === 'search' && (
          <SearchView
            focusTrigger={searchFocusTrigger}
            refreshToken={refreshToken}
            onSelectMemory={setSelectedMemoryId}
            onError={handleError}
          />
        )}

        {activeView === 'chat' && (
          <ChatView onSelectMemory={setSelectedMemoryId} onError={handleError} />
        )}

        {activeView === 'history' && (
          <SyncHistoryView
            refreshToken={refreshToken}
            onSelectMemory={setSelectedMemoryId}
            onError={handleError}
          />
        )}

        {activeView === 'alerts' && (
          <AlertsView
            refreshToken={refreshToken}
            onDataChanged={bumpRefresh}
            onSuccess={handleSuccess}
            onError={handleError}
          />
        )}

        {activeView === 'settings' && (
          <SettingsView
            onSuccess={handleSuccess}
            onError={handleError}
            onDataChanged={bumpRefresh}
            onOpenHistory={() => handleSelectView('history')}
            onOpenNotes={() => handleSelectView('notes')}
          />
        )}
      </main>

      <MemoryDetailDrawer
        memoryId={selectedMemoryId}
        onClose={() => setSelectedMemoryId(null)}
        onUpdated={() => {
          handleSuccess('记忆已更新');
          bumpRefresh();
        }}
        onDeleted={() => {
          handleSuccess('记忆已删除');
          bumpRefresh();
        }}
        onError={handleError}
      />

      <QuickNoteModal
        open={quickNoteOpen}
        onClose={() => setQuickNoteOpen(false)}
        onCreated={() => {
          handleSuccess('随手记已保存');
          bumpRefresh();
        }}
        onError={handleError}
      />

      <ToastContainer
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}
export default App;
