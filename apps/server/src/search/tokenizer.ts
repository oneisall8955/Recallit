const zhSegmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });

const CJK_REGEX = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const STOP_WORDS = new Set([
  '的', '了', '是', '在', '我', '有', '和', '就', '不', '人', '都', '一', '一个',
  '上', '也', '很', '到', '说', '要', '去', '你', '会', '着', '没有', '看', '好',
  '自己', '这', '那', '什么', '哪个', '哪些', '怎么', '吗', '呢', '吧', '啊',
  'the', 'a', 'an', 'is', 'are', 'of', 'to', 'in', 'for', 'on', 'with', 'at', 'by', 'and', 'or',
]);

/**
 * Segment mixed Chinese + English text into space-separated lowercase tokens
 * suitable for SQLite FTS5 indexing (zero external dictionary overhead).
 */
export function segmentForIndex(text: string): string {
  if (!text) return '';
  const tokens: string[] = [];

  for (const part of zhSegmenter.segment(text)) {
    if (!part.isWordLike) continue;
    const raw = part.segment.trim().toLowerCase();
    if (!raw) continue;
    tokens.push(raw);

    // Add single-char fallback for longer CJK words so partial matches work well
    if (CJK_REGEX.test(raw) && raw.length >= 2 && raw.length <= 8) {
      for (let i = 0; i < raw.length - 1; i += 1) {
        const bigram = raw.slice(i, i + 2);
        if (bigram !== raw) tokens.push(bigram);
      }
    }
  }

  return tokens.join(' ');
}

export function extractQueryTokens(query: string): string[] {
  if (!query) return [];
  const seen = new Set<string>();
  const tokens: string[] = [];

  for (const part of zhSegmenter.segment(query)) {
    if (!part.isWordLike) continue;
    const cleaned = part.segment.trim().toLowerCase().replace(/["'`:*()^~{}\[\]\\-]/g, '');
    if (!cleaned || STOP_WORDS.has(cleaned)) continue;
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      tokens.push(cleaned);
    }
  }

  // Fallback if everything was filtered as stop words
  if (tokens.length === 0) {
    for (const part of zhSegmenter.segment(query)) {
      if (!part.isWordLike) continue;
      const cleaned = part.segment.trim().toLowerCase().replace(/["'`:*()^~{}\[\]\\-]/g, '');
      if (cleaned && !seen.has(cleaned)) {
        seen.add(cleaned);
        tokens.push(cleaned);
      }
    }
  }

  return tokens.slice(0, 24);
}

/**
 * Safely build an FTS5 MATCH query string.
 * Every token is double-quoted to prevent FTS5 syntax errors on user input.
 */
export function buildFtsQuery(query: string): string {
  const tokens = extractQueryTokens(query);
  if (tokens.length === 0) return '';

  const terms = tokens.map((token) => {
    const escaped = token.replaceAll('"', '""');
    // Allow prefix search on ASCII tokens >= 3 chars
    if (/^[a-z0-9_]{3,}$/.test(token)) {
      return `"${escaped}"*`;
    }
    return `"${escaped}"`;
  });

  return terms.join(' OR ');
}
