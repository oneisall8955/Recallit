import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  PenLine,
  Plus,
  Search,
  Tag,
  Link2,
  Loader2,
  Eye,
  Pencil,
  Trash2,
  ExternalLink,
  X,
  Save,
  ChevronDown,
  ChevronUp,
  StickyNote,
} from 'lucide-react';
import type { MemoryRecord } from '@recall/shared';
import { api } from '../lib/api';
import { formatDateGroupHeader, formatTimeHHmm, toLocalDateKey } from '../lib/meta';
import { MarkdownRenderer } from './MarkdownRenderer';

interface NotesViewProps {
  refreshToken: number;
  onSelectMemory: (id: string) => void;
  onNoteMutated: (msg: string) => void;
  onError: (msg: string) => void;
}

const PAGE_LIMIT = 200;

function parseTags(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，\s]+/)
        .map((t) => t.trim().replace(/^#/, ''))
        .filter(Boolean)
    )
  );
}

export function NotesView({
  refreshToken,
  onSelectMemory,
  onNoteMutated,
  onError,
}: NotesViewProps) {
  const [notes, setNotes] = useState<MemoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [selectedTag, setSelectedTag] = useState<string>('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Inline new note composer
  const [composerOpen, setComposerOpen] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [draftUrl, setDraftUrl] = useState('');
  const [draftTags, setDraftTags] = useState('');
  const [composerPreview, setComposerPreview] = useState(false);
  const [creating, setCreating] = useState(false);

  // Edit modal
  const [editingNote, setEditingNote] = useState<MemoryRecord | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editPreview, setEditPreview] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  const loadNotes = useCallback(async () => {
    setLoading(true);
    try {
      const { items } = await api.listMemories({ sources: ['note'], limit: PAGE_LIMIT });
      items.sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime());
      setNotes(items);
    } catch (err) {
      onError(err instanceof Error ? err.message : '加载随手记失败');
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    loadNotes();
  }, [loadNotes, refreshToken]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of notes) {
      for (const t of n.aiTags) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([tag, count]) => ({ tag, count }));
  }, [notes]);

  const filteredNotes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return notes.filter((n) => {
      if (selectedTag && !n.aiTags.includes(selectedTag)) return false;
      if (!q) return true;
      return (
        n.title.toLowerCase().includes(q) ||
        n.content.toLowerCase().includes(q) ||
        n.aiTags.some((t) => t.toLowerCase().includes(q)) ||
        (n.url ?? '').toLowerCase().includes(q)
      );
    });
  }, [notes, query, selectedTag]);

  const groupedByDate = useMemo(() => {
    const groups: Array<{ dateKey: string; items: MemoryRecord[] }> = [];
    const map = new Map<string, MemoryRecord[]>();
    for (const item of filteredNotes) {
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
  }, [filteredNotes]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftContent.trim() || creating) return;
    setCreating(true);
    try {
      const tags = parseTags(draftTags);
      await api.createNote({
        title: draftTitle.trim() || undefined,
        content: draftContent.trim(),
        url: draftUrl.trim() || undefined,
        tags: tags.length > 0 ? tags : undefined,
      });
      setDraftTitle('');
      setDraftContent('');
      setDraftUrl('');
      setDraftTags('');
      setComposerPreview(false);
      setComposerOpen(false);
      onNoteMutated('随手记已保存');
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存随手记失败');
    } finally {
      setCreating(false);
    }
  };

  const openEditModal = (note: MemoryRecord) => {
    setEditingNote(note);
    setEditTitle(note.title);
    setEditContent(note.content);
    setEditUrl(note.url ?? '');
    setEditTags(note.aiTags.join(' '));
    setEditPreview(false);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingNote || !editContent.trim() || savingEdit) return;
    setSavingEdit(true);
    try {
      const nextTags = parseTags(editTags);
      await api.updateMemory(editingNote.id, {
        title: editTitle.trim() || editingNote.title,
        content: editContent.trim(),
        url: editUrl.trim() ? editUrl.trim() : null,
        aiTags: nextTags,
      });
      setEditingNote(null);
      onNoteMutated('随手记已更新');
    } catch (err) {
      onError(err instanceof Error ? err.message : '更新随手记失败');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (deletingId) return;
    setDeletingId(id);
    try {
      await api.deleteMemory(id);
      setConfirmDeleteId(null);
      onNoteMutated('随手记已删除');
    } catch (err) {
      onError(err instanceof Error ? err.message : '删除随手记失败');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7 space-y-5 pb-24 md:pb-10">
      {/* Header */}
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">随手记</h1>
          <p className="text-sm text-ink-muted mt-0.5">
            按日期归档的个人 Markdown 笔记，支持快速检索、标签筛选与实时预览编辑
          </p>
        </div>
        <button
          type="button"
          onClick={() => setComposerOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 hover:bg-stone-800 dark:bg-stone-100 dark:hover:bg-white text-stone-50 dark:text-stone-900 px-3.5 py-2 text-xs font-medium transition-colors shadow-xs cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          写随手记
        </button>
      </header>

      {/* Expandable Inline New Note Composer */}
      {composerOpen && (
        <form
          onSubmit={handleCreate}
          className="surface-card rounded-2xl p-4 space-y-3 animate-scale-in"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-ink">
              <PenLine className="h-3.5 w-3.5 text-indigo-500" />
              新建随手记
            </div>
            <div className="inline-flex rounded-lg border border-hairline bg-[var(--bg-canvas)] p-0.5">
              <button
                type="button"
                onClick={() => setComposerPreview(false)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                  !composerPreview
                    ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
                    : 'text-ink-secondary hover:text-ink border border-transparent'
                }`}
              >
                编辑
              </button>
              <button
                type="button"
                onClick={() => setComposerPreview(true)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                  composerPreview
                    ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
                    : 'text-ink-secondary hover:text-ink border border-transparent'
                }`}
              >
                Markdown 预览
              </button>
            </div>
          </div>

          <input
            type="text"
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            placeholder="标题（可选，留空自动提取首行）"
            className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
          />

          {composerPreview ? (
            <div className="min-h-[120px] rounded-xl border border-hairline bg-[var(--bg-canvas)]/70 p-3.5">
              {draftContent.trim() ? (
                <MarkdownRenderer content={draftContent} />
              ) : (
                <p className="text-xs text-ink-muted">暂无可预览的 Markdown 内容…</p>
              )}
            </div>
          ) : (
            <textarea
              value={draftContent}
              onChange={(e) => setDraftContent(e.target.value)}
              rows={5}
              autoFocus
              required
              placeholder="支持 GFM Markdown（标题、列表、代码块、引用、链接等），按 Ctrl + Enter 快速保存…"
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') handleCreate(e);
              }}
              className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm leading-relaxed text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60 resize-y"
            />
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="relative">
              <Link2 className="h-3.5 w-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="url"
                value={draftUrl}
                onChange={(e) => setDraftUrl(e.target.value)}
                placeholder="关联链接（可选）"
                className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] pl-8 pr-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
              />
            </div>
            <div className="relative">
              <Tag className="h-3.5 w-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={draftTags}
                onChange={(e) => setDraftTags(e.target.value)}
                placeholder="标签，用空格或逗号分隔"
                className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] pl-8 pr-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
              />
            </div>
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-[11px] text-ink-muted font-mono">Ctrl + Enter 快速保存</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setComposerOpen(false);
                  setComposerPreview(false);
                }}
                className="px-3 py-1.5 rounded-lg text-xs text-ink-secondary hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                收起
              </button>
              <button
                type="submit"
                disabled={!draftContent.trim() || creating}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 disabled:opacity-50 cursor-pointer"
              >
                {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                保存随手记
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Search & Tag Filter Bar */}
      <section className="surface-card rounded-2xl p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="h-4 w-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选随手记标题、正文、链接或标签…"
              className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] pl-9 pr-14 py-2 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-ink-muted hover:text-ink cursor-pointer"
              >
                清空
              </button>
            )}
          </div>
          <span className="text-[11px] font-mono text-ink-muted shrink-0">
            共 {filteredNotes.length} 条
          </span>
        </div>

        {allTags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-hairline">
            <span className="text-[11px] text-ink-muted mr-0.5">标签</span>
            <button
              type="button"
              onClick={() => setSelectedTag('')}
              className={`px-2 py-0.5 rounded-full text-[11px] border transition-colors cursor-pointer ${
                selectedTag === ''
                  ? 'bg-stone-900 text-white border-stone-900 dark:bg-stone-100 dark:text-stone-900 dark:border-stone-100'
                  : 'border-hairline text-ink-secondary hover:text-ink'
              }`}
            >
              全部
            </button>
            {allTags.map(({ tag, count }) => {
              const active = selectedTag === tag;
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setSelectedTag(active ? '' : tag)}
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] border transition-colors cursor-pointer ${
                    active
                      ? 'bg-indigo-500/15 text-indigo-800 border-indigo-500/40 dark:text-indigo-300 dark:border-indigo-400/40'
                      : 'border-hairline text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)]/60'
                  }`}
                >
                  <span>#{tag}</span>
                  <span className="font-mono text-[10px] opacity-65">{count}</span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Date-Grouped Notes List */}
      {loading ? (
        <div className="py-16 flex items-center justify-center gap-2 text-sm text-ink-muted">
          <Loader2 className="h-4 w-4 animate-spin text-amber-500" />
          正在加载随手记…
        </div>
      ) : groupedByDate.length === 0 ? (
        <div className="surface-card rounded-2xl py-16 px-6 text-center space-y-3">
          <div className="mx-auto h-11 w-11 rounded-2xl bg-[var(--bg-subtle)] flex items-center justify-center text-ink-muted">
            <StickyNote className="h-5 w-5" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-ink">
              {notes.length === 0 ? '还没有随手记' : '没有匹配的随手记'}
            </h3>
            <p className="text-xs text-ink-muted">
              {notes.length === 0
                ? '点击右上角「+ 写随手记」或随时按 Alt+N 记下你的灵感、摘录与待办。'
                : '可以清空关键词或标签筛选再试试。'}
            </p>
          </div>
          {notes.length === 0 && (
            <button
              type="button"
              onClick={() => setComposerOpen(true)}
              className="px-4 py-1.5 rounded-xl bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 text-xs font-medium cursor-pointer"
            >
              写第一条随手记
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {groupedByDate.map((group) => (
            <div key={group.dateKey} className="space-y-3">
              <div className="sticky top-[52px] md:top-0 z-10 py-2 bg-[var(--bg-canvas)]/92 backdrop-blur-md flex items-center justify-between border-b border-hairline/70">
                <h2 className="text-[13.5px] font-semibold text-ink tracking-tight">
                  {formatDateGroupHeader(group.dateKey)}
                </h2>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-ink-secondary border border-hairline">
                  {group.items.length} 条
                </span>
              </div>

              <div className="space-y-3">
                {group.items.map((note) => {
                  const isTall = note.content.length > 360 || note.content.split('\n').length > 8;
                  const expanded = Boolean(expandedIds[note.id]);
                  const showConfirm = confirmDeleteId === note.id;

                  return (
                    <article
                      key={note.id}
                      className="surface-card rounded-2xl p-4 sm:p-5 space-y-3 hover:border-[var(--border-strong)] transition-colors"
                    >
                      {/* Title & Time Row */}
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2 text-[11px] text-ink-muted">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border bg-indigo-50 text-indigo-800 border-indigo-200/80 dark:bg-indigo-500/12 dark:text-indigo-300 dark:border-indigo-500/25 font-medium">
                              <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />
                              随手记
                            </span>
                            <span className="font-mono">{formatTimeHHmm(note.occurredAt)}</span>
                          </div>
                          <h3
                            onClick={() => onSelectMemory(note.id)}
                            className="text-[15.5px] font-semibold text-ink leading-snug hover:text-amber-800 dark:hover:text-amber-300 cursor-pointer break-words"
                          >
                            {note.title}
                          </h3>
                        </div>

                        {note.url && (
                          <a
                            href={note.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] font-mono px-2 py-1 rounded-lg border border-hairline bg-[var(--bg-canvas)] text-ink-secondary hover:text-amber-600 dark:hover:text-amber-400 max-w-[200px]"
                            title={note.url}
                          >
                            <ExternalLink className="h-3 w-3 shrink-0" />
                            <span className="truncate">
                              {note.url.replace(/^https?:\/\/(www\.)?/, '')}
                            </span>
                          </a>
                        )}
                      </div>

                      {/* Markdown Content */}
                      <div
                        className={
                          isTall && !expanded ? 'relative max-h-48 overflow-hidden' : undefined
                        }
                      >
                        <MarkdownRenderer content={note.content} />
                        {isTall && !expanded && (
                          <div
                            className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-[var(--bg-surface)] to-transparent"
                            aria-hidden="true"
                          />
                        )}
                      </div>

                      {isTall && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedIds((prev) => ({ ...prev, [note.id]: !prev[note.id] }))
                          }
                          className="inline-flex items-center gap-1 text-[11.5px] font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                        >
                          {expanded ? (
                            <>
                              <ChevronUp className="h-3.5 w-3.5" />
                              收起正文
                            </>
                          ) : (
                            <>
                              <ChevronDown className="h-3.5 w-3.5" />
                              展开全文
                            </>
                          )}
                        </button>
                      )}

                      {/* Footer: Tags + Actions */}
                      <div className="pt-2.5 border-t border-hairline/70 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          {note.aiTags.map((tag) => (
                            <button
                              key={tag}
                              type="button"
                              onClick={() => setSelectedTag(selectedTag === tag ? '' : tag)}
                              className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-ink-muted hover:text-ink border border-hairline/70 cursor-pointer"
                            >
                              #{tag}
                            </button>
                          ))}
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => onSelectMemory(note.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            查看详情
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(note)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            编辑
                          </button>
                          {showConfirm ? (
                            <div className="inline-flex items-center gap-1 ml-1">
                              <button
                                type="button"
                                disabled={deletingId === note.id}
                                onClick={() => handleDelete(note.id)}
                                className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11.5px] font-medium cursor-pointer disabled:opacity-60"
                              >
                                {deletingId === note.id ? '删除中…' : '确认删除'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2 py-1 rounded-lg text-[11.5px] text-ink-secondary hover:bg-[var(--bg-subtle)] cursor-pointer"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(note.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium text-ink-muted hover:text-rose-600 hover:bg-rose-500/10 transition-colors cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              删除
                            </button>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Edit Note Modal */}
      {editingNote && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center pt-[8vh] px-4 bg-stone-950/45 backdrop-blur-[2px] animate-fade-in"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !savingEdit) setEditingNote(null);
          }}
        >
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-2xl animate-scale-in rounded-2xl border border-hairline bg-[var(--bg-surface)] shadow-2xl overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-hairline">
              <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                <Pencil className="h-4 w-4 text-indigo-500" />
                编辑随手记
              </div>
              <div className="flex items-center gap-2">
                <div className="inline-flex rounded-lg border border-hairline bg-[var(--bg-canvas)] p-0.5">
                  <button
                    type="button"
                    onClick={() => setEditPreview(false)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer ${
                      !editPreview
                        ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
                        : 'text-ink-secondary hover:text-ink border border-transparent'
                    }`}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditPreview(true)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer ${
                      editPreview
                        ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
                        : 'text-ink-secondary hover:text-ink border border-transparent'
                    }`}
                  >
                    Markdown 预览
                  </button>
                </div>
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={() => setEditingNote(null)}
                  className="p-1 rounded-lg text-ink-muted hover:text-ink hover:bg-[var(--bg-subtle)] cursor-pointer"
                  aria-label="关闭编辑弹窗"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="p-5 space-y-3">
              <input
                type="text"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                placeholder="标题"
                className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
              />

              {editPreview ? (
                <div className="min-h-[200px] max-h-[50vh] overflow-y-auto rounded-xl border border-hairline bg-[var(--bg-canvas)]/70 p-4">
                  {editContent.trim() ? (
                    <MarkdownRenderer content={editContent} />
                  ) : (
                    <p className="text-xs text-ink-muted">暂无内容可预览</p>
                  )}
                </div>
              ) : (
                <textarea
                  value={editContent}
                  onChange={(e) => setEditContent(e.target.value)}
                  rows={8}
                  required
                  placeholder="正文（支持 Markdown）…"
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') handleSaveEdit(e);
                  }}
                  className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm leading-relaxed text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60 resize-y"
                />
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="relative">
                  <Link2 className="h-3.5 w-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="url"
                    value={editUrl}
                    onChange={(e) => setEditUrl(e.target.value)}
                    placeholder="关联链接（可选）"
                    className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] pl-8 pr-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
                  />
                </div>
                <div className="relative">
                  <Tag className="h-3.5 w-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={editTags}
                    onChange={(e) => setEditTags(e.target.value)}
                    placeholder="标签，用空格或逗号分隔"
                    className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] pl-8 pr-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between px-5 py-3 border-t border-hairline bg-[var(--bg-subtle)]/40">
              <span className="text-[11px] text-ink-muted font-mono">Ctrl + Enter 快速保存</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={() => setEditingNote(null)}
                  className="px-3.5 py-1.5 rounded-xl border border-hairline text-xs font-medium text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={!editContent.trim() || savingEdit}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  {savingEdit ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  保存修改
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
