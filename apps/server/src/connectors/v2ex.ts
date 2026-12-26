import type { EdgeBatchItem, MemorySource, SyncRunRecord } from '@recall/shared';
import type { RecallRepository } from '../db/repository.js';
import type { EdgeGateway } from '../edge/gateway.js';
import { createProxiedFetch } from '../net/proxy.js';
import {
  V2EX_BASE_URL,
  V2exAuthError,
  V2exCloudflareError,
  buildV2exApiHeaders,
  buildV2exWebHeaders,
  extractUsernameFromHtml,
  hasV2exSessionCookie,
  isCloudflareChallenge,
  parseCloudflareOrAuthError,
} from './v2exAuth.js';
import {
  findThankedReplyInTopic,
  findUserReplyInTopic,
  formatV2exRichContent,
  hasNextV2exPage,
  htmlToPlainText,
  parseV2exBalanceThanksHtml,
  parseV2exFavoritesHtml,
  parseV2exTopicHtml,
  parseV2exUserRepliesHtml,
  type ParsedV2exTopic,
  type ParsedV2exTopicReply,
} from './v2exParser.js';

export interface V2exCursor {
  favTopicId?: string | null;
  replyAnchor?: string | null;
  thankTimestamp?: string | null;
}

export interface V2exConnectionResult {
  ok: boolean;
  username?: string;
  viaPat: boolean;
  viaCookie: boolean;
  error?: string;
}

export interface V2exSyncOptions {
  full?: boolean;
  preferEdge?: boolean;
  signal?: AbortSignal;
  existingRun?: SyncRunRecord;
  fetchImpl?: typeof fetch;
  edgeGateway?: EdgeGateway;
  onNewItems?: () => void;
}

export interface V2exCollectOptions {
  pat?: string;
  cookie?: string;
  username?: string;
  full?: boolean;
  cursor?: string | null;
  fetchFirstPageReplies?: boolean;
  syncThanks?: boolean;
  maxPages?: number;
  maxTopicEnrich?: number;
  batchSize?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onBatch?: (items: EdgeBatchItem[]) => Promise<void> | void;
  hasExisting?: (source: MemorySource, externalId: string) => boolean;
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (err && typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'AbortError') {
    return true;
  }
  return false;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('用户手动停止了同步');
    err.name = 'AbortError';
    throw err;
  }
}

export interface V2exCollectResult {
  items: EdgeBatchItem[];
  cursor: string | null;
  resolvedUsername?: string;
  warnings: string[];
}

interface V2exApiMemberResponse {
  success?: boolean;
  message?: string;
  result?: {
    username?: string;
  };
}

interface V2exApiTopicResponse {
  success?: boolean;
  message?: string;
  result?: {
    id?: number;
    title?: string;
    url?: string;
    content?: string;
    content_rendered?: string;
    created?: number;
    replies?: number;
    node?: {
      name?: string;
      title?: string;
    };
    member?: {
      username?: string;
    };
    supplements?: Array<{
      content?: string;
      content_rendered?: string;
    }>;
  };
}

interface V2exApiRepliesResponse {
  success?: boolean;
  message?: string;
  result?: Array<{
    id?: number;
    content?: string;
    content_rendered?: string;
    created?: number;
    member?: {
      username?: string;
    };
  }>;
}

function parseCursor(raw?: string | null): V2exCursor {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      return {
        favTopicId: typeof obj.favTopicId === 'string' ? obj.favTopicId : null,
        replyAnchor: typeof obj.replyAnchor === 'string' ? obj.replyAnchor : null,
        thankTimestamp: typeof obj.thankTimestamp === 'string' ? obj.thankTimestamp : null,
      };
    }
  } catch {
    // Ignore invalid cursor and start fresh
  }
  return {};
}

async function fetchV2exHtml(
  url: string,
  cookie: string,
  fetchImpl: typeof fetch,
  referer?: string,
  signal?: AbortSignal,
): Promise<string> {
  throwIfAborted(signal);
  const res = await fetchImpl(url, {
    headers: buildV2exWebHeaders({ cookie, referer }),
    redirect: 'follow',
    signal,
  });
  const html = await res.text();
  if (isCloudflareChallenge(res.status, html)) {
    throw new V2exCloudflareError(
      parseCloudflareOrAuthError(res.status, html, res.url) ??
        `V2EX 请求被 Cloudflare 验证拦截（HTTP ${res.status}）`,
      res.status,
    );
  }
  const err = parseCloudflareOrAuthError(res.status, html, res.url);
  if (err) {
    if (res.status === 401 || res.status === 403 || /Cookie 已失效/.test(err)) {
      throw new V2exAuthError(err, res.status);
    }
    throw new Error(err);
  }
  return html;
}

async function fetchMemberViaPat(
  pat: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<{ username: string }> {
  throwIfAborted(signal);
  const res = await fetchImpl(`${V2EX_BASE_URL}/api/v2/member`, {
    headers: buildV2exApiHeaders(pat),
    signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    if (isCloudflareChallenge(res.status, text)) {
      throw new V2exCloudflareError(
        parseCloudflareOrAuthError(res.status, text, res.url) ?? 'Cloudflare 拦截',
        res.status,
      );
    }
    throw new Error(`V2EX API v2 认证失败（HTTP ${res.status}）`);
  }
  const data = (await res.json()) as V2exApiMemberResponse;
  const username = data?.result?.username?.trim();
  if (!data?.success || !username) {
    throw new Error(data?.message || 'V2EX API v2 未返回有效的用户信息');
  }
  return { username };
}

/**
 * Tests V2EX API v2 PAT and/or Web Cookie simultaneously.
 */
export async function testV2exConnection(
  v2ex: { pat?: string; cookie?: string; username?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<V2exConnectionResult> {
  const pat = v2ex.pat?.trim() ?? '';
  const cookie = v2ex.cookie?.trim() ?? '';
  let username = v2ex.username?.trim() || undefined;
  let viaPat = false;
  let viaCookie = false;
  const errors: string[] = [];

  if (!pat && !cookie) {
    return {
      ok: false,
      username,
      viaPat: false,
      viaCookie: false,
      error: '请至少配置 V2EX API v2 PAT 或 Web Cookie（A2/A2O）',
    };
  }

  if (pat) {
    try {
      const member = await fetchMemberViaPat(pat, fetchImpl);
      viaPat = true;
      username = member.username;
    } catch (err) {
      errors.push(`PAT 验证失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (cookie) {
    try {
      const html = await fetchV2exHtml(
        `${V2EX_BASE_URL}/my/topics?p=1`,
        cookie,
        fetchImpl,
        `${V2EX_BASE_URL}/`,
      );
      viaCookie = true;
      if (!username) {
        username = extractUsernameFromHtml(html) ?? undefined;
      }
    } catch (err) {
      errors.push(`Cookie 验证失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    ok: viaPat || viaCookie,
    username,
    viaPat,
    viaCookie,
    error: errors.length > 0 ? errors.join('；') : undefined,
  };
}

async function fetchTopicViaApiV2(
  topicId: string,
  pat: string,
  fetchFirstPageReplies: boolean,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<{ topic: ParsedV2exTopic | null; rateLimited: boolean }> {
  throwIfAborted(signal);
  const topicRes = await fetchImpl(`${V2EX_BASE_URL}/api/v2/topics/${encodeURIComponent(topicId)}`, {
    headers: buildV2exApiHeaders(pat),
    signal,
  });

  if (topicRes.status === 429 || topicRes.status === 401 || topicRes.status === 403) {
    return { topic: null, rateLimited: true };
  }
  if (!topicRes.ok) {
    return { topic: null, rateLimited: false };
  }

  const topicJson = (await topicRes.json()) as V2exApiTopicResponse;
  const t = topicJson?.result;
  if (!topicJson?.success || !t) {
    return { topic: null, rateLimited: false };
  }

  const replies: ParsedV2exTopicReply[] = [];
  let rateLimited = false;

  if (fetchFirstPageReplies) {
    try {
      const repliesRes = await fetchImpl(
        `${V2EX_BASE_URL}/api/v2/topics/${encodeURIComponent(topicId)}/replies?p=1`,
        { headers: buildV2exApiHeaders(pat), signal },
      );
      if (repliesRes.status === 429 || repliesRes.status === 401 || repliesRes.status === 403) {
        rateLimited = true;
      } else if (repliesRes.ok) {
        const repliesJson = (await repliesRes.json()) as V2exApiRepliesResponse;
        const list = Array.isArray(repliesJson?.result) ? repliesJson.result : [];
        for (let i = 0; i < list.length; i += 1) {
          const r = list[i];
          const text = r.content_rendered
            ? htmlToPlainText(r.content_rendered)
            : (r.content ?? '').trim();
          if (!text) continue;
          replies.push({
            floor: i + 1,
            replyId: r.id != null ? String(r.id) : null,
            author: r.member?.username?.trim() || 'unknown',
            content: text,
            thanks: 0,
            timeText: r.created ? new Date(r.created * 1000).toISOString() : '',
            createdAt: r.created ? new Date(r.created * 1000).toISOString() : null,
          });
        }
      }
    } catch (err) {
      if (isAbortError(err, signal)) throw err;
      // Proceed with topic body even if replies call fails
    }
  }

  const content = t.content_rendered
    ? htmlToPlainText(t.content_rendered)
    : (t.content ?? '').trim();

  const supplements = Array.isArray(t.supplements)
    ? t.supplements
        .map((s) => (s.content_rendered ? htmlToPlainText(s.content_rendered) : (s.content ?? '').trim()))
        .filter(Boolean)
    : [];

  return {
    rateLimited,
    topic: {
      topicId,
      title: (t.title ?? '').trim() || `主题 #${topicId}`,
      url: `${V2EX_BASE_URL}/t/${topicId}`,
      node: t.node?.name ?? null,
      nodeTitle: t.node?.title ?? null,
      author: t.member?.username ?? null,
      content,
      supplements,
      createdAt: t.created ? new Date(t.created * 1000).toISOString() : null,
      replyCount: typeof t.replies === 'number' ? t.replies : replies.length,
      replies,
    },
  };
}

/**
 * Reusable collector for both Hub-side sync and Edge Agent local execution.
 */
export async function collectV2exMemories(
  options: V2exCollectOptions,
): Promise<V2exCollectResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const pat = options.pat?.trim() ?? '';
  const cookie = options.cookie?.trim() ?? '';
  const fetchFirstPageReplies = options.fetchFirstPageReplies ?? true;
  const syncThanks = options.syncThanks ?? true;
  const maxPages = options.maxPages ?? 15;
  const maxTopicEnrich = options.maxTopicEnrich ?? (options.full ? 60 : 40);
  const batchSize = Math.max(1, options.batchSize ?? 25);
  const signal = options.signal;
  const previousCursor = options.full ? {} : parseCursor(options.cursor);
  const nextCursor: V2exCursor = {
    favTopicId: previousCursor.favTopicId ?? null,
    replyAnchor: previousCursor.replyAnchor ?? null,
    thankTimestamp: previousCursor.thankTimestamp ?? null,
  };

  let username = options.username?.trim() || undefined;
  const hasCookie = hasV2exSessionCookie(cookie) || Boolean(cookie);
  const warnings: string[] = [];
  const allItems: EdgeBatchItem[] = [];
  const batchBuffer: EdgeBatchItem[] = [];

  const flushBatch = async (force = false) => {
    if (batchBuffer.length === 0) return;
    if (!force && batchBuffer.length < batchSize) return;
    const chunk = batchBuffer.splice(0, batchBuffer.length);
    if (options.onBatch) {
      await options.onBatch(chunk);
    }
  };

  const pushItem = async (item: EdgeBatchItem) => {
    allItems.push(item);
    batchBuffer.push(item);
    await flushBatch(false);
  };

  // Resolve username from PAT if missing
  if (!username && pat) {
    try {
      const member = await fetchMemberViaPat(pat, fetchImpl, signal);
      username = member.username;
    } catch (err) {
      if (isAbortError(err, signal)) throw err;
      warnings.push(`未能通过 PAT 获取用户名：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  let patRateLimited = false;
  let enrichedCount = 0;
  const topicCache = new Map<string, ParsedV2exTopic | null>();

  const getTopicDetail = async (topicId: string): Promise<ParsedV2exTopic | null> => {
    throwIfAborted(signal);
    if (topicCache.has(topicId)) {
      return topicCache.get(topicId) ?? null;
    }
    if (enrichedCount >= maxTopicEnrich) {
      return null;
    }
    enrichedCount += 1;

    let topic: ParsedV2exTopic | null = null;

    // 1. Prefer official API v2 when PAT is configured and not rate-limited
    if (pat && !patRateLimited) {
      try {
        const apiResult = await fetchTopicViaApiV2(
          topicId,
          pat,
          fetchFirstPageReplies,
          fetchImpl,
          signal,
        );
        if (apiResult.rateLimited) {
          patRateLimited = true;
          warnings.push('V2EX API v2 触发限流或鉴权失败，已自动回退到网页 HTML 解析');
        } else {
          topic = apiResult.topic;
        }
      } catch (err) {
        if (isAbortError(err, signal)) throw err;
        // Fall through to HTML parsing
      }
    }

    // 2. Fall back to HTML parsing of `/t/:id?p=1`
    if (!topic) {
      try {
        const html = await fetchV2exHtml(
          `${V2EX_BASE_URL}/t/${encodeURIComponent(topicId)}?p=1`,
          cookie,
          fetchImpl,
          `${V2EX_BASE_URL}/`,
          signal,
        );
        topic = parseV2exTopicHtml(html, topicId);
      } catch (err) {
        if (isAbortError(err, signal)) throw err;
        if (err instanceof V2exCloudflareError) {
          warnings.push(`抓取主题 #${topicId} 详情被 Cloudflare 拦截`);
        }
        topic = null;
      }
    }

    topicCache.set(topicId, topic);
    return topic;
  };

  // 1. Favorites (`/my/topics?p=:page`) — requires Web Cookie
  if (hasCookie) {
    let newestFavTopicId: string | null = nextCursor.favTopicId ?? null;
    for (let page = 1; page <= maxPages; page += 1) {
      throwIfAborted(signal);
      const html = await fetchV2exHtml(
        `${V2EX_BASE_URL}/my/topics?p=${page}`,
        cookie,
        fetchImpl,
        `${V2EX_BASE_URL}/`,
        signal,
      );
      if (!username) {
        username = extractUsernameFromHtml(html) ?? undefined;
      }

      const favorites = parseV2exFavoritesHtml(html);
      if (favorites.length === 0) break;

      let reachedCursor = false;
      for (let i = 0; i < favorites.length; i += 1) {
        const fav = favorites[i];
        if (page === 1 && i === 0) {
          newestFavTopicId = fav.topicId;
        }
        if (
          !options.full &&
          previousCursor.favTopicId &&
          (fav.topicId === previousCursor.favTopicId ||
            options.hasExisting?.('v2ex_favorite', fav.topicId))
        ) {
          reachedCursor = true;
          break;
        }

        const topic = await getTopicDetail(fav.topicId);
        const content = topic
          ? formatV2exRichContent(topic, { includeReplies: fetchFirstPageReplies })
          : '';
        const occurredAt =
          topic?.createdAt || fav.lastReplyTime || new Date().toISOString();

        await pushItem({
          source: 'v2ex_favorite',
          platform: 'v2ex',
          action: 'favorited',
          externalId: String(fav.topicId),
          url: fav.url,
          title: topic?.title || fav.title,
          content,
          myTrace: '',
          counterpart: fav.author ?? topic?.author ?? null,
          occurredAt,
          rawMeta: {
            topicId: fav.topicId,
            node: fav.node ?? topic?.node ?? null,
            nodeTitle: fav.nodeTitle ?? topic?.nodeTitle ?? null,
            author: fav.author ?? topic?.author ?? null,
            replyCount: Math.max(fav.replyCount, topic?.replyCount ?? 0),
          },
        });
      }

      if (reachedCursor || !hasNextV2exPage(html, page)) break;
    }
    nextCursor.favTopicId = newestFavTopicId;
  } else {
    warnings.push('未配置 V2EX Web Cookie，跳过「收藏的主题」同步');
  }

  // 2. User's Replies (`/member/:username/replies?p=:page`) — works with cookie or publicly
  if (username) {
    let newestReplyAnchor: string | null = nextCursor.replyAnchor ?? null;
    for (let page = 1; page <= maxPages; page += 1) {
      throwIfAborted(signal);
      let html: string;
      try {
        html = await fetchV2exHtml(
          `${V2EX_BASE_URL}/member/${encodeURIComponent(username)}/replies?p=${page}`,
          cookie,
          fetchImpl,
          `${V2EX_BASE_URL}/member/${encodeURIComponent(username)}`,
          signal,
        );
      } catch (err) {
        if (isAbortError(err, signal)) throw err;
        if (err instanceof V2exCloudflareError) throw err;
        warnings.push(`拉取用户回复失败：${err instanceof Error ? err.message : String(err)}`);
        break;
      }

      const replies = parseV2exUserRepliesHtml(html);
      if (replies.length === 0) break;

      let reachedCursor = false;
      for (let i = 0; i < replies.length; i += 1) {
        const reply = replies[i];
        if (page === 1 && i === 0) {
          newestReplyAnchor = reply.externalId;
        }
        if (
          !options.full &&
          previousCursor.replyAnchor &&
          (reply.externalId === previousCursor.replyAnchor ||
            options.hasExisting?.('v2ex_reply', reply.externalId))
        ) {
          reachedCursor = true;
          break;
        }

        const topic = await getTopicDetail(reply.topicId);
        const content = topic
          ? formatV2exRichContent(topic, { includeReplies: fetchFirstPageReplies })
          : '';
        const matchedOwnReply = topic
          ? findUserReplyInTopic(topic, username, reply.replyAnchor, reply.replyContent)
          : null;
        const occurredAt = matchedOwnReply?.createdAt || reply.occurredAt;

        await pushItem({
          source: 'v2ex_reply',
          platform: 'v2ex',
          action: 'replied',
          externalId: reply.externalId,
          url: reply.topicUrl,
          title: topic?.title || reply.topicTitle,
          content,
          myTrace: reply.replyContent,
          counterpart: reply.topicAuthor ?? topic?.author ?? null,
          occurredAt,
          rawMeta: {
            topicId: reply.topicId,
            node: reply.node ?? topic?.node ?? null,
            nodeTitle: reply.nodeTitle ?? topic?.nodeTitle ?? null,
            topicAuthor: reply.topicAuthor ?? topic?.author ?? null,
            timeText: reply.timeText,
            replyAnchor: reply.replyAnchor,
          },
        });
      }

      if (reachedCursor || !hasNextV2exPage(html, page)) break;
    }
    nextCursor.replyAnchor = newestReplyAnchor;
  } else {
    warnings.push('未能确定 V2EX 用户名，跳过「我的回复」同步');
  }

  // 3. Sent Thanks (`/balance?p=:page`) — requires Web Cookie and syncThanks !== false
  if (hasCookie && syncThanks) {
    let newestThankTs: string | null = nextCursor.thankTimestamp ?? null;
    for (let page = 1; page <= maxPages; page += 1) {
      throwIfAborted(signal);
      const html = await fetchV2exHtml(
        `${V2EX_BASE_URL}/balance?p=${page}`,
        cookie,
        fetchImpl,
        `${V2EX_BASE_URL}/`,
        signal,
      );
      const thanks = parseV2exBalanceThanksHtml(html);

      // Even if a balance page has no "发送谢意" rows (e.g. only daily login bonuses),
      // keep paging if there's a next page — up to maxPages.
      let reachedCursor = false;
      for (const thank of thanks) {
        if (!newestThankTs || thank.occurredAt > newestThankTs) {
          newestThankTs = thank.occurredAt;
        }

        if (!options.full && previousCursor.thankTimestamp) {
          if (thank.occurredAt < previousCursor.thankTimestamp) {
            reachedCursor = true;
            break;
          }
          if (
            thank.occurredAt === previousCursor.thankTimestamp &&
            (!options.hasExisting || options.hasExisting('v2ex_thank', thank.externalId))
          ) {
            reachedCursor = true;
            break;
          }
        }

        const topic = await getTopicDetail(thank.topicId);
        const topicTitle = topic?.title || thank.topicTitle;
        const content = topic
          ? formatV2exRichContent(topic, { includeReplies: fetchFirstPageReplies })
          : '';

        let matchedReply: ParsedV2exTopicReply | null = null;
        let myTrace: string;
        if (thank.targetKind === 'reply' && thank.thankedAuthor) {
          matchedReply = topic
            ? findThankedReplyInTopic(topic, thank.thankedAuthor, thank.replyAnchor)
            : null;
          myTrace = matchedReply
            ? `感谢了 @${thank.thankedAuthor} 的回复：\n${matchedReply.content}`
            : `感谢了 @${thank.thankedAuthor} 的回复（主题：${topicTitle}）`;
        } else {
          myTrace = `感谢了 @${thank.thankedAuthor} 的主题（${topicTitle}）`;
        }

        await pushItem({
          source: 'v2ex_thank',
          platform: 'v2ex',
          action: 'thanked',
          counterpart: thank.thankedAuthor,
          externalId: `${thank.topicId}:${thank.occurredAt}:${thank.thankedAuthor}`,
          url: thank.topicUrl,
          title: topicTitle,
          content,
          myTrace,
          occurredAt: thank.occurredAt,
          rawMeta: {
            topicId: thank.topicId,
            node: topic?.node ?? null,
            nodeTitle: topic?.nodeTitle ?? null,
            thankedAuthor: thank.thankedAuthor,
            targetKind: thank.targetKind,
            replyAnchor: thank.replyAnchor,
            amount: thank.amount,
            matchedReplyFloor: matchedReply?.floor ?? null,
            rawDescription: thank.rawDescription,
          },
        });
      }

      if (reachedCursor || !hasNextV2exPage(html, page)) break;
    }
    nextCursor.thankTimestamp = newestThankTs;
  }

  await flushBatch(true);

  const hasCursor = Boolean(
    nextCursor.favTopicId || nextCursor.replyAnchor || nextCursor.thankTimestamp,
  );

  return {
    items: allItems,
    cursor: hasCursor ? JSON.stringify(nextCursor) : (options.cursor ?? null),
    resolvedUsername: username,
    warnings,
  };
}

function findV2exEdgeNode(edgeGateway?: EdgeGateway) {
  if (!edgeGateway) return null;
  return (
    edgeGateway
      .getConnectedNodes()
      .find((node) => node.capabilities.includes('v2ex')) ?? null
  );
}

/**
 * Syncs V2EX Favorites, Replies, and Sent Thanks into RecallRepository.
 * Automatically dispatches to a connected Edge Agent when `preferEdge` is set
 * or when direct requests hit a Cloudflare challenge.
 */
export async function syncV2ex(
  repo: RecallRepository,
  options: V2exSyncOptions = {},
): Promise<SyncRunRecord> {
  const settings = repo.getSettings();
  const v2ex = settings.v2ex;
  const previousCursor = options.full ? null : repo.getLatestSyncCursor('v2ex');
  const mode = options.full ? 'full' : 'incremental';

  // Prefer Edge Agent dispatch when explicitly requested and a capable node is online
  if (options.preferEdge) {
    const edgeNode = findV2exEdgeNode(options.edgeGateway);
    if (edgeNode && options.edgeGateway) {
      const run = options.existingRun ?? repo.createSyncRun('v2ex', 'edge');
      const sent = options.edgeGateway.dispatchSyncCommand(edgeNode.nodeId, {
        type: 'sync_command',
        runId: run.id,
        connector: 'v2ex',
        mode,
        cursor: previousCursor,
        options: {
          fetchFirstPageReplies: v2ex.fetchFirstPageReplies,
          syncThanks: v2ex.syncThanks,
        },
      });
      if (sent) return run;
      return repo.finishSyncRun(run.id, {
        status: 'error',
        itemsFetched: 0,
        itemsAdded: 0,
        itemsUpdated: 0,
        cursor: previousCursor,
        error: '无法向边缘客户端下发同步指令（连接已断开）',
      })!;
    }
  }

  if (!v2ex.cookie.trim() && !v2ex.username.trim() && !v2ex.pat.trim()) {
    throw new Error('尚未配置 V2EX Web Cookie、用户名或 API v2 PAT');
  }

  const run = options.existingRun ?? repo.createSyncRun('v2ex', mode);
  const fetchImpl = options.fetchImpl ?? createProxiedFetch(() => repo.getSettings().proxy);
  let itemsFetched = 0;
  let itemsAdded = 0;
  let itemsUpdated = 0;

  try {
    const result = await collectV2exMemories({
      pat: v2ex.pat,
      cookie: v2ex.cookie,
      username: v2ex.username,
      full: options.full,
      cursor: previousCursor,
      fetchFirstPageReplies: v2ex.fetchFirstPageReplies,
      syncThanks: v2ex.syncThanks,
      batchSize: 1,
      signal: options.signal,
      fetchImpl,
      hasExisting: (source, externalId) => repo.hasExternalMemory(source, externalId),
      onBatch: (batch) => {
        for (const item of batch) {
          throwIfAborted(options.signal);
          itemsFetched += 1;
          const { record, action } = repo.upsertMemory({
            source: item.source,
            platform: item.platform,
            action: item.action,
            counterpart: item.counterpart ?? null,
            groupKey: item.groupKey ?? null,
            externalId: item.externalId,
            url: item.url ?? null,
            title: item.title,
            content: item.content ?? '',
            myTrace: item.myTrace ?? '',
            occurredAt: item.occurredAt,
            rawMeta: item.rawMeta ?? {},
          });
          if (action === 'inserted') {
            itemsAdded += 1;
            repo.recordSyncRunItem(run.id, record, 'added');
          } else if (action === 'updated') {
            itemsUpdated += 1;
            repo.recordSyncRunItem(run.id, record, 'updated');
          }
          repo.updateSyncRunProgress(run.id, { itemsFetched, itemsAdded, itemsUpdated });
        }
      },
    });

    throwIfAborted(options.signal);

    if (result.resolvedUsername && result.resolvedUsername !== v2ex.username) {
      repo.saveSettings({ v2ex: { username: result.resolvedUsername } });
    }

    const finished = repo.finishSyncRun(run.id, {
      status: 'success',
      itemsFetched,
      itemsAdded,
      itemsUpdated,
      cursor: result.cursor,
    })!;

    if (itemsAdded > 0 && options.onNewItems) {
      options.onNewItems();
    }

    return finished;
  } catch (err) {
    if (isAbortError(err, options.signal)) {
      return repo.finishSyncRun(run.id, {
        status: 'cancelled',
        itemsFetched,
        itemsAdded,
        itemsUpdated,
        cursor: previousCursor,
        error: '用户手动停止了同步',
      })!;
    }

    // Transparently fall back to Edge Agent if direct fetch hits Cloudflare challenge
    if (err instanceof V2exCloudflareError) {
      const edgeNode = findV2exEdgeNode(options.edgeGateway);
      if (edgeNode && options.edgeGateway) {
        const sent = options.edgeGateway.dispatchSyncCommand(edgeNode.nodeId, {
          type: 'sync_command',
          runId: run.id,
          connector: 'v2ex',
          mode,
          cursor: previousCursor,
          options: {
            fetchFirstPageReplies: v2ex.fetchFirstPageReplies,
            syncThanks: v2ex.syncThanks,
          },
        });
        if (sent) return run;
      }
    }

    const message = err instanceof Error ? err.message : String(err);
    return repo.finishSyncRun(run.id, {
      status: 'error',
      itemsFetched,
      itemsAdded,
      itemsUpdated,
      cursor: previousCursor,
      error: message,
    })!;
  }
}
