'use strict';

const V2EX_BASE_URL = 'https://www.v2ex.com';
const STORAGE_KEY = 'recallEdgeConfig';
const KEEPALIVE_ALARM = 'recall-edge-keepalive';

const DEFAULT_CONFIG = {
  hubUrl: 'http://127.0.0.1:3456',
  edgeToken: '',
  nodeName: 'browser-edge',
  nodeId: '',
  v2exUsername: '',
  lastSyncAt: '',
  lastSyncSummary: '',
};

let ws = null;
let wsStatus = 'disconnected'; // 'disconnected' | 'connecting' | 'connected' | 'error'
let wsError = '';
let isSyncing = false;
let heartbeatTimer = null;
let reconnectTimer = null;
let reconnectAttempt = 0;

// ---------------------------------------------------------------------------
// Config & URL helpers
// ---------------------------------------------------------------------------

function randomNodeId(name) {
  const slug = String(name || 'browser')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 16) || 'browser';
  const rand = Math.random().toString(36).slice(2, 8);
  return `ext-${slug}-${rand}`;
}

async function loadConfig() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  const cfg = Object.assign({}, DEFAULT_CONFIG, stored[STORAGE_KEY] || {});
  if (!cfg.nodeId) {
    cfg.nodeId = randomNodeId(cfg.nodeName);
    await chrome.storage.local.set({ [STORAGE_KEY]: cfg });
  }
  return cfg;
}

async function saveConfig(patch) {
  const current = await loadConfig();
  const next = Object.assign({}, current, patch || {});
  if (!next.nodeId) {
    next.nodeId = randomNodeId(next.nodeName);
  }
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
  return next;
}

function normalizeHubBaseUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return 'http://127.0.0.1:3456';
  if (/^wss?:\/\//i.test(trimmed)) {
    return trimmed
      .replace(/^ws:\/\//i, 'http://')
      .replace(/^wss:\/\//i, 'https://')
      .replace(/\/ws\/edge$/i, '');
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return trimmed;
}

function buildWsUrl(hubUrl, edgeToken) {
  const base = normalizeHubBaseUrl(hubUrl);
  const parsed = new URL(base);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  parsed.pathname = '/ws/edge';
  parsed.search = '';
  if (edgeToken && edgeToken.trim()) {
    parsed.searchParams.set('token', edgeToken.trim());
  }
  return parsed.toString();
}

// ---------------------------------------------------------------------------
// HTML parsing helpers (mirrors apps/server/src/connectors/v2exParser.ts)
// ---------------------------------------------------------------------------

const NAMED_ENTITIES = {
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

function decodeHtmlEntities(input) {
  return String(input || '').replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] || full;
  });
}

function stripTags(html) {
  return decodeHtmlEntities(String(html || '').replace(/<[^>]+>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
}

function htmlToPlainText(html) {
  if (!html) return '';
  let text = String(html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  text = text.replace(
    /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_full, rawHref, innerHtml) => {
      const href = decodeHtmlEntities(rawHref).trim();
      const label = decodeHtmlEntities(String(innerHtml).replace(/<[^>]+>/g, '')).trim();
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

  return decodeHtmlEntities(text)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractDivBlock(html, openTagIndex) {
  const openTagEnd = html.indexOf('>', openTagIndex);
  if (openTagEnd === -1) return null;

  const openTag = html.slice(openTagIndex, openTagEnd + 1);
  if (/\/>\s*$/.test(openTag)) {
    return { openTag, inner: '', endIndex: openTagEnd + 1 };
  }

  const tokenRegex = /<\/?div\b[^>]*>/gi;
  tokenRegex.lastIndex = openTagEnd + 1;

  let depth = 1;
  let match;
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

function findDivBlocksByRegex(html, openTagRegex) {
  const results = [];
  const flags = openTagRegex.flags.includes('g') ? openTagRegex.flags : `${openTagRegex.flags}g`;
  const re = new RegExp(openTagRegex.source, flags);

  let match;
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

function parseV2exBalanceTimestamp(raw) {
  const trimmed = String(raw || '').trim().replace(/\s+/g, ' ');
  if (!trimmed) return new Date().toISOString();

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

function pad2(n) {
  return String(n).padStart(2, '0');
}

function normalizeTimePart(rawTime) {
  if (!rawTime) return '12:00:00';
  const parts = String(rawTime).trim().split(':');
  return `${pad2(Number.parseInt(parts[0] || '0', 10))}:${pad2(Number.parseInt(parts[1] || '0', 10))}:${pad2(Number.parseInt(parts[2] || '0', 10))}`;
}

function parseRelativeOrAbsoluteTime(text, now = new Date()) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return now.toISOString();

  if (/\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(trimmed)) {
    return parseV2exBalanceTimestamp(trimmed);
  }
  const dateOnlyMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}:\d{2}(?::\d{2})?))?$/);
  if (dateOnlyMatch) {
    return parseV2exBalanceTimestamp(`${dateOnlyMatch[1]} ${normalizeTimePart(dateOnlyMatch[2])} +08:00`);
  }
  const slashMatch = trimmed.match(/(\d{4})\/(\d{1,2})\/(\d{1,2})(?:\s+(\d{1,2}:\d{2}(?::\d{2})?))?/);
  if (slashMatch) {
    return parseV2exBalanceTimestamp(
      `${slashMatch[1]}-${pad2(Number.parseInt(slashMatch[2], 10))}-${pad2(Number.parseInt(slashMatch[3], 10))} ${normalizeTimePart(slashMatch[4])} +08:00`,
    );
  }
  const cnMatch = trimmed.match(/(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s+(\d{1,2}:\d{2}(?::\d{2})?))?/);
  if (cnMatch) {
    const explicitYear = cnMatch[1] ? Number.parseInt(cnMatch[1], 10) : null;
    const month = Number.parseInt(cnMatch[2], 10);
    const day = Number.parseInt(cnMatch[3], 10);
    const time = normalizeTimePart(cnMatch[4]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const cnNow = new Date(now.getTime() + 8 * 3600000);
      let year = explicitYear !== null ? explicitYear : cnNow.getUTCFullYear();
      let candidate = new Date(`${year}-${pad2(month)}-${pad2(day)}T${time}+08:00`);
      if (explicitYear === null && !Number.isNaN(candidate.getTime()) && candidate.getTime() > now.getTime() + 86400000) {
        year -= 1;
        candidate = new Date(`${year}-${pad2(month)}-${pad2(day)}T${time}+08:00`);
      }
      if (!Number.isNaN(candidate.getTime())) return candidate.toISOString();
    }
  }
  if (/刚刚|just now/i.test(trimmed)) return now.toISOString();

  let offsetMs = 0;
  let matched = false;
  const days = trimmed.match(/(\d+)\s*(?:天|days?)/i);
  if (days) { offsetMs += Number(days[1]) * 86400000; matched = true; }
  const hours = trimmed.match(/(\d+)\s*(?:小时|hrs?|hours?)/i);
  if (hours) { offsetMs += Number(hours[1]) * 3600000; matched = true; }
  const mins = trimmed.match(/(\d+)\s*(?:分钟|mins?|minutes?)/i);
  if (mins) { offsetMs += Number(mins[1]) * 60000; matched = true; }
  const secs = trimmed.match(/(\d+)\s*(?:秒|secs?|seconds?)/i);
  if (secs) { offsetMs += Number(secs[1]) * 1000; matched = true; }

  if (matched) return new Date(now.getTime() - offsetMs).toISOString();

  const direct = new Date(trimmed);
  if (!Number.isNaN(direct.getTime())) return direct.toISOString();
  return now.toISOString();
}

async function buildReplyExternalId(topicId, _timeText, content, replyAnchor) {
  const anchor = String(replyAnchor || '').trim();
  if (anchor) return `${topicId}:${anchor}`;
  const input = `${topicId}||${String(content || '').trim().slice(0, 80)}`;
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-1', bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 12);
  return `${topicId}:${hex}`;
}

function isCloudflareChallenge(status, html) {
  const lower = String(html || '').toLowerCase();
  if (
    lower.includes('just a moment...') ||
    lower.includes('cf-browser-verification') ||
    lower.includes('__cf_chl_') ||
    lower.includes('cf_chl_opt') ||
    lower.includes('challenges.cloudflare.com') ||
    lower.includes('attention required! | cloudflare') ||
    lower.includes('enable javascript and cookies to continue')
  ) {
    return true;
  }
  return (status === 403 || status === 503) && lower.includes('cloudflare') && lower.includes('ray id');
}

function checkV2exResponseError(status, html, url) {
  if (isCloudflareChallenge(status, html)) {
    return `V2EX 触发了 Cloudflare 人机验证（HTTP ${status}），请先在当前浏览器标签页打开 v2ex.com 完成验证后再同步。`;
  }
  const redirectedToSignin = Boolean(url && /\/signin(?:[?#]|$)/i.test(url));
  const looksLikeSigninForm =
    /<form[^>]+action=["']\/signin["']/i.test(html) && !/href=["']\/signout/i.test(html);
  if (redirectedToSignin || looksLikeSigninForm) {
    return '当前浏览器尚未登录 V2EX，请先在浏览器打开 https://www.v2ex.com 登录后再同步。';
  }
  if (status >= 400) {
    return `V2EX 请求失败（HTTP ${status}）`;
  }
  return null;
}

const RESERVED_USERNAMES = new Set([
  'signin', 'signout', 'signup', 'settings', 'about', 'faq',
  'mission', 'balance', 'notifications', 'topics',
]);

function extractUsernameFromHtml(html) {
  const candidates = [
    /<a\s+[^>]*href=["']\/member\/([A-Za-z0-9_-]{1,40})["'][^>]*class=["'][^"']*\btop\b[^"']*["'][^>]*>\s*\1\s*<\/a>/i,
    /<a\s+[^>]*class=["'][^"']*\btop\b[^"']*["'][^>]*href=["']\/member\/([A-Za-z0-9_-]{1,40})["'][^>]*>\s*\1\s*<\/a>/i,
    /<span\s+class=["']bigger["']>\s*<a\s+href=["']\/member\/([A-Za-z0-9_-]{1,40})["'][^>]*>\s*\1\s*<\/a>\s*<\/span>/i,
    /<a\s+href=["']\/member\/([A-Za-z0-9_-]{1,40})\/replies["']/i,
  ];
  for (const re of candidates) {
    const m = html.match(re);
    if (m && m[1] && !RESERVED_USERNAMES.has(m[1].toLowerCase())) {
      return m[1];
    }
  }
  return null;
}

function hasNextV2exPage(html, currentPage) {
  let maxPage = 1;
  for (const m of html.matchAll(/class=["']page_(?:normal|current)["'][^>]*>(\d+)</gi)) {
    const num = Number.parseInt(m[1], 10);
    if (Number.isFinite(num) && num > maxPage) maxPage = num;
  }
  for (const m of html.matchAll(/[?&]p=(\d+)/gi)) {
    const num = Number.parseInt(m[1], 10);
    if (Number.isFinite(num) && num > maxPage) maxPage = num;
  }
  return currentPage < maxPage;
}

function parseV2exFavoritesHtml(html) {
  const items = [];
  const seen = new Set();
  const blocks = findDivBlocksByRegex(html, /<div\b[^>]*class=["'][^"']*\bcell\b[^"']*\bitem\b[^"']*["'][^>]*>/i);

  for (const block of blocks) {
    const titleMatch = block.inner.match(
      /<span\s+class=["']item_title["'][^>]*>\s*<a\s+[^>]*href=["']\/t\/(\d+)(?:#[^"']*)?["'][^>]*>([\s\S]*?)<\/a>/i,
    );
    if (!titleMatch) continue;
    const topicId = titleMatch[1];
    const title = stripTags(titleMatch[2]);
    if (!title || seen.has(topicId)) continue;
    seen.add(topicId);

    const nodeMatch =
      block.inner.match(/<a\s+[^>]*class=["']node["'][^>]*href=["']\/go\/([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i) ||
      block.inner.match(/<a\s+[^>]*href=["']\/go\/([^"']+)["'][^>]*class=["']node["'][^>]*>([\s\S]*?)<\/a>/i);
    const authorMatch = block.inner.match(/<strong>\s*<a\s+[^>]*href=["']\/member\/([A-Za-z0-9_-]+)["'][^>]*>/i);
    const replyCountMatch = block.inner.match(/<a\s+[^>]*class=["']count_(?:livid|orange)["'][^>]*>\s*(\d+)\s*<\/a>/i);
    const timeTitleMatch = block.inner.match(/<span\s+[^>]*title=["'](\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}[^"']*)["'][^>]*>/i);

    items.push({
      topicId,
      title,
      url: `${V2EX_BASE_URL}/t/${topicId}`,
      node: nodeMatch ? nodeMatch[1] : null,
      nodeTitle: nodeMatch && nodeMatch[2] ? stripTags(nodeMatch[2]) : null,
      author: authorMatch ? authorMatch[1] : null,
      replyCount: replyCountMatch ? Number.parseInt(replyCountMatch[1], 10) : 0,
      lastReplyTime: timeTitleMatch ? parseV2exBalanceTimestamp(timeTitleMatch[1]) : null,
    });
  }
  return items;
}

async function parseV2exUserRepliesHtml(html) {
  const results = [];
  const dockBlocks = findDivBlocksByRegex(
    html,
    /<div\b[^>]*class=["'][^"']*\bdock_area\b[^"']*["'][^>]*>/i,
  );

  for (let i = 0; i < dockBlocks.length; i += 1) {
    const dock = dockBlocks[i];
    const nextStart = i + 1 < dockBlocks.length ? dockBlocks[i + 1].startIndex : html.length;
    const afterDock = html.slice(dock.endIndex, nextStart);

    const topicLinkMatch = dock.inner.match(
      /<a\s+[^>]*href=["']\/t\/(\d+)(?:#(reply\d+))?["'][^>]*>([\s\S]*?)<\/a>/i,
    );
    if (!topicLinkMatch) continue;

    const topicId = topicLinkMatch[1];
    const replyAnchor = topicLinkMatch[2] || null;
    const topicTitle = stripTags(topicLinkMatch[3]) || `主题 #${topicId}`;
    const topicAuthorMatch = dock.inner.match(
      /(?:回复了|replied to)\s*<a\s+[^>]*href=["']\/member\/([A-Za-z0-9_-]+)["']/i,
    );
    const nodeMatch = dock.inner.match(/<a\s+[^>]*href=["']\/go\/([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    const exactTimeMatch = dock.inner.match(
      /<span\s+[^>]*title=["'](\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}[^"']*)["'][^>]*>/i,
    );
    const fadeSpanMatch = dock.inner.match(/<span\s+class=["']fade["'][^>]*>([\s\S]*?)<\/span>/i);
    const timeText = exactTimeMatch ? exactTimeMatch[1].trim() : (fadeSpanMatch ? stripTags(fadeSpanMatch[1]) : '');
    const occurredAt = parseRelativeOrAbsoluteTime(timeText);

    const replyDivMatch = afterDock.match(/<div\b[^>]*class=["'][^"']*\breply_content\b[^"']*["'][^>]*>/i);
    if (!replyDivMatch || replyDivMatch.index === undefined) continue;
    const replyBlock = extractDivBlock(afterDock, replyDivMatch.index);
    if (!replyBlock) continue;
    const replyContent = htmlToPlainText(replyBlock.inner);
    if (!replyContent) continue;

    results.push({
      externalId: await buildReplyExternalId(topicId, timeText, replyContent, replyAnchor),
      topicId,
      topicTitle,
      topicUrl: `${V2EX_BASE_URL}/t/${topicId}`,
      topicAuthor: topicAuthorMatch ? topicAuthorMatch[1] : null,
      node: nodeMatch ? nodeMatch[1] : null,
      nodeTitle: nodeMatch && nodeMatch[2] ? stripTags(nodeMatch[2]) : null,
      replyContent,
      timeText,
      occurredAt,
      replyAnchor,
    });
  }
  return results;
}

function parseV2exBalanceThanksHtml(html) {
  const results = [];
  for (const rowMatch of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = Array.from(rowMatch[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi), (m) => m[1]);
    if (cells.length < 5) continue;

    const typeText = stripTags(cells[1]);
    if (!/发送谢意|thanks\s*sent/i.test(typeText)) continue;

    const rawTime = stripTags(cells[0]);
    const occurredAt = parseV2exBalanceTimestamp(rawTime);
    const amount = stripTags(cells[2]) || null;
    const descHtml = cells[4];
    const rawDescription = stripTags(descHtml);

    const memberMatch = descHtml.match(/<a\s+[^>]*href=["']\/member\/([A-Za-z0-9_-]+)["'][^>]*>/i);
    const topicMatch = descHtml.match(/<a\s+[^>]*href=["']\/t\/(\d+)(?:#(reply\d+))?["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!topicMatch) continue;

    const topicId = topicMatch[1];
    const replyAnchor = topicMatch[2] || null;
    const topicTitle = stripTags(topicMatch[3]) || `主题 #${topicId}`;

    let thankedAuthor = memberMatch ? memberMatch[1] : '';
    if (!thankedAuthor) {
      const fb = rawDescription.match(/(?:感谢|Thanked)\s+@?([A-Za-z0-9_-]+)/i);
      thankedAuthor = fb ? fb[1] : '';
    }
    if (!thankedAuthor) continue;

    let targetKind;
    if (/的回复|'s\s+reply|\breply\b/i.test(rawDescription)) targetKind = 'reply';
    else if (/的主题|'s\s+topic|\btopic\b/i.test(rawDescription)) targetKind = 'topic';
    else targetKind = replyAnchor ? 'reply' : 'topic';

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

function parseV2exTopicHtml(html, topicId) {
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
  const headerHtml = headerBlocks[0] ? headerBlocks[0].inner : html.slice(0, 4000);
  const nodeMatch = headerHtml.match(/<a\s+[^>]*href=["']\/go\/([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
  const authorMatch = headerHtml.match(/<a\s+[^>]*href=["']\/member\/([A-Za-z0-9_-]+)["'][^>]*>/i);
  const createdMatch = headerHtml.match(/title=["'](\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}[^"']*)["']/i);

  const subtleBlocks = findDivBlocksByRegex(
    html,
    /<div\b[^>]*class=["'][^"']*\bsubtle\b[^"']*["'][^>]*>/i,
  );
  const subtleRanges = subtleBlocks.map((b) => [b.startIndex, b.endIndex]);
  const allContentBlocks = findDivBlocksByRegex(
    html,
    /<div\b[^>]*class=["'][^"']*\btopic_content\b[^"']*["'][^>]*>/i,
  );
  const mainBodyBlock = allContentBlocks.find(
    (b) => !subtleRanges.some(([s, e]) => b.startIndex >= s && b.startIndex < e),
  );
  const content = mainBodyBlock ? htmlToPlainText(mainBodyBlock.inner) : '';

  const supplements = [];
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

  const replyBlocks = findDivBlocksByRegex(html, /<div\b[^>]*\bid=["']r_(\d+)["'][^>]*>/i);
  const replies = [];
  for (let i = 0; i < replyBlocks.length; i += 1) {
    const block = replyBlocks[i];
    const rAuthorMatch =
      block.inner.match(/<strong>\s*<a\s+[^>]*href=["']\/member\/([A-Za-z0-9_-]+)["'][^>]*>/i) ||
      block.inner.match(/<a\s+[^>]*href=["']\/member\/([A-Za-z0-9_-]+)["'][^>]*class=["']dark["']/i);
    const author = rAuthorMatch ? rAuthorMatch[1] : 'unknown';

    const rContentBlocks = findDivBlocksByRegex(
      block.inner,
      /<div\b[^>]*class=["'][^"']*\breply_content\b[^"']*["'][^>]*>/i,
    );
    const rContent = rContentBlocks[0] ? htmlToPlainText(rContentBlocks[0].inner) : '';
    if (!rContent) continue;

    const floorMatch = block.inner.match(/<span\s+class=["']no["'][^>]*>\s*(\d+)\s*<\/span>/i);
    const floor = floorMatch ? Number.parseInt(floorMatch[1], 10) : i + 1;

    const thanksMatch = block.inner.match(/<span\s+class=["']small\s+fade["'][^>]*>([\s\S]*?)<\/span>/i);
    let thanks = 0;
    if (thanksMatch) {
      const n = stripTags(thanksMatch[1]).match(/(\d+)/);
      if (n) thanks = Number.parseInt(n[1], 10);
    }

    const rExactTime =
      block.inner.match(/<span\s+[^>]*class=["']ago["'][^>]*title=["']([^"']+)["']/i) ||
      block.inner.match(/<span\s+[^>]*title=["'](\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}[^"']*)["'][^>]*class=["']ago["']/i);
    const rAgoMatch = block.inner.match(/<span\s+class=["']ago["'][^>]*>([\s\S]*?)<\/span>/i);
    const rTimeText = rExactTime ? rExactTime[1].trim() : (rAgoMatch ? stripTags(rAgoMatch[1]) : '');
    const createdAt = rTimeText ? parseRelativeOrAbsoluteTime(rTimeText) : null;

    replies.push({ floor, author, content: rContent, thanks, createdAt });
  }

  const replyCountMatch = html.match(/<span\s+class=["']gray["'][^>]*>[^<]*?(\d+)\s*(?:条回复|回复|replies)/i);
  const replyCount = replyCountMatch
    ? Math.max(Number.parseInt(replyCountMatch[1], 10), replies.length)
    : replies.length;

  return {
    topicId,
    title,
    url: `${V2EX_BASE_URL}/t/${topicId}`,
    node: nodeMatch ? nodeMatch[1] : null,
    nodeTitle: nodeMatch && nodeMatch[2] ? stripTags(nodeMatch[2]) : null,
    author: authorMatch ? authorMatch[1] : null,
    content,
    supplements,
    createdAt: createdMatch ? parseV2exBalanceTimestamp(createdMatch[1]) : null,
    replyCount,
    replies,
  };
}

function findThankedReplyInTopic(topic, thankedAuthor, replyAnchor) {
  const target = String(thankedAuthor || '').trim().toLowerCase();
  if (!target || !topic || !Array.isArray(topic.replies) || topic.replies.length === 0) return null;

  const anchorMatch = replyAnchor ? String(replyAnchor).match(/reply(\d+)/i) : null;
  const anchorFloor = anchorMatch ? Number.parseInt(anchorMatch[1], 10) : null;

  const byAuthor = topic.replies.filter((r) => String(r.author || '').trim().toLowerCase() === target);
  if (byAuthor.length === 0) return null;

  if (anchorFloor !== null) {
    const exact = byAuthor.find((r) => r.floor === anchorFloor);
    if (exact) return exact;
  }
  if (byAuthor.length === 1) return byAuthor[0];
  return byAuthor.slice().sort((a, b) => b.thanks - a.thanks || a.floor - b.floor)[0];
}

function findUserReplyInTopic(topic, username, replyAnchor, replyContent) {
  if (!topic || !Array.isArray(topic.replies) || topic.replies.length === 0) return null;
  const userLower = String(username || '').trim().toLowerCase();
  const normPrefix = String(replyContent || '').replace(/\s+/g, ' ').trim().slice(0, 32);

  if (replyAnchor) {
    const fm = String(replyAnchor).match(/reply(\d+)/i);
    const floor = fm ? Number.parseInt(fm[1], 10) : null;
    if (floor !== null) {
      const exact = topic.replies.find((r) => r.floor === floor && (!userLower || String(r.author || '').trim().toLowerCase() === userLower));
      if (exact) return exact;
    }
  }
  const byUser = userLower ? topic.replies.filter((r) => String(r.author || '').trim().toLowerCase() === userLower) : topic.replies;
  if (normPrefix) {
    const cm = byUser.find((r) => {
      const rn = String(r.content || '').replace(/\s+/g, ' ').trim();
      return rn.startsWith(normPrefix) || (rn.length >= 12 && normPrefix.startsWith(rn.slice(0, 24)));
    });
    if (cm) return cm;
  }
  if (userLower && byUser.length === 1) return byUser[0];
  return null;
}

function formatV2exRichContent(topic, includeReplies = true, maxLength = 6000) {
  const sections = [];
  if (topic.content && topic.content.trim()) {
    sections.push(topic.content.trim());
  }
  for (let i = 0; i < topic.supplements.length; i += 1) {
    const sub = topic.supplements[i].trim();
    if (sub) sections.push(`附言 ${i + 1}：\n${sub}`);
  }
  if (includeReplies && topic.replies.length > 0) {
    const lines = topic.replies.map((r) => {
      const heart = r.thanks > 0 ? ` ❤${r.thanks}` : '';
      return `[${r.floor}楼 @${r.author}${heart}]: ${r.content.trim()}`;
    });
    sections.push(`精选/首屏回复：\n${lines.join('\n')}`);
  }
  const joined = sections.join('\n\n').trim();
  if (joined.length <= maxLength) return joined;
  const sliced = joined.slice(0, maxLength);
  const lastNl = sliced.lastIndexOf('\n');
  return lastNl > maxLength * 0.75 ? `${sliced.slice(0, lastNl).trim()}\n...` : `${sliced.trim()}...`;
}

// ---------------------------------------------------------------------------
// V2EX Browser-Credential Collector
// ---------------------------------------------------------------------------

async function fetchV2exHtml(url) {
  const res = await fetch(url, {
    credentials: 'include',
    redirect: 'follow',
  });
  const html = await res.text();
  const err = checkV2exResponseError(res.status, html, res.url);
  if (err) throw new Error(err);
  return html;
}

function parseCursor(raw) {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function collectV2exViaBrowser(options) {
  const full = Boolean(options.full);
  const fetchFirstPageReplies = options.fetchFirstPageReplies !== false;
  const syncThanks = options.syncThanks !== false;
  const maxPages = full ? 10 : 3;
  const maxTopicEnrich = full ? 45 : 30;
  const previousCursor = full ? {} : parseCursor(options.cursor);
  const nextCursor = {
    favTopicId: previousCursor.favTopicId || null,
    replyAnchor: previousCursor.replyAnchor || null,
    thankTimestamp: previousCursor.thankTimestamp || null,
  };

  let username = (options.username || '').trim();
  const items = [];
  const buffer = [];
  const topicCache = new Map();
  let enrichedCount = 0;

  const flush = async (force = false) => {
    if (buffer.length === 0) return;
    if (!force && buffer.length < 20) return;
    const chunk = buffer.splice(0, buffer.length);
    if (typeof options.onBatch === 'function') {
      await options.onBatch(chunk);
    }
  };

  const pushItem = async (item) => {
    items.push(item);
    buffer.push(item);
    await flush(false);
  };

  const getTopic = async (topicId) => {
    if (topicCache.has(topicId)) return topicCache.get(topicId);
    if (enrichedCount >= maxTopicEnrich) return null;
    enrichedCount += 1;
    try {
      const html = await fetchV2exHtml(`${V2EX_BASE_URL}/t/${encodeURIComponent(topicId)}?p=1`);
      const parsed = parseV2exTopicHtml(html, topicId);
      topicCache.set(topicId, parsed);
      return parsed;
    } catch {
      topicCache.set(topicId, null);
      return null;
    }
  };

  // 1. Favorites (`/my/topics?p=:page`)
  let favCount = 0;
  for (let page = 1; page <= maxPages; page += 1) {
    const html = await fetchV2exHtml(`${V2EX_BASE_URL}/my/topics?p=${page}`);
    if (!username) {
      username = extractUsernameFromHtml(html) || '';
    }
    const favs = parseV2exFavoritesHtml(html);
    if (favs.length === 0) break;

    let stopped = false;
    for (let i = 0; i < favs.length; i += 1) {
      const fav = favs[i];
      if (page === 1 && i === 0) nextCursor.favTopicId = fav.topicId;
      if (!full && previousCursor.favTopicId && fav.topicId === previousCursor.favTopicId) {
        stopped = true;
        break;
      }
      const topic = await getTopic(fav.topicId);
      const content = topic ? formatV2exRichContent(topic, fetchFirstPageReplies) : '';
      favCount += 1;
      await pushItem({
        source: 'v2ex_favorite',
        platform: 'v2ex',
        action: 'favorited',
        externalId: String(fav.topicId),
        url: fav.url,
        title: (topic && topic.title) || fav.title,
        content,
        myTrace: '',
        counterpart: fav.author || (topic && topic.author) || null,
        occurredAt: (topic && topic.createdAt) || fav.lastReplyTime || new Date().toISOString(),
        rawMeta: {
          topicId: fav.topicId,
          node: fav.node || (topic && topic.node) || null,
          nodeTitle: fav.nodeTitle || (topic && topic.nodeTitle) || null,
          author: fav.author || (topic && topic.author) || null,
          replyCount: Math.max(fav.replyCount, (topic && topic.replyCount) || 0),
        },
      });
    }
    if (stopped || !hasNextV2exPage(html, page)) break;
  }

  // 2. User Replies (`/member/:username/replies?p=:page`)
  let replyCount = 0;
  if (username) {
    for (let page = 1; page <= maxPages; page += 1) {
      const html = await fetchV2exHtml(
        `${V2EX_BASE_URL}/member/${encodeURIComponent(username)}/replies?p=${page}`,
      );
      const replies = await parseV2exUserRepliesHtml(html);
      if (replies.length === 0) break;

      let stopped = false;
      for (let i = 0; i < replies.length; i += 1) {
        const reply = replies[i];
        if (page === 1 && i === 0) nextCursor.replyAnchor = reply.externalId;
        if (!full && previousCursor.replyAnchor && reply.externalId === previousCursor.replyAnchor) {
          stopped = true;
          break;
        }
        const topic = await getTopic(reply.topicId);
        const content = topic ? formatV2exRichContent(topic, fetchFirstPageReplies) : '';
        const matchedOwn = findUserReplyInTopic(topic, username, reply.replyAnchor, reply.replyContent);
        const occurredAt = (matchedOwn && matchedOwn.createdAt) || reply.occurredAt;
        replyCount += 1;
        await pushItem({
          source: 'v2ex_reply',
          platform: 'v2ex',
          action: 'replied',
          externalId: reply.externalId,
          url: reply.topicUrl,
          title: (topic && topic.title) || reply.topicTitle,
          content,
          myTrace: reply.replyContent,
          counterpart: reply.topicAuthor || (topic && topic.author) || null,
          occurredAt,
          rawMeta: {
            topicId: reply.topicId,
            node: reply.node || (topic && topic.node) || null,
            nodeTitle: reply.nodeTitle || (topic && topic.nodeTitle) || null,
            topicAuthor: reply.topicAuthor || (topic && topic.author) || null,
            timeText: reply.timeText,
            replyAnchor: reply.replyAnchor,
          },
        });
      }
      if (stopped || !hasNextV2exPage(html, page)) break;
    }
  }

  // 3. Sent Thanks (`/balance?p=:page`)
  let thankCount = 0;
  if (syncThanks) {
    let newestThankTs = nextCursor.thankTimestamp;
    for (let page = 1; page <= maxPages; page += 1) {
      const html = await fetchV2exHtml(`${V2EX_BASE_URL}/balance?p=${page}`);
      const thanks = parseV2exBalanceThanksHtml(html);

      let stopped = false;
      for (const thank of thanks) {
        if (!newestThankTs || thank.occurredAt > newestThankTs) {
          newestThankTs = thank.occurredAt;
        }
        if (!full && previousCursor.thankTimestamp && thank.occurredAt <= previousCursor.thankTimestamp) {
          stopped = true;
          break;
        }
        const topic = await getTopic(thank.topicId);
        const topicTitle = (topic && topic.title) || thank.topicTitle;
        const content = topic ? formatV2exRichContent(topic, fetchFirstPageReplies) : '';
        let matched = null;
        let myTrace;
        if (thank.targetKind === 'reply' && thank.thankedAuthor) {
          matched = topic ? findThankedReplyInTopic(topic, thank.thankedAuthor, thank.replyAnchor) : null;
          myTrace = matched
            ? `感谢了 @${thank.thankedAuthor} 的回复：\n${matched.content}`
            : `感谢了 @${thank.thankedAuthor} 的回复（主题：${topicTitle}）`;
        } else {
          myTrace = `感谢了 @${thank.thankedAuthor} 的主题（${topicTitle}）`;
        }
        thankCount += 1;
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
            node: (topic && topic.node) || null,
            nodeTitle: (topic && topic.nodeTitle) || null,
            thankedAuthor: thank.thankedAuthor,
            targetKind: thank.targetKind,
            replyAnchor: thank.replyAnchor,
            amount: thank.amount,
            matchedReplyFloor: matched ? matched.floor : null,
            rawDescription: thank.rawDescription,
          },
        });
      }
      if (stopped || !hasNextV2exPage(html, page)) break;
    }
    nextCursor.thankTimestamp = newestThankTs;
  }

  await flush(true);

  const hasCursor = Boolean(nextCursor.favTopicId || nextCursor.replyAnchor || nextCursor.thankTimestamp);
  return {
    items,
    favCount,
    replyCount,
    thankCount,
    username,
    cursor: hasCursor ? JSON.stringify(nextCursor) : (options.cursor || null),
  };
}

// ---------------------------------------------------------------------------
// WebSocket Hub Connection
// ---------------------------------------------------------------------------

function clearTimers() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function sendWs(msg) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

async function reportEdgeAlert(eventName, severity, title, detail, authValid) {
  try {
    const cfg = await loadConfig();
    const payload = {
      type: 'edge_alert',
      nodeId: cfg.nodeId,
      nodeName: cfg.nodeName || 'browser-edge',
      eventName,
      severity,
      source: 'edge_extension',
      title,
      detail: String(detail || ''),
    };
    if (typeof authValid === 'boolean') payload.authValid = authValid;

    if (ws && ws.readyState === WebSocket.OPEN) {
      sendWs(payload);
      return;
    }

    const base = normalizeHubBaseUrl(cfg.hubUrl);
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.edgeToken) headers.Authorization = `Bearer ${cfg.edgeToken}`;
    await fetch(`${base}/api/alerts/report`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
  } catch {
    // Best-effort reporting
  }
}

async function handleWsSyncCommand(command) {
  if (command.connector !== 'v2ex') {
    sendWs({
      type: 'sync_error',
      runId: command.runId,
      connector: command.connector,
      error: `浏览器扩展暂不支持连接器：${command.connector}`,
    });
    return;
  }

  isSyncing = true;
  try {
    const cfg = await loadConfig();
    const result = await collectV2exViaBrowser({
      username: cfg.v2exUsername,
      full: command.mode === 'full',
      cursor: command.cursor,
      fetchFirstPageReplies: command.options ? command.options.fetchFirstPageReplies : true,
      syncThanks: command.options ? command.options.syncThanks : true,
      onBatch: (batch) => {
        sendWs({
          type: 'sync_batch',
          runId: command.runId,
          connector: command.connector,
          items: batch,
        });
      },
    });

    const summary = `收藏 ${result.favCount} · 回复 ${result.replyCount} · 感谢 ${result.thankCount}`;
    await saveConfig({
      v2exUsername: result.username || cfg.v2exUsername,
      lastSyncAt: new Date().toISOString(),
      lastSyncSummary: summary,
    });

    sendWs({
      type: 'sync_complete',
      runId: command.runId,
      connector: command.connector,
      cursor: result.cursor,
      itemsFetched: result.items.length,
    });
    void reportEdgeAlert('edge_auth_recovered', 'info', '浏览器扩展 V2EX 同步成功', summary, true);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isAuthErr = /尚未登录|Cookie|Cloudflare|401|403/i.test(msg);
    void reportEdgeAlert(
      isAuthErr ? 'edge_auth_expired' : 'edge_sync_failed',
      'error',
      isAuthErr ? '浏览器扩展 V2EX 登录态异常' : '浏览器扩展 V2EX 同步失败',
      msg,
      isAuthErr ? false : undefined,
    );
    sendWs({
      type: 'sync_error',
      runId: command.runId,
      connector: command.connector,
      error: msg,
    });
  } finally {
    isSyncing = false;
  }
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  const delays = [3000, 6000, 12000, 20000, 30000];
  const delay = delays[Math.min(reconnectAttempt, delays.length - 1)];
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectHub();
  }, delay);
}

async function connectHub(forceReset = false) {
  const cfg = await loadConfig();
  if (!cfg.edgeToken) {
    wsStatus = 'disconnected';
    wsError = '请先填写 Edge Auth Token';
    return;
  }

  if (ws && !forceReset && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  clearTimers();
  if (ws) {
    try {
      ws.close();
    } catch {
      // ignore
    }
    ws = null;
  }

  let wsUrl;
  try {
    wsUrl = buildWsUrl(cfg.hubUrl, cfg.edgeToken);
  } catch (err) {
    wsStatus = 'error';
    wsError = `Hub 地址无效：${err instanceof Error ? err.message : String(err)}`;
    return;
  }

  wsStatus = 'connecting';
  wsError = '';

  const socket = new WebSocket(wsUrl);
  ws = socket;

  socket.addEventListener('open', () => {
    if (ws !== socket) return;
    reconnectAttempt = 0;
    wsStatus = 'connected';
    wsError = '';
    sendWs({
      type: 'hello',
      nodeId: cfg.nodeId,
      name: cfg.nodeName || 'browser-edge',
      capabilities: ['v2ex'],
    });
    heartbeatTimer = setInterval(() => {
      sendWs({ type: 'heartbeat', ts: Date.now() });
    }, 25000);
  });

  socket.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (msg && msg.type === 'sync_command') {
      void handleWsSyncCommand(msg);
    }
  });

  socket.addEventListener('close', (event) => {
    if (ws === socket) {
      ws = null;
      clearTimers();
      wsStatus = event.code === 1000 ? 'disconnected' : 'error';
      if (event.code !== 1000) {
        wsError = `连接断开 (code=${event.code})`;
        scheduleReconnect();
      }
    }
  });

  socket.addEventListener('error', () => {
    if (ws === socket) {
      wsStatus = 'error';
      wsError = 'WebSocket 连接失败，请检查 Hub 地址与 Token';
    }
  });
}

// ---------------------------------------------------------------------------
// Direct HTTP Push Actions (work even when WS is temporarily offline)
// ---------------------------------------------------------------------------

async function pushEventsToHub(hubUrl, events) {
  const base = normalizeHubBaseUrl(hubUrl);
  let inserted = 0;
  let updated = 0;
  const chunkSize = 50;

  for (let i = 0; i < events.length; i += chunkSize) {
    const chunk = events.slice(i, i + chunkSize).map((item) => ({
      platform: item.platform || 'v2ex',
      action: item.action || 'favorited',
      source: item.source,
      externalId: item.externalId,
      url: item.url || undefined,
      title: item.title,
      content: item.content || undefined,
      myTrace: item.myTrace || undefined,
      counterpart: item.counterpart || undefined,
      occurredAt: item.occurredAt,
      rawMeta: item.rawMeta || undefined,
    }));

    const res = await fetch(`${base}/api/ingest/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: chunk }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`推送到 Recall 失败（HTTP ${res.status}）${text ? `: ${text.slice(0, 120)}` : ''}`);
    }
    const data = await res.json();
    inserted += Number(data.inserted || 0);
    updated += Number(data.updated || 0);
  }

  return { inserted, updated };
}

async function runDirectSyncNow() {
  if (isSyncing) {
    throw new Error('正在同步中，请稍候...');
  }
  isSyncing = true;
  try {
    const cfg = await loadConfig();
    const result = await collectV2exViaBrowser({
      username: cfg.v2exUsername,
      full: false,
      fetchFirstPageReplies: true,
      syncThanks: true,
    });

    const pushStats = result.items.length > 0
      ? await pushEventsToHub(cfg.hubUrl, result.items)
      : { inserted: 0, updated: 0 };

    const summary = `抓取 ${result.items.length} 条（收藏 ${result.favCount} / 回复 ${result.replyCount} / 感谢 ${result.thankCount}），新增 ${pushStats.inserted}，更新 ${pushStats.updated}`;
    await saveConfig({
      v2exUsername: result.username || cfg.v2exUsername,
      lastSyncAt: new Date().toISOString(),
      lastSyncSummary: summary,
    });
    void reportEdgeAlert('edge_auth_recovered', 'info', '浏览器扩展 V2EX 同步成功', summary, true);
    return { ok: true, summary, username: result.username, stats: pushStats };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isAuthErr = /尚未登录|Cookie|Cloudflare|401|403/i.test(msg);
    void reportEdgeAlert(
      isAuthErr ? 'edge_auth_expired' : 'edge_sync_failed',
      'error',
      isAuthErr ? '浏览器扩展 V2EX 登录态异常' : '浏览器扩展 V2EX 同步失败',
      msg,
      isAuthErr ? false : undefined,
    );
    throw err;
  } finally {
    isSyncing = false;
  }
}

async function saveCurrentTabNote(payload) {
  const cfg = await loadConfig();
  const base = normalizeHubBaseUrl(cfg.hubUrl);
  const title = String(payload.title || '').trim() || payload.url || '网页留痕';
  const noteText = String(payload.note || '').trim();
  const contentParts = [];
  if (noteText) contentParts.push(noteText);
  if (payload.url) contentParts.push(`来源链接：${payload.url}`);

  const res = await fetch(`${base}/api/memories/note`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: title.slice(0, 280),
      content: contentParts.join('\n\n') || title,
      url: payload.url || '',
      tags: ['网页留痕'],
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`保存留痕失败（HTTP ${res.status}）${text ? `: ${text.slice(0, 120)}` : ''}`);
  }
  const data = await res.json();
  return { ok: true, item: data.item };
}

// ---------------------------------------------------------------------------
// Lifecycle & Popup Message Bridge
// ---------------------------------------------------------------------------

chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM) {
    if (!ws || ws.readyState === WebSocket.CLOSED) {
      void connectHub(false);
    } else if (ws.readyState === WebSocket.OPEN) {
      sendWs({ type: 'heartbeat', ts: Date.now() });
    }
  }
});

chrome.runtime.onInstalled.addListener(() => {
  void connectHub(false);
});

chrome.runtime.onStartup.addListener(() => {
  void connectHub(false);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    if (message.type === 'getState') {
      const cfg = await loadConfig();
      return { ok: true, config: cfg, wsStatus, wsError, isSyncing };
    }
    if (message.type === 'saveAndConnect') {
      const next = await saveConfig({
        hubUrl: normalizeHubBaseUrl(message.hubUrl),
        edgeToken: String(message.edgeToken || '').trim(),
        nodeName: String(message.nodeName || '').trim() || 'browser-edge',
        v2exUsername: String(message.v2exUsername || '').trim(),
      });
      await connectHub(true);
      return { ok: true, config: next, wsStatus, wsError };
    }
    if (message.type === 'syncNow') {
      return await runDirectSyncNow();
    }
    if (message.type === 'saveCurrentTab') {
      return await saveCurrentTabNote(message);
    }
    return { ok: false, error: '未知指令' };
  })()
    .then(sendResponse)
    .catch((err) => {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
    });
  return true;
});

void connectHub(false);
