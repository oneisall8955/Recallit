import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Search,
  Sparkles,
  Zap,
  AlignLeft,
  Loader2,
  ExternalLink,
  AlertTriangle,
  StickyNote,
  MessageSquareQuote,
  Calendar,
} from 'lucide-react';
import type { MemorySearchResult, SearchMode, SearchResponse } from '@recall/shared';
import { api } from '../lib/api';
import { formatDateTimeFull, getPlatformMeta, PLATFORM_OPTIONS } from '../lib/meta';
import { MarkdownRenderer } from './MarkdownRenderer';

interface SearchViewProps {
  focusTrigger: number;
  refreshToken: number;
  onSelectMemory: (id: string) => void;
  onError: (msg: string) => void;
}

const MODE_OPTIONS: Array<{ id: SearchMode; label: string; desc: string; icon: typeof Sparkles }> = [
  { id: 'hybrid', label: '混合检索', desc: '关键词 + AI 语义融合排序', icon: Zap },
  { id: 'lexical', label: '关键词', desc: '中英分词精准匹配', icon: AlignLeft },
  { id: 'semantic', label: 'AI 语义', desc: '向量相似度模糊回忆', icon: Sparkles },
];

const QUICK_QUERIES = ['ArtexPot', 'proxy', '随手记', 'Docker', 'V2EX'];

export function SearchView({
  focusTrigger,
  refreshToken,
  onSelectMemory,
  onError,
}: SearchViewProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<SearchMode>('hybrid');
  const [platforms, setPlatforms] = useState<string[]>([]);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [loading, setLoading] = useState(false);
  const [response, setResponse] = useState<SearchResponse | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, [focusTrigger]);

  const executeSearch = useCallback(
    async (q: string) => {
      setLoading(true);
      try {
        const res = await api.search({
          query: q.trim(),
          mode,
          platforms: platforms.length ? platforms : undefined,
          fromDate: fromDate || undefined,
          toDate: toDate || undefined,
          limit: 30,
        });
        setResponse(res);
      } catch (err) {
        onError(err instanceof Error ? err.message : '检索失败');
      } finally {
        setLoading(false);
      }
    },
    [mode, platforms, fromDate, toDate, onError]
  );

  // Debounced auto-search
  useEffect(() => {
    const timer = setTimeout(() => {
      executeSearch(query);
    }, 240);
    return () => clearTimeout(timer);
  }, [query, executeSearch, refreshToken]);

  const togglePlatform = (id: string) => {
    setPlatforms((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7 space-y-5 pb-24 md:pb-10">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-ink">快搜</h1>
        <p className="text-sm text-ink-muted mt-0.5">
          基于中英分词 FTS5 + 向量语义 RRF 融合检索，覆盖标题、正文、AI 摘要、你的批注与互动痕迹
        </p>
      </header>

      {/* Search Box */}
      <div className="surface-card rounded-2xl p-3.5 sm:p-4 space-y-3.5 shadow-[0_1px_2px_rgba(28,25,23,0.03)]">
        <div className="relative">
          <Search className="h-4.5 w-4.5 text-ink-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入关键词、仓库名、V2EX 用户名（如 Greenm），或描述你记得的模糊印象…"
            className="w-full rounded-xl border border-hairline bg-[var(--bg-canvas)] pl-10 pr-20 py-3 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-amber-500/70 transition-colors"
          />
          <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
            {loading && <Loader2 className="h-4 w-4 animate-spin text-amber-500" />}
            {query && (
              <button
                onClick={() => setQuery('')}
                className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-ink-muted hover:text-ink cursor-pointer"
              >
                清空
              </button>
            )}
          </div>
        </div>

        {/* Mode Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="inline-flex rounded-xl border border-hairline bg-[var(--bg-canvas)] p-0.5">
            {MODE_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const active = mode === opt.id;
              return (
                <button
                  key={opt.id}
                  onClick={() => setMode(opt.id)}
                  title={opt.desc}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                    active
                      ? 'bg-[var(--bg-surface)] text-ink shadow-xs border border-hairline'
                      : 'text-ink-secondary hover:text-ink border border-transparent'
                  }`}
                >
                  <Icon className={`h-3.5 w-3.5 ${active ? 'text-amber-500' : 'text-ink-muted'}`} />
                  {opt.label}
                </button>
              );
            })}
          </div>

          {/* Date Range */}
          <div className="flex items-center gap-1.5 text-xs">
            <Calendar className="h-3.5 w-3.5 text-ink-muted" />
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="rounded-lg border border-hairline bg-[var(--bg-canvas)] px-2 py-1 text-[11.5px] font-mono text-ink focus:outline-none focus:border-amber-500/60"
            />
            <span className="text-ink-muted">~</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="rounded-lg border border-hairline bg-[var(--bg-canvas)] px-2 py-1 text-[11.5px] font-mono text-ink focus:outline-none focus:border-amber-500/60"
            />
          </div>
        </div>

        {/* Source / Platform Chips */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-hairline">
          <span className="text-[11px] text-ink-muted mr-0.5">来源</span>
          <button
            onClick={() => setPlatforms([])}
            className={`px-2 py-0.5 rounded-full text-[11.5px] border transition-colors cursor-pointer ${
              platforms.length === 0
                ? 'bg-stone-900 text-white border-stone-900 dark:bg-stone-100 dark:text-stone-900 dark:border-stone-100'
                : 'border-hairline text-ink-secondary hover:text-ink'
            }`}
          >
            全部
          </button>
          {PLATFORM_OPTIONS.map((p) => {
            const active = platforms.includes(p.id);
            return (
              <button
                key={p.id}
                onClick={() => togglePlatform(p.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11.5px] border transition-colors cursor-pointer ${
                  active
                    ? p.chipActiveClass
                    : 'border-hairline text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)]/60'
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${p.dotClass}`} />
                {p.label}
              </button>
            );
          })}

          {!query && (
            <div className="ml-auto hidden sm:flex items-center gap-1.5 text-[11px] text-ink-muted">
              <span>试试：</span>
              {QUICK_QUERIES.map((q) => (
                <button
                  key={q}
                  onClick={() => setQuery(q)}
                  className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] hover:text-ink font-mono cursor-pointer"
                >
                  {q}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Latency / Mode Banner */}
      {response && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-ink-muted">
          <div className="flex items-center gap-2">
            <span>
              找到 <strong className="font-mono text-ink">{response.total}</strong> 条结果
            </span>
            <span>·</span>
            <span className="font-mono">{response.tookMs} ms</span>
            <span>·</span>
            <span>
              实际模式：
              <strong className="text-ink-secondary">
                {response.modeUsed === 'hybrid'
                  ? '混合检索'
                  : response.modeUsed === 'semantic'
                  ? 'AI 语义'
                  : '关键词'}
              </strong>
            </span>
          </div>
          {response.fallbackReason && (
            <span className="inline-flex items-center gap-1 text-[11px] px-2.5 py-0.5 rounded-full bg-amber-500/12 text-amber-800 dark:text-amber-300 border border-amber-500/25">
              <AlertTriangle className="h-3 w-3" />
              {response.fallbackReason}
            </span>
          )}
        </div>
      )}

      {/* Results */}
      {response && response.results.length === 0 && !loading ? (
        <div className="surface-card rounded-2xl py-14 text-center space-y-1.5">
          <p className="text-sm font-medium text-ink">没有找到匹配的记忆</p>
          <p className="text-xs text-ink-muted">可以换个词、切换到「AI 语义」或清空来源筛选再试试。</p>
        </div>
      ) : (
        <div className="space-y-3">
          {response?.results.map((item) => (
            <SearchResultCard
              key={item.id}
              item={item}
              onClick={() => onSelectMemory(item.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function SearchResultCard({
  item,
  onClick,
}: {
  item: MemorySearchResult;
  onClick: () => void;
}) {
  const platformMeta = getPlatformMeta(item.platform);
  const snippet = item.highlights[0] || item.aiSummary || item.myTrace || item.content;

  return (
    <article
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
      className="surface-card rounded-2xl p-4 space-y-2.5 transition-all hover:border-[var(--border-strong)] hover:shadow-sm cursor-pointer group"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border ${platformMeta.badgeClass}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${platformMeta.dotClass}`} />
            {platformMeta.label}
          </span>
          {item.matchReason && (
            <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-amber-500/12 text-amber-800 dark:text-amber-300 border border-amber-500/25">
              {item.matchReason}
            </span>
          )}
          <span className="text-[11px] font-mono text-ink-muted">
            {formatDateTimeFull(item.occurredAt)}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {item.semanticScore != null && item.semanticScore > 0 && (
            <span className="text-[10.5px] font-mono text-ink-muted">
              相似度 {(item.semanticScore * 100).toFixed(0)}%
            </span>
          )}
          {item.url && (
            <a
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="text-ink-muted hover:text-amber-600 dark:hover:text-amber-400 p-1"
              title="打开原文"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </div>

      <h3 className="text-[15px] font-semibold text-ink group-hover:text-amber-800 dark:group-hover:text-amber-300 transition-colors leading-snug">
        {item.title}
      </h3>

      {item.source === 'note' && item.content ? (
        <div className="relative max-h-36 overflow-hidden rounded-lg">
          <MarkdownRenderer content={item.content} className="text-[13px]" />
          {item.content.length > 220 && (
            <div
              className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[var(--bg-surface)] to-transparent"
              aria-hidden="true"
            />
          )}
        </div>
      ) : (
        snippet && (
          <p className="text-[13px] text-ink-secondary leading-relaxed line-clamp-3 whitespace-pre-line">
            {snippet.replace(/[#`*>`]+/g, '').trim()}
          </p>
        )
      )}

      {(item.myTrace || item.userNote) && (
        <div className="flex flex-wrap gap-2">
          {item.myTrace && (
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 text-[11px] text-emerald-800 dark:text-emerald-300 max-w-full">
              <MessageSquareQuote className="h-3 w-3 shrink-0" />
              <span className="truncate max-w-[320px]">痕迹：{item.myTrace}</span>
            </span>
          )}
          {item.userNote && (
            <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 text-[11px] text-amber-900 dark:text-amber-200 max-w-full">
              <StickyNote className="h-3 w-3 shrink-0" />
              <span className="truncate max-w-[280px]">批注：{item.userNote}</span>
            </span>
          )}
        </div>
      )}

      {item.aiTags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {item.aiTags.slice(0, 6).map((tag) => (
            <span
              key={tag}
              className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-ink-muted border border-hairline/70"
            >
              #{tag}
            </span>
          ))}
        </div>
      )}
    </article>
  );
}
