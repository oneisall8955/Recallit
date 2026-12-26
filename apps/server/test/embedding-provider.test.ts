import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiSettings, AppSettingsPublic } from '@recall/shared';
import { chatCompletion, createEmbedding, resolveEmbeddingConfig } from '../src/ai/client.js';
import { MemoryEnricher } from '../src/ai/enricher.js';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/index.js';
import { RecallRepository } from '../src/db/repository.js';
import { hybridSearch } from '../src/search/hybrid.js';

function createTestDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  runMigrations(db);
  return { db, repo: new RecallRepository(db) };
}

function makeAi(overrides: Partial<AiSettings> = {}): AiSettings {
  return {
    enabled: true,
    baseUrl: 'https://api.deepseek.test/v1',
    apiKey: 'key-chat',
    chatModel: 'deepseek-chat',
    summaryModel: 'deepseek-chat',
    embeddingModel: 'BAAI/bge-m3',
    embeddingSameAsChat: true,
    embeddingBaseUrl: '',
    embeddingApiKey: '',
    ...overrides,
  };
}

describe('Separate Embedding Provider configuration', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses Chat baseUrl and apiKey when embeddingSameAsChat is true', async () => {
    const calls: Array<{ url: string; auth: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: String(input), auth: headers.get('authorization') ?? '' });
      return new Response(
        JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3] }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const ai = makeAi({ embeddingSameAsChat: true, embeddingBaseUrl: 'https://ignored.test/v1', embeddingApiKey: 'ignored-key' });
    const cfg = resolveEmbeddingConfig(ai);
    expect(cfg.isConfigured).toBe(true);
    expect(cfg.baseUrl).toBe('https://api.deepseek.test/v1');
    expect(cfg.apiKey).toBe('key-chat');

    const vec = await createEmbedding(ai, 'hello recall', mockFetch);
    expect(vec).toEqual([0.1, 0.2, 0.3]);
    expect(calls[0]).toEqual({
      url: 'https://api.deepseek.test/v1/embeddings',
      auth: 'Bearer key-chat',
    });
  });

  it('routes Chat to Provider A and Embedding/HybridSearch/Enricher to Provider B when embeddingSameAsChat is false, while masking and preserving embeddingApiKey', async () => {
    const { db } = createTestDb();
    const { app, repo, scheduler } = createApp(db);

    const calls: Array<{ url: string; auth: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, auth: headers.get('authorization') ?? '' });

      if (url.endsWith('/chat/completions')) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    summary: '轻量级蜜罐工具总结',
                    tags: ['安全', '蜜罐'],
                    keywords: ['ArtexPot'],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.endsWith('/embeddings')) {
        return new Response(
          JSON.stringify({ data: [{ embedding: [0.6, 0.8, 0.0] }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response('not found', { status: 404 });
    };

    // Save split provider settings via PUT /api/settings
    repo.saveSettings({ proxy: { mode: 'direct' } });
    const putRes = await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ai: {
          enabled: true,
          baseUrl: 'https://api.deepseek.test/v1',
          apiKey: 'key-chat-123456',
          chatModel: 'deepseek-chat',
          summaryModel: 'deepseek-chat',
          embeddingSameAsChat: false,
          embeddingBaseUrl: 'https://api.siliconflow.test/v1',
          embeddingApiKey: 'key-embed-abcdef',
          embeddingModel: 'BAAI/bge-m3',
        },
      }),
    });
    expect(putRes.status).toBe(200);
    const pub1 = (await putRes.json()) as AppSettingsPublic;
    expect(pub1.ai.embeddingSameAsChat).toBe(false);
    expect(pub1.ai.hasEmbeddingApiKey).toBe(true);
    expect(pub1.ai.embeddingApiKeyMasked).toContain('••••');
    expect('embeddingApiKey' in pub1.ai).toBe(false);

    // Updating another field with masked/empty embeddingApiKey MUST preserve saved secret
    const put2Res = await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ai: {
          embeddingApiKey: pub1.ai.embeddingApiKeyMasked,
          chatModel: 'deepseek-reasoner',
        },
      }),
    });
    expect(put2Res.status).toBe(200);
    expect(repo.getSettings().ai.embeddingApiKey).toBe('key-embed-abcdef');

    // Direct chatCompletion & createEmbedding route separately
    const ai = repo.getSettings().ai;
    await chatCompletion(ai, [{ role: 'user', content: 'hi' }], { fetchImpl: mockFetch });
    await createEmbedding(ai, '蜜罐', mockFetch);
    expect(calls[0]).toEqual({
      url: 'https://api.deepseek.test/v1/chat/completions',
      auth: 'Bearer key-chat-123456',
    });
    expect(calls[1]).toEqual({
      url: 'https://api.siliconflow.test/v1/embeddings',
      auth: 'Bearer key-embed-abcdef',
    });

    // MemoryEnricher & hybridSearch also route via mock fetch to separate providers
    vi.stubGlobal('fetch', mockFetch);
    repo.upsertMemory({
      source: 'note',
      externalId: 'emb-note-1',
      title: 'NebuSec/ArtexPot 笔记',
      content: '单二进制轻量级蜜罐工具，准备周末测试。',
    });

    const enricher = new MemoryEnricher(repo);
    calls.length = 0;
    await enricher.runBatch(5);
    expect(calls.some((c) => c.url === 'https://api.deepseek.test/v1/chat/completions' && c.auth === 'Bearer key-chat-123456')).toBe(true);
    expect(calls.some((c) => c.url === 'https://api.siliconflow.test/v1/embeddings' && c.auth === 'Bearer key-embed-abcdef')).toBe(true);

    calls.length = 0;
    const searchRes = await hybridSearch(repo, {
      query: '低占用诱捕',
      mode: 'hybrid',
      limit: 5,
    });
    expect(searchRes.modeUsed).toBe('hybrid');
    expect(calls.some((c) => c.url === 'https://api.siliconflow.test/v1/embeddings' && c.auth === 'Bearer key-embed-abcdef')).toBe(true);

    scheduler.stop();
    db.close();
  });

  it('allows keyless embedding for local Ollama loopback URL', async () => {
    const ai = makeAi({
      embeddingSameAsChat: false,
      embeddingBaseUrl: 'http://127.0.0.1:11434/v1',
      embeddingApiKey: '',
      embeddingModel: 'bge-m3',
    });
    const cfg = resolveEmbeddingConfig(ai);
    expect(cfg.isConfigured).toBe(true);
    expect(cfg.apiKey).toBe('');

    let seenAuth: string | null = 'unset';
    const mockFetch: typeof fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      seenAuth = headers.get('authorization');
      return new Response(
        JSON.stringify({ data: [{ embedding: [1, 0] }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const vec = await createEmbedding(ai, 'local test', mockFetch);
    expect(vec).toEqual([1, 0]);
    expect(seenAuth).toBeNull();
  });

  it('POST /api/settings/test-ai tests Chat and Embedding independently and reports partial failure', async () => {
    const { db } = createTestDb();
    const { app, repo, scheduler } = createApp(db);
    repo.saveSettings({ proxy: { mode: 'direct' } });

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://api.deepseek.test/v1/chat/completions')) {
        return new Response(
          JSON.stringify({ choices: [{ message: { content: 'OK' } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.startsWith('https://api.siliconflow.test/v1/embeddings')) {
        return new Response(
          JSON.stringify({ error: { message: 'Invalid embedding API key' } }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('unexpected', { status: 500 });
    };
    vi.stubGlobal('fetch', mockFetch);

    const res = await app.request('/api/settings/test-ai', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        baseUrl: 'https://api.deepseek.test/v1',
        apiKey: 'key-chat',
        chatModel: 'deepseek-chat',
        embeddingSameAsChat: false,
        embeddingBaseUrl: 'https://api.siliconflow.test/v1',
        embeddingApiKey: 'bad-embed-key',
        embeddingModel: 'BAAI/bge-m3',
      }),
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      chatOk?: boolean;
      chatReply?: string;
      embeddingOk?: boolean;
      embeddingError?: string;
      error?: string;
    };
    expect(json.ok).toBe(false);
    expect(json.chatOk).toBe(true);
    expect(json.chatReply).toBe('OK');
    expect(json.embeddingOk).toBe(false);
    expect(json.embeddingError).toBeTruthy();

    scheduler.stop();
    db.close();
  });
});
