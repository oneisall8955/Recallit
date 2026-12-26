import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/index.js';
import { RecallRepository } from '../src/db/repository.js';
import {
  buildSolanaSiwsMessage,
  buildV2exCookieHeader,
  extractUsernameFromHtml,
  hasV2exSessionCookie,
  isCloudflareChallenge,
  parseCloudflareOrAuthError,
} from '../src/connectors/v2exAuth.js';
import {
  findThankedReplyInTopic,
  formatV2exRichContent,
  parseV2exBalanceThanksHtml,
  parseV2exBalanceTimestamp,
  parseV2exFavoritesHtml,
  parseV2exTopicHtml,
  parseV2exUserRepliesHtml,
} from '../src/connectors/v2exParser.js';
import { syncV2ex, testV2exConnection } from '../src/connectors/v2ex.js';
import type { EdgeGateway } from '../src/edge/gateway.js';

function createTestRepo() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  runMigrations(db);
  const repo = new RecallRepository(db);
  return { db, repo };
}

const FIXTURE_FAVORITES_HTML = `
<html>
<body>
  <div id="Top">
    <a href="/member/liuzc" class="top">liuzc</a>
    <a href="/settings" class="top">设置</a>
    <a href="/signout" class="top">登出</a>
  </div>
  <div class="box">
    <div class="cell item">
      <table><tr>
        <td width="auto" valign="middle">
          <span class="item_title"><a href="/t/1100123#reply12" class="topic-link">给大佬递根烟求放过，有什么好用的轻量级蜜罐工具？</a></span>
          <div class="sep5"></div>
          <span class="topic_info">
            <a class="node" href="/go/security">信息安全</a> &nbsp;•&nbsp;
            <strong><a href="/member/opuser">opuser</a></strong> &nbsp;•&nbsp;
            <span title="2026-12-26 14:40:00 +08:00">10 分钟前</span>
          </span>
        </td>
        <td width="70" align="right"><a href="/t/1100123#reply12" class="count_livid">12</a></td>
      </tr></table>
    </div>
    <div class="cell item">
      <table><tr>
        <td width="auto" valign="middle">
          <span class="item_title"><a href="/t/1099888#reply5" class="topic-link">SQLite FTS5 在中文搜索场景下的实践</a></span>
          <div class="sep5"></div>
          <span class="topic_info">
            <a class="node" href="/go/programmer">程序员</a> &nbsp;•&nbsp;
            <strong><a href="/member/dbguru">dbguru</a></strong> &nbsp;•&nbsp;
            <span title="2026-12-20 09:15:30 +08:00">6 天前</span>
          </span>
        </td>
        <td width="70" align="right"><a href="/t/1099888#reply5" class="count_livid">5</a></td>
      </tr></table>
    </div>
  </div>
</body>
</html>
`;

const FIXTURE_REPLIES_HTML = `
<html>
<body>
  <div class="box">
    <div class="dock_area">
      <table cellpadding="0" cellspacing="0" border="0" width="100%">
        <tr>
          <td>
            <div class="fr"><span class="fade" title="2026-12-26 14:50:12 +08:00">2026-12-26 14:50:12 +08:00</span></div>
            <span class="gray">回复了 <a href="/member/opuser">opuser</a> 创建的主题 <span class="chevron">&nbsp;›&nbsp;</span> <a href="/go/security">信息安全</a> <span class="chevron">&nbsp;›&nbsp;</span> <a href="/t/1100123#reply12">给大佬递根烟求放过，有什么好用的轻量级蜜罐工具？</a></span>
          </td>
        </tr>
      </table>
    </div>
    <div class="inner">
      <div class="reply_content">我也收藏了 ArtexPot，准备周末在家里 NAS 上试一下！参考 <a href="https://github.com/NebuSec/ArtexPot">ArtexPot 仓库</a></div>
    </div>
  </div>
</body>
</html>
`;

const FIXTURE_BALANCE_HTML = `
<html>
<body>
  <table cellpadding="5" cellspacing="0" border="0" width="100%" class="data">
    <tr>
      <th>时间</th><th>类型</th><th>数额</th><th>余额</th><th>描述</th>
    </tr>
    <tr>
      <td class="d"><small class="gray">2026-12-26 14:55:00 +08:00</small></td>
      <td class="d">每日登录奖励</td>
      <td class="d"><span class="positive"><strong>20</strong></span></td>
      <td class="d">1500</td>
      <td class="d"><span class="gray">20261226 的每日登录奖励 20 铜币</span></td>
    </tr>
    <tr>
      <td class="d"><small class="gray">2026-12-26 14:47:49 +08:00</small></td>
      <td class="d">发送谢意</td>
      <td class="d"><span class="negative"><strong>-10</strong></span></td>
      <td class="d">1480</td>
      <td class="d"><span class="gray">感谢 <a href="/member/Greenm">Greenm</a> 的回复 › <a href="/t/1100123#reply4">给大佬递根烟求放过，有什么好用的轻量级蜜罐工具？</a></span></td>
    </tr>
    <tr>
      <td class="d"><small class="gray">2026-12-18 20:10:05 +08:00</small></td>
      <td class="d">发送谢意</td>
      <td class="d"><span class="negative"><strong>-10</strong></span></td>
      <td class="d">1490</td>
      <td class="d"><span class="gray">感谢 <a href="/member/dbguru">dbguru</a> 的主题 › <a href="/t/1099888">SQLite FTS5 在中文搜索场景下的实践</a></span></td>
    </tr>
  </table>
</body>
</html>
`;

const FIXTURE_TOPIC_1100123_HTML = `
<html>
<head><title>给大佬递根烟求放过，有什么好用的轻量级蜜罐工具？ - V2EX</title></head>
<body>
  <div class="header">
    <a href="/go/security">信息安全</a>
    <h1>给大佬递根烟求放过，有什么好用的轻量级蜜罐工具？</h1>
    <small class="gray"><a href="/member/opuser">opuser</a> · <span title="2026-12-26 14:00:00 +08:00">1 小时前</span></small>
  </div>
  <div class="cell">
    <div class="topic_content">最近内网总有人乱扫端口，想找个单二进制、低占用的轻量级蜜罐工具做诱捕告警。</div>
  </div>
  <div class="subtle">
    <span class="fade">第 1 条附言</span>
    <div class="topic_content">补充一下环境：Linux amd64，最好支持 Telegram Webhook 通知。</div>
  </div>
  <div class="box">
    <div class="cell"><span class="gray">12 条回复 &nbsp;|&nbsp; 2026-12-26 14:50:12 +08:00</span></div>
    <div id="r_1001" class="cell">
      <span class="no">1</span>
      <strong><a href="/member/someone" class="dark">someone</a></strong>
      <span class="ago" title="2026-12-26 14:10:00 +08:00">40 分钟前</span>
      <div class="reply_content">可以看看 OpenCanary，不过稍微重一点。</div>
    </div>
    <div id="r_1004" class="cell">
      <span class="no">4</span>
      <strong><a href="/member/Greenm" class="dark">Greenm</a></strong>
      <span class="ago" title="2026-12-26 14:35:00 +08:00">15 分钟前</span>
      <span class="small fade"> &nbsp; <img src="/static/img/heart_neue_red.png" /> 8</span>
      <div class="reply_content">强烈推荐试试 <a href="https://github.com/NebuSec/ArtexPot">https://github.com/NebuSec/ArtexPot</a> ，单二进制部署超轻！</div>
    </div>
  </div>
</body>
</html>
`;

const FIXTURE_TOPIC_1099888_HTML = `
<html>
<head><title>SQLite FTS5 在中文搜索场景下的实践 - V2EX</title></head>
<body>
  <div class="header">
    <a href="/go/programmer">程序员</a>
    <h1>SQLite FTS5 在中文搜索场景下的实践</h1>
    <small class="gray"><a href="/member/dbguru">dbguru</a> · <span title="2026-12-18 18:00:00 +08:00">8 天前</span></small>
  </div>
  <div class="cell">
    <div class="topic_content">Node 24 内置 node:sqlite + Intl.Segmenter 可以零依赖做中英文全文检索。</div>
  </div>
</body>
</html>
`;

describe('V2EX Auth helpers', () => {
  it('normalizes bare A2 cookies (including base64 padding) and full Cookie headers', () => {
    expect(buildV2exCookieHeader('abc123token==')).toBe('A2=abc123token==');
    expect(buildV2exCookieHeader('Cookie: A2="xyz"; PB3_SESSION=foo')).toBe('A2="xyz"; PB3_SESSION=foo');
    expect(hasV2exSessionCookie('A2="xyz"')).toBe(true);
    expect(hasV2exSessionCookie('foo=bar')).toBe(false);
  });

  it('detects Cloudflare challenges and recommends Edge Agent', () => {
    const cfHtml = '<html><title>Just a moment...</title><div class="cf-browser-verification"></div></html>';
    expect(isCloudflareChallenge(403, cfHtml)).toBe(true);
    const err = parseCloudflareOrAuthError(403, cfHtml);
    expect(err).toContain('Cloudflare');
    expect(err).toContain('Edge Agent');
  });

  it('extracts username from logged-in HTML and builds SIWS message', () => {
    expect(extractUsernameFromHtml(FIXTURE_FAVORITES_HTML)).toBe('liuzc');
    const siws = buildSolanaSiwsMessage({ address: 'SoL1111111111', nonce: 'testnonce' });
    expect(siws).toContain('www.v2ex.com wants you to sign in');
    expect(siws).toContain('SoL1111111111');
    expect(siws).toContain('Nonce: testnonce');
  });
});

describe('V2EX HTML parsers', () => {
  it('converts +08:00 balance timestamp accurately to UTC ISO-8601', () => {
    expect(parseV2exBalanceTimestamp('2026-12-26 14:47:49 +08:00')).toBe('2026-12-26T06:47:49.000Z');
  });

  it('parses /my/topics favorites HTML', () => {
    const favs = parseV2exFavoritesHtml(FIXTURE_FAVORITES_HTML);
    expect(favs).toHaveLength(2);
    expect(favs[0]).toMatchObject({
      topicId: '1100123',
      node: 'security',
      nodeTitle: '信息安全',
      author: 'opuser',
      replyCount: 12,
    });
    expect(favs[1].topicId).toBe('1099888');
  });

  it('parses /member/:u/replies HTML preserving external URLs', () => {
    const replies = parseV2exUserRepliesHtml(FIXTURE_REPLIES_HTML);
    expect(replies).toHaveLength(1);
    expect(replies[0].topicId).toBe('1100123');
    expect(replies[0].topicAuthor).toBe('opuser');
    expect(replies[0].replyContent).toContain('ArtexPot');
    expect(replies[0].replyContent).toContain('https://github.com/NebuSec/ArtexPot');
    expect(replies[0].occurredAt).toBe('2026-12-26T06:50:12.000Z');
  });

  it('parses /balance 发送谢意 rows and ignores non-thanks rows', () => {
    const thanks = parseV2exBalanceThanksHtml(FIXTURE_BALANCE_HTML);
    expect(thanks).toHaveLength(2);
    expect(thanks[0]).toMatchObject({
      thankedAuthor: 'Greenm',
      targetKind: 'reply',
      topicId: '1100123',
      replyAnchor: 'reply4',
      occurredAt: '2026-12-26T06:47:49.000Z',
    });
    expect(thanks[1]).toMatchObject({
      thankedAuthor: 'dbguru',
      targetKind: 'topic',
      topicId: '1099888',
      occurredAt: '2026-12-18T12:10:05.000Z',
    });
  });

  it('parses /t/:id topic detail, supplements, page-1 replies, and matches thanked reply', () => {
    const topic = parseV2exTopicHtml(FIXTURE_TOPIC_1100123_HTML, '1100123');
    expect(topic.title).toContain('轻量级蜜罐工具');
    expect(topic.supplements).toHaveLength(1);
    expect(topic.replies).toHaveLength(2);
    expect(topic.replies[1]).toMatchObject({
      floor: 4,
      author: 'Greenm',
      thanks: 8,
    });
    expect(topic.replies[1].content).toContain('https://github.com/NebuSec/ArtexPot');

    const matched = findThankedReplyInTopic(topic, 'Greenm', 'reply4');
    expect(matched).not.toBeNull();
    expect(matched!.content).toContain('https://github.com/NebuSec/ArtexPot');

    const rich = formatV2exRichContent(topic);
    expect(rich).toContain('附言 1');
    expect(rich).toContain('[4楼 @Greenm ❤8]');
    expect(rich).toContain('https://github.com/NebuSec/ArtexPot');
  });
});

describe('V2EX testV2exConnection & syncV2ex', () => {
  it('supports simultaneous PAT + Cookie auth check', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/v2/member')) {
        return new Response(
          JSON.stringify({ success: true, result: { username: 'liuzc' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/my/topics')) {
        return new Response(FIXTURE_FAVORITES_HTML, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const result = await testV2exConnection(
      { pat: 'pat_123', cookie: 'A2="secret"' },
      mockFetch,
    );
    expect(result).toMatchObject({
      ok: true,
      username: 'liuzc',
      viaPat: true,
      viaCookie: true,
    });
  });

  it('syncs favorites, replies, and 发送谢意 with topic caching and Greenm ArtexPot trace', async () => {
    const { db, repo } = createTestRepo();
    repo.saveSettings({
      v2ex: {
        cookie: 'A2="secret"',
        username: 'liuzc',
        fetchFirstPageReplies: true,
        syncThanks: true,
        enabled: true,
      },
    });

    const topicFetches: Record<string, number> = {};
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/my/topics?p=1')) {
        return new Response(FIXTURE_FAVORITES_HTML, { status: 200 });
      }
      if (url.includes('/member/liuzc/replies?p=1')) {
        return new Response(FIXTURE_REPLIES_HTML, { status: 200 });
      }
      if (url.includes('/balance?p=1')) {
        return new Response(FIXTURE_BALANCE_HTML, { status: 200 });
      }
      if (url.includes('/t/1100123')) {
        topicFetches['1100123'] = (topicFetches['1100123'] ?? 0) + 1;
        return new Response(FIXTURE_TOPIC_1100123_HTML, { status: 200 });
      }
      if (url.includes('/t/1099888')) {
        topicFetches['1099888'] = (topicFetches['1099888'] ?? 0) + 1;
        return new Response(FIXTURE_TOPIC_1099888_HTML, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const run1 = await syncV2ex(repo, { fetchImpl: mockFetch });
    expect(run1.status).toBe('success');
    // 2 favorites + 1 reply + 2 thanks = 5 records
    expect(run1.itemsFetched).toBe(5);
    expect(run1.itemsAdded).toBe(5);
    // Topic 1100123 appears in favorites, replies, and thanks, yet fetched only ONCE
    expect(topicFetches['1100123']).toBe(1);
    expect(topicFetches['1099888']).toBe(1);

    const memories = repo.listMemories({ limit: 20 });
    const greenmThank = memories.find(
      (m) => m.source === 'v2ex_thank' && m.counterpart === 'Greenm',
    );
    expect(greenmThank).toBeDefined();
    expect(greenmThank!.platform).toBe('v2ex');
    expect(greenmThank!.action).toBe('thanked');
    expect(greenmThank!.occurredAt).toBe('2026-12-26T06:47:49.000Z');
    expect(greenmThank!.myTrace).toContain('感谢了 @Greenm 的回复：');
    expect(greenmThank!.myTrace).toContain('https://github.com/NebuSec/ArtexPot');

    // Incremental re-run stops immediately on cursor without inserting duplicates
    const run2 = await syncV2ex(repo, { fetchImpl: mockFetch });
    expect(run2.status).toBe('success');
    expect(run2.itemsFetched).toBe(0);
    expect(run2.itemsAdded).toBe(0);

    db.close();
  });

  it('dispatches to Edge Agent automatically when direct fetch hits Cloudflare challenge', async () => {
    const { db, repo } = createTestRepo();
    repo.saveSettings({
      v2ex: { cookie: 'A2="secret"', username: 'liuzc', enabled: true },
    });

    const dispatched: unknown[] = [];
    const mockEdgeGateway = {
      getConnectedNodes: () => [
        {
          nodeId: 'win-pc-1',
          name: 'Windows PC',
          capabilities: ['v2ex'],
          connectedAt: new Date().toISOString(),
          lastHeartbeat: new Date().toISOString(),
        },
      ],
      dispatchSyncCommand: (_nodeId: string, cmd: unknown) => {
        dispatched.push(cmd);
        return true;
      },
    } as unknown as EdgeGateway;

    const cfFetch: typeof fetch = async () =>
      new Response('<title>Just a moment...</title>', { status: 403 });

    const run = await syncV2ex(repo, {
      fetchImpl: cfFetch,
      edgeGateway: mockEdgeGateway,
    });
    expect(run.status).toBe('running');
    expect(dispatched).toHaveLength(1);

    db.close();
  });
});
