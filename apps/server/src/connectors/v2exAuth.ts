export const V2EX_BASE_URL = 'https://www.v2ex.com';

const DEFAULT_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export class V2exCloudflareError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'V2exCloudflareError';
  }
}

export class V2exAuthError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'V2exAuthError';
  }
}

export interface V2exSigninChallenge {
  once: string;
  usernameField: string;
  passwordField: string;
  captchaField: string | null;
  captchaImageUrl: string | null;
  cookies: string[];
}

export interface SolanaSiwsMessageInput {
  domain?: string;
  address: string;
  uri?: string;
  nonce?: string;
  issuedAt?: string;
  statement?: string;
  chainId?: string;
}

/**
 * Accepts either a full `Cookie` header (with or without leading `Cookie:`),
 * semicolon-separated pairs, or a bare `A2` token value.
 */
export function buildV2exCookieHeader(rawCookie?: string | null): string {
  if (!rawCookie) return '';
  let cleaned = rawCookie.trim();
  if (!cleaned) return '';

  cleaned = cleaned.replace(/^cookie:\s*/i, '').trim();
  if (!cleaned) return '';

  // Bare token value (note: base64 tokens may end with `=` / `==`, so only treat `NAME=value` as a pair)
  if (!cleaned.includes(';') && !/^[A-Za-z0-9_-]+=(?!$|=)/.test(cleaned)) {
    return `A2=${cleaned}`;
  }

  const parts = cleaned
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);

  return parts.join('; ');
}

export function hasV2exSessionCookie(rawCookie?: string | null): boolean {
  const header = buildV2exCookieHeader(rawCookie);
  if (!header) return false;
  return /(?:^|;\s*)(?:A2|A2O|PB3_SESSION)=[^;\s]+/i.test(header);
}

export function buildV2exWebHeaders(
  options: { cookie?: string; referer?: string; accept?: string } = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': DEFAULT_BROWSER_UA,
    Accept:
      options.accept ??
      'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    Referer: options.referer ?? `${V2EX_BASE_URL}/`,
  };
  const cookieHeader = buildV2exCookieHeader(options.cookie);
  if (cookieHeader) {
    headers.Cookie = cookieHeader;
  }
  return headers;
}

export function buildV2exApiHeaders(pat: string): Record<string, string> {
  return {
    Authorization: `Bearer ${pat.trim()}`,
    Accept: 'application/json',
    'User-Agent': 'Recall-App/0.1',
  };
}

export function isCloudflareChallenge(status: number, html: string): boolean {
  const lower = html.toLowerCase();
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
  if ((status === 403 || status === 503) && lower.includes('cloudflare') && lower.includes('ray id')) {
    return true;
  }
  return false;
}

/**
 * Inspects a V2EX HTTP status & response body for Cloudflare challenges or auth expiration.
 * Returns a human-readable actionable Chinese error message, or `null` when the response looks usable.
 */
export function parseCloudflareOrAuthError(
  status: number,
  html: string,
  url?: string,
): string | null {
  if (isCloudflareChallenge(status, html)) {
    return `V2EX 请求被 Cloudflare 人机验证拦截（HTTP ${status}）。建议改用本地 Windows/NAS 边缘客户端（Edge Agent）同步，或在浏览器完成验证后更新 Cookie。`;
  }

  const redirectedToSignin = Boolean(url && /\/signin(?:[?#]|$)/i.test(url));
  const looksLikeSigninForm =
    /<form[^>]+action=["']\/signin["']/i.test(html) && !/href=["']\/signout/i.test(html);

  if (redirectedToSignin || looksLikeSigninForm) {
    return 'V2EX Web Cookie 已失效或尚未登录（页面跳转至登录页），请在浏览器重新复制 A2/A2O Cookie。';
  }

  if (status === 401 || status === 403) {
    return `V2EX 认证被拒绝（HTTP ${status}），请检查 Cookie（A2/A2O）或 PAT 是否有效。`;
  }

  if (status === 429) {
    return 'V2EX 请求过于频繁（HTTP 429），请稍后再试。';
  }

  if (status >= 400) {
    return `V2EX 请求失败（HTTP ${status}）。`;
  }

  return null;
}

const RESERVED_USERNAMES = new Set([
  'signin',
  'signout',
  'signup',
  'settings',
  'about',
  'faq',
  'mission',
  'balance',
  'notifications',
  'topics',
]);

/**
 * Extracts the currently authenticated V2EX username from typical V2EX HTML pages
 * (top navigation bar, `/my/topics`, `/balance`, etc.).
 */
export function extractUsernameFromHtml(html: string): string | null {
  const candidates = [
    // Top bar link: <a href="/member/alice" class="top">alice</a>
    /<a\s+[^>]*href=["']\/member\/([A-Za-z0-9_-]{1,40})["'][^>]*class=["'][^"']*\btop\b[^"']*["'][^>]*>\s*\1\s*<\/a>/i,
    /<a\s+[^>]*class=["'][^"']*\btop\b[^"']*["'][^>]*href=["']\/member\/([A-Za-z0-9_-]{1,40})["'][^>]*>\s*\1\s*<\/a>/i,
    // Rightbox profile card header (present when logged in): <span class="bigger"><a href="/member/alice">alice</a></span>
    /<span\s+class=["']bigger["']>\s*<a\s+href=["']\/member\/([A-Za-z0-9_-]{1,40})["'][^>]*>\s*\1\s*<\/a>\s*<\/span>/i,
    // Link to own replies inside /my/topics or rightbar
    /<a\s+href=["']\/member\/([A-Za-z0-9_-]{1,40})\/replies["']/i,
  ];

  for (const pattern of candidates) {
    const match = html.match(pattern);
    if (match?.[1] && !RESERVED_USERNAMES.has(match[1].toLowerCase())) {
      return match[1];
    }
  }

  // Fallback: top nav block containing /settings and a single /member/<name> link
  const topMatch = html.match(/<div\s+id=["']Top["'][\s\S]*?<\/div>/i);
  if (topMatch) {
    const memberLink = topMatch[0].match(/href=["']\/member\/([A-Za-z0-9_-]{1,40})["']/i);
    if (memberLink?.[1] && !RESERVED_USERNAMES.has(memberLink[1].toLowerCase())) {
      return memberLink[1];
    }
  }

  return null;
}

/**
 * Fetches V2EX's `/signin` page and extracts the `once` token and dynamic field names.
 * Useful for optional interactive CLI login flows.
 */
export async function fetchV2exSigninChallenge(
  fetchImpl: typeof fetch = fetch,
): Promise<V2exSigninChallenge> {
  const res = await fetchImpl(`${V2EX_BASE_URL}/signin`, {
    headers: buildV2exWebHeaders({ referer: `${V2EX_BASE_URL}/` }),
    redirect: 'follow',
  });
  const html = await res.text();
  if (isCloudflareChallenge(res.status, html)) {
    throw new V2exCloudflareError(
      parseCloudflareOrAuthError(res.status, html, res.url) ?? 'Cloudflare 验证拦截',
      res.status,
    );
  }
  if (!res.ok) {
    throw new Error(`无法获取 V2EX 登录页（HTTP ${res.status}）`);
  }

  const onceMatch = html.match(/name=["']once["']\s+value=["'](\d+)["']/i);
  if (!onceMatch?.[1]) {
    throw new Error('未能从 V2EX 登录页解析 once 令牌');
  }

  const inputMatches = Array.from(
    html.matchAll(/<input\b[^>]*>/gi),
    (m) => m[0],
  );

  let usernameField = '';
  let passwordField = '';
  let captchaField: string | null = null;

  for (const tag of inputMatches) {
    const nameMatch = tag.match(/name=["']([^"']+)["']/i);
    const typeMatch = tag.match(/type=["']([^"']+)["']/i);
    const placeholderMatch = tag.match(/placeholder=["']([^"']+)["']/i);
    const name = nameMatch?.[1] ?? '';
    const type = (typeMatch?.[1] ?? 'text').toLowerCase();
    const placeholder = placeholderMatch?.[1] ?? '';

    if (!name || name === 'once' || name === 'next') continue;

    if (type === 'password' && !passwordField) {
      passwordField = name;
    } else if (/验证码|captcha|code/i.test(placeholder) && !captchaField) {
      captchaField = name;
    } else if (type === 'text' && /^[a-f0-9]{32,64}$/i.test(name)) {
      if (!usernameField) usernameField = name;
      else if (!captchaField) captchaField = name;
    }
  }

  const captchaImgMatch = html.match(/src=["'](\/_captcha\?once=\d+[^"']*)["']/i);
  const getSetCookie = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const cookies = typeof getSetCookie === 'function' ? getSetCookie.call(res.headers) : [];

  return {
    once: onceMatch[1],
    usernameField,
    passwordField,
    captchaField,
    captchaImageUrl: captchaImgMatch?.[1] ? `${V2EX_BASE_URL}${captchaImgMatch[1]}` : null,
    cookies,
  };
}

/**
 * Builds a Sign-In With Solana (SIWS) message modeled after V2EX's `/auth/solana` login protocol.
 */
export function buildSolanaSiwsMessage(input: SolanaSiwsMessageInput): string {
  const domain = input.domain ?? 'www.v2ex.com';
  const uri = input.uri ?? `${V2EX_BASE_URL}/auth/solana`;
  const statement = input.statement ?? 'Sign in to V2EX with your Solana wallet.';
  const issuedAt = input.issuedAt ?? new Date().toISOString();
  const nonce = input.nonce ?? Math.random().toString(36).slice(2, 12);
  const chainId = input.chainId ?? 'mainnet';

  return [
    `${domain} wants you to sign in with your Solana account:`,
    input.address.trim(),
    '',
    statement,
    '',
    `URI: ${uri}`,
    'Version: 1',
    `Chain ID: ${chainId}`,
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt}`,
  ].join('\n');
}
