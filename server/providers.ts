import { GoogleGenAI } from '@google/genai';
import { ModelDefinition, ProviderAccount, ProviderDefinition } from '../src/shared/types.ts';
import { estimateTokens } from './tokenOptimizer.ts';

export type ProviderErrorKind =
  | 'rate_limit_429'
  | 'quota_exhausted'
  | 'provider_overload_5xx'
  | 'timeout'
  | 'context_too_large'
  | 'stream_interrupted'
  | 'auth_error'
  | 'model_unavailable'
  | 'non_recoverable';

export class ProviderCallError extends Error {
  public readonly kind: ProviderErrorKind;
  public readonly statusCode: number;
  public readonly retryAfterSec: number | null;
  public readonly partialText: string;

  constructor(
    message: string,
    kind: ProviderErrorKind,
    statusCode: number,
    retryAfterSec: number | null = null,
    partialText = '',
  ) {
    super(message);
    this.name = 'ProviderCallError';
    this.kind = kind;
    this.statusCode = statusCode;
    this.retryAfterSec = retryAfterSec;
    this.partialText = partialText;
  }
}

export interface NormalizedMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ProviderInvokeOptions {
  provider: ProviderDefinition;
  account: ProviderAccount;
  model: ModelDefinition;
  messages: NormalizedMessage[];
  signal?: AbortSignal;
  onChunk?: (delta: string) => void;
}

export interface ProviderInvokeResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  tokenSource: 'provider_reported' | 'estimated';
  latencyMs: number;
}

// Strict allowlist of official remote provider hosts (prevents SSRF)
const ALLOWED_REMOTE_HOSTS = new Set([
  'generativelanguage.googleapis.com',
  'integrate.api.nvidia.com',
  'api.groq.com',
  'api.cerebras.ai',
  'api.mistral.ai',
  'openrouter.ai',
  'router.huggingface.co',
  'api.sambanova.ai',
  'models.inference.ai.azure.com',
  'api.cloudflare.com',
  'api.cohere.com',
]);

const ALLOWED_LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

function validateProviderUrl(rawUrl: string, isLocal: boolean): URL {
  const parsed = new URL(rawUrl);
  if (isLocal) {
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !ALLOWED_LOCAL_HOSTS.has(parsed.hostname)) {
      throw new ProviderCallError('Local inference endpoint must bind strictly to localhost/127.0.0.1', 'non_recoverable', 400);
    }
    return parsed;
  }
  if (parsed.protocol !== 'https:' || !ALLOWED_REMOTE_HOSTS.has(parsed.hostname)) {
    throw new ProviderCallError(`Host ${parsed.hostname} is not in the verified official provider allowlist`, 'non_recoverable', 400);
  }
  return parsed;
}

function getSecretForAccount(account: ProviderAccount): string | null {
  if (account.authType === 'local_none') return null;
  const val = process.env[account.envVar]?.trim();
  if (!val || (val.startsWith('MY_') && val.endsWith('_KEY'))) return null;
  return val;
}

function classifyHttpStatus(status: number, bodyText: string, retryAfterHeader: string | null): ProviderCallError {
  const lower = bodyText.toLowerCase();
  const retryAfter = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : NaN;
  const retryAfterSec = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null;

  if (status === 429 || lower.includes('rate limit') || lower.includes('resource_exhausted') || lower.includes('too many requests')) {
    if (lower.includes('daily') || lower.includes('quota exceeded') || lower.includes('insufficient_quota')) {
      return new ProviderCallError(`Quota exhausted (${status}): ${bodyText.slice(0, 180)}`, 'quota_exhausted', status, retryAfterSec);
    }
    return new ProviderCallError(`Rate limited (${status}): ${bodyText.slice(0, 180)}`, 'rate_limit_429', status, retryAfterSec);
  }
  if (
    lower.includes('context length') ||
    lower.includes('maximum context') ||
    lower.includes('too many tokens') ||
    lower.includes('context_length_exceeded')
  ) {
    return new ProviderCallError(`Context window exceeded (${status}): ${bodyText.slice(0, 180)}`, 'context_too_large', status);
  }
  if (status === 401 || status === 403 || lower.includes('api_key_invalid') || lower.includes('invalid api key')) {
    return new ProviderCallError(`Authentication failed (${status}). Check server secret configuration.`, 'auth_error', status);
  }
  if (status === 404 || lower.includes('model_not_found') || lower.includes('not found')) {
    return new ProviderCallError(`Model endpoint unavailable (${status}): ${bodyText.slice(0, 180)}`, 'model_unavailable', status);
  }
  if (status === 408 || status === 504) {
    return new ProviderCallError(`Upstream timeout (${status})`, 'timeout', status);
  }
  if (status >= 500) {
    return new ProviderCallError(`Provider server overload (${status}): ${bodyText.slice(0, 180)}`, 'provider_overload_5xx', status);
  }
  return new ProviderCallError(`Provider request rejected (${status}): ${bodyText.slice(0, 180)}`, 'non_recoverable', status);
}

async function invokeGemini(options: ProviderInvokeOptions): Promise<ProviderInvokeResult> {
  const apiKey = getSecretForAccount(options.account);
  if (!apiKey) {
    throw new ProviderCallError(`Missing environment secret ${options.account.envVar}`, 'auth_error', 401);
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const systemParts = options.messages.filter((m) => m.role === 'system').map((m) => m.content);
  const systemInstruction = systemParts.length > 0 ? systemParts.join('\n\n') : undefined;

  const contents = options.messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

  const startedAt = Date.now();
  let accumulated = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let hasReportedUsage = false;

  try {
    const stream = await ai.models.generateContentStream({
      model: options.model.modelId,
      contents: contents.length > 0 ? contents : 'Hello',
      config: systemInstruction ? { systemInstruction } : undefined,
    });

    let chunkCount = 0;
    for await (const chunk of stream) {
      if (options.signal?.aborted) {
        throw new ProviderCallError('Request cancelled by user', 'non_recoverable', 499, null, accumulated);
      }

      const delta = chunk.text ?? '';
      if (delta) {
        accumulated += delta;
        chunkCount++;
        options.onChunk?.(delta);

        // Controlled fault injection for mid-stream interruption verification
        if (options.model.injectedFault === 'stream_interruption' && chunkCount >= 2 && accumulated.length >= 40) {
          throw new ProviderCallError(
            'Simulated mid-stream connection drop (fault-injection test)',
            'stream_interrupted',
            503,
            null,
            accumulated,
          );
        }
      }

      const usage = chunk.usageMetadata;
      if (usage) {
        hasReportedUsage = true;
        inputTokens = usage.promptTokenCount ?? inputTokens;
        outputTokens = usage.candidatesTokenCount ?? outputTokens;
      }
    }

    const latencyMs = Date.now() - startedAt;
    if (!hasReportedUsage) {
      inputTokens = options.messages.reduce((s, m) => s + estimateTokens(m.content), 0);
      outputTokens = estimateTokens(accumulated);
    }

    return {
      text: accumulated,
      inputTokens,
      outputTokens,
      tokenSource: hasReportedUsage ? 'provider_reported' : 'estimated',
      latencyMs,
    };
  } catch (err) {
    if (err instanceof ProviderCallError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    const lower = msg.toLowerCase();
    const statusMatch = msg.match(/\b(400|401|403|404|408|429|500|502|503|504)\b/);
    const status = statusMatch ? Number(statusMatch[1]) : 500;

    if (accumulated.length > 0) {
      throw new ProviderCallError(`Stream interrupted on Gemini: ${msg.slice(0, 160)}`, 'stream_interrupted', status, null, accumulated);
    }
    if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota')) {
      throw new ProviderCallError(msg.slice(0, 200), 'rate_limit_429', 429, 30);
    }
    if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || status === 401 || status === 403) {
      throw new ProviderCallError('Gemini API key invalid or unauthorized. Verify Settings > Secrets.', 'auth_error', status);
    }
    if (lower.includes('not_found') || status === 404) {
      throw new ProviderCallError(`Gemini model ${options.model.modelId} unavailable: ${msg.slice(0, 160)}`, 'model_unavailable', 404);
    }
    if (lower.includes('token') && lower.includes('limit')) {
      throw new ProviderCallError(`Context window exceeded: ${msg.slice(0, 160)}`, 'context_too_large', 400);
    }
    throw new ProviderCallError(`Gemini upstream error: ${msg.slice(0, 200)}`, 'provider_overload_5xx', status);
  }
}

async function invokeOpenAICompatible(options: ProviderInvokeOptions): Promise<ProviderInvokeResult> {
  const isLocal = options.model.isLocal;
  const apiKey = getSecretForAccount(options.account);
  if (!isLocal && !apiKey) {
    throw new ProviderCallError(`Missing environment secret ${options.account.envVar}`, 'auth_error', 401);
  }

  let endpoint = `${options.provider.baseUrl.replace(/\/$/, '')}/chat/completions`;
  if (options.provider.id === 'cloudflare') {
    const cfAccountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
    if (!cfAccountId) {
      throw new ProviderCallError('Missing CLOUDFLARE_ACCOUNT_ID environment variable', 'auth_error', 401);
    }
    endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAccountId)}/ai/v1/chat/completions`;
  } else if (options.provider.protocol === 'ollama') {
    endpoint = `${options.provider.baseUrl.replace(/\/$/, '')}/v1/chat/completions`;
  }

  validateProviderUrl(endpoint, isLocal);

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  if (options.provider.id === 'openrouter') {
    headers['HTTP-Referer'] = 'https://nexus-ai.local';
    headers['X-Title'] = 'NEXUS AI Gateway';
  }

  const startedAt = Date.now();
  const timeoutCtrl = AbortSignal.timeout(45_000);
  const combinedSignal = options.signal
    ? AbortSignal.any([options.signal, timeoutCtrl])
    : timeoutCtrl;

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: combinedSignal,
      body: JSON.stringify({
        model: options.model.modelId,
        messages: options.messages,
        stream: true,
        stream_options: { include_usage: true },
      }),
    });
  } catch (err) {
    if (options.signal?.aborted) {
      throw new ProviderCallError('Cancelled by user', 'non_recoverable', 499);
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new ProviderCallError(`Connection error to ${options.provider.name}: ${msg}`, 'timeout', 504);
  }

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw classifyHttpStatus(response.status, text, response.headers.get('retry-after'));
  }

  if (!response.body) {
    throw new ProviderCallError('Empty stream body returned by provider', 'provider_overload_5xx', 502);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let accumulated = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let hasReportedUsage = false;
  let chunkCount = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || !line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') continue;

        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string } }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          };
          const delta = parsed.choices?.[0]?.delta?.content ?? '';
          if (delta) {
            accumulated += delta;
            chunkCount++;
            options.onChunk?.(delta);

            if (options.model.injectedFault === 'stream_interruption' && chunkCount >= 2 && accumulated.length >= 40) {
              throw new ProviderCallError(
                'Simulated mid-stream drop (fault-injection test)',
                'stream_interrupted',
                503,
                null,
                accumulated,
              );
            }
          }
          if (parsed.usage) {
            hasReportedUsage = true;
            inputTokens = parsed.usage.prompt_tokens ?? inputTokens;
            outputTokens = parsed.usage.completion_tokens ?? outputTokens;
          }
        } catch (parseErr) {
          if (parseErr instanceof ProviderCallError) throw parseErr;
          // Ignore partial SSE keepalive comments
        }
      }
    }
  } catch (err) {
    if (err instanceof ProviderCallError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new ProviderCallError(
      `Streaming interrupted on ${options.provider.name}: ${msg}`,
      'stream_interrupted',
      503,
      null,
      accumulated,
    );
  }

  const latencyMs = Date.now() - startedAt;
  if (!hasReportedUsage) {
    inputTokens = options.messages.reduce((s, m) => s + estimateTokens(m.content), 0);
    outputTokens = estimateTokens(accumulated);
  }

  return {
    text: accumulated,
    inputTokens,
    outputTokens,
    tokenSource: hasReportedUsage ? 'provider_reported' : 'estimated',
    latencyMs,
  };
}

export async function invokeProviderModel(options: ProviderInvokeOptions): Promise<ProviderInvokeResult> {
  // Check controlled pre-call fault injection for real live failover testing
  const fault = options.model.injectedFault;
  if (fault === 'rate_limit_429') {
    throw new ProviderCallError(
      `Injected HTTP 429 rate limit on ${options.model.displayName} (failover test)`,
      'rate_limit_429',
      429,
      25,
    );
  }
  if (fault === 'quota_exhausted') {
    throw new ProviderCallError(
      `Injected daily quota exhaustion on ${options.model.displayName} (failover test)`,
      'quota_exhausted',
      429,
      60,
    );
  }
  if (fault === 'provider_503') {
    throw new ProviderCallError(
      `Injected HTTP 503 service overload on ${options.provider.name} (failover test)`,
      'provider_overload_5xx',
      503,
    );
  }
  if (fault === 'context_too_large') {
    throw new ProviderCallError(
      `Injected context window exceeded on ${options.model.displayName} (failover test)`,
      'context_too_large',
      400,
    );
  }

  if (options.provider.protocol === 'gemini_sdk') {
    return invokeGemini(options);
  }
  return invokeOpenAICompatible(options);
}

export async function probeLocalServers(
  ollamaBaseUrl: string,
  lmStudioBaseUrl: string,
): Promise<{
  ollamaOnline: boolean;
  ollamaModels: Array<{ name: string; sizeGb: number }>;
  lmStudioOnline: boolean;
  lmStudioModels: string[];
}> {
  let ollamaOnline = false;
  const ollamaModels: Array<{ name: string; sizeGb: number }> = [];
  let lmStudioOnline = false;
  const lmStudioModels: string[] = [];

  try {
    const url = validateProviderUrl(`${ollamaBaseUrl.replace(/\/$/, '')}/api/tags`, true);
    const res = await fetch(url.toString(), { signal: AbortSignal.timeout(1500) });
    if (res.ok) {
      ollamaOnline = true;
      const json = (await res.json()) as { models?: Array<{ name: string; size?: number }> };
      for (const m of json.models ?? []) {
        ollamaModels.push({
          name: m.name,
          sizeGb: m.size ? Math.round((m.size / 1e9) * 10) / 10 : 4.0,
        });
      }
    }
  } catch {
    // Ollama not running locally
  }

  try {
    const url = validateProviderUrl(`${lmStudioBaseUrl.replace(/\/$/, '')}/models`, true);
    const res = await fetch(url.toString(), { signal: AbortSignal.timeout(1500) });
    if (res.ok) {
      lmStudioOnline = true;
      const json = (await res.json()) as { data?: Array<{ id: string }> };
      for (const m of json.data ?? []) {
        lmStudioModels.push(m.id);
      }
    }
  } catch {
    // LM Studio not running locally
  }

  return { ollamaOnline, ollamaModels, lmStudioOnline, lmStudioModels };
}

export async function discoverRemoteModelsForProvider(
  provider: ProviderDefinition,
  account: ProviderAccount,
): Promise<string[]> {
  if (provider.protocol === 'gemini_sdk') {
    // Only return verified free-tier Gemini models supported by the SDK
    return ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
  }
  if (provider.protocol === 'ollama' || provider.protocol === 'lmstudio') {
    return [];
  }
  const apiKey = getSecretForAccount(account);
  if (!apiKey) return [];

  const endpoint = `${provider.baseUrl.replace(/\/$/, '')}/models`;
  try {
    validateProviderUrl(endpoint, false);
    const res = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as { data?: Array<{ id: string }> };
    return (json.data ?? []).map((d) => d.id).slice(0, 30);
  } catch {
    return [];
  }
}
