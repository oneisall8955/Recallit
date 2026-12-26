import type { ChatCitation, MemorySource } from '@recall/shared';
import type { RecallRepository } from '../db/repository.js';
import { createProxiedFetch } from '../net/proxy.js';
import { hybridSearch } from '../search/hybrid.js';
import {
  parseDsmlToolCalls,
  streamChatCompletion,
  stripModelMarkup,
  type OpenAiMessage,
  type OpenAiToolDefinition,
} from './client.js';

export type RecallChatEvent =
  | { type: 'session'; sessionId: string; title: string }
  | { type: 'status'; message: string }
  | { type: 'delta'; text: string }
  | { type: 'citations'; citations: ChatCitation[] }
  | { type: 'done'; messageId: string }
  | { type: 'error'; message: string };

const MAX_ROUNDS = 5;

const RECALL_TOOLS: OpenAiToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'search_memories',
      description: '在用户的个人记忆库（GitHub Star、V2EX 收藏/回复/感谢、随手记）中搜索相关条目。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '简洁的搜索关键词或短语' },
          source: {
            type: 'string',
            enum: ['github_star', 'v2ex_favorite', 'v2ex_reply', 'v2ex_thank', 'note'],
            description: '可选：按来源筛选',
          },
          platform: {
            type: 'string',
            description: '可选：按平台筛选，如 github, v2ex, note, agent_chat, wechat',
          },
          action: {
            type: 'string',
            description: '可选：按动作筛选，如 starred, favorited, replied, thanked, noted, chatted',
          },
          from_date: { type: 'string', description: '可选：ISO 日期起始过滤，如 2026-01-01' },
          to_date: { type: 'string', description: '可选：ISO 日期结束过滤' },
          limit: { type: 'number', description: '返回条数，默认 8，最大 15' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_timeline_events',
      description: '按时间范围、平台和动作查询用户的行为时间线事件（例如“我这周/某天做了哪些动作”、“我最近在 V2EX 感谢了谁”）。',
      parameters: {
        type: 'object',
        properties: {
          from_date: { type: 'string', description: '可选：起始日期，如 2026-12-20 或 ISO 时间' },
          to_date: { type: 'string', description: '可选：结束日期，如 2026-12-26 或 ISO 时间' },
          platform: {
            type: 'string',
            description: '可选：平台筛选，如 github, v2ex, note, agent_chat, wechat',
          },
          action: {
            type: 'string',
            description: '可选：动作筛选，如 starred, favorited, replied, thanked, noted, chatted',
          },
          limit: { type: 'number', description: '返回条数，默认 15，最大 40' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_recent_memories',
      description: '列出用户最近收藏、互动或记录的记忆条目。',
      parameters: {
        type: 'object',
        properties: {
          source: {
            type: 'string',
            enum: ['github_star', 'v2ex_favorite', 'v2ex_reply', 'v2ex_thank', 'note'],
          },
          limit: { type: 'number', description: '默认 10，最大 20' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_memory_detail',
      description: '根据 memoryId 读取某条记忆的完整正文、README 摘录和用户批注。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '记忆 ID' },
        },
        required: ['id'],
      },
    },
  },
];

function buildSystemPrompt(): string {
  const nowStr = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
  }).format(new Date());

  return `你是「Recall · 留痕」的 AI 记忆追忆助手。你的任务是帮用户从他们自己的个人记忆库（GitHub Star、V2EX 收藏/回复/感谢、随手记、对话记录等）中快速找回零碎记忆。

当前日期：${nowStr}（Asia/Shanghai, +08:00）。

原则：
1. 必须先调用工具检索记忆库，再基于检索结果回答；不要凭空编造用户收藏过或写过的内容。
2. 当首次检索未命中时，请主动尝试同义词、中英文切换或常见谐音/错别字纠偏（例如“蜜獾”→“蜜罐” / “honeypot”）。
3. 处理相对时间表述（如“这周”“最近”“前几天”）时，如不确定边界可适当放宽起止日期再筛选。
4. 多轮追问（如“具体是什么内容”“它有哪些功能”）时，可直接依据上一轮上下文中的 memoryId 调用 \`get_memory_detail\` 读取全文。
5. 回答简洁、清晰、直击重点，使用中文，明确列出匹配的记忆标题、时间、核心摘要以及用户当时的互动痕迹或批注。
6. 找不到时如实说明，并建议换个关键词再找。
7. 不要在回复中输出任何内部工具调用标签或 DSML 标记。`;
}

function filterReferencedCitations(
  finalText: string,
  candidates: Map<string, { citation: ChatCitation; counterpart: string | null }>,
  lastToolIds: string[],
): ChatCitation[] {
  const textLower = finalText.toLowerCase();
  const matched: ChatCitation[] = [];

  for (const { citation, counterpart } of candidates.values()) {
    let hit = false;
    if (citation.memoryId && textLower.includes(citation.memoryId.toLowerCase())) {
      hit = true;
    } else if (citation.title) {
      const titleLower = citation.title.toLowerCase();
      if (titleLower.length >= 3 && textLower.includes(titleLower)) {
        hit = true;
      } else if (titleLower.includes('/')) {
        const repoName = titleLower.split('/').pop()?.trim() || '';
        if (repoName.length >= 3 && textLower.includes(repoName)) {
          hit = true;
        }
      }
      if (!hit) {
        const segments = titleLower
          .split(/[\s\-_/·—:,，。！？()（）[\]【】]+/)
          .map((s) => s.trim())
          .filter((s) => s.length >= 4);
        if (segments.some((seg) => textLower.includes(seg))) {
          hit = true;
        }
      }
    }
    if (!hit && counterpart && counterpart.trim().length >= 2) {
      if (textLower.includes(counterpart.trim().toLowerCase())) {
        hit = true;
      }
    }
    if (hit) {
      matched.push(citation);
    }
  }

  if (matched.length > 0) {
    return matched.slice(0, 12);
  }

  // Fallback: at most top 3 hits from the last successful tool call
  const fallback: ChatCitation[] = [];
  for (const id of lastToolIds) {
    const entry = candidates.get(id);
    if (entry) fallback.push(entry.citation);
    if (fallback.length >= 3) break;
  }
  return fallback;
}

export async function runRecallChat(
  repo: RecallRepository,
  params: {
    sessionId?: string;
    userMessage: string;
    signal?: AbortSignal;
    streamFn?: typeof streamChatCompletion;
    emit: (event: RecallChatEvent) => void;
  },
): Promise<void> {
  const settings = repo.getSettings();
  if (!settings.ai.enabled || !settings.ai.apiKey) {
    params.emit({ type: 'error', message: '请先在「设置与同步」中配置并启用 AI API Key。' });
    return;
  }

  let session = params.sessionId
    ? repo.listChatSessions(100).find((s) => s.id === params.sessionId)
    : undefined;

  if (!session) {
    const title = params.userMessage.trim().slice(0, 28) || '新对话';
    session = repo.createChatSession(title);
  }
  params.emit({ type: 'session', sessionId: session.id, title: session.title });

  const history = repo.listChatMessages(session.id).slice(-12);
  repo.addChatMessage(session.id, 'user', params.userMessage);

  const messages: OpenAiMessage[] = [
    { role: 'system', content: buildSystemPrompt() },
    ...history.map((m) => {
      if (m.role === 'assistant' && m.citations && m.citations.length > 0) {
        const refNote = m.citations
          .slice(0, 8)
          .map((c) => `${c.title} (id:${c.memoryId})`)
          .join('; ');
        return { role: m.role, content: `${m.content}\n[上一轮相关记忆: ${refNote}]` };
      }
      return { role: m.role, content: m.content };
    }),
    { role: 'user', content: params.userMessage },
  ];

  const citationsMap = new Map<string, { citation: ChatCitation; counterpart: string | null }>();
  let lastSuccessfulToolIds: string[] = [];
  const fetchImpl = createProxiedFetch(() => repo.getSettings().proxy);
  const runStream = params.streamFn ?? streamChatCompletion;
  let finalText = '';

  try {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const isFinalRound = round === MAX_ROUNDS - 1;
      const toolChoice: 'auto' | 'none' = isFinalRound ? 'none' : 'auto';

      // Buffer output on every round so DSML / tool_call markup never leaks to the UI
      const result = await runStream(settings.ai, messages, {
        model: settings.ai.chatModel,
        tools: RECALL_TOOLS,
        toolChoice,
        signal: params.signal,
        fetchImpl,
      });

      const effectiveToolCalls =
        !isFinalRound && result.toolCalls.length === 0
          ? parseDsmlToolCalls(result.content)
          : result.toolCalls;

      if (effectiveToolCalls.length === 0 || isFinalRound) {
        finalText = stripModelMarkup(result.content);
        if (finalText) {
          params.emit({ type: 'delta', text: finalText });
        }
        break;
      }

      messages.push({
        role: 'assistant',
        content: stripModelMarkup(result.content) || null,
        tool_calls: effectiveToolCalls,
      });

      for (const tc of effectiveToolCalls) {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
        } catch {
          args = {};
        }

        let toolResultText = '{}';
        if (tc.function.name === 'search_memories') {
          const query = typeof args.query === 'string' ? args.query : '';
          const source =
            typeof args.source === 'string' ? ([args.source as MemorySource] as MemorySource[]) : undefined;
          const limit = Math.min(Math.max(Number(args.limit || 8), 1), 15);
          params.emit({ type: 'status', message: `正在检索记忆库：${query || '全部'}` });

          const searchRes = await hybridSearch(repo, {
            query,
            mode: 'hybrid',
            sources: source,
            platforms: typeof args.platform === 'string' && args.platform ? [args.platform] : undefined,
            actions: typeof args.action === 'string' && args.action ? [args.action] : undefined,
            fromDate: typeof args.from_date === 'string' ? args.from_date : undefined,
            toDate: typeof args.to_date === 'string' ? args.to_date : undefined,
            limit,
          });

          if (searchRes.results.length > 0) {
            lastSuccessfulToolIds = searchRes.results.map((r) => r.id);
          }

          for (const item of searchRes.results) {
            citationsMap.set(item.id, {
              citation: {
                memoryId: item.id,
                title: item.title,
                source: item.source,
                url: item.url,
                occurredAt: item.occurredAt,
              },
              counterpart: item.counterpart,
            });
          }

          toolResultText = JSON.stringify(
            searchRes.results.map((r) => ({
              id: r.id,
              source: r.source,
              platform: r.platform,
              action: r.action,
              counterpart: r.counterpart,
              title: r.title,
              url: r.url,
              occurredAt: r.occurredAt,
              aiSummary: r.aiSummary,
              tags: r.aiTags,
              myTrace: r.myTrace.slice(0, 800),
              userNote: r.userNote.slice(0, 300),
              excerpt: r.content.slice(0, 600),
              matchReason: r.matchReason,
            })),
          );
        } else if (tc.function.name === 'get_timeline_events') {
          const from = typeof args.from_date === 'string' && args.from_date ? args.from_date : undefined;
          const to = typeof args.to_date === 'string' && args.to_date ? args.to_date : undefined;
          const platforms =
            typeof args.platform === 'string' && args.platform ? [args.platform] : undefined;
          const actions =
            typeof args.action === 'string' && args.action ? [args.action] : undefined;
          const limit = Math.min(Math.max(Number(args.limit || 15), 1), 40);
          params.emit({ type: 'status', message: '正在查询行为时间线…' });

          const timelineRes = repo.queryTimeline({
            from,
            to,
            granularity: 'day',
            platforms,
            actions,
            limit,
          });

          if (timelineRes.items.length > 0) {
            lastSuccessfulToolIds = timelineRes.items.map((r) => r.id);
          }

          for (const item of timelineRes.items) {
            citationsMap.set(item.id, {
              citation: {
                memoryId: item.id,
                title: item.title,
                source: item.source,
                url: item.url,
                occurredAt: item.occurredAt,
              },
              counterpart: item.counterpart,
            });
          }

          toolResultText = JSON.stringify({
            total: timelineRes.total,
            buckets: timelineRes.buckets,
            items: timelineRes.items.map((r) => ({
              id: r.id,
              source: r.source,
              platform: r.platform,
              action: r.action,
              counterpart: r.counterpart,
              title: r.title,
              url: r.url,
              occurredAt: r.occurredAt,
              aiSummary: r.aiSummary,
              tags: r.aiTags,
              myTrace: r.myTrace.slice(0, 400),
              userNote: r.userNote.slice(0, 200),
            })),
          });
        } else if (tc.function.name === 'list_recent_memories') {
          const source =
            typeof args.source === 'string' ? ([args.source as MemorySource] as MemorySource[]) : undefined;
          const limit = Math.min(Math.max(Number(args.limit || 10), 1), 20);
          params.emit({ type: 'status', message: '正在查看最近的记忆痕迹…' });

          const items = repo.listMemories({ sources: source, limit });
          if (items.length > 0) {
            lastSuccessfulToolIds = items.map((r) => r.id);
          }
          for (const item of items) {
            citationsMap.set(item.id, {
              citation: {
                memoryId: item.id,
                title: item.title,
                source: item.source,
                url: item.url,
                occurredAt: item.occurredAt,
              },
              counterpart: item.counterpart,
            });
          }
          toolResultText = JSON.stringify(
            items.map((r) => ({
              id: r.id,
              source: r.source,
              title: r.title,
              url: r.url,
              occurredAt: r.occurredAt,
              aiSummary: r.aiSummary,
              tags: r.aiTags,
              userNote: r.userNote.slice(0, 200),
              excerpt: r.content.slice(0, 300),
            })),
          );
        } else if (tc.function.name === 'get_memory_detail') {
          const id = typeof args.id === 'string' ? args.id : '';
          params.emit({ type: 'status', message: '正在读取记忆详情…' });
          const item = repo.getMemoryById(id);
          if (item) {
            lastSuccessfulToolIds = [item.id];
            citationsMap.set(item.id, {
              citation: {
                memoryId: item.id,
                title: item.title,
                source: item.source,
                url: item.url,
                occurredAt: item.occurredAt,
              },
              counterpart: item.counterpart,
            });
            toolResultText = JSON.stringify({
              id: item.id,
              source: item.source,
              title: item.title,
              url: item.url,
              occurredAt: item.occurredAt,
              myTrace: item.myTrace,
              userNote: item.userNote,
              aiSummary: item.aiSummary,
              content: item.content.slice(0, 4000),
            });
          } else {
            toolResultText = JSON.stringify({ error: '未找到该记忆条目' });
          }
        }

        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: toolResultText,
        });
      }
    }

    const citations = filterReferencedCitations(finalText, citationsMap, lastSuccessfulToolIds);
    if (citations.length > 0) {
      params.emit({ type: 'citations', citations });
    }
    const saved = repo.addChatMessage(
      session.id,
      'assistant',
      finalText || '我检索了记忆库，但暂时没有生成有效回复。',
      citations,
    );
    params.emit({ type: 'done', messageId: saved.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    params.emit({ type: 'error', message });
  }
}
