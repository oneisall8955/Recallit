import crypto from 'node:crypto';
import { V2EX_BASE_URL } from './v2exAuth.js';

export interface ParsedV2exFavorite {
  topicId: string;
  title: string;
  url: string;
  node: string | null;
  nodeTitle: string | null;
  author: string | null;
  replyCount: number;
  lastReplyTime: string | null;
}

export interface ParsedV2exUserReply {
  externalId: string;
  topicId: string;
  topicTitle: string;
  topicUrl: string;
  topicAuthor: string | null;
  node: string | null;
  nodeTitle: string | null;
  replyContent: string;
  timeText: string;
  occurredAt: string;
  replyAnchor: string | null;
}

export interface ParsedV2exBalanceThank {
  externalId: string;
  occurredAt: string;
  rawTime: string;
  thankedAuthor: string;
  targetKind: 'reply' | 'topic';
  topicId: string;
  topicTitle: string;
  topicUrl: string;
  replyAnchor: string | null;
  amount: string | null;
  rawDescription: string;
}

export interface ParsedV2exTopicReply {
  floor: number;
  replyId: string | null;
  author: string;
  content: string;
  thanks: number;
  timeText: string;
  createdAt?: string | null;
}

export interface ParsedV2exTopic {
  topicId: string;
  title: string;
  url: string;
  node: string | null;
  nodeTitle: string | null;
  author: string | null;
  content: string;
  supplements: string[];
  createdAt: string | null;
  replyCount: number;
  replies: ParsedV2exTopicReply[];
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  rsaquo: '›',
  lsaquo: '‹',
  raquo: '»',
  laquo: '«',
  middot: '·',
  bull: '•',
  copy: '©',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  hearts: '❤',
  heart: '❤',
  times: '×',
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}

/**
 * Converts a V2EX HTML fragment to readable plain text while preserving
 * external URLs inside anchor tags (e.g. GitHub links in replies).
 */
export function htmlToPlainText(html: string): string {
  if (!html) return '';

  let text = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  // Preserve external links even when anchor text hides the URL
  text = text.replace(
    /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_full, rawHref: string, innerHtml: string) => {
      const href = decodeHtmlEntities(rawHref).trim();
      const label = decodeHtmlEntities(innerHtml.replace(/<[^>]+>/g, '')).trim();
      if (/^https?:\/\//i.test(href)) {
        if (!label) return href;
        const normalizedHref = href.replace(/\/+$/, '');
        const normalizedLabel = label.replace(/\/+$/, '');
        if (normalizedLabel.includes(normalizedHref) || normalizedHref.startsWith(normalizedLabel)) {
          return label;
        }
        return `${label} (${href})`;
      }
      return label;
    },
  );

  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|pre|blockquote)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '');

  text = decodeHtmlEntities(text)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return text;
}

/**
 * Extracts the inner HTML of a `<div>` starting at `openTagIndex`, tracking nested
 * `<div>` / `</div>` tags accurately so inner markup never truncates the block.
 */
function extractDivBlock(
  html: string,
  openTagIndex: number,
): { openTag: string; inner: string; endIndex: number } | null {
  const openTagEnd = html.indexOf('>', openTagIndex);
  if (openTagEnd === -1) return null;

  const openTag = html.slice(openTagIndex, openTagEnd + 1);
  if (/\/>\s*$/.test(openTag)) {
    return { openTag, inner: '', endIndex: openTagEnd + 1 };
  }

  const tokenRegex = /<\/?div\b[^>]*>/gi;
  tokenRegex.lastIndex = openTagEnd + 1;

  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(html)) !== null) {
    const token = match[0];
    if (token.startsWith('</')) {
      depth -= 1;
      if (depth === 0) {
        return {
          openTag,
          inner: html.slice(openTagEnd + 1, match.index),
          endIndex: tokenRegex.lastIndex,
        };
      }
    } else if (!/\/>\s*$/.test(token)) {
      depth += 1;
    }
  }

  return {
    openTag,
    inner: html.slice(openTagEnd + 1),
    endIndex: html.length,
  };
}

function findDivBlocksByRegex(
  html: string,
  openTagRegex: RegExp,
): Array<{ openTag: string; inner: string; startIndex: number; endIndex: number; match: RegExpExecArray }> {
  const results: Array<{
    openTag: string;
    inner: string;
    startIndex: number;
    endIndex: number;
    match: RegExpExecArray;
  }> = [];

  const flags = openTagRegex.flags.includes('g') ? openTagRegex.flags : `${openTagRegex.flags}g`;
  const re = new RegExp(openTagRegex.source, flags);

  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const block = extractDivBlock(html, match.index);
    if (!block) continue;
    results.push({
      openTag: block.openTag,
      inner: block.inner,
      startIndex: match.index,
      endIndex: block.endIndex,
      match,
    });
    if (re.lastIndex <= block.endIndex) {
      re.lastIndex = block.endIndex;
    }
  }

  return results;
}

/**
 * Converts V2EX balance/title timestamps like `2026-12-26 14:47:49 +08:00`
 * accurately into UTC ISO-8601 strings.
 */
export function parseV2exBalanceTimestamp(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return new Date().toISOString();

  // Match: 2026-12-26 14:47:49 +08:00 (or +0800, Z, or omitted timezone)
  const fullMatch = trimmed.match(
    /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/i,
  );
  if (fullMatch) {
    const datePart = fullMatch[1];
    const timePart = fullMatch[2];
    let tzPart = fullMatch[3] || '+08:00';
    if (/^[+-]\d{4}$/.test(tzPart)) {
      tzPart = `${tzPart.slice(0, 3)}:${tzPart.slice(3)}`;
    }
    const parsed = new Date(`${datePart}T${timePart}${tzPart}`);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }

  const direct = new Date(trimmed);
  if (!Number.isNaN(direct.getTime())) {
    return direct.toISOString();
  }

  return new Date().toISOString();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function normalizeTimePart(rawTime?: string): string {
  if (!rawTime) return '12:00:00';
  const parts = rawTime.trim().split(':');
  const hh = pad2(Number.parseInt(parts[0] || '0', 10));
  const mm = pad2(Number.parseInt(parts[1] || '0', 10));
  const ss = pad2(Number.parseInt(parts[2] || '0', 10));
  return `${hh}:${mm}:${ss}`;
}

export function parseRelativeOrAbsoluteTime(text: string, now: Date = new Date()): string {
  const trimmed = text.trim();
  if (!trimmed) return now.toISOString();

  if (/\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(trimmed)) {
    return parseV2exBalanceTimestamp(trimmed);
  }

  const dateOnlyMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}:\d{2}(?::\d{2})?))?$/);
  if (dateOnlyMatch) {
    const time = normalizeTimePart(dateOnlyMatch[2]);
    return parseV2exBalanceTimestamp(`${dateOnlyMatch[1]} ${time} +08:00`);
  }

  // Slash dates: 2026/11/15 or 2026/11/15 14:30
  const slashMatch = trimmed.match(
    /(\d{4})\/(\d{1,2})\/(\d{1,2})(?:\s+(\d{1,2}:\d{2}(?::\d{2})?))?/,
  );
  if (slashMatch) {
    const yyyy = slashMatch[1];
    const mm = pad2(Number.parseInt(slashMatch[2], 10));
    const dd = pad2(Number.parseInt(slashMatch[3], 10));
    const time = normalizeTimePart(slashMatch[4]);
    return parseV2exBalanceTimestamp(`${yyyy}-${mm}-${dd} ${time} +08:00`);
  }

  // Chinese dates: "11 月 15 日", "10 月 29 日", "2025 年 10 月 29 日", optional "14:30"
  const cnDateMatch = trimmed.match(
    /(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s+(\d{1,2}:\d{2}(?::\d{2})?))?/,
  );
  if (cnDateMatch) {
    const explicitYear = cnDateMatch[1] ? Number.parseInt(cnDateMatch[1], 10) : null;
    const month = Number.parseInt(cnDateMatch[2], 10);
    const day = Number.parseInt(cnDateMatch[3], 10);
    const time = normalizeTimePart(cnDateMatch[4]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const cnNow = new Date(now.getTime() + 8 * 3_600_000);
      let year = explicitYear ?? cnNow.getUTCFullYear();
      let candidate = new Date(
        `${year}-${pad2(month)}-${pad2(day)}T${time}+08:00`,
      );
      if (
        explicitYear === null &&
        !Number.isNaN(candidate.getTime()) &&
        candidate.getTime() > now.getTime() + 86_400_000
      ) {
        year -= 1;
        candidate = new Date(`${year}-${pad2(month)}-${pad2(day)}T${time}+08:00`);
      }
      if (!Number.isNaN(candidate.getTime())) {
        return candidate.toISOString();
      }
    }
  }

  if (/刚刚|just now/i.test(trimmed)) {
    return now.toISOString();
  }

  let offsetMs = 0;
  let matchedRelative = false;

  const days = trimmed.match(/(\d+)\s*(?:天|days?)/i);
  if (days) {
    offsetMs += Number(days[1]) * 86_400_000;
    matchedRelative = true;
  }
  const hours = trimmed.match(/(\d+)\s*(?:小时|hrs?|hours?)/i);
  if (hours) {
    offsetMs += Number(hours[1]) * 3_600_000;
    matchedRelative = true;
  }
  const mins = trimmed.match(/(\d+)\s*(?:分钟|mins?|minutes?)/i);
  if (mins) {
    offsetMs += Number(mins[1]) * 60_000;
    matchedRelative = true;
  }
  const secs = trimmed.match(/(\d+)\s*(?:秒|secs?|seconds?)/i);
  if (secs) {
    offsetMs += Number(secs[1]) * 1_000;
    matchedRelative = true;
  }

  if (matchedRelative) {
    return new Date(now.getTime() - offsetMs).toISOString();
  }

  const direct = new Date(trimmed);
  if (!Number.isNaN(direct.getTime())) {
    return direct.toISOString();
  }

  return now.toISOString();
}

export function buildReplyExternalId(
  topicId: string,
  _timeText: string,
  content: string,
  replyAnchor?: string | null,
): string {
  const anchor = replyAnchor?.trim();
  if (anchor) {
    return `${topicId}:${anchor}`;
  }
  const hash = crypto
    .createHash('sha1')
    .update(`${topicId}||${content.trim().slice(0, 80)}`)
    .digest('hex')
    .slice(0, 12);
  return `${topicId}:${hash}`;
}

export function extractMaxV2exPage(html: string): number {
  let maxPage = 1;
  for (const match of html.matchAll(/class=["']page_(?:normal|current)["'][^>]*>(\d+)</gi)) {
    const num = Number.parseInt(match[1], 10);
    if (Number.isFinite(num) && num > maxPage) maxPage = num;
  }
  for (const match of html.matchAll(/[?&]p=(\d+)/gi)) {
    const num = Number.parseInt(match[1], 10);
    if (Number.isFinite(num) && num > maxPage) maxPage = num;
  }
  return maxPage;
}

export function hasNextV2exPage(html: string, currentPage: number): boolean {
  const maxPage = extractMaxV2exPage(html);
  return currentPage < maxPage;
}

/**
 * Parses `/my/topics?p=:page` (user's favorited topics).
 */
export function parseV2exFavoritesHtml(html: string): ParsedV2exFavorite[] {
  const items: ParsedV2exFavorite[] = [];
  const seen = new Set<string>();

  const blocks = findDivBlocksByRegex(html, /<div\b[^>]*class=["'][^"']*\bcell\b[^"']*\bitem\b[^"']*["'][^>]*>/i);
  for (const block of blocks) {
    const parsed = parseFavoriteCell(block.inner);
    if (parsed && !seen.has(parsed.topicId)) {
      seen.add(parsed.topicId);
      items.push(parsed);
    }
  }

  // Fallback for table-based favorites layouts without `cell item`
  if (items.length === 0) {
    for (const match of html.matchAll(
      /<span\s+class=["']item_title["'][^>]*>([\s\S]*?)<\/span>/gi,
    )) {
      const linkMatch = match[1].match(/href=["']\/t\/(\d+)(?:#[^"']*)?["'][^>]*>([\s\S]*?)<\/a>/i);
      if (!linkMatch) continue;
      const topicId = linkMatch[1];
      if (seen.has(topicId)) continue;
      seen.add(topicId);
      items.push({
        topicId,
        title: stripTags(linkMatch[2]),
        url: `${V2EX_BASE_URL}/t/${topicId}`,
        node: null,
        nodeTitle: null,
        author: null,
        replyCount: 0,
        lastReplyTime: null,
      });
    }
  }

  return items;
}

function parseFavoriteCell(cellHtml: string): ParsedV2exFavorite | null {
  const titleMatch = cellHtml.match(
    /<span\s+class=["']item_title["'][^>]*>\s*<a\s+[^>]*href=["']\/t\/(\d+)(?:#[^"']*)?["'][^>]*>([\s\S]*?)<\/a>/i,
  );
  if (!titleMatch) return null;

  const topicId = titleMatch[1];
  const title = stripTags(titleMatch[2]);
  if (!title) return null;

  const nodeMatch = cellHtml.match(
    /<a\s+[^>]*class=["']node["'][^>]*href=["']\/go\/([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i,
  ) ?? cellHtml.match(
    /<a\s+[^>]*href=["']\/go\/([^"']+)["'][^>]*class=["']node["'][^>]*>([\s\S]*?)<\/a>/i,
  );

  const authorMatch = cellHtml.match(
    /<strong>\s*<a\s+[^>]*href=["']\/member\/([A-Za-z0-9_-]+)["'][^>]*>/i,
  );

  const replyCountMatch = cellHtml.match(
    /<a\s+[^>]*class=["']count_(?:livid|orange)["'][^>]*>\s*(\d+)\s*<\/a>/i,
  );

  const timeTitleMatch = cellHtml.match(/<span\s+[^>]*title=["'](\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}[^"']*)["'][^>]*>/i);

  return {
    topicId,
    title,
    url: `${V2EX_BASE_URL}/t/${topicId}`,
    node: nodeMatch?.[1] ?? null,
    nodeTitle: nodeMatch?.[2] ? stripTags(nodeMatch[2]) : null,
    author: authorMatch?.[1] ?? null,
    replyCount: replyCountMatch ? Number.parseInt(replyCountMatch[1], 10) : 0,
    lastReplyTime: timeTitleMatch?.[1] ? parseV2exBalanceTimestamp(timeTitleMatch[1]) : null,
  };
}

/**
 * Parses `/member/:username/replies?p=:page`.
 * Pairs each `<div class="dock_area">` with the immediately following `<div class="reply_content">`.
 */
export function parseV2exUserRepliesHtml(
  html: string,
  now: Date = new Date(),
): ParsedV2exUserReply[] {
  const results: ParsedV2exUserReply[] = [];
  const dockBlocks = findDivBlocksByRegex(
    html,
    /<div\b[^>]*class=["'][^"']*\bdock_area\b[^"']*["'][^>]*>/i,
  );

  for (let i = 0; i < dockBlocks.length; i += 1) {
    const dock = dockBlocks[i];
    const nextStart = i + 1 < dockBlocks.length ? dockBlocks[i + 1].startIndex : html.length;
    const afterDock = html.slice(dock.endIndex, nextStart);

    // Extract topic info from dock_area
    const topicLinkMatch = dock.inner.match(
      /<a\s+[^>]*href=["']\/t\/(\d+)(?:#(reply\d+))?["'][^>]*>([\s\S]*?)<\/a>/i,
    );
    if (!topicLinkMatch) continue;

    const topicId = topicLinkMatch[1];
    const replyAnchor = topicLinkMatch[2] ?? null;
    const topicTitle = stripTags(topicLinkMatch[3]);

    const topicAuthorMatch = dock.inner.match(
      /(?:回复了|replied to)\s*<a\s+[^>]*href=["']\/member\/([A-Za-z0-9_-]+)["']/i,
    );
    const nodeMatch = dock.inner.match(
      /<a\s+[^>]*href=["']\/go\/([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i,
    );

    const exactTimeMatch = dock.inner.match(
      /<span\s+[^>]*title=["'](\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}[^"']*)["'][^>]*>/i,
    );
    const fadeSpanMatch = dock.inner.match(/<span\s+class=["']fade["'][^>]*>([\s\S]*?)<\/span>/i);
    const timeText = exactTimeMatch?.[1]?.trim() || (fadeSpanMatch ? stripTags(fadeSpanMatch[1]) : '');
    const occurredAt = parseRelativeOrAbsoluteTime(timeText, now);

    // Find the reply_content div right after this dock_area
    const replyDivMatch = afterDock.match(
      /<div\b[^>]*class=["'][^"']*\breply_content\b[^"']*["'][^>]*>/i,
    );
    if (!replyDivMatch || replyDivMatch.index === undefined) continue;

    const replyBlock = extractDivBlock(afterDock, replyDivMatch.index);
    if (!replyBlock) continue;

    const replyContent = htmlToPlainText(replyBlock.inner);
    if (!replyContent) continue;

    results.push({
      externalId: buildReplyExternalId(topicId, timeText, replyContent, replyAnchor),
      topicId,
      topicTitle: topicTitle || `主题 #${topicId}`,
      topicUrl: `${V2EX_BASE_URL}/t/${topicId}`,
      topicAuthor: topicAuthorMatch?.[1] ?? null,
      node: nodeMatch?.[1] ?? null,
      nodeTitle: nodeMatch?.[2] ? stripTags(nodeMatch[2]) : null,
      replyContent,
      timeText,
      occurredAt,
      replyAnchor,
    });
  }

  return results;
}

/**
 * Parses `/balance?p=:page` rows where column 2 (类型) is `发送谢意` or `Thanks sent`.
 */
export function parseV2exBalanceThanksHtml(html: string): ParsedV2exBalanceThank[] {
  const results: ParsedV2exBalanceThank[] = [];
  const rowMatches = html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi);

  for (const rowMatch of rowMatches) {
    const rowHtml = rowMatch[1];
    const cells = Array.from(rowHtml.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi), (m) => m[1]);
    if (cells.length < 5) continue;

    const typeText = stripTags(cells[1]);
    if (!/发送谢意|thanks\s*sent/i.test(typeText)) continue;

    const rawTime = stripTags(cells[0]);
    const occurredAt = parseV2exBalanceTimestamp(rawTime);
    const amount = stripTags(cells[2]) || null;
    const descHtml = cells[4];
    const rawDescription = stripTags(descHtml);

    const memberMatch = descHtml.match(
      /<a\s+[^>]*href=["']\/member\/([A-Za-z0-9_-]+)["'][^>]*>(?:[\s\S]*?)<\/a>/i,
    );
    const topicMatch = descHtml.match(
      /<a\s+[^>]*href=["']\/t\/(\d+)(?:#(reply\d+))?["'][^>]*>([\s\S]*?)<\/a>/i,
    );

    if (!topicMatch) continue;
    const topicId = topicMatch[1];
    const replyAnchor = topicMatch[2] ?? null;
    const topicTitle = stripTags(topicMatch[3]) || `主题 #${topicId}`;

    let thankedAuthor = memberMatch?.[1] ?? '';
    if (!thankedAuthor) {
      const fallbackAuthor = rawDescription.match(/(?:感谢|Thanked)\s+@?([A-Za-z0-9_-]+)/i);
      thankedAuthor = fallbackAuthor?.[1] ?? '';
    }
    if (!thankedAuthor) continue;

    let targetKind: 'reply' | 'topic';
    if (/的回复|'s\s+reply|\breply\b/i.test(rawDescription)) {
      targetKind = 'reply';
    } else if (/的主题|'s\s+topic|\btopic\b/i.test(rawDescription)) {
      targetKind = 'topic';
    } else {
      targetKind = replyAnchor ? 'reply' : 'topic';
    }

    results.push({
      externalId: `${topicId}:${occurredAt}:${thankedAuthor}`,
      occurredAt,
      rawTime,
      thankedAuthor,
      targetKind,
      topicId,
      topicTitle,
      topicUrl: `${V2EX_BASE_URL}/t/${topicId}`,
      replyAnchor,
      amount,
      rawDescription,
    });
  }

  return results;
}

/**
 * Parses a V2EX topic detail page (`/t/:id?p=1`), including main body,
 * supplements (`.subtle`), and page-1 replies (`.cell[id^="r_"]`).
 */
export function parseV2exTopicHtml(html: string, topicId: string): ParsedV2exTopic {
  const h1Match = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const titleTagMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title =
    (h1Match ? stripTags(h1Match[1]) : '') ||
    (titleTagMatch ? stripTags(titleTagMatch[1]).replace(/\s*-\s*V2EX\s*$/i, '').trim() : '') ||
    `主题 #${topicId}`;

  const headerBlocks = findDivBlocksByRegex(
    html,
    /<div\b[^>]*class=["'][^"']*\bheader\b[^"']*["'][^>]*>/i,
  );
  const headerHtml = headerBlocks[0]?.inner ?? html.slice(0, 4000);

  const nodeMatch = headerHtml.match(
    /<a\s+[^>]*href=["']\/go\/([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i,
  );
  const authorMatch = headerHtml.match(
    /<a\s+[^>]*href=["']\/member\/([A-Za-z0-9_-]+)["'][^>]*>/i,
  );
  const createdMatch = headerHtml.match(
    /title=["'](\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}[^"']*)["']/i,
  );

  // Main topic body: first `.topic_content` outside `.subtle`
  const subtleBlocks = findDivBlocksByRegex(
    html,
    /<div\b[^>]*class=["'][^"']*\bsubtle\b[^"']*["'][^>]*>/i,
  );
  const subtleRanges = subtleBlocks.map((b) => [b.startIndex, b.endIndex] as const);
  const allContentBlocks = findDivBlocksByRegex(
    html,
    /<div\b[^>]*class=["'][^"']*\btopic_content\b[^"']*["'][^>]*>/i,
  );
  const mainBodyBlock = allContentBlocks.find(
    (b) => !subtleRanges.some(([s, e]) => b.startIndex >= s && b.startIndex < e),
  );
  const content = mainBodyBlock ? htmlToPlainText(mainBodyBlock.inner) : '';

  const supplements: string[] = [];
  for (const subtle of subtleBlocks) {
    const subContentBlocks = findDivBlocksByRegex(
      subtle.inner,
      /<div\b[^>]*class=["'][^"']*\btopic_content\b[^"']*["'][^>]*>/i,
    );
    const subText = subContentBlocks[0]
      ? htmlToPlainText(subContentBlocks[0].inner)
      : htmlToPlainText(subtle.inner);
    if (subText) supplements.push(subText);
  }

  // Page-1 replies: `.cell[id^="r_"]`
  const replyBlocks = findDivBlocksByRegex(
    html,
    /<div\b[^>]*\bid=["']r_(\d+)["'][^>]*>/i,
  );
  const replies: ParsedV2exTopicReply[] = [];

  for (let i = 0; i < replyBlocks.length; i += 1) {
    const block = replyBlocks[i];
    const replyId = block.match[1] ?? null;

    const rAuthorMatch = block.inner.match(
      /<strong>\s*<a\s+[^>]*href=["']\/member\/([A-Za-z0-9_-]+)["'][^>]*>/i,
    ) ?? block.inner.match(
      /<a\s+[^>]*href=["']\/member\/([A-Za-z0-9_-]+)["'][^>]*class=["']dark["']/i,
    );
    const author = rAuthorMatch?.[1] ?? 'unknown';

    const rContentBlocks = findDivBlocksByRegex(
      block.inner,
      /<div\b[^>]*class=["'][^"']*\breply_content\b[^"']*["'][^>]*>/i,
    );
    const rContent = rContentBlocks[0] ? htmlToPlainText(rContentBlocks[0].inner) : '';
    if (!rContent) continue;

    const floorMatch = block.inner.match(/<span\s+class=["']no["'][^>]*>\s*(\d+)\s*<\/span>/i);
    const floor = floorMatch ? Number.parseInt(floorMatch[1], 10) : i + 1;

    const thanksMatch = block.inner.match(
      /<span\s+class=["']small\s+fade["'][^>]*>([\s\S]*?)<\/span>/i,
    );
    let thanks = 0;
    if (thanksMatch) {
      const thanksNum = stripTags(thanksMatch[1]).match(/(\d+)/);
      if (thanksNum) thanks = Number.parseInt(thanksNum[1], 10);
    }

    const rExactTime = block.inner.match(
      /<span\s+[^>]*class=["']ago["'][^>]*title=["']([^"']+)["']/i,
    ) ?? block.inner.match(
      /<span\s+[^>]*title=["'](\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}[^"']*)["'][^>]*class=["']ago["']/i,
    );
    const rAgoMatch = block.inner.match(/<span\s+class=["']ago["'][^>]*>([\s\S]*?)<\/span>/i);
    const timeText = rExactTime?.[1]?.trim() || (rAgoMatch ? stripTags(rAgoMatch[1]) : '');
    const createdAt = timeText ? parseRelativeOrAbsoluteTime(timeText) : null;

    replies.push({
      floor,
      replyId,
      author,
      content: rContent,
      thanks,
      timeText,
      createdAt,
    });
  }

  const replyCountMatch = html.match(/<span\s+class=["']gray["'][^>]*>[^<]*?(\d+)\s*(?:条回复|回复|replies)/i);
  const replyCount = replyCountMatch
    ? Math.max(Number.parseInt(replyCountMatch[1], 10), replies.length)
    : replies.length;

  return {
    topicId,
    title,
    url: `${V2EX_BASE_URL}/t/${topicId}`,
    node: nodeMatch?.[1] ?? null,
    nodeTitle: nodeMatch?.[2] ? stripTags(nodeMatch[2]) : null,
    author: authorMatch?.[1] ?? null,
    content,
    supplements,
    createdAt: createdMatch?.[1] ? parseV2exBalanceTimestamp(createdMatch[1]) : null,
    replyCount,
    replies,
  };
}

/**
 * Finds the reply by `thankedAuthor` in page-1 replies, preferring an exact floor
 * match (when `replyAnchor` matches author) and otherwise the highest-thanked reply.
 */
export function findThankedReplyInTopic(
  topic: ParsedV2exTopic,
  thankedAuthor: string,
  replyAnchor?: string | null,
): ParsedV2exTopicReply | null {
  const target = thankedAuthor.trim().toLowerCase();
  if (!target || topic.replies.length === 0) return null;

  const anchorFloorMatch = replyAnchor?.match(/reply(\d+)/i);
  const anchorFloor = anchorFloorMatch ? Number.parseInt(anchorFloorMatch[1], 10) : null;

  const byAuthor = topic.replies.filter((r) => r.author.trim().toLowerCase() === target);
  if (byAuthor.length === 0) return null;

  if (anchorFloor !== null) {
    const exact = byAuthor.find((r) => r.floor === anchorFloor);
    if (exact) return exact;
  }

  if (byAuthor.length === 1) return byAuthor[0];

  return [...byAuthor].sort((a, b) => b.thanks - a.thanks || a.floor - b.floor)[0];
}

/**
 * Matches a user's own reply inside a parsed topic to recover its exact `createdAt` timestamp.
 */
export function findUserReplyInTopic(
  topic: ParsedV2exTopic,
  username: string | undefined,
  replyAnchor: string | null | undefined,
  replyContent: string,
): ParsedV2exTopicReply | null {
  if (!topic.replies.length) return null;
  const userLower = username?.trim().toLowerCase() || '';
  const normPrefix = replyContent.replace(/\s+/g, ' ').trim().slice(0, 32);

  if (replyAnchor) {
    const floorMatch = replyAnchor.match(/reply(\d+)/i);
    const floor = floorMatch ? Number.parseInt(floorMatch[1], 10) : null;
    if (floor !== null) {
      const exact = topic.replies.find(
        (r) =>
          r.floor === floor &&
          (!userLower || r.author.trim().toLowerCase() === userLower),
      );
      if (exact) return exact;
    }
  }

  const byUser = userLower
    ? topic.replies.filter((r) => r.author.trim().toLowerCase() === userLower)
    : topic.replies;

  if (normPrefix) {
    const contentMatch = byUser.find((r) => {
      const rNorm = r.content.replace(/\s+/g, ' ').trim();
      return rNorm.startsWith(normPrefix) || (rNorm.length >= 12 && normPrefix.startsWith(rNorm.slice(0, 24)));
    });
    if (contentMatch) return contentMatch;
  }

  if (userLower && byUser.length === 1) return byUser[0];
  return null;
}

/**
 * Builds rich searchable topic content combining main body, supplements,
 * and summarized first-page replies, capped cleanly around `maxLength` chars.
 */
export function formatV2exRichContent(
  topic: ParsedV2exTopic,
  options: { includeReplies?: boolean; maxLength?: number } = {},
): string {
  const includeReplies = options.includeReplies ?? true;
  const maxLength = options.maxLength ?? 6000;
  const sections: string[] = [];

  if (topic.content.trim()) {
    sections.push(topic.content.trim());
  }

  for (let i = 0; i < topic.supplements.length; i += 1) {
    const sub = topic.supplements[i].trim();
    if (sub) {
      sections.push(`附言 ${i + 1}：\n${sub}`);
    }
  }

  if (includeReplies && topic.replies.length > 0) {
    const replyLines = topic.replies.map((reply) => {
      const heart = reply.thanks > 0 ? ` ❤${reply.thanks}` : '';
      return `[${reply.floor}楼 @${reply.author}${heart}]: ${reply.content.trim()}`;
    });
    sections.push(`精选/首屏回复：\n${replyLines.join('\n')}`);
  }

  const joined = sections.join('\n\n').trim();
  if (joined.length <= maxLength) return joined;

  const sliced = joined.slice(0, maxLength);
  const lastNewline = sliced.lastIndexOf('\n');
  if (lastNewline > maxLength * 0.75) {
    return `${sliced.slice(0, lastNewline).trim()}\n...`;
  }
  return `${sliced.trim()}...`;
}
