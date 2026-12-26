import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { WSContext } from 'hono/ws';
import { runRecallChat, type RecallChatEvent } from '../src/ai/chat.js';
import { parseDsmlToolCalls, stripModelMarkup, type OpenAiMessage } from '../src/ai/client.js';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/index.js';
import { RecallRepository } from '../src/db/repository.js';
import { EdgeGateway } from '../src/edge/gateway.js';
import { hybridSearch } from '../src/search/hybrid.js';
import { SyncCoordinator } from '../src/sync/coordinator.js';

function createTestDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  runMigrations(db);
  return { db, repo: new RecallRepository(db) };
}

describe('AI Chat DSML recovery, multi-turn context, hybrid boost, clear-all & pendingEdgeV2exSync', () => {
  it('strips DSML/tool_call markup and parses leaked DeepSeek DSML tool calls', () => {
    const raw = `我来查一下记忆库。
<｜DSML｜function_calls>
<｜DSML｜invoke name="search_memories">
<｜DSML｜parameter name="query" string="true">ArtexPot</｜DSML｜parameter>
<｜DSML｜parameter name="limit" string="false">5</｜DSML｜parameter>
</｜DSML｜invoke>
</｜DSML｜function_calls>`;

    const calls = parseDsmlToolCalls(raw);
    expect(calls).toHaveLength(1);
    expect(calls[0].function.name).toBe('search_memories');
    expect(JSON.parse(calls[0].function.arguments)).toEqual({ query: 'ArtexPot', limit: 5 });

    const cleaned = stripModelMarkup(raw);
    expect(cleaned).not.toContain('DSML');
    expect(cleaned).not.toContain('function_calls');
    expect(cleaned).toContain('我来查一下记忆库。');
  });

  it('emits sessionId, recovers DSML tool call, keeps tools with tool_choice=none on final round, preserves turn-1 citations in turn-2, and filters noisy citations', async () => {
    const { db, repo } = createTestDb();
    repo.saveSettings({
      ai: { enabled: true, apiKey: 'sk-test', baseUrl: 'https://api.test/v1', chatModel: 'deepseek-chat' },
    });

    const targetMem = repo.upsertMemory({
      source: 'github_star',
      platform: 'github',
      action: 'starred',
      externalId: 'artex-1',
      url: 'https://github.com/NebuSec/ArtexPot',
      title: 'NebuSec/ArtexPot',
      content: '单二进制轻量级蜜罐工具，支持 Telegram 告警。',
    }).record;

    repo.upsertMemory({
      source: 'note',
      externalId: 'noise-1',
      title: '完全无关的周末买菜清单',
      content: '番茄、鸡蛋、牛奶，顺便提一句蜜罐测试。',
    });

    const capturedRounds: Array<{
      round: number;
      toolChoice?: 'auto' | 'none';
      hasTools: boolean;
      messages: OpenAiMessage[];
    }> = [];

    let callIdx = 0;
    const turn1Events: RecallChatEvent[] = [];
    await runRecallChat(repo, {
      userMessage: '帮我找找蜜罐工具',
      emit: (ev) => turn1Events.push(ev),
      streamFn: async (_settings, messages, options) => {
        const round = callIdx++;
        capturedRounds.push({
          round,
          toolChoice: options.toolChoice,
          hasTools: Boolean(options.tools && options.tools.length > 0),
          messages: [...messages],
        });

        if (round === 0) {
          // Simulate leaked DSML tool call markup instead of delta.tool_calls
          return {
            content:
              '<｜DSML｜function_calls><｜DSML｜invoke name="search_memories"><｜DSML｜parameter name="query" string="true">蜜罐</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜function_calls>',
            toolCalls: [],
          };
        }
        // Round 1: answer referencing ONLY NebuSec/ArtexPot (not the noisy note)
        return {
          content: `找到了你收藏的 **NebuSec/ArtexPot**，它是一个单二进制轻量级蜜罐工具。`,
          toolCalls: [],
        };
      },
    });

    const sessionEv = turn1Events.find((e) => e.type === 'session') as { type: 'session'; sessionId: string; title: string };
    expect(sessionEv).toBeDefined();
    expect(sessionEv.sessionId).toBeTruthy();

    // Every round passed tools; DSML was never emitted as delta
    expect(capturedRounds.every((r) => r.hasTools)).toBe(true);
    const deltas1 = turn1Events
      .filter((e): e is { type: 'delta'; text: string } => e.type === 'delta')
      .map((e) => e.text)
      .join('');
    expect(deltas1).not.toContain('DSML');
    expect(deltas1).toContain('ArtexPot');

    // Noisy unrelated note must be filtered out of citations
    const citationsEv = turn1Events.find((e) => e.type === 'citations') as {
      type: 'citations';
      citations: Array<{ memoryId: string; title: string }>;
    };
    expect(citationsEv.citations.some((c) => c.memoryId === targetMem.id)).toBe(true);
    expect(citationsEv.citations.some((c) => c.title.includes('买菜清单'))).toBe(false);

    // Turn 2: verify history includes [上一轮相关记忆: NebuSec/ArtexPot (id:...)] and tool_choice='none' on final round
    const turn2Messages: OpenAiMessage[] = [];
    const seenToolChoices: Array<'auto' | 'none' | undefined> = [];
    let t2Idx = 0;
    await runRecallChat(repo, {
      sessionId: sessionEv.sessionId,
      userMessage: '具体是什么内容？',
      emit: () => {},
      streamFn: async (_settings, messages, options) => {
        if (t2Idx === 0) turn2Messages.push(...messages);
        seenToolChoices.push(options.toolChoice);
        expect(options.tools?.length).toBeGreaterThan(0);
        t2Idx += 1;
        // Force hitting MAX_ROUNDS=5 by returning tool calls for rounds 0..3
        if (t2Idx <= 4) {
          return {
            content: '',
            toolCalls: [
              {
                id: `tc-${t2Idx}`,
                type: 'function',
                function: {
                  name: 'get_memory_detail',
                  arguments: JSON.stringify({ memory_id: targetMem.id }),
                },
              },
            ],
          };
        }
        return { content: '支持 Telegram 告警。', toolCalls: [] };
      },
    });

    const historyAssistant = turn2Messages.find((m) => m.role === 'assistant');
    expect(historyAssistant?.content).toContain(targetMem.id);
    expect(historyAssistant?.content).toContain('NebuSec/ArtexPot');
    expect(seenToolChoices[seenToolChoices.length - 1]).toBe('none');

    db.close();
  });

  it('multi-token coverage boost ranks multi-term hits above single-token hits', async () => {
    const { db, repo } = createTestDb();

    const partial = repo.upsertMemory({
      source: 'note',
      externalId: 'mt-1',
      title: '轻量级前端笔记',
      content: '轻量级 轻量级 轻量级 CSS 框架整理',
    }).record;

    const full = repo.upsertMemory({
      source: 'note',
      externalId: 'mt-2',
      title: '蜜罐部署备忘',
      content: '单二进制 轻量级 蜜罐 工具 Telegram 告警',
    }).record;

    const res = await hybridSearch(repo, {
      query: '轻量级 蜜罐 告警',
      mode: 'lexical',
      limit: 10,
    });
    expect(res.results[0].id).toBe(full.id);
    expect(res.results.findIndex((r) => r.id === full.id)).toBeLessThan(
      res.results.findIndex((r) => r.id === partial.id),
    );

    db.close();
  });

  it('POST /api/memories/clear-all requires confirm:true, clears memories/indexes/runs/chats, and keeps settings intact', async () => {
    const { db } = createTestDb();
    const { app, repo, scheduler } = createApp(db);

    repo.saveSettings({
      github: { token: 'ghp_keep_me', username: 'octo', enabled: true },
      v2ex: { username: 'demo_user', pat: 'pat_keep_me' },
    });
    const m = repo.upsertMemory({
      source: 'note',
      externalId: 'clr-1',
      title: '待清空记忆',
      content: '测试清空',
    }).record;
    repo.saveEmbedding(m.id, 'test-emb', [1, 0]);
    const run = repo.createSyncRun('github_star', 'incremental');
    repo.recordSyncRunItem(run.id, m, 'added');
    const session = repo.createChatSession('旧对话');
    repo.addChatMessage(session.id, 'user', '你好');

    // Missing confirm: true -> 400
    const badRes = await app.request('/api/memories/clear-all', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: false }),
    });
    expect(badRes.status).toBe(400);
    expect(repo.getStats().totalMemories).toBe(1);

    // confirm: true -> clears everything EXCEPT settings
    const okRes = await app.request('/api/memories/clear-all', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: true, includeChats: true }),
    });
    expect(okRes.status).toBe(200);
    const json = (await okRes.json()) as {
      ok: boolean;
      deletedMemories: number;
      deletedSyncRuns: number;
      deletedChats: number;
    };
    expect(json.ok).toBe(true);
    expect(json.deletedMemories).toBe(1);
    expect(json.deletedSyncRuns).toBe(1);
    expect(json.deletedChats).toBe(1);

    expect(repo.getStats().totalMemories).toBe(0);
    expect(repo.getStats().embeddedCount).toBe(0);
    expect(repo.listSyncRuns()).toHaveLength(0);
    expect(repo.listChatSessions()).toHaveLength(0);
    // Settings MUST stay intact
    expect(repo.getSettings().github.token).toBe('ghp_keep_me');
    expect(repo.getSettings().v2ex.pat).toBe('pat_keep_me');

    scheduler.stop();
    db.close();
  });

  it('pendingEdgeV2exSync auto-triggers incremental V2EX edge sync when a v2ex Edge node connects', async () => {
    const { db, repo } = createTestDb();
    repo.saveSettings({
      v2ex: { enabled: true, username: 'demo_user', cookie: 'A2="secret"' },
    });

    const gateway = new EdgeGateway(repo);
    const triggered: Array<{ full?: boolean; preferEdge?: boolean }> = [];

    const coordinator = new SyncCoordinator(repo, {
      edgeGateway: gateway,
      v2exRunner: async (r, opts) => {
        triggered.push({ full: opts?.full, preferEdge: opts?.preferEdge });
        const run = opts?.existingRun ?? r.createSyncRun('v2ex', 'incremental');
        if (triggered.length === 1) {
          return r.finishSyncRun(run.id, {
            status: 'error',
            itemsFetched: 0,
            itemsAdded: 0,
            itemsUpdated: 0,
            error: 'V2EX 请求被 Cloudflare 人机验证拦截，建议改用 Edge Agent',
          })!;
        }
        return r.finishSyncRun(run.id, {
          status: 'success',
          itemsFetched: 2,
          itemsAdded: 2,
          itemsUpdated: 0,
        })!;
      },
    });

    // First sync fails with Cloudflare -> arms pendingEdgeV2exSync
    coordinator.trigger('v2ex', { full: false });
    await new Promise((res) => setTimeout(res, 25));
    expect(triggered).toHaveLength(1);

    // Edge node with v2ex capability connects via hello -> auto-triggers incremental preferEdge sync!
    const ws = { send: () => {} } as unknown as WSContext;
    const h = gateway.registerSocket(ws, 'edge-1');
    h.handleMessage(
      JSON.stringify({ type: 'hello', nodeId: 'win-edge', name: 'RecallEdge', capabilities: ['v2ex'] }),
    );
    await new Promise((res) => setTimeout(res, 25));
    expect(triggered).toHaveLength(2);
    expect(triggered[1]).toEqual({ full: false, preferEdge: true });

    db.close();
  });
});
