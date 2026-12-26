import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Sparkles,
  Plus,
  Send,
  Trash2,
  MessageSquare,
  Loader2,
  ExternalLink,
  Square,
  PanelLeftOpen,
  X,
} from 'lucide-react';
import type { ChatCitation, ChatMessage, ChatSession } from '@recall/shared';
import { api } from '../lib/api';
import { formatRelativeTime, getSourceLabel } from '../lib/meta';
import { MarkdownRenderer } from './MarkdownRenderer';

interface ChatViewProps {
  onSelectMemory: (id: string) => void;
  onError: (msg: string) => void;
}

const STARTER_PROMPTS = [
  '这周我在 V2EX 感谢或回复过哪些帖子？',
  '帮我找找我 Star 过的轻量级工具',
  '总结一下我最近记过的临时想法',
  '之前有人推荐过哪些和代理或安全相关的项目？',
];

export function ChatView({ onSelectMemory, onError }: ChatViewProps) {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const activeSessionIdRef = useRef<string | null>(null);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const { sessions: list } = await api.listChatSessions();
      setSessions(list);
    } catch (err) {
      onError(err instanceof Error ? err.message : '加载对话列表失败');
    } finally {
      setLoadingSessions(false);
    }
  }, [onError]);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, statusMessage]);

  const selectSession = async (id: string) => {
    if (streaming) return;
    activeSessionIdRef.current = id;
    setActiveSessionId(id);
    setMobileDrawerOpen(false);
    setLoadingMessages(true);
    try {
      const { messages: loaded } = await api.getChatSession(id);
      setMessages(loaded);
    } catch (err) {
      onError(err instanceof Error ? err.message : '加载对话记录失败');
    } finally {
      setLoadingMessages(false);
    }
  };

  const handleNewChat = () => {
    if (streaming) abortRef.current?.abort();
    activeSessionIdRef.current = null;
    setActiveSessionId(null);
    setMessages([]);
    setStatusMessage('');
    setMobileDrawerOpen(false);
  };

  const handleDeleteSession = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    try {
      await api.deleteChatSession(id);
      setSessions((prev) => prev.filter((s) => s.id !== id));
      if (activeSessionIdRef.current === id) {
        activeSessionIdRef.current = null;
        setActiveSessionId(null);
        setMessages([]);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : '删除对话失败');
    }
  };

  const sendMessage = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim();
    if (!content || streaming) return;

    setInput('');
    setStreaming(true);
    setStatusMessage('正在连接记忆库…');

    const tempUserId = `u-${Date.now()}`;
    const tempAssistantId = `a-${Date.now() + 1}`;

    const currentSessionId = activeSessionIdRef.current;

    const userMsg: ChatMessage = {
      id: tempUserId,
      sessionId: currentSessionId ?? 'pending',
      role: 'user',
      content,
      citations: [],
      createdAt: new Date().toISOString(),
    };

    const assistantMsg: ChatMessage = {
      id: tempAssistantId,
      sessionId: currentSessionId ?? 'pending',
      role: 'assistant',
      content: '',
      citations: [],
      createdAt: new Date().toISOString(),
    };

    setMessages((prev) => [...prev, userMsg, assistantMsg]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await api.streamChat(
        {
          sessionId: currentSessionId ?? undefined,
          message: content,
        },
        (event) => {
          switch (event.type) {
            case 'session': {
              const sid = event.sessionId ?? event.session?.id;
              if (!sid) break;
              const nowIso = new Date().toISOString();
              const sessionObj: ChatSession = event.session ?? {
                id: sid,
                title: event.title || content.slice(0, 32),
                createdAt: nowIso,
                updatedAt: nowIso,
              };
              activeSessionIdRef.current = sid;
              setActiveSessionId(sid);
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === tempUserId || m.id === tempAssistantId
                    ? { ...m, sessionId: sid }
                    : m
                )
              );
              setSessions((prev) => {
                const exists = prev.some((s) => s.id === sid);
                if (exists) {
                  return prev.map((s) =>
                    s.id === sid
                      ? { ...s, title: sessionObj.title || s.title, updatedAt: nowIso }
                      : s
                  );
                }
                return [sessionObj, ...prev];
              });
              break;
            }
            case 'status':
              setStatusMessage(event.message);
              break;
            case 'delta':
              setStatusMessage('');
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === tempAssistantId ? { ...m, content: m.content + event.text } : m
                )
              );
              break;
            case 'citations':
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === tempAssistantId ? { ...m, citations: event.citations } : m
                )
              );
              break;
            case 'error':
              setStatusMessage('');
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === tempAssistantId
                    ? {
                        ...m,
                        content: m.content || `出错了：${event.message}`,
                      }
                    : m
                )
              );
              onError(event.message);
              break;
            case 'done':
              setStatusMessage('');
              break;
          }
        },
        controller.signal
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : 'AI 对话请求失败';
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempAssistantId && !m.content ? { ...m, content: `请求失败：${msg}` } : m
          )
        );
        onError(msg);
      }
    } finally {
      setStreaming(false);
      setStatusMessage('');
      abortRef.current = null;
    }
  };

  const renderSessionList = () => (
    <div className="flex flex-col h-full">
      <div className="p-3 border-b border-hairline flex items-center justify-between gap-2">
        <button
          onClick={handleNewChat}
          className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-stone-900 hover:bg-stone-800 dark:bg-stone-100 dark:hover:bg-white text-white dark:text-stone-900 px-3 py-2 text-xs font-medium transition-colors cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          新建追忆对话
        </button>
        <button
          onClick={() => setMobileDrawerOpen(false)}
          className="lg:hidden p-1.5 text-ink-muted hover:text-ink"
          aria-label="关闭会话列表"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {loadingSessions ? (
          <div className="py-10 text-center text-xs text-ink-muted">加载中…</div>
        ) : sessions.length === 0 ? (
          <div className="py-10 px-3 text-center text-xs text-ink-muted leading-relaxed">
            还没有追忆对话。发起一次提问，AI 会自动检索你的记忆库。
          </div>
        ) : (
          sessions.map((s) => {
            const active = s.id === activeSessionId;
            return (
              <div
                key={s.id}
                role="button"
                tabIndex={0}
                onClick={() => selectSession(s.id)}
                onKeyDown={(e) => e.key === 'Enter' && selectSession(s.id)}
                className={`group flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 cursor-pointer transition-colors ${
                  active
                    ? 'bg-[var(--bg-surface)] border border-hairline text-ink shadow-xs'
                    : 'text-ink-secondary hover:bg-[var(--bg-subtle)]/70 border border-transparent'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <MessageSquare className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                    <span className="text-xs font-medium truncate">{s.title}</span>
                  </div>
                  <p className="text-[10.5px] text-ink-muted pl-5 mt-0.5">
                    {formatRelativeTime(s.updatedAt)}
                  </p>
                </div>
                <button
                  onClick={(e) => handleDeleteSession(e, s.id)}
                  title="删除对话"
                  className="opacity-0 group-hover:opacity-100 p-1 rounded-md text-ink-muted hover:text-rose-500 transition-opacity cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  return (
    <div className="flex h-[calc(100vh-52px)] md:h-screen overflow-hidden pb-14 md:pb-0">
      {/* Desktop Session Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-hairline bg-[var(--bg-elevated)]/60">
        {renderSessionList()}
      </aside>

      {/* Mobile Session Drawer */}
      {mobileDrawerOpen && (
        <div
          className="fixed inset-0 z-40 lg:hidden bg-stone-950/35"
          onMouseDown={(e) => e.target === e.currentTarget && setMobileDrawerOpen(false)}
        >
          <div className="w-72 h-full bg-[var(--bg-surface)] border-r border-hairline shadow-xl">
            {renderSessionList()}
          </div>
        </div>
      )}

      {/* Main Chat Pane */}
      <div className="flex-1 flex flex-col min-w-0 bg-[var(--bg-canvas)]">
        {/* Top bar */}
        <header className="px-4 sm:px-6 py-3 border-b border-hairline flex items-center justify-between bg-[var(--bg-canvas)]/90 backdrop-blur-md shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              onClick={() => setMobileDrawerOpen(true)}
              className="lg:hidden p-1.5 rounded-lg border border-hairline text-ink-secondary hover:text-ink"
              title="历史对话"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
            <Sparkles className="h-4 w-4 text-amber-500 shrink-0" />
            <div className="min-w-0">
              <h1 className="text-sm font-semibold text-ink truncate">
                AI 追忆
              </h1>
              <p className="text-[11px] text-ink-muted truncate">
                自动调用检索与时间线工具，回答均附带可溯源记忆卡片
              </p>
            </div>
          </div>
        </header>

        {/* Messages Scroll Area */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
          <div className="max-w-3xl mx-auto space-y-5">
            {loadingMessages ? (
              <div className="py-16 flex items-center justify-center gap-2 text-sm text-ink-muted">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在加载历史对话…
              </div>
            ) : messages.length === 0 ? (
              <div className="py-8 sm:py-14 space-y-7 text-center">
                <div className="space-y-2">
                  <div className="mx-auto h-12 w-12 rounded-2xl bg-amber-500/12 border border-amber-500/25 flex items-center justify-center text-amber-600 dark:text-amber-400">
                    <Sparkles className="h-5 w-5" />
                  </div>
                  <h2 className="text-lg font-semibold text-ink">想回忆点什么？</h2>
                  <p className="text-xs text-ink-muted max-w-md mx-auto leading-relaxed">
                    直接用自然语言提问，比如某个时间段做过的互动、曾看过却忘了名字的开源仓库，或者你的某条随手记。
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-left max-w-2xl mx-auto">
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      onClick={() => sendMessage(prompt)}
                      className="surface-card rounded-xl p-3.5 text-xs text-ink-secondary hover:text-ink hover:border-amber-500/40 transition-all cursor-pointer leading-relaxed"
                    >
                      “{prompt}”
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex flex-col ${
                    msg.role === 'user' ? 'items-end' : 'items-start'
                  } gap-2`}
                >
                  {msg.role === 'user' ? (
                    <div className="max-w-[85%] sm:max-w-[75%] rounded-2xl rounded-tr-sm bg-stone-900 text-stone-50 dark:bg-stone-100 dark:text-stone-900 px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap">
                      {msg.content}
                    </div>
                  ) : (
                    <div className="w-full max-w-full space-y-2.5">
                      <div className="surface-card rounded-2xl rounded-tl-sm px-4 sm:px-5 py-3.5">
                        {msg.content ? (
                          <MarkdownRenderer content={msg.content} />
                        ) : streaming ? (
                          <div className="flex items-center gap-2 text-xs text-ink-muted py-1">
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-500" />
                            <span>{statusMessage || '正在思考并组织答案…'}</span>
                          </div>
                        ) : null}
                      </div>

                      {/* Tool status indicator during streaming */}
                      {streaming && statusMessage && msg.content && msg === messages[messages.length - 1] && (
                        <div className="inline-flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-400 px-2.5 py-1 rounded-full bg-amber-500/10 border border-amber-500/20">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          {statusMessage}
                        </div>
                      )}

                      {/* Clickable Citation Memory Cards */}
                      {msg.citations && msg.citations.length > 0 && (
                        <div className="space-y-1.5 pl-1">
                          <p className="text-[11px] font-medium text-ink-muted">
                            引用记忆 ({msg.citations.length})
                          </p>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {msg.citations.map((c: ChatCitation, idx: number) => (
                              <button
                                key={`${c.memoryId}-${idx}`}
                                onClick={() => onSelectMemory(c.memoryId)}
                                className="surface-card rounded-xl px-3 py-2 text-left hover:border-amber-500/50 transition-colors cursor-pointer group flex items-start justify-between gap-2"
                              >
                                <div className="min-w-0">
                                  <div className="text-[11px] text-amber-700 dark:text-amber-400 font-medium">
                                    {getSourceLabel(c.source)}
                                    {c.occurredAt && (
                                      <span className="ml-1.5 font-mono text-ink-muted font-normal">
                                        {c.occurredAt.slice(0, 10)}
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-xs font-medium text-ink truncate group-hover:text-amber-800 dark:group-hover:text-amber-300 mt-0.5">
                                    {c.title}
                                  </p>
                                </div>
                                <ExternalLink className="h-3.5 w-3.5 text-ink-muted shrink-0 mt-1" />
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}
            <div ref={bottomRef} />
          </div>
        </div>

        {/* Input Composer */}
        <div className="border-t border-hairline bg-[var(--bg-canvas)]/95 backdrop-blur-md px-4 sm:px-6 py-3 shrink-0">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage();
            }}
            className="max-w-3xl mx-auto flex items-end gap-2 surface-card rounded-2xl p-2 focus-within:border-amber-500/60 transition-colors"
          >
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              rows={1}
              placeholder="问问你的记忆库…（Enter 发送，Shift+Enter 换行）"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendMessage();
                }
              }}
              className="flex-1 bg-transparent px-2.5 py-1.5 text-sm text-ink placeholder:text-ink-muted focus:outline-none resize-none max-h-36"
            />
            {streaming ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="inline-flex items-center justify-center h-9 w-9 rounded-xl bg-rose-600 text-white hover:bg-rose-700 cursor-pointer shrink-0"
                title="停止生成"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                className="inline-flex items-center justify-center h-9 w-9 rounded-xl bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 disabled:opacity-40 cursor-pointer shrink-0 transition-opacity"
                title="发送"
              >
                <Send className="h-4 w-4" />
              </button>
            )}
          </form>
        </div>
      </div>
    </div>
  );
}
