import { useEffect, useState } from 'react';
import {
  X,
  ExternalLink,
  Trash2,
  Save,
  Check,
  Tag,
  Plus,
  Sparkles,
  MessageSquareQuote,
  Loader2,
  Clock,
  User,
  Pencil,
  Link2,
} from 'lucide-react';
import type { MemoryRecord } from '@recall/shared';
import { api } from '../lib/api';
import {
  formatDateTimeFull,
  getActionVisual,
  getPlatformMeta,
  formatStarCount,
  LANGUAGE_COLORS,
} from '../lib/meta';
import { MarkdownRenderer } from './MarkdownRenderer';

interface MemoryDetailDrawerProps {
  memoryId: string | null;
  onClose: () => void;
  onUpdated: (item: MemoryRecord) => void;
  onDeleted: (id: string) => void;
  onError: (msg: string) => void;
}

export function MemoryDetailDrawer({
  memoryId,
  onClose,
  onUpdated,
  onDeleted,
  onError,
}: MemoryDetailDrawerProps) {
  const [item, setItem] = useState<MemoryRecord | null>(null);
  const [loading, setLoading] = useState(false);
  const [userNote, setUserNote] = useState('');
  const [noteDirty, setNoteDirty] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);
  const [tagDraft, setTagDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [previewNote, setPreviewNote] = useState(false);

  // Full edit mode for quick notes (source === 'note')
  const [editingQuickNote, setEditingQuickNote] = useState(false);
  const [qnTitle, setQnTitle] = useState('');
  const [qnContent, setQnContent] = useState('');
  const [qnUrl, setQnUrl] = useState('');
  const [qnTags, setQnTags] = useState('');
  const [qnPreview, setQnPreview] = useState(false);
  const [savingQn, setSavingQn] = useState(false);

  useEffect(() => {
    if (!memoryId) {
      setItem(null);
      setConfirmDelete(false);
      setEditingQuickNote(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setConfirmDelete(false);
    setSavedFlag(false);
    setPreviewNote(false);
    setEditingQuickNote(false);
    api
      .getMemory(memoryId)
      .then(({ item: loaded }) => {
        if (cancelled) return;
        setItem(loaded);
        setUserNote(loaded.userNote ?? '');
        setNoteDirty(false);
      })
      .catch((err) => {
        if (!cancelled) onError(err instanceof Error ? err.message : '加载记忆详情失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [memoryId, onError]);

  if (!memoryId) return null;

  const handleSaveNote = async () => {
    if (!item || savingNote) return;
    setSavingNote(true);
    try {
      const { item: updated } = await api.updateMemory(item.id, { userNote });
      setItem(updated);
      setNoteDirty(false);
      setSavedFlag(true);
      onUpdated(updated);
      setTimeout(() => setSavedFlag(false), 1800);
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存批注失败');
    } finally {
      setSavingNote(false);
    }
  };

  const handleAddTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!item) return;
    const clean = tagDraft.trim().replace(/^#/, '');
    if (!clean) return;
    if (item.aiTags.includes(clean)) {
      setTagDraft('');
      return;
    }
    const nextTags = [...item.aiTags, clean];
    try {
      const { item: updated } = await api.updateMemory(item.id, { aiTags: nextTags });
      setItem(updated);
      setTagDraft('');
      onUpdated(updated);
    } catch (err) {
      onError(err instanceof Error ? err.message : '添加标签失败');
    }
  };

  const handleRemoveTag = async (tag: string) => {
    if (!item) return;
    const nextTags = item.aiTags.filter((t) => t !== tag);
    try {
      const { item: updated } = await api.updateMemory(item.id, { aiTags: nextTags });
      setItem(updated);
      onUpdated(updated);
    } catch (err) {
      onError(err instanceof Error ? err.message : '移除标签失败');
    }
  };

  const handleDelete = async () => {
    if (!item || deleting) return;
    setDeleting(true);
    try {
      await api.deleteMemory(item.id);
      onDeleted(item.id);
      onClose();
    } catch (err) {
      onError(err instanceof Error ? err.message : '删除失败');
    } finally {
      setDeleting(false);
    }
  };

  const openQuickNoteEdit = () => {
    if (!item) return;
    setQnTitle(item.title);
    setQnContent(item.content);
    setQnUrl(item.url ?? '');
    setQnTags(item.aiTags.join(' '));
    setQnPreview(false);
    setEditingQuickNote(true);
  };

  const handleSaveQuickNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!item || !qnContent.trim() || savingQn) return;
    setSavingQn(true);
    try {
      const nextTags = Array.from(
        new Set(
          qnTags
            .split(/[,，\s]+/)
            .map((t) => t.trim().replace(/^#/, ''))
            .filter(Boolean)
        )
      );
      const { item: updated } = await api.updateMemory(item.id, {
        title: qnTitle.trim() || item.title,
        content: qnContent.trim(),
        url: qnUrl.trim() ? qnUrl.trim() : null,
        aiTags: nextTags,
      });
      setItem(updated);
      setEditingQuickNote(false);
      onUpdated(updated);
    } catch (err) {
      onError(err instanceof Error ? err.message : '更新随手记失败');
    } finally {
      setSavingQn(false);
    }
  };

  const visual = item ? getActionVisual(item) : null;
  const platformMeta = item ? getPlatformMeta(item.platform) : null;
  const rawLanguage = typeof item?.rawMeta?.language === 'string' ? item.rawMeta.language : null;
  const rawStars = formatStarCount(item?.rawMeta?.stars ?? item?.rawMeta?.stargazers_count);
  const rawNode = typeof item?.rawMeta?.nodeTitle === 'string'
    ? item.rawMeta.nodeTitle
    : typeof item?.rawMeta?.node === 'string'
    ? item.rawMeta.node
    : null;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-stone-950/35 backdrop-blur-[1.5px] animate-fade-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="w-full max-w-2xl h-full bg-[var(--bg-surface)] border-l border-hairline shadow-2xl flex flex-col animate-slide-in">
        {/* Sticky Header */}
        <div className="px-5 py-3.5 border-b border-hairline flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {platformMeta && (
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11.5px] font-medium border shrink-0 ${platformMeta.badgeClass}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${platformMeta.dotClass}`} />
                {platformMeta.label}
              </span>
            )}
            {visual && (
              <span className={`text-xs font-medium truncate ${visual.labelClass}`}>
                {visual.verb}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {item?.source === 'note' && !editingQuickNote && (
              <button
                type="button"
                onClick={openQuickNoteEdit}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-hairline text-xs font-medium text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
              >
                <Pencil className="h-3.5 w-3.5 text-indigo-500" />
                编辑随手记
              </button>
            )}
            {item?.url && (
              <a
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-hairline text-xs font-medium text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] transition-colors"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                原文
              </a>
            )}
            {item &&
              (confirmDelete ? (
                <div className="inline-flex items-center gap-1">
                  <button
                    onClick={handleDelete}
                    disabled={deleting}
                    className="px-2.5 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-medium hover:bg-rose-700 cursor-pointer disabled:opacity-60"
                  >
                    {deleting ? '删除中…' : '确认删除'}
                  </button>
                  <button
                    onClick={() => setConfirmDelete(false)}
                    className="px-2 py-1.5 rounded-lg text-xs text-ink-secondary hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => setConfirmDelete(true)}
                  title="删除这条记忆"
                  className="p-1.5 rounded-lg text-ink-muted hover:text-rose-600 hover:bg-rose-500/10 transition-colors cursor-pointer"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              ))}
            <button
              onClick={onClose}
              aria-label="关闭详情"
              className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5 space-y-6">
          {loading ? (
            <div className="flex items-center justify-center py-20 text-sm text-ink-muted gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              正在加载记忆详情…
            </div>
          ) : !item ? (
            <div className="py-20 text-center text-sm text-ink-muted">未找到该条记忆。</div>
          ) : (
            <>
              {/* Title & Meta */}
              <div className="space-y-2.5">
                <h2 className="text-xl font-semibold tracking-tight text-ink leading-snug">
                  {item.title}
                </h2>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-ink-muted">
                  <span className="inline-flex items-center gap-1 font-mono">
                    <Clock className="h-3.5 w-3.5" />
                    {formatDateTimeFull(item.occurredAt)}
                  </span>
                  {item.counterpart && (
                    <span className="inline-flex items-center gap-1">
                      <User className="h-3.5 w-3.5" />@{item.counterpart}
                    </span>
                  )}
                  {rawLanguage && (
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: LANGUAGE_COLORS[rawLanguage] ?? '#94a3b8' }}
                      />
                      {rawLanguage}
                    </span>
                  )}
                  {rawStars && <span className="font-mono">★ {rawStars}</span>}
                  {rawNode && (
                    <span className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-ink-secondary text-[11px]">
                      {rawNode}
                    </span>
                  )}
                </div>
              </div>

              {/* My Trace Callout */}
              {item.myTrace && (
                <div
                  className={`rounded-xl border p-4 space-y-1.5 ${
                    visual?.kind === 'v2ex_thank'
                      ? 'bg-rose-50/70 border-rose-200/80 dark:bg-rose-500/8 dark:border-rose-500/25'
                      : visual?.kind === 'v2ex_reply'
                      ? 'bg-emerald-50/70 border-emerald-200/80 dark:bg-emerald-500/8 dark:border-emerald-500/25'
                      : 'bg-amber-50/60 border-amber-200/70 dark:bg-amber-500/8 dark:border-amber-500/25'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-ink-secondary">
                    <MessageSquareQuote className="h-3.5 w-3.5" />
                    {visual?.kind === 'v2ex_thank'
                      ? `我当时感谢的回复${item.counterpart ? ` (@${item.counterpart})` : ''}`
                      : visual?.kind === 'v2ex_reply'
                      ? '我当时的回复'
                      : '当时的互动痕迹'}
                  </div>
                  <div className="text-[13.5px] leading-relaxed text-ink">
                    <MarkdownRenderer content={item.myTrace} className="text-[13.5px]" />
                  </div>
                </div>
              )}

              {/* Editable Personal Annotation (userNote) */}
              <div className="rounded-xl border border-hairline bg-[var(--bg-canvas)]/70 p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-ink">我的批注 (Markdown)</span>
                    {savedFlag && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                        <Check className="h-3 w-3" />
                        已保存
                      </span>
                    )}
                    {noteDirty && !savedFlag && (
                      <span className="text-[11px] text-amber-600 dark:text-amber-400">未保存</span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setPreviewNote((v) => !v)}
                      className="px-2 py-1 rounded-lg text-[11px] text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] cursor-pointer"
                    >
                      {previewNote ? '编辑' : '预览'}
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveNote}
                      disabled={savingNote || (!noteDirty && !savedFlag)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium bg-stone-900 text-white hover:bg-stone-800 dark:bg-stone-100 dark:text-stone-900 disabled:opacity-45 cursor-pointer transition-colors"
                    >
                      {savingNote ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Save className="h-3 w-3" />
                      )}
                      保存批注
                    </button>
                  </div>
                </div>

                {previewNote ? (
                  <div className="min-h-[76px] rounded-lg border border-hairline bg-[var(--bg-surface)] p-3">
                    {userNote.trim() ? (
                      <MarkdownRenderer content={userNote} />
                    ) : (
                      <p className="text-xs text-ink-muted">暂无批注内容</p>
                    )}
                  </div>
                ) : (
                  <textarea
                    value={userNote}
                    onChange={(e) => {
                      setUserNote(e.target.value);
                      setNoteDirty(e.target.value !== (item.userNote ?? ''));
                    }}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
                        e.preventDefault();
                        handleSaveNote();
                      }
                    }}
                    rows={3}
                    placeholder="写下你当时为什么收藏它、用在哪里、或者后来的踩坑记录（重同步不会被覆盖）…"
                    className="w-full rounded-lg border border-hairline bg-[var(--bg-surface)] px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60 resize-y leading-relaxed"
                  />
                )}
              </div>

              {/* Editable Tags */}
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-ink-secondary">
                  <Tag className="h-3.5 w-3.5" />
                  标签
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {item.aiTags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-subtle)] border border-hairline px-2.5 py-0.5 text-xs text-ink-secondary"
                    >
                      #{tag}
                      <button
                        type="button"
                        onClick={() => handleRemoveTag(tag)}
                        className="text-ink-muted hover:text-rose-500 cursor-pointer"
                        aria-label={`移除标签 ${tag}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                  <form onSubmit={handleAddTag} className="inline-flex items-center">
                    <input
                      type="text"
                      value={tagDraft}
                      onChange={(e) => setTagDraft(e.target.value)}
                      placeholder="+ 添加标签"
                      className="w-24 focus:w-32 transition-all rounded-full border border-dashed border-[var(--border-strong)] bg-transparent px-2.5 py-0.5 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500"
                    />
                    {tagDraft.trim() && (
                      <button
                        type="submit"
                        className="ml-1 p-1 rounded-full bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 cursor-pointer"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    )}
                  </form>
                </div>
              </div>

              {/* AI Summary */}
              {item.aiSummary && (
                <div className="rounded-xl border border-hairline bg-[var(--bg-subtle)]/45 p-4 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-amber-700 dark:text-amber-400">
                    <Sparkles className="h-3.5 w-3.5" />
                    AI 摘要
                  </div>
                  <p className="text-sm text-ink leading-relaxed">{item.aiSummary}</p>
                  {item.aiKeywords.length > 0 && (
                    <div className="pt-1 flex flex-wrap gap-1">
                      {item.aiKeywords.map((kw) => (
                        <span
                          key={kw}
                          className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-hairline text-ink-muted"
                        >
                          {kw}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Full Content (or Quick Note Edit Mode) */}
              <div className="space-y-2.5 pt-2 border-t border-hairline">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-ink-secondary uppercase tracking-wider">
                    {editingQuickNote ? '编辑随手记' : '正文内容'}
                  </h3>
                  {editingQuickNote && (
                    <div className="inline-flex rounded-lg border border-hairline bg-[var(--bg-canvas)] p-0.5">
                      <button
                        type="button"
                        onClick={() => setQnPreview(false)}
                        className={`px-2 py-0.5 rounded-md text-[11px] font-medium cursor-pointer ${
                          !qnPreview
                            ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
                            : 'text-ink-secondary hover:text-ink border border-transparent'
                        }`}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        onClick={() => setQnPreview(true)}
                        className={`px-2 py-0.5 rounded-md text-[11px] font-medium cursor-pointer ${
                          qnPreview
                            ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
                            : 'text-ink-secondary hover:text-ink border border-transparent'
                        }`}
                      >
                        预览
                      </button>
                    </div>
                  )}
                </div>

                {editingQuickNote ? (
                  <form onSubmit={handleSaveQuickNote} className="space-y-3">
                    <input
                      type="text"
                      value={qnTitle}
                      onChange={(e) => setQnTitle(e.target.value)}
                      placeholder="标题"
                      className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
                    />
                    {qnPreview ? (
                      <div className="min-h-[160px] rounded-xl border border-hairline bg-[var(--bg-canvas)]/70 p-3.5">
                        {qnContent.trim() ? (
                          <MarkdownRenderer content={qnContent} />
                        ) : (
                          <p className="text-xs text-ink-muted">暂无内容可预览</p>
                        )}
                      </div>
                    ) : (
                      <textarea
                        value={qnContent}
                        onChange={(e) => setQnContent(e.target.value)}
                        rows={7}
                        required
                        placeholder="正文（支持 Markdown）…"
                        className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3 py-2 text-sm leading-relaxed text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60 resize-y"
                      />
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="relative">
                        <Link2 className="h-3.5 w-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="url"
                          value={qnUrl}
                          onChange={(e) => setQnUrl(e.target.value)}
                          placeholder="关联链接（可选）"
                          className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] pl-8 pr-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
                        />
                      </div>
                      <div className="relative">
                        <Tag className="h-3.5 w-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={qnTags}
                          onChange={(e) => setQnTags(e.target.value)}
                          placeholder="标签，空格或逗号分隔"
                          className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] pl-8 pr-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        disabled={savingQn}
                        onClick={() => setEditingQuickNote(false)}
                        className="px-3 py-1.5 rounded-lg border border-hairline text-xs text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="submit"
                        disabled={!qnContent.trim() || savingQn}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 text-xs font-medium cursor-pointer disabled:opacity-50"
                      >
                        {savingQn ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Save className="h-3.5 w-3.5" />
                        )}
                        保存随手记
                      </button>
                    </div>
                  </form>
                ) : item.content.trim() ? (
                  <MarkdownRenderer content={item.content} />
                ) : (
                  <p className="text-sm text-ink-muted">暂无正文快照。</p>
                )}
              </div>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
