import { useEffect, useRef, useState } from 'react';
import { PenLine, X, Link2, Tag, Loader2 } from 'lucide-react';
import type { MemoryRecord } from '@recall/shared';
import { api } from '../lib/api';
import { MarkdownRenderer } from './MarkdownRenderer';

interface QuickNoteModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (item: MemoryRecord) => void;
  onError: (msg: string) => void;
}

export function QuickNoteModal({ open, onClose, onCreated, onError }: QuickNoteModalProps) {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [url, setUrl] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [preview, setPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) {
      setPreview(false);
      setTimeout(() => textareaRef.current?.focus(), 40);
    }
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim() || submitting) return;
    setSubmitting(true);
    try {
      const tags = tagsInput
        .split(/[,，\s]+/)
        .map((t) => t.trim().replace(/^#/, ''))
        .filter(Boolean);
      const { item } = await api.createNote({
        title: title.trim() || undefined,
        content: content.trim(),
        url: url.trim() || undefined,
        tags: tags.length > 0 ? tags : undefined,
      });
      setTitle('');
      setContent('');
      setUrl('');
      setTagsInput('');
      onCreated(item);
      onClose();
    } catch (err) {
      onError(err instanceof Error ? err.message : '保存随手记失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] px-4 bg-stone-950/40 backdrop-blur-[2px] animate-fade-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg animate-scale-in rounded-2xl border border-hairline bg-[var(--bg-surface)] shadow-2xl shadow-stone-950/20 overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-hairline">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <span className="h-6 w-6 rounded-lg bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
              <PenLine className="h-3.5 w-3.5" />
            </span>
            记录一条随手记
          </div>
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-hairline bg-[var(--bg-canvas)] p-0.5">
              <button
                type="button"
                onClick={() => setPreview(false)}
                className={`px-2 py-0.5 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                  !preview
                    ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
                    : 'text-ink-secondary hover:text-ink border border-transparent'
                }`}
              >
                编辑
              </button>
              <button
                type="button"
                onClick={() => setPreview(true)}
                className={`px-2 py-0.5 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                  preview
                    ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
                    : 'text-ink-secondary hover:text-ink border border-transparent'
                }`}
              >
                Markdown 预览
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="text-ink-muted hover:text-ink p-1 rounded-lg hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="p-5 space-y-3">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="标题（可选，留空自动提取首行）"
            className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
          />

          {preview ? (
            <div className="min-h-[132px] max-h-[45vh] overflow-y-auto rounded-xl border border-hairline bg-[var(--bg-canvas)]/70 p-3.5">
              {content.trim() ? (
                <MarkdownRenderer content={content} />
              ) : (
                <p className="text-xs text-ink-muted">暂无可预览的 Markdown 内容…</p>
              )}
            </div>
          ) : (
            <textarea
              ref={textareaRef}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={5}
              required
              placeholder="写下你的灵感、摘录、遇到的问题或某个工具的评价（支持 Markdown）…"
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  handleSubmit(e);
                }
              }}
              className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm leading-relaxed text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60 resize-y"
            />
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="relative">
              <Link2 className="h-3.5 w-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="关联链接（可选）"
                className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] pl-8 pr-3 py-1.5 text-xs text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/60"
              />
            </div>
            <div className="relative">
              <Tag className="h-3.5 w-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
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
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={!content.trim() || submitting}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium bg-stone-900 text-white hover:bg-stone-800 dark:bg-stone-100 dark:text-stone-900 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              保存记忆
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
