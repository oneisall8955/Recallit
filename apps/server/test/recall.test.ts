import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/index.js';
import { normalizeVector, RecallRepository } from '../src/db/repository.js';
import { buildFtsQuery, extractQueryTokens, segmentForIndex } from '../src/search/tokenizer.js';
import { hybridSearch } from '../src/search/hybrid.js';
import { syncGitHubStars } from '../src/connectors/github.js';
import { createApp } from '../src/app.js';

function createTestRepo() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  runMigrations(db);
  const repo = new RecallRepository(db);
  return { db, repo };
}

describe('Tokenizer & FTS5 query safety', () => {
  it('segments mixed Chinese and English text including CJK bigrams', () => {
    const seg = segmentForIndex('我今天在 V2EX 看到一个信息安全代理工具 Rust-Proxy');
    expect(seg).toContain('v2ex');
    expect(seg).toContain('信息');
    expect(seg).toContain('安全');
    expect(seg).toContain('代理');
    expect(seg).toContain('工具');
    expect(seg).toContain('rust');
    expect(seg).toContain('proxy');
  });

  it('extracts tokens filtering stop words while keeping technical terms', () => {
    const tokens = extractQueryTokens('帮我找一下 C++ 和 rust-proxy 的信息安全工具');
    expect(tokens).not.toContain('的');
    expect(tokens).toContain('rust');
    expect(tokens).toContain('proxy');
    expect(tokens).toContain('信息');
    expect(tokens).toContain('安全');
  });

  it('produces safe FTS5 queries for punctuation and injection-like input', () => {
    const cases = [
      'C++',
      'rust-proxy',
      '"quoted" phrase',
      '(parens) AND NOT OR *',
      'foo:bar^10~2 {test} [abc] \\ slash',
      'sqlite_vec3',
      '   ',
    ];

    const { db, repo } = createTestRepo();
    repo.upsertMemory({
      source: 'note',
      externalId: 'n1',
      title: 'C++ 与 rust-proxy 性能对比',
      content: '测试 quoted parens sqlite_vec3 foo:bar',
      myTrace: '',
    });

    for (const input of cases) {
      const fts = buildFtsQuery(input);
      if (!fts) continue;
      // Should never throw FTS5 syntax error
      expect(() =>
        db
          .prepare('SELECT memory_id FROM memories_fts WHERE memories_fts MATCH ? LIMIT 5')
          .all(fts),
      ).not.toThrow();
    }
    db.close();
  });

  it('handles queries consisting only of stop words gracefully', () => {
    const fts = buildFtsQuery('的 了 是 在');
    expect(fts.length).toBeGreaterThan(0);
    expect(fts).toContain('"');
  });
});

describe('Hybrid Search & userNote preservation', () => {
  it('combines FTS5 BM25 + normalized Float32Array vector cosine with RRF and matchReason', async () => {
    const { db, repo } = createTestRepo();

    const mTitle = repo.upsertMemory({
      source: 'github_star',
      externalId: '101',
      url: 'https://github.com/example/rust-proxy',
      title: 'example/rust-proxy',
      content: 'Lightweight SOCKS5 proxy written in Rust',
    }).record;

    const mNote = repo.upsertMemory({
      source: 'github_star',
      externalId: '102',
      url: 'https://github.com/example/fast-net',
      title: 'example/fast-net',
      content: 'Networking toolkit',
    }).record;
    repo.updateMemory(mNote.id, { userNote: '备忘：这其实是个超棒的代理工具，部署在家里NAS' });

    const mSemanticOnly = repo.upsertMemory({
      source: 'note',
      externalId: '103',
      title: '周末整理家庭网络拓扑',
      content: '准备把软路由升级成 OpenWrt，顺便把隧道方案统一起来',
    }).record;

    // Normalized embeddings: query vector aligns closely with mSemanticOnly and mTitle
    const vecMap: Record<string, number[]> = {
      [mTitle.id]: [0.6, 0.8, 0.0],
      [mNote.id]: [0.3, 0.2, 0.9],
      [mSemanticOnly.id]: [0.95, 0.3, 0.0],
    };
    for (const [id, vec] of Object.entries(vecMap)) {
      repo.saveEmbedding(id, 'test-embed-v1', vec);
    }

    const stored = repo.getAllEmbeddings('test-embed-v1');
    expect(stored).toHaveLength(3);
    // Verify vector normalization (L2 norm ≈ 1)
    for (const row of stored) {
      const norm = Math.sqrt(
        row.vector.reduce((sum, val) => sum + val * val, 0),
      );
      expect(norm).toBeCloseTo(1, 5);
    }

    const queryNorm = normalizeVector([0.92, 0.38, 0.0]);
    const embed = async () => Array.from(queryNorm);

    // 1. Exact title match
    const titleRes = await hybridSearch(
      repo,
      { query: 'rust-proxy', mode: 'hybrid', limit: 10 },
      { embed },
    );
    expect(titleRes.modeUsed).toBe('hybrid');
    expect(titleRes.results[0].id).toBe(mTitle.id);
    expect(titleRes.results[0].matchReason).toBe('标题精准命中');

    // 2. User note match
    const noteRes = await hybridSearch(
      repo,
      { query: '代理工具', mode: 'lexical', limit: 10 },
      { embed },
    );
    expect(noteRes.results.some((r) => r.id === mNote.id)).toBe(true);
    const noteHit = noteRes.results.find((r) => r.id === mNote.id)!;
    expect(noteHit.matchReason).toBe('命中你的批注');

    // 3. Semantic-only hit (no lexical match for '异地组网')
    const semRes = await hybridSearch(
      repo,
      { query: '异地组网', mode: 'hybrid', limit: 10 },
      { embed },
    );
    expect(semRes.modeUsed).toBe('hybrid');
    const semHit = semRes.results.find((r) => r.id === mSemanticOnly.id);
    expect(semHit).toBeDefined();
    expect(semHit!.matchReason).toMatch(/AI 语义相关/);
    expect(semHit!.semanticScore).toBeGreaterThan(0.9);

    db.close();
  });

  it('preserves userNote across external re-syncs', () => {
    const { db, repo } = createTestRepo();
    const inserted = repo.upsertMemory({
      source: 'github_star',
      externalId: 'repo-999',
      url: 'https://github.com/org/tool',
      title: 'org/tool',
      content: 'Original description',
    }).record;

    repo.updateMemory(inserted.id, { userNote: '我的私人批注：非常重要，别覆盖！' });

    const resynced = repo.upsertMemory({
      source: 'github_star',
      externalId: 'repo-999',
      url: 'https://github.com/org/tool',
      title: 'org/tool',
      content: 'Updated README description from upstream',
      userNote: 'Should NOT overwrite existing note',
    });

    expect(resynced.action).toBe('updated');
    expect(resynced.record.content).toBe('Updated README description from upstream');
    expect(resynced.record.userNote).toBe('我的私人批注：非常重要，别覆盖！');
    expect(repo.getMemoryById(inserted.id)!.enrichedAt).toBeNull();

    db.close();
  });

  it('falls back to lexical search with fallbackReason when semantic requested without embeddings', async () => {
    const { db, repo } = createTestRepo();
    repo.upsertMemory({
      source: 'note',
      externalId: 'fb1',
      title: 'SQLite FTS5 优化笔记',
      content: '使用 WAL 模式和 Intl.Segmenter 分词',
    });

    const res = await hybridSearch(repo, {
      query: 'FTS5',
      mode: 'semantic',
      limit: 10,
    });
    expect(res.modeUsed).toBe('lexical');
    expect(res.fallbackReason).toBeTruthy();
    expect(res.results).toHaveLength(1);
    db.close();
  });
});

describe('GitHub Stars sync (mocked fetch)', () => {
  it('fetches README excerpt on new repos and stops at incremental cursor', async () => {
    const { db, repo } = createTestRepo();
    repo.saveSettings({
      github: {
        token: 'ghp_testtoken123456',
        username: 'tester',
        fetchReadme: true,
        enabled: true,
      },
    });

    const allStars = [
      {
        starred_at: '2026-12-20T10:00:00Z',
        repo: {
          id: 3003,
          full_name: 'NebuSec/ArtexPot',
          name: 'ArtexPot',
          owner: { login: 'NebuSec' },
          html_url: 'https://github.com/NebuSec/ArtexPot',
          description: 'Lightweight honeypot tool',
          language: 'Go',
          stargazers_count: 512,
          topics: ['security', 'honeypot'],
        },
      },
      {
        starred_at: '2026-12-10T10:00:00Z',
        repo: {
          id: 2002,
          full_name: 'acme/old-repo',
          name: 'old-repo',
          owner: { login: 'acme' },
          html_url: 'https://github.com/acme/old-repo',
          description: 'Older starred repo',
          language: 'Rust',
          stargazers_count: 100,
          topics: ['rust'],
        },
      },
    ];

    let readmeCalls = 0;
    const mockFetch = async (input: string | URL | Request): Promise<Response> => {
      const url = String(input);
      if (url.includes('/user/starred')) {
        return new Response(JSON.stringify(allStars), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/readme')) {
        readmeCalls += 1;
        return new Response('# README\n\nAwesome honeypot quickstart guide.', {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        });
      }
      return new Response('not found', { status: 404 });
    };

    const run1 = await syncGitHubStars(repo, { fetchImpl: mockFetch });
    expect(run1.status).toBe('success');
    expect(run1.itemsFetched).toBe(2);
    expect(run1.itemsAdded).toBe(2);
    expect(run1.cursor).toBe('2026-12-20T10:00:00Z');
    expect(readmeCalls).toBe(2);

    const artex = repo.listMemories({ limit: 10 }).find((m) => m.title === 'NebuSec/ArtexPot');
    expect(artex).toBeDefined();
    expect(artex!.content).toContain('Lightweight honeypot tool');
    expect(artex!.content).toContain('Awesome honeypot quickstart guide.');

    // Incremental run with one brand-new star prepended: should stop at repo 3003 without re-fetching 2002
    const updatedStars = [
      {
        starred_at: '2026-12-25T12:00:00Z',
        repo: {
          id: 4004,
          full_name: 'acme/brand-new',
          name: 'brand-new',
          owner: { login: 'acme' },
          html_url: 'https://github.com/acme/brand-new',
          description: 'Brand new CLI',
          language: 'TypeScript',
          stargazers_count: 88,
          topics: ['cli'],
        },
      },
      ...allStars,
    ];

    let readmeCalls2 = 0;
    const mockFetch2 = async (input: string | URL | Request): Promise<Response> => {
      const url = String(input);
      if (url.includes('/user/starred')) {
        return new Response(JSON.stringify(updatedStars), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/readme')) {
        readmeCalls2 += 1;
        return new Response('# Brand New CLI README', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const run2 = await syncGitHubStars(repo, { fetchImpl: mockFetch2 });
    expect(run2.status).toBe('success');
    expect(run2.itemsFetched).toBe(1);
    expect(run2.itemsAdded).toBe(1);
    expect(run2.cursor).toBe('2026-12-25T12:00:00Z');
    expect(readmeCalls2).toBe(1);

    db.close();
  });
});

describe('Timeline API, queryTimeline, and open event ingestion', () => {
  it('filters inclusively by from/to dates, computes day/month/year buckets, availableYears, platforms & actions', async () => {
    const { db } = createTestRepo();
    const { app, repo, scheduler } = createApp(db);

    const seedRes = await app.request('/api/ingest/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        events: [
          {
            platform: 'github',
            action: 'starred',
            externalId: 'gh-1',
            title: 'NebuSec/ArtexPot',
            content: 'Lightweight honeypot',
            url: 'https://github.com/NebuSec/ArtexPot',
            occurredAt: '2026-12-26T22:30:00.000Z',
          },
          {
            platform: 'v2ex',
            action: 'thanked',
            externalId: 'v2-t-1',
            counterpart: 'Greenm',
            title: '有什么好用的轻量级蜜罐工具？',
            myTrace: '感谢了 @Greenm 的回复：推荐 ArtexPot',
            occurredAt: '2026-12-26T06:47:49.000Z',
          },
          {
            platform: 'v2ex',
            action: 'favorited',
            externalId: 'v2-f-1',
            title: 'SQLite 中文分词技巧',
            occurredAt: '2026-11-15T08:00:00.000Z',
          },
          {
            platform: 'note',
            action: 'noted',
            externalId: 'note-1',
            title: '2025 年终总结草稿',
            content: '回顾一整年的自托管项目',
            occurredAt: '2025-12-31T10:00:00.000Z',
          },
        ],
      }),
    });

    expect(seedRes.status).toBe(200);
    const seedJson = (await seedRes.json()) as { accepted: number; inserted: number; updated: number };
    expect(seedJson.accepted).toBe(4);
    expect(seedJson.inserted).toBe(4);

    // Date-only `to=2026-12-26` must include event at 22:30:00Z
    const dayRes = await app.request(
      '/api/timeline?from=2026-12-26&to=2026-12-26&granularity=day',
    );
    expect(dayRes.status).toBe(200);
    const dayData = (await dayRes.json()) as {
      items: Array<{ title: string; platform: string; action: string }>;
      total: number;
      buckets: Array<{ date: string; count: number; byPlatform: Record<string, number> }>;
      availableYears: number[];
    };
    expect(dayData.total).toBe(2);
    expect(dayData.items.map((i) => i.title)).toEqual([
      'NebuSec/ArtexPot',
      '有什么好用的轻量级蜜罐工具？',
    ]);
    expect(dayData.buckets).toEqual([
      {
        date: '2026-12-26',
        count: 2,
        byPlatform: { github: 1, v2ex: 1 },
      },
    ]);
    expect(dayData.availableYears).toContain(2026);
    expect(dayData.availableYears).toContain(2025);

    // Month granularity buckets
    const monthRes = await app.request('/api/timeline?from=2026-01-01&to=2026-12-31&granularity=month');
    const monthData = (await monthRes.json()) as {
      total: number;
      buckets: Array<{ date: string; count: number }>;
    };
    expect(monthData.total).toBe(3);
    expect(monthData.buckets.find((b) => b.date === '2026-12')?.count).toBe(2);
    expect(monthData.buckets.find((b) => b.date === '2026-11')?.count).toBe(1);

    // Year granularity buckets
    const yearData = repo.queryTimeline({ granularity: 'year' });
    expect(yearData.total).toBe(4);
    expect(yearData.buckets.find((b) => b.date === '2026')?.count).toBe(3);
    expect(yearData.buckets.find((b) => b.date === '2025')?.count).toBe(1);

    // Platform + action filtering
    const thankedRes = await app.request('/api/timeline?platforms=v2ex&actions=thanked');
    const thankedData = (await thankedRes.json()) as { total: number; items: Array<{ counterpart: string | null }> };
    expect(thankedData.total).toBe(1);
    expect(thankedData.items[0].counterpart).toBe('Greenm');

    // Counterpart search matches immediately in FTS5 trace_seg
    const searchRes = await app.request('/api/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'Greenm', mode: 'lexical', platforms: ['v2ex'], actions: ['thanked'] }),
    });
    expect(searchRes.status).toBe(200);
    const searchData = (await searchRes.json()) as { results: Array<{ counterpart: string | null }> };
    expect(searchData.results).toHaveLength(1);
    expect(searchData.results[0].counterpart).toBe('Greenm');

    // Health stats check
    const healthRes = await app.request('/api/health');
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: true; totalMemories: number };
    expect(health.ok).toBe(true);
    expect(health.totalMemories).toBe(4);

    scheduler.stop();
    db.close();
  });

  it('aggregates agent_chat and wechat multi-turn messages by groupKey without duplicating Timeline items', async () => {
    const { db } = createTestRepo();
    const { app, repo, scheduler } = createApp(db);

    const turn1 = await app.request('/api/ingest/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        events: [
          {
            platform: 'agent_chat',
            action: 'chatted',
            groupKey: 'claude-session-42',
            counterpart: 'Claude Code',
            title: '排查 Recall SQLite FTS5 索引',
            content: '用户：帮我看看为什么 C++ 报错',
            tags: ['sqlite'],
            occurredAt: '2026-12-26T09:00:00.000Z',
          },
        ],
      }),
    });
    expect(turn1.status).toBe(200);
    const r1 = (await turn1.json()) as { inserted: number; updated: number; items: Array<{ id: string }> };
    expect(r1.inserted).toBe(1);
    const itemId = r1.items[0].id;

    // Add a userNote to ensure merging preserves personal annotation
    repo.updateMemory(itemId, { userNote: '重要排错记录' });

    const turn2 = await app.request('/api/ingest/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        events: [
          {
            platform: 'agent_chat',
            action: 'chatted',
            groupKey: 'claude-session-42',
            counterpart: 'Claude Code',
            title: '排查 Recall SQLite FTS5 索引',
            content: '助手：因为 FTS5 查询词没有加双引号转义',
            tags: ['fts5'],
            occurredAt: '2026-12-26T09:05:00.000Z',
          },
          {
            platform: 'wechat',
            action: 'chatted',
            groupKey: 'wx-room-ops-2026-12-26',
            counterpart: '运维群',
            title: '与 运维群 的微信记录',
            content: '老张：新服务器装好 Node 24 了',
            occurredAt: '2026-12-26T10:00:00.000Z',
          },
        ],
      }),
    });
    expect(turn2.status).toBe(200);
    const r2 = (await turn2.json()) as { inserted: number; updated: number };
    expect(r2.updated).toBe(1);
    expect(r2.inserted).toBe(1);

    const timeline = repo.queryTimeline({ platforms: ['agent_chat'] });
    expect(timeline.total).toBe(1);
    expect(timeline.items[0].id).toBe(itemId);
    expect(timeline.items[0].content).toContain('帮我看看为什么 C++ 报错');
    expect(timeline.items[0].content).toContain('因为 FTS5 查询词没有加双引号转义');
    expect(timeline.items[0].userNote).toBe('重要排错记录');
    expect(timeline.items[0].aiTags).toContain('sqlite');
    expect(timeline.items[0].aiTags).toContain('fts5');
    expect(timeline.items[0].occurredAt).toBe('2026-12-26T09:05:00.000Z');

    const wechatTimeline = repo.queryTimeline({ platforms: ['wechat'] });
    expect(wechatTimeline.total).toBe(1);
    expect(wechatTimeline.items[0].counterpart).toBe('运维群');

    scheduler.stop();
    db.close();
  });
});
