import type {
  MemoryRecord,
  MemorySearchResult,
  SearchMode,
  SearchRequest,
  SearchResponse,
} from '@recall/shared';
import { createEmbedding, resolveEmbeddingConfig } from '../ai/client.js';
import { normalizeToDate, normalizeVector, type RecallRepository } from '../db/repository.js';
import { createProxiedFetch } from '../net/proxy.js';
import { buildFtsQuery, extractQueryTokens } from './tokenizer.js';

export type EmbeddingGenerator = (text: string) => Promise<number[]>;

const RRF_K = 60;

function dotProduct(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    sum += a[i] * b[i];
  }
  return sum;
}

function buildSnippet(text: string, tokens: string[], maxLen = 140): string {
  if (!text) return '';
  const lower = text.toLowerCase();
  let firstHit = -1;
  for (const token of tokens) {
    const idx = lower.indexOf(token);
    if (idx !== -1 && (firstHit === -1 || idx < firstHit)) {
      firstHit = idx;
    }
  }
  if (firstHit === -1) {
    return text.slice(0, maxLen).replace(/\s+/g, ' ').trim();
  }
  const start = Math.max(0, firstHit - 36);
  const end = Math.min(text.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`;
}

function explainMatch(
  memory: MemoryRecord,
  queryLower: string,
  tokens: string[],
  hasLexical: boolean,
  semanticScore?: number,
): { reason: string; highlights: string[] } {
  const highlights: string[] = [];
  const titleLower = memory.title.toLowerCase();
  const noteLower = memory.userNote.toLowerCase();
  const traceLower = [memory.myTrace, memory.counterpart ?? ''].filter(Boolean).join(' ').toLowerCase();

  let reason = '全文检索命中';
  const titleExact = queryLower.length >= 2 && titleLower.includes(queryLower);
  const noteHit = tokens.some((t) => noteLower.includes(t));
  const traceHit = tokens.some((t) => traceLower.includes(t));
  const tagHit = memory.aiTags.some((tag) =>
    tokens.some((t) => tag.toLowerCase().includes(t)),
  );

  if (titleExact) {
    reason = '标题精准命中';
  } else if (noteHit) {
    reason = '命中你的批注';
    highlights.push(buildSnippet(memory.userNote, tokens));
  } else if (traceHit) {
    reason = '命中你的互动痕迹';
    if (memory.myTrace) {
      highlights.push(buildSnippet(memory.myTrace, tokens));
    } else if (memory.counterpart) {
      highlights.push(`互动对象: ${memory.counterpart}`);
    }
  } else if (tagHit) {
    reason = '标签命中';
  } else if (!hasLexical && semanticScore !== undefined) {
    reason = `AI 语义相关 (${Math.round(semanticScore * 100)}%)`;
  } else if (hasLexical && semanticScore !== undefined && semanticScore >= 0.35) {
    reason = `关键词 + 语义 (${Math.round(semanticScore * 100)}%)`;
  }

  if (highlights.length === 0) {
    if (memory.aiSummary) {
      highlights.push(buildSnippet(memory.aiSummary, tokens));
    } else if (memory.content) {
      highlights.push(buildSnippet(memory.content, tokens));
    }
  }

  return { reason, highlights };
}

function matchesFilters(
  memory: MemoryRecord,
  req: Pick<SearchRequest, 'sources' | 'platforms' | 'actions' | 'fromDate' | 'toDate'>,
): boolean {
  if (req.sources && req.sources.length > 0 && !req.sources.includes(memory.source)) {
    return false;
  }
  if (req.platforms && req.platforms.length > 0 && !req.platforms.includes(memory.platform)) {
    return false;
  }
  if (req.actions && req.actions.length > 0 && !req.actions.includes(memory.action)) {
    return false;
  }
  if (req.fromDate && memory.occurredAt < req.fromDate) {
    return false;
  }
  const normalizedTo = normalizeToDate(req.toDate);
  if (normalizedTo && memory.occurredAt > normalizedTo) {
    return false;
  }
  return true;
}

export async function hybridSearch(
  repo: RecallRepository,
  request: SearchRequest,
  options?: { embed?: EmbeddingGenerator },
): Promise<SearchResponse> {
  const started = Date.now();
  const query = request.query.trim();
  const limit = request.limit ?? 20;

  if (!query) {
    const items = repo.listMemories({
      sources: request.sources,
      platforms: request.platforms,
      actions: request.actions,
      fromDate: request.fromDate,
      toDate: request.toDate,
      limit,
    });
    return {
      results: items.map((item) => ({
        ...item,
        score: 1,
        matchReason: '按时间倒序',
        highlights: item.aiSummary ? [item.aiSummary] : item.content ? [item.content.slice(0, 140)] : [],
      })),
      modeUsed: 'lexical',
      total: items.length,
      tookMs: Date.now() - started,
    };
  }

  const queryLower = query.toLowerCase();
  const tokens = extractQueryTokens(query);
  const ftsQuery = buildFtsQuery(query);
  const candidateLimit = Math.max(limit * 3, 40);

  let modeUsed: SearchMode = request.mode;
  let fallbackReason: string | undefined;

  // 1. Lexical FTS5 recall
  const lexicalMap = new Map<string, { memory: MemoryRecord; rank: number; exactBoost: number }>();
  if (request.mode !== 'semantic' && ftsQuery) {
    const lexicalRows = repo.searchLexicalIds(ftsQuery, {
      sources: request.sources,
      platforms: request.platforms,
      actions: request.actions,
      fromDate: request.fromDate,
      toDate: request.toDate,
      limit: candidateLimit,
    });

    // Apply substring boost + multi-token coverage boost for exact & multi-term matches
    const boosted = lexicalRows.map((entry) => {
      const tLower = entry.memory.title.toLowerCase();
      let boost = 0;
      if (tLower === queryLower) boost += 3.0;
      else if (tLower.includes(queryLower)) boost += 1.5;
      else if (entry.memory.userNote.toLowerCase().includes(queryLower)) boost += 1.0;
      else if (
        entry.memory.myTrace.toLowerCase().includes(queryLower) ||
        (entry.memory.counterpart?.toLowerCase().includes(queryLower) ?? false)
      ) {
        boost += 0.8;
      }

      if (tokens.length > 0) {
        const combined = [
          entry.memory.title,
          entry.memory.myTrace,
          entry.memory.userNote,
          entry.memory.aiSummary,
          entry.memory.aiTags.join(' '),
          entry.memory.content.slice(0, 4000),
        ]
          .join(' ')
          .toLowerCase();
        let matchedCount = 0;
        for (const tok of tokens) {
          if (combined.includes(tok)) matchedCount += 1;
        }
        boost += (matchedCount / tokens.length) * 1.2;
      }

      return { ...entry, exactBoost: boost };
    });

    boosted.sort((a, b) => {
      if (b.exactBoost !== a.exactBoost) return b.exactBoost - a.exactBoost;
      return a.bm25Score - b.bm25Score; // bm25 is negative; smaller = better
    });

    boosted.forEach((entry, index) => {
      lexicalMap.set(entry.memory.id, {
        memory: entry.memory,
        rank: index + 1,
        exactBoost: entry.exactBoost,
      });
    });
  }

  // 2. Semantic vector recall
  const semanticMap = new Map<string, { rank: number; cosine: number }>();
  if (request.mode !== 'lexical') {
    const settings = repo.getSettings();
    const embedCfg = resolveEmbeddingConfig(settings.ai);
    const canEmbed = Boolean(options?.embed || (settings.ai.enabled && embedCfg.isConfigured));
    const embeddings = repo.getAllEmbeddings(
      options?.embed ? undefined : embedCfg.model || undefined,
    );

    if (!canEmbed || embeddings.length === 0) {
      if (request.mode === 'semantic') {
        modeUsed = 'lexical';
        fallbackReason = !canEmbed
          ? '未配置 Embedding 模型，已自动回退为关键词检索'
          : '尚无已生成的向量索引，已自动回退为关键词检索';
      } else {
        modeUsed = 'lexical';
      }
    } else {
      try {
        const queryVecRaw = options?.embed
          ? await options.embed(query)
          : await createEmbedding(
              settings.ai,
              query,
              createProxiedFetch(() => repo.getSettings().proxy),
            );
        const queryVec = normalizeVector(queryVecRaw);

        const scored = embeddings
          .filter((row) => row.dimensions === queryVec.length)
          .map((row) => ({ memoryId: row.memoryId, cosine: dotProduct(queryVec, row.vector) }))
          .filter((row) => row.cosine >= 0.2)
          .sort((a, b) => b.cosine - a.cosine)
          .slice(0, candidateLimit);

        const candidateMemories = repo.getMemoriesByIds(scored.map((s) => s.memoryId));
        const allowedIds = new Set(
          candidateMemories.filter((m) => matchesFilters(m, request)).map((m) => m.id),
        );

        let rank = 1;
        for (const item of scored) {
          if (!allowedIds.has(item.memoryId)) continue;
          semanticMap.set(item.memoryId, { rank, cosine: item.cosine });
          rank += 1;
        }

        if (semanticMap.size > 0 && request.mode === 'hybrid') {
          modeUsed = 'hybrid';
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (request.mode === 'semantic') {
          modeUsed = 'lexical';
          fallbackReason = `语义检索暂不可用（${message}），已回退为关键词检索`;
        } else {
          modeUsed = 'lexical';
          fallbackReason = `向量检索跳过：${message}`;
        }
      }
    }
  }

  // Fallback: if semantic was requested and fell back to lexical with empty lexicalMap, run lexical now
  if (request.mode === 'semantic' && modeUsed === 'lexical' && lexicalMap.size === 0 && ftsQuery) {
    const lexicalRows = repo.searchLexicalIds(ftsQuery, {
      sources: request.sources,
      platforms: request.platforms,
      actions: request.actions,
      fromDate: request.fromDate,
      toDate: request.toDate,
      limit: candidateLimit,
    });
    lexicalRows.forEach((entry, index) => {
      lexicalMap.set(entry.memory.id, {
        memory: entry.memory,
        rank: index + 1,
        exactBoost: 0,
      });
    });
  }

  // 3. Reciprocal Rank Fusion (RRF)
  const candidateIds = new Set<string>([...lexicalMap.keys(), ...semanticMap.keys()]);
  const missingMemoryIds = [...candidateIds].filter((id) => !lexicalMap.has(id));
  const fetchedMissing = repo.getMemoriesByIds(missingMemoryIds);
  const memoryLookup = new Map<string, MemoryRecord>();
  for (const [id, entry] of lexicalMap) {
    memoryLookup.set(id, entry.memory);
  }
  for (const mem of fetchedMissing) {
    memoryLookup.set(mem.id, mem);
  }

  const results: MemorySearchResult[] = [];
  for (const id of candidateIds) {
    const memory = memoryLookup.get(id);
    if (!memory) continue;

    const lex = lexicalMap.get(id);
    const sem = semanticMap.get(id);

    let rrfScore = 0;
    if (lex) {
      rrfScore += 1 / (RRF_K + lex.rank) + lex.exactBoost * 0.01;
    }
    if (sem) {
      rrfScore += 1 / (RRF_K + sem.rank);
    }

    const { reason, highlights } = explainMatch(
      memory,
      queryLower,
      tokens,
      Boolean(lex),
      sem?.cosine,
    );

    results.push({
      ...memory,
      score: Number(rrfScore.toFixed(6)),
      matchReason: reason,
      highlights,
      lexicalRank: lex?.rank,
      semanticScore: sem ? Number(sem.cosine.toFixed(4)) : undefined,
    });
  }

  results.sort((a, b) => b.score - a.score);
  const sliced = results.slice(0, limit);

  return {
    results: sliced,
    modeUsed,
    fallbackReason,
    total: results.length,
    tookMs: Date.now() - started,
  };
}
