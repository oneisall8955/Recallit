import type { AiSettings } from '@recall/shared';

export interface OpenAiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: OpenAiToolCall[];
}

export interface OpenAiToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface OpenAiToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

function isLoopbackHostUrl(rawUrl: string): boolean {
  try {
    const hostname = new URL(rawUrl).hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    return (
      hostname === '127.0.0.1' ||
      hostname === 'localhost' ||
      hostname === '::1' ||
      hostname === '0.0.0.0' ||
      hostname.endsWith('.localhost')
    );
  } catch {
    return false;
  }
}

export function resolveEmbeddingConfig(ai: AiSettings): {
  baseUrl: string;
  apiKey: string;
  model: string;
  isConfigured: boolean;
} {
  const sameAsChat = ai.embeddingSameAsChat !== false;
  const baseUrl = normalizeBaseUrl(sameAsChat ? ai.baseUrl : ai.embeddingBaseUrl || '');
  const apiKey = (sameAsChat ? ai.apiKey : ai.embeddingApiKey || '').trim();
  const model = (ai.embeddingModel || '').trim();
  const isConfigured = Boolean(
    model && baseUrl && (apiKey || isLoopbackHostUrl(baseUrl)),
  );
  return { baseUrl, apiKey, model, isConfigured };
}

export async function chatCompletion(
  settings: AiSettings,
  messages: OpenAiMessage[],
  options?: {
    model?: string;
    temperature?: number;
    maxTokens?: number;
    responseFormatJson?: boolean;
    fetchImpl?: typeof fetch;
  },
): Promise<string> {
  if (!settings.apiKey) {
    throw new Error('尚未配置 AI API Key');
  }
  const fetchImpl = options?.fetchImpl ?? fetch;
  const url = `${normalizeBaseUrl(settings.baseUrl)}/chat/completions`;
  const model = options?.model || settings.chatModel;
  const body: Record<string, unknown> = {
    model,
    messages,
    temperature: options?.temperature ?? 0.2,
    max_tokens: options?.maxTokens ?? 1024,
  };
  if (options?.responseFormatJson) {
    body.response_format = { type: 'json_object' };
  }

  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`AI 请求失败 (${res.status}): ${text.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  return data.choices?.[0]?.message?.content ?? '';
}

export interface StreamCompletionResult {
  content: string;
  toolCalls: OpenAiToolCall[];
}

export function stripModelMarkup(text: string): string {
  if (!text) return '';
  return text
    .replace(/<\s*[｜|]\s*DSML\s*[｜|]\s*function_calls\s*>[\s\S]*?<\s*\/\s*[｜|]\s*DSML\s*[｜|]\s*function_calls\s*>/gi, '')
    .replace(/<\s*[｜|]\s*DSML\s*[｜|][^>]*>[\s\S]*?<\s*\/\s*[｜|]\s*DSML\s*[｜|][^>]*>/gi, '')
    .replace(/<\s*\/?\s*[｜|]\s*DSML\s*[｜|][^>]*>/gi, '')
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '')
    .replace(/<\/?tool_call>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function parseDsmlToolCalls(text: string): OpenAiToolCall[] {
  if (!text || (!text.includes('DSML') && !text.includes('tool_call'))) {
    return [];
  }

  const calls: OpenAiToolCall[] = [];
  const invokeRegex =
    /<\s*[｜|]\s*DSML\s*[｜|]\s*invoke\s+name=["']([^"']+)["'][^>]*>([\s\S]*?)<\s*\/\s*[｜|]\s*DSML\s*[｜|]\s*invoke\s*>/gi;

  let invokeMatch: RegExpExecArray | null;
  let idx = 0;
  while ((invokeMatch = invokeRegex.exec(text)) !== null) {
    const fnName = invokeMatch[1].trim();
    const body = invokeMatch[2];
    const args: Record<string, unknown> = {};

    const paramRegex =
      /<\s*[｜|]\s*DSML\s*[｜|]\s*parameter\s+name=["']([^"']+)["'](?:\s+string=["'](true|false)["'])?[^>]*>([\s\S]*?)<\s*\/\s*[｜|]\s*DSML\s*[｜|]\s*parameter\s*>/gi;

    let paramMatch: RegExpExecArray | null;
    while ((paramMatch = paramRegex.exec(body)) !== null) {
      const pName = paramMatch[1].trim();
      const isStrAttr = paramMatch[2];
      const rawVal = paramMatch[3].trim();
      if (isStrAttr === 'false') {
        try {
          args[pName] = JSON.parse(rawVal);
        } catch {
          args[pName] = rawVal;
        }
      } else if (isStrAttr === 'true') {
        args[pName] = rawVal;
      } else {
        try {
          args[pName] = JSON.parse(rawVal);
        } catch {
          args[pName] = rawVal;
        }
      }
    }

    calls.push({
      id: `dsml_call_${idx}`,
      type: 'function',
      function: {
        name: fnName,
        arguments: JSON.stringify(args),
      },
    });
    idx += 1;
  }

  return calls;
}

export async function streamChatCompletion(
  settings: AiSettings,
  messages: OpenAiMessage[],
  options: {
    model?: string;
    tools?: OpenAiToolDefinition[];
    toolChoice?: 'auto' | 'none';
    temperature?: number;
    onDelta?: (text: string) => void;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  },
): Promise<StreamCompletionResult> {
  if (!settings.apiKey) {
    throw new Error('尚未配置 AI API Key');
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `${normalizeBaseUrl(settings.baseUrl)}/chat/completions`;
  const body: Record<string, unknown> = {
    model: options.model || settings.chatModel,
    messages,
    stream: true,
    temperature: options.temperature ?? 0.3,
  };
  if (options.tools && options.tools.length > 0) {
    body.tools = options.tools;
    body.tool_choice = options.toolChoice ?? 'auto';
  }

  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.apiKey}`,
    },
    body: JSON.stringify(body),
    signal: options.signal,
  });

  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '');
    throw new Error(`AI 流式请求失败 (${res.status}): ${text.slice(0, 300)}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  const toolCallMap = new Map<number, OpenAiToolCall>();

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') continue;

      let parsed: {
        choices?: Array<{
          delta?: {
            content?: string | null;
            tool_calls?: Array<{
              index: number;
              id?: string;
              type?: 'function';
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
      };
      try {
        parsed = JSON.parse(dataStr);
      } catch {
        continue;
      }

      const delta = parsed.choices?.[0]?.delta;
      if (!delta) continue;

      if (typeof delta.content === 'string' && delta.content.length > 0) {
        content += delta.content;
        options.onDelta?.(delta.content);
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const existing = toolCallMap.get(tc.index) ?? {
            id: tc.id || `call_${tc.index}`,
            type: 'function' as const,
            function: { name: '', arguments: '' },
          };
          if (tc.id) existing.id = tc.id;
          if (tc.function?.name) existing.function.name += tc.function.name;
          if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
          toolCallMap.set(tc.index, existing);
        }
      }
    }
  }

  return {
    content,
    toolCalls: Array.from(toolCallMap.entries())
      .sort(([a], [b]) => a - b)
      .map(([, v]) => v),
  };
}

export async function createEmbedding(
  settings: AiSettings,
  input: string,
  fetchImpl: typeof fetch = fetch,
): Promise<number[]> {
  const cfg = resolveEmbeddingConfig(settings);
  if (!cfg.model) {
    throw new Error('尚未配置 Embedding 模型');
  }
  const sameAsChat = settings.embeddingSameAsChat !== false;
  if (!cfg.baseUrl) {
    throw new Error(sameAsChat ? '尚未配置 AI Base URL' : '未填写独立向量模型的 Base URL');
  }
  if (!cfg.apiKey && !isLoopbackHostUrl(cfg.baseUrl)) {
    throw new Error(sameAsChat ? '尚未配置 AI API Key' : '未填写独立向量模型的 API Key');
  }

  const url = `${cfg.baseUrl}/embeddings`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }
  const res = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: cfg.model,
      input: input.slice(0, 8000),
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Embedding 请求失败 (${res.status}): ${text.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    data?: Array<{ embedding?: number[] }>;
  };
  const vector = data.data?.[0]?.embedding;
  if (!Array.isArray(vector) || vector.length === 0) {
    throw new Error('Embedding 接口未返回有效向量');
  }
  return vector;
}
