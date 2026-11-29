import {
  AgentDefinition,
  BootstrapPayload,
  Conversation,
  FaultInjectionMode,
  FileDiffEntry,
  ModelDefinition,
  NexusSettings,
  PersistentTask,
  PromptTemplate,
  ProviderDefinition,
  RoutingCandidateScore,
  RoutingStrategy,
  WorkspaceNode,
} from '../shared/types';

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string })?.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  bootstrap: () => jsonFetch<BootstrapPayload>('/api/bootstrap'),

  updateSettings: (patch: Partial<NexusSettings>) =>
    jsonFetch<NexusSettings>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  rotateGatewayKey: () =>
    jsonFetch<{ gatewayLocalKey: string }>('/api/gateway/rotate-key', {
      method: 'POST',
    }),

  discoverProviders: () =>
    jsonFetch<{
      discoveredRemote: number;
      localOnline: { ollama: boolean; lmStudio: boolean };
      providers: ProviderDefinition[];
      models: ModelDefinition[];
    }>('/api/providers/discover', { method: 'POST' }),

  updateProviderPolicy: (
    providerId: string,
    patch: { enabled?: boolean; allowPaidFallback?: boolean; maxDailySpendInr?: number; resetCircuitBreaker?: boolean },
  ) =>
    jsonFetch<ProviderDefinition>(`/api/providers/${encodeURIComponent(providerId)}/policy`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  updateModel: (
    modelKey: string,
    patch: { favorited?: boolean; pinned?: boolean; enabled?: boolean; userPriority?: number },
  ) =>
    jsonFetch<ModelDefinition>(`/api/models/${encodeURIComponent(modelKey)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  testModel: (modelKey: string) =>
    jsonFetch<{
      ok: boolean;
      routedModel?: string;
      provider?: string;
      latencyMs?: number;
      fallbackAttempts?: number;
      reply?: string;
      error?: string;
    }>(`/api/models/${encodeURIComponent(modelKey)}/test`, { method: 'POST' }),

  injectFault: (modelKey: string, fault: FaultInjectionMode) =>
    jsonFetch<ModelDefinition>('/api/router/fault', {
      method: 'POST',
      body: JSON.stringify({ modelKey, fault }),
    }),

  resetBreakers: () => jsonFetch<{ ok: boolean }>('/api/router/reset-breakers', { method: 'POST' }),

  getRoutingChain: (strategy: RoutingStrategy, category: string, tokens = 1024) =>
    jsonFetch<RoutingCandidateScore[]>(
      `/api/router/chain?strategy=${encodeURIComponent(strategy)}&category=${encodeURIComponent(category)}&tokens=${tokens}`,
    ),

  cancelTask: (taskId: string) =>
    jsonFetch<{ ok: boolean; task?: PersistentTask }>(`/api/tasks/${encodeURIComponent(taskId)}/cancel`, {
      method: 'POST',
    }),

  detectLocal: () =>
    jsonFetch<{
      ollamaOnline: boolean;
      ollamaModels: Array<{ name: string; sizeGb: number }>;
      lmStudioOnline: boolean;
      lmStudioModels: string[];
    }>('/api/local/detect'),

  // Conversations
  createConversation: (body: {
    title?: string;
    strategy?: RoutingStrategy;
    preferredModelKey?: string | null;
    branchFromId?: string;
    upToMessageId?: string;
  }) =>
    jsonFetch<Conversation>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deleteConversation: (id: string) =>
    jsonFetch<{ ok: boolean }>(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Workspace
  workspaceFiles: () =>
    jsonFetch<{ rootLabel: string; tree: WorkspaceNode[]; diffs: FileDiffEntry[] }>('/api/workspace/files'),

  readFile: (filePath: string) =>
    jsonFetch<{ path: string; content: string; size: number }>(
      `/api/workspace/file?path=${encodeURIComponent(filePath)}`,
    ),

  saveFile: (filePath: string, content: string) =>
    jsonFetch<{ path: string; diff: string; tree: WorkspaceNode[]; diffs: FileDiffEntry[] }>('/api/workspace/file', {
      method: 'PUT',
      body: JSON.stringify({ path: filePath, content }),
    }),

  deleteFile: (filePath: string) =>
    jsonFetch<{ ok: boolean; tree: WorkspaceNode[]; diffs: FileDiffEntry[] }>(
      `/api/workspace/file?path=${encodeURIComponent(filePath)}`,
      { method: 'DELETE' },
    ),

  searchWorkspace: (q: string) =>
    jsonFetch<{ matches: Array<{ path: string; line: number; text: string }> }>(
      `/api/workspace/search?q=${encodeURIComponent(q)}`,
    ),

  runWorkspaceTests: () =>
    jsonFetch<{ exitCode: number; stdout: string; stderr: string; commandDisplay: string }>(
      '/api/workspace/run-tests',
      { method: 'POST' },
    ),

  runCodingAgent: (body: { objective: string; agentId: string; preferredModelKey?: string | null }) =>
    jsonFetch<{
      task: PersistentTask;
      summary: string;
      appliedFiles: string[];
      testOutput?: { exitCode: number; stdout: string; stderr: string; commandDisplay: string };
      tree: WorkspaceNode[];
      diffs: FileDiffEntry[];
    }>('/api/agent/run', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  resolveApproval: (approvalId: string, approved: boolean) =>
    jsonFetch<{ ok: boolean; approved: boolean }>(`/api/agent/approve/${encodeURIComponent(approvalId)}`, {
      method: 'POST',
      body: JSON.stringify({ approved }),
    }),

  // Agents
  createAgent: (body: Partial<AgentDefinition>) =>
    jsonFetch<AgentDefinition>('/api/agents', { method: 'POST', body: JSON.stringify(body) }),

  updateAgent: (id: string, patch: Partial<AgentDefinition>) =>
    jsonFetch<AgentDefinition>(`/api/agents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  // Prompts
  createPrompt: (body: {
    title: string;
    category: PromptTemplate['category'];
    content: string;
    recommendedStrategy: RoutingStrategy;
  }) => jsonFetch<PromptTemplate>('/api/prompts', { method: 'POST', body: JSON.stringify(body) }),

  deletePrompt: (id: string) =>
    jsonFetch<{ ok: boolean }>(`/api/prompts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

export interface StreamChatCallbacks {
  onConversation?: (info: { conversationId: string; title: string }) => void;
  onAttemptStarted?: (info: {
    taskId: string;
    attemptNumber: number;
    providerName: string;
    modelDisplay: string;
    modelKey: string;
    resumedFromPartial: boolean;
    score: number;
  }) => void;
  onPartialInterrupted?: (info: { failedModel: string; preservedChars: number; reason: string }) => void;
  onDelta?: (delta: string, meta: { modelKey: string; providerName: string; resumed: boolean }) => void;
  onDone?: (payload: { conversationId: string; message: unknown; task: PersistentTask }) => void;
  onError?: (message: string) => void;
}

export async function streamChatRequest(
  body: {
    conversationId?: string;
    message?: string;
    strategy?: RoutingStrategy;
    preferredModelKey?: string | null;
    attachments?: Array<{ name: string; mimeType: string; sizeBytes: number; textPreview?: string }>;
    regenerateFromMessageId?: string;
    editMessageId?: string;
  },
  callbacks: StreamChatCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => 'Stream failed');
    callbacks.onError?.(errText);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';

    for (const block of blocks) {
      const lines = block.split('\n');
      let eventType = 'message';
      let dataStr = '';
      for (const line of lines) {
        if (line.startsWith('event:')) eventType = line.slice(6).trim();
        else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
      }
      if (!dataStr) continue;

      try {
        const parsed = JSON.parse(dataStr);
        if (eventType === 'conversation') callbacks.onConversation?.(parsed);
        else if (eventType === 'attempt_started') callbacks.onAttemptStarted?.(parsed);
        else if (eventType === 'partial_interrupted') callbacks.onPartialInterrupted?.(parsed);
        else if (eventType === 'delta') callbacks.onDelta?.(parsed.delta, parsed);
        else if (eventType === 'done') callbacks.onDone?.(parsed);
        else if (eventType === 'error') callbacks.onError?.(parsed.message || 'Inference error');
      } catch {
        // ignore keepalive parse noise
      }
    }
  }
}
