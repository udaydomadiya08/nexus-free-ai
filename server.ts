import 'dotenv/config';
import crypto from 'node:crypto';
import express, { NextFunction, Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  AgentDefinition,
  BootstrapPayload,
  ChatMessage,
  Conversation,
  FaultInjectionMode,
  RoutingStrategy,
  TokenCompressionMode,
} from './src/shared/types.ts';
import { isEconomicZeroCost } from './server/catalog.ts';
import { NormalizedMessage, ProviderCallError, probeLocalServers } from './server/providers.ts';
import {
  buildRankedFallbackChain,
  orchestrateNonStopInference,
  refreshCatalogAndLocalDiscovery,
} from './server/routerEngine.ts';
import { store } from './server/storage.ts';
import {
  deleteWorkspaceFile,
  ensureWorkspaceSeeded,
  executeSandboxedCommand,
  getWorkspaceDiffs,
  listWorkspaceTree,
  readWorkspaceFile,
  resolveApproval,
  runNoStopCodingAgent,
  searchWorkspaceCode,
  writeWorkspaceFile,
} from './server/workspaceTools.ts';
import { buildProjectZipBuffer } from './server/zipExport.ts';

const PORT = 3000;
const app = express();
app.use(express.json({ limit: '4mb' }));

// Ensure workspace directory is initialized on boot
ensureWorkspaceSeeded();

// Security: Verify local gateway bearer token on /v1/* endpoints when auth is enabled
function verifyGatewayAuth(req: Request, res: Response, next: NextFunction): void {
  if (!store.state.settings.gatewayEnabled) {
    res.status(503).json({
      error: {
        message: 'NEXUS Local Gateway is currently stopped. Start it in the Gateway Control Center.',
        type: 'gateway_stopped',
      },
    });
    return;
  }

  if (!store.state.settings.gatewayRequireAuth) {
    next();
    return;
  }

  const expected = store.state.settings.gatewayLocalKey;
  const authHeader = req.headers.authorization;
  const xApiKey = req.headers['x-api-key'];
  const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  const provided = bearer || (typeof xApiKey === 'string' ? xApiKey.trim() : null);

  if (!provided || !expected) {
    res.status(401).json({
      error: {
        message: 'Missing gateway credentials. Pass Authorization: Bearer <NEXUS_LOCAL_KEY>.',
        type: 'authentication_error',
      },
    });
    return;
  }

  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(401).json({
      error: {
        message: 'Invalid NEXUS local gateway key.',
        type: 'authentication_error',
      },
    });
    return;
  }

  next();
}

// ============================================================================
// 1. REAL OPENAI-COMPATIBLE & ANTHROPIC-COMPATIBLE LOCAL GATEWAY (/v1/*)
// ============================================================================

app.get('/v1/health', (_req, res) => {
  const chain = buildRankedFallbackChain({
    category: 'general',
    strategy: store.state.settings.defaultRoutingStrategy,
    estimatedTokens: 256,
  });
  res.json({
    status: store.state.settings.gatewayEnabled ? 'ok' : 'stopped',
    strict_zero_cost_mode: store.state.settings.strictZeroCostMode,
    eligible_endpoints: chain.filter((c) => c.eligible).length,
    uptime_seconds: Math.floor((Date.now() - store.gatewayStartedAt) / 1000),
    active_connections: store.activeConnections,
  });
});

app.get('/v1/models', verifyGatewayAuth, (_req, res) => {
  const strict = store.state.settings.strictZeroCostMode;
  const models = store.state.models
    .filter((m) => !strict || isEconomicZeroCost(m.economicClassification))
    .map((m) => ({
      id: m.id,
      object: 'model',
      created: Math.floor(m.lastVerifiedAt / 1000),
      owned_by: m.providerId,
      nexus_metadata: {
        display_name: m.displayName,
        economic_classification: m.economicClassification,
        context_window: m.contextWindow,
        status: m.runtimeStatus,
      },
    }));

  // Also advertise virtual smart-routing model aliases
  const virtualAliases = [
    'nexus-auto',
    'nexus-coding',
    'nexus-reasoning',
    'nexus-fastest',
    'nexus-local',
  ].map((alias) => ({
    id: alias,
    object: 'model',
    created: Math.floor(store.gatewayStartedAt / 1000),
    owned_by: 'nexus-router',
  }));

  res.json({ object: 'list', data: [...virtualAliases, ...models] });
});

app.post('/v1/chat/completions', verifyGatewayAuth, async (req, res) => {
  const body = req.body as {
    model?: string;
    messages?: Array<{ role?: string; content?: unknown }>;
    stream?: boolean;
  };

  if (!Array.isArray(body?.messages) || body.messages.length === 0) {
    res.status(400).json({ error: { message: 'messages array is required', type: 'invalid_request_error' } });
    return;
  }

  const normalized: NormalizedMessage[] = body.messages.map((m) => ({
    role: m.role === 'system' || m.role === 'assistant' ? m.role : 'user',
    content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''),
  }));

  let strategy: RoutingStrategy = store.state.settings.defaultRoutingStrategy;
  let preferredModelKey: string | null = null;
  const requestedModel = typeof body.model === 'string' ? body.model.trim() : 'nexus-auto';

  if (requestedModel === 'nexus-coding') strategy = 'best_coding';
  else if (requestedModel === 'nexus-reasoning') strategy = 'best_reasoning';
  else if (requestedModel === 'nexus-fastest') strategy = 'fastest';
  else if (requestedModel === 'nexus-local') strategy = 'local_first';
  else if (requestedModel !== 'nexus-auto') {
    const matched = store.state.models.find((m) => m.id === requestedModel || m.modelId === requestedModel);
    if (matched) preferredModelKey = matched.id;
  }

  const completionId = `chatcmpl-${crypto.randomBytes(8).toString('hex')}`;
  const created = Math.floor(Date.now() / 1000);

  if (body.stream) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    try {
      const result = await orchestrateNonStopInference({
        kind: 'gateway',
        source: 'gateway_openai',
        messages: normalized,
        strategy,
        preferredModelKey,
        onChunk: (delta, meta) => {
          const payload = {
            id: completionId,
            object: 'chat.completion.chunk',
            created,
            model: meta.modelKey,
            choices: [{ index: 0, delta: { content: delta }, finish_reason: null }],
          };
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
        },
      });

      const finalChunk = {
        id: completionId,
        object: 'chat.completion.chunk',
        created,
        model: result.modelKey,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: {
          prompt_tokens: result.inputTokens,
          completion_tokens: result.outputTokens,
          total_tokens: result.inputTokens + result.outputTokens,
        },
      };
      res.write(`data: ${JSON.stringify(finalChunk)}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Inference failed';
      res.write(`data: ${JSON.stringify({ error: { message: msg } })}\n\n`);
      res.end();
    }
    return;
  }

  try {
    const result = await orchestrateNonStopInference({
      kind: 'gateway',
      source: 'gateway_openai',
      messages: normalized,
      strategy,
      preferredModelKey,
    });
    res.json({
      id: completionId,
      object: 'chat.completion',
      created,
      model: result.modelKey,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: result.text },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: result.inputTokens,
        completion_tokens: result.outputTokens,
        total_tokens: result.inputTokens + result.outputTokens,
      },
      nexus_routing: {
        provider: result.providerName,
        model: result.modelDisplay,
        fallback_attempts: result.fallbackAttempts,
        resumed_from_partial: result.resumedFromPartial,
        tokens_saved_by_compression: result.tokensSavedByCompression,
      },
    });
  } catch (err) {
    const status = err instanceof ProviderCallError ? err.statusCode : 503;
    res.status(status >= 400 && status < 600 ? status : 503).json({
      error: {
        message: err instanceof Error ? err.message : 'Gateway routing failed',
        type: 'nexus_routing_error',
      },
    });
  }
});

// Anthropic Messages API compatibility endpoint (/v1/messages) for Claude Code & compatible clients
app.post('/v1/messages', verifyGatewayAuth, async (req, res) => {
  const body = req.body as {
    model?: string;
    system?: string;
    messages?: Array<{ role?: string; content?: unknown }>;
  };

  if (!Array.isArray(body?.messages) || body.messages.length === 0) {
    res.status(400).json({ type: 'error', error: { type: 'invalid_request_error', message: 'messages array is required' } });
    return;
  }

  const normalized: NormalizedMessage[] = [];
  if (typeof body.system === 'string' && body.system.trim()) {
    normalized.push({ role: 'system', content: body.system });
  }
  for (const m of body.messages) {
    const text =
      typeof m.content === 'string'
        ? m.content
        : Array.isArray(m.content)
          ? m.content
              .map((block: { text?: string }) => (typeof block?.text === 'string' ? block.text : ''))
              .join('\n')
          : JSON.stringify(m.content ?? '');
    normalized.push({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: text,
    });
  }

  try {
    const result = await orchestrateNonStopInference({
      kind: 'gateway',
      source: 'gateway_anthropic',
      messages: normalized,
      strategy: 'best_coding',
    });
    res.json({
      id: `msg_${crypto.randomBytes(8).toString('hex')}`,
      type: 'message',
      role: 'assistant',
      model: result.modelKey,
      content: [{ type: 'text', text: result.text }],
      stop_reason: 'end_turn',
      usage: {
        input_tokens: result.inputTokens,
        output_tokens: result.outputTokens,
      },
    });
  } catch (err) {
    res.status(503).json({
      type: 'error',
      error: {
        type: 'api_error',
        message: err instanceof Error ? err.message : 'Anthropic gateway bridge failed',
      },
    });
  }
});

// ============================================================================
// 2. NEXUS CONTROL PLANE API (/api/*)
// ============================================================================

function getBootstrapPayload(req: Request): BootstrapPayload {
  store.reconcileEnvironmentAccounts();
  const host = req.headers.host || `127.0.0.1:${PORT}`;
  const proto = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
  const baseOrigin = `${proto}://${host}`;

  const fallbackChainPreview = buildRankedFallbackChain({
    category: 'coding',
    strategy: store.state.settings.defaultRoutingStrategy,
    estimatedTokens: 1024,
  });

  return {
    settings: store.state.settings,
    gateway: {
      running: store.state.settings.gatewayEnabled,
      startedAt: store.gatewayStartedAt,
      uptimeSec: Math.floor((Date.now() - store.gatewayStartedAt) / 1000),
      baseUrlOpenAI: `${baseOrigin}/v1`,
      baseUrlAnthropic: `${baseOrigin}/v1/messages`,
      activeConnections: store.activeConnections,
      requestsPerMinute: store.getRequestsPerMinute(),
    },
    providers: store.state.providers,
    models: store.state.models,
    fallbackChainPreview,
    routingEvents: store.state.routingEvents.slice(0, 80),
    tasks: store.state.tasks.slice(0, 30),
    pendingApprovals: Array.from(store.pendingApprovals.values()),
    conversations: store.state.conversations,
    agents: store.state.agents,
    prompts: store.state.prompts,
    analytics: store.computeAnalytics(),
    requestLogs: store.state.requestLogs.slice(0, 100),
  };
}

app.get('/api/bootstrap', (req, res) => {
  res.json(getBootstrapPayload(req));
});

// Live SSE stream for real-time routing monitor, task progress, and approvals
app.get('/api/events/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const send = (type: string, data: unknown) => {
    res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const onRouting = (evt: unknown) => send('routing_event', evt);
  const onTask = (task: unknown) => send('task_update', task);
  const onApprovalReq = (apr: unknown) => send('approval_requested', apr);
  const onApprovalRes = (apr: unknown) => send('approval_resolved', apr);
  const onLog = (log: unknown) => send('request_log', log);

  store.events.on('routing_event', onRouting);
  store.events.on('task_update', onTask);
  store.events.on('approval_requested', onApprovalReq);
  store.events.on('approval_resolved', onApprovalRes);
  store.events.on('request_log', onLog);

  const heartbeat = setInterval(() => {
    res.write(': keepalive\n\n');
  }, 20_000);

  req.on('close', () => {
    clearInterval(heartbeat);
    store.events.off('routing_event', onRouting);
    store.events.off('task_update', onTask);
    store.events.off('approval_requested', onApprovalReq);
    store.events.off('approval_resolved', onApprovalRes);
    store.events.off('request_log', onLog);
  });
});

// Streaming multi-provider conversation endpoint
app.post('/api/chat', async (req, res) => {
  const body = req.body as {
    conversationId?: string;
    message?: string;
    strategy?: RoutingStrategy;
    preferredModelKey?: string | null;
    attachments?: Array<{ name: string; mimeType: string; sizeBytes: number; textPreview?: string }>;
    regenerateFromMessageId?: string;
    editMessageId?: string;
  };

  const text = typeof body.message === 'string' ? body.message.trim() : '';
  if (!text && !body.regenerateFromMessageId) {
    res.status(400).json({ error: 'Message text is required.' });
    return;
  }

  let conversation = body.conversationId
    ? store.state.conversations.find((c) => c.id === body.conversationId)
    : undefined;

  if (!conversation) {
    conversation = {
      id: `conv_${crypto.randomBytes(6).toString('hex')}`,
      title: text.slice(0, 54) || 'New Conversation',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      strategy: body.strategy ?? store.state.settings.defaultRoutingStrategy,
      preferredModelKey: body.preferredModelKey ?? null,
      messages: [],
    };
    store.state.conversations.unshift(conversation);
  } else {
    if (body.strategy) conversation.strategy = body.strategy;
    if (body.preferredModelKey !== undefined) conversation.preferredModelKey = body.preferredModelKey;
  }

  // Handle edit / regenerate cleanly without losing prior context
  if (body.editMessageId) {
    const idx = conversation.messages.findIndex((m) => m.id === body.editMessageId);
    if (idx >= 0) {
      conversation.messages = conversation.messages.slice(0, idx);
    }
  } else if (body.regenerateFromMessageId) {
    const idx = conversation.messages.findIndex((m) => m.id === body.regenerateFromMessageId);
    if (idx >= 0) {
      conversation.messages = conversation.messages.slice(0, idx);
    }
  }

  if (text) {
    const userMsg: ChatMessage = {
      id: `msg_${crypto.randomBytes(6).toString('hex')}`,
      role: 'user',
      content: text,
      timestamp: Date.now(),
      attachments: body.attachments,
    };
    conversation.messages.push(userMsg);
    if (conversation.messages.length === 1) {
      conversation.title = text.slice(0, 56);
    }
  }

  conversation.updatedAt = Date.now();
  store.scheduleSave();

  const normalized: NormalizedMessage[] = [
    {
      role: 'system',
      content:
        'You are NEXUS AI, a concise, accurate senior software engineering assistant operating inside a multi-provider inference workspace. Format code with clear fenced language tags.',
    },
    ...conversation.messages.map((m) => {
      const attachText =
        m.attachments && m.attachments.length > 0
          ? `\n\n[Attached files:\n${m.attachments
              .map((a) => `--- ${a.name} (${a.mimeType}) ---\n${a.textPreview ?? ''}`)
              .join('\n')}\n]`
          : '';
      return {
        role: m.role,
        content: `${m.content}${attachText}`,
      };
    }),
  ];

  // Stream SSE back to client with live routing updates + partial continuation markers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  sendEvent('conversation', { conversationId: conversation.id, title: conversation.title });

  try {
    const result = await orchestrateNonStopInference({
      title: conversation.title,
      kind: 'chat',
      source: 'chat',
      messages: normalized,
      strategy: conversation.strategy,
      preferredModelKey: conversation.preferredModelKey,
      onEvent: (type, payload) => sendEvent(type, payload),
      onChunk: (delta, meta) => sendEvent('delta', { delta, ...meta }),
    });

    const assistantMsg: ChatMessage = {
      id: `msg_${crypto.randomBytes(6).toString('hex')}`,
      role: 'assistant',
      content: result.text,
      timestamp: Date.now(),
      providerId: result.providerId,
      providerName: result.providerName,
      modelId: result.modelId,
      modelDisplay: result.modelDisplay,
      fallbackCount: result.fallbackAttempts,
      resumedFromPartial: result.resumedFromPartial,
      latencyMs: result.latencyMs,
      tokensReported:
        result.tokenSource === 'provider_reported'
          ? {
              input: result.inputTokens,
              output: result.outputTokens,
              total: result.inputTokens + result.outputTokens,
            }
          : undefined,
      tokensEstimated: {
        input: result.inputTokens,
        output: result.outputTokens,
        savedByCompression: result.tokensSavedByCompression,
      },
      routingExplanation: result.routingExplanation,
      taskId: result.task.id,
    };

    conversation.messages.push(assistantMsg);
    conversation.updatedAt = Date.now();
    store.scheduleSave();

    sendEvent('done', {
      conversationId: conversation.id,
      message: assistantMsg,
      task: result.task,
    });
    res.end();
  } catch (err) {
    sendEvent('error', {
      message: err instanceof Error ? err.message : 'All eligible endpoints failed',
    });
    res.end();
  }
});

app.post('/api/conversations', (req, res) => {
  const { title, strategy, preferredModelKey, branchFromId, upToMessageId } = req.body as {
    title?: string;
    strategy?: RoutingStrategy;
    preferredModelKey?: string | null;
    branchFromId?: string;
    upToMessageId?: string;
  };

  let messages: ChatMessage[] = [];
  if (branchFromId) {
    const source = store.state.conversations.find((c) => c.id === branchFromId);
    if (source) {
      const idx = upToMessageId
        ? source.messages.findIndex((m) => m.id === upToMessageId)
        : source.messages.length - 1;
      messages = source.messages.slice(0, idx >= 0 ? idx + 1 : source.messages.length).map((m) => ({ ...m }));
    }
  }

  const conv: Conversation = {
    id: `conv_${crypto.randomBytes(6).toString('hex')}`,
    title: title?.trim() || (branchFromId ? 'Branched Conversation' : 'New Conversation'),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    strategy: strategy ?? store.state.settings.defaultRoutingStrategy,
    preferredModelKey: preferredModelKey ?? null,
    messages,
  };
  store.state.conversations.unshift(conv);
  store.scheduleSave();
  res.json(conv);
});

app.delete('/api/conversations/:id', (req, res) => {
  store.state.conversations = store.state.conversations.filter((c) => c.id !== req.params.id);
  store.scheduleSave();
  res.json({ ok: true });
});

// Provider discovery, testing, and policies
app.post('/api/providers/discover', async (_req, res) => {
  const result = await refreshCatalogAndLocalDiscovery();
  res.json({ ...result, providers: store.state.providers, models: store.state.models });
});

app.patch('/api/providers/:id/policy', (req, res) => {
  const provider = store.state.providers.find((p) => p.id === req.params.id);
  if (!provider) {
    res.status(404).json({ error: 'Provider not found' });
    return;
  }
  const { enabled, allowPaidFallback, maxDailySpendInr, resetCircuitBreaker } = req.body as {
    enabled?: boolean;
    allowPaidFallback?: boolean;
    maxDailySpendInr?: number;
    resetCircuitBreaker?: boolean;
  };
  if (typeof enabled === 'boolean') provider.enabled = enabled;
  if (typeof allowPaidFallback === 'boolean') {
    provider.allowPaidFallback = store.state.settings.strictZeroCostMode ? false : allowPaidFallback;
  }
  if (typeof maxDailySpendInr === 'number' && maxDailySpendInr >= 0) {
    provider.maxDailySpendInr = store.state.settings.strictZeroCostMode ? 0 : maxDailySpendInr;
  }
  if (resetCircuitBreaker) {
    provider.circuitBreaker = 'closed';
    provider.healthScore = 95;
    for (const a of provider.accounts) {
      a.cooldownUntil = null;
      a.consecutiveFailures = 0;
      if (a.configured) a.status = 'ready';
    }
    for (const m of store.state.models.filter((m) => m.providerId === provider.id)) {
      m.cooldownUntil = null;
      m.injectedFault = 'none';
      if (isEconomicZeroCost(m.economicClassification)) m.runtimeStatus = 'ready';
    }
  }
  store.scheduleSave();
  res.json(provider);
});

// Model Explorer actions (favorite, pin, priority, enable, live ping test)
app.patch('/api/models/:id', (req, res) => {
  const modelId = decodeURIComponent(req.params.id);
  const model = store.state.models.find((m) => m.id === modelId);
  if (!model) {
    res.status(404).json({ error: 'Model not found' });
    return;
  }
  const { favorited, pinned, enabled, userPriority } = req.body as {
    favorited?: boolean;
    pinned?: boolean;
    enabled?: boolean;
    userPriority?: number;
  };
  if (typeof favorited === 'boolean') model.favorited = favorited;
  if (typeof pinned === 'boolean') model.pinned = pinned;
  if (typeof enabled === 'boolean') {
    if (enabled && store.state.settings.strictZeroCostMode && !isEconomicZeroCost(model.economicClassification)) {
      res.status(400).json({ error: 'Strict Zero-Cost Mode prohibits enabling paid or unverified models.' });
      return;
    }
    model.enabled = enabled;
  }
  if (typeof userPriority === 'number' && userPriority >= -10 && userPriority <= 10) {
    model.userPriority = Math.round(userPriority);
  }
  store.scheduleSave();
  res.json(model);
});

app.post('/api/models/:id/test', async (req, res) => {
  const modelKey = decodeURIComponent(req.params.id);
  const model = store.state.models.find((m) => m.id === modelKey);
  if (!model) {
    res.status(404).json({ error: 'Model not found' });
    return;
  }
  if (store.state.settings.strictZeroCostMode && !isEconomicZeroCost(model.economicClassification)) {
    res.status(403).json({
      error: `Blocked by Strict Zero-Cost Mode: ${model.displayName} is classified as ${model.economicClassification}.`,
    });
    return;
  }

  try {
    const result = await orchestrateNonStopInference({
      title: `Connectivity test: ${model.displayName}`,
      kind: 'gateway',
      source: 'model_test',
      preferredModelKey: model.id,
      strategy: 'strict_free',
      messages: [
        {
          role: 'user',
          content: 'Reply in one short sentence confirming model availability.',
        },
      ],
    });
    res.json({
      ok: true,
      routedModel: result.modelDisplay,
      provider: result.providerName,
      latencyMs: result.latencyMs,
      fallbackAttempts: result.fallbackAttempts,
      reply: result.text.slice(0, 220),
    });
  } catch (err) {
    res.status(503).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Test failed',
    });
  }
});

// Live Routing Engine fault-injection & breaker reset controls (for real failover verification)
app.post('/api/router/fault', (req, res) => {
  const { modelKey, fault } = req.body as { modelKey?: string; fault?: FaultInjectionMode };
  const model = store.state.models.find((m) => m.id === modelKey);
  if (!model) {
    res.status(404).json({ error: 'Model not found' });
    return;
  }
  const allowed: FaultInjectionMode[] = [
    'none',
    'rate_limit_429',
    'quota_exhausted',
    'provider_503',
    'stream_interruption',
    'context_too_large',
  ];
  if (!fault || !allowed.includes(fault)) {
    res.status(400).json({ error: 'Invalid fault injection mode' });
    return;
  }
  model.injectedFault = fault;
  store.pushEvent({
    taskId: null,
    level: fault === 'none' ? 'info' : 'warn',
    category: 'fallback',
    providerId: model.providerId,
    modelId: model.modelId,
    message:
      fault === 'none'
        ? `Cleared test fault condition on ${model.displayName}.`
        : `Armed live failover test (${fault}) on ${model.displayName}. Next request will trigger real automatic fallback.`,
  });
  res.json(model);
});

app.post('/api/router/reset-breakers', (_req, res) => {
  for (const p of store.state.providers) {
    p.circuitBreaker = 'closed';
    p.healthScore = 98;
    for (const a of p.accounts) {
      a.cooldownUntil = null;
      a.consecutiveFailures = 0;
      if (a.configured) {
        a.status = 'ready';
        a.estimatedRemainingQuotaPct = 100;
      }
    }
  }
  for (const m of store.state.models) {
    m.cooldownUntil = null;
    m.injectedFault = 'none';
    m.lastError = null;
  }
  store.reconcileEnvironmentAccounts();
  store.pushEvent({
    taskId: null,
    level: 'success',
    category: 'discovery',
    message: 'Reset all circuit breakers, cooldown timers, and fault-injection hooks.',
  });
  store.scheduleSave();
  res.json({ ok: true });
});

app.get('/api/router/chain', (req, res) => {
  const strategy = (req.query.strategy as RoutingStrategy) || store.state.settings.defaultRoutingStrategy;
  const category = (req.query.category as 'coding' | 'reasoning' | 'general' | 'fast_qa' | 'long_context' | 'vision') || 'coding';
  const tokens = Number(req.query.tokens) || 1024;
  res.json(
    buildRankedFallbackChain({
      category,
      strategy,
      estimatedTokens: tokens,
    }),
  );
});

// Persistent Task controls
app.post('/api/tasks/:id/cancel', (req, res) => {
  const ctrl = store.activeAbortControllers.get(req.params.id);
  if (ctrl) {
    ctrl.abort();
  }
  const task = store.state.tasks.find((t) => t.id === req.params.id);
  if (task && task.status !== 'completed') {
    task.status = 'cancelled';
    task.currentStepLabel = 'Cancelled by user';
    task.updatedAt = Date.now();
    store.upsertTask(task);
  }
  res.json({ ok: true, task });
});

// Local Inference detection
app.get('/api/local/detect', async (_req, res) => {
  const probe = await probeLocalServers(
    store.state.settings.ollamaBaseUrl,
    store.state.settings.lmStudioBaseUrl,
  );
  await refreshCatalogAndLocalDiscovery();
  res.json(probe);
});

// Workspace File Explorer, Editor, Diffs & Sandboxed Test Runner
app.get('/api/workspace/files', (_req, res) => {
  res.json({
    rootLabel: '.nexus-workspace',
    tree: listWorkspaceTree(),
    diffs: getWorkspaceDiffs(),
  });
});

app.get('/api/workspace/file', (req, res) => {
  const relPath = typeof req.query.path === 'string' ? req.query.path : '';
  try {
    res.json(readWorkspaceFile(relPath));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to read file' });
  }
});

app.put('/api/workspace/file', (req, res) => {
  const { path: relPath, content } = req.body as { path?: string; content?: string };
  if (typeof relPath !== 'string' || typeof content !== 'string') {
    res.status(400).json({ error: 'path and content are required' });
    return;
  }
  try {
    const result = writeWorkspaceFile(relPath, content);
    res.json({ ...result, tree: listWorkspaceTree(), diffs: getWorkspaceDiffs() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to write file' });
  }
});

app.delete('/api/workspace/file', (req, res) => {
  const relPath = typeof req.query.path === 'string' ? req.query.path : '';
  try {
    deleteWorkspaceFile(relPath);
    res.json({ ok: true, tree: listWorkspaceTree(), diffs: getWorkspaceDiffs() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to delete file' });
  }
});

app.get('/api/workspace/search', (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  res.json({ matches: searchWorkspaceCode(q) });
});

app.post('/api/workspace/run-tests', async (_req, res) => {
  const out = await executeSandboxedCommand('run_tests');
  res.json(out);
});

// No-Stop Coding Agent & Human-in-the-Loop Approvals
app.post('/api/agent/run', async (req, res) => {
  const { objective, agentId, preferredModelKey } = req.body as {
    objective?: string;
    agentId?: string;
    preferredModelKey?: string | null;
  };
  if (!objective || !objective.trim()) {
    res.status(400).json({ error: 'Coding objective is required.' });
    return;
  }
  const agent =
    store.state.agents.find((a) => a.id === agentId) ??
    store.state.agents.find((a) => a.id === 'agent-senior-dev') ??
    store.state.agents[0];

  try {
    const result = await runNoStopCodingAgent({
      objective: objective.trim(),
      agent,
      preferredModelKey,
    });
    res.json({
      ...result,
      tree: listWorkspaceTree(),
      diffs: getWorkspaceDiffs(),
    });
  } catch (err) {
    res.status(503).json({
      error: err instanceof Error ? err.message : 'Coding agent execution failed',
    });
  }
});

app.post('/api/agent/approve/:id', (req, res) => {
  const approved = Boolean((req.body as { approved?: boolean })?.approved);
  const ok = resolveApproval(req.params.id, approved);
  if (!ok) {
    res.status(404).json({ error: 'Approval request not found or already resolved' });
    return;
  }
  res.json({ ok: true, approved });
});

// Agent Manager CRUD
app.post('/api/agents', (req, res) => {
  const body = req.body as Partial<AgentDefinition>;
  if (!body.name?.trim() || !body.systemInstruction?.trim()) {
    res.status(400).json({ error: 'Agent name and system instructions are required' });
    return;
  }
  const created: AgentDefinition = {
    id: `agent_${crypto.randomBytes(5).toString('hex')}`,
    name: body.name.trim(),
    role: body.role?.trim() || 'Custom Specialist',
    description: body.description?.trim() || 'User-defined NEXUS coding and reasoning agent.',
    systemInstruction: body.systemInstruction.trim(),
    routingStrategy: body.routingStrategy ?? 'best_coding',
    preferredModelKey: body.preferredModelKey ?? null,
    allowedTools: Array.isArray(body.allowedTools)
      ? body.allowedTools
      : ['list_directory', 'read_file', 'search_code', 'write_file', 'run_tests'],
    requireApprovalForWrites: body.requireApprovalForWrites ?? true,
    requireApprovalForTerminal: body.requireApprovalForTerminal ?? true,
    maxIterations: body.maxIterations ?? 8,
    active: true,
    isDefault: false,
  };
  store.state.agents.push(created);
  store.scheduleSave();
  res.json(created);
});

app.patch('/api/agents/:id', (req, res) => {
  const agent = store.state.agents.find((a) => a.id === req.params.id);
  if (!agent) {
    res.status(404).json({ error: 'Agent not found' });
    return;
  }
  const patch = req.body as Partial<AgentDefinition>;
  if (typeof patch.name === 'string' && patch.name.trim()) agent.name = patch.name.trim();
  if (typeof patch.role === 'string') agent.role = patch.role;
  if (typeof patch.description === 'string') agent.description = patch.description;
  if (typeof patch.systemInstruction === 'string') agent.systemInstruction = patch.systemInstruction;
  if (patch.routingStrategy) agent.routingStrategy = patch.routingStrategy;
  if (patch.preferredModelKey !== undefined) agent.preferredModelKey = patch.preferredModelKey;
  if (typeof patch.requireApprovalForWrites === 'boolean') {
    agent.requireApprovalForWrites = patch.requireApprovalForWrites;
  }
  if (typeof patch.requireApprovalForTerminal === 'boolean') {
    agent.requireApprovalForTerminal = patch.requireApprovalForTerminal;
  }
  if (typeof patch.active === 'boolean') agent.active = patch.active;
  store.scheduleSave();
  res.json(agent);
});

// Prompt Library CRUD
app.post('/api/prompts', (req, res) => {
  const { title, category, content, recommendedStrategy } = req.body as {
    title?: string;
    category?: 'Architecture' | 'Debugging' | 'Refactoring' | 'Testing' | 'Security' | 'General';
    content?: string;
    recommendedStrategy?: RoutingStrategy;
  };
  if (!title?.trim() || !content?.trim()) {
    res.status(400).json({ error: 'Title and prompt content are required' });
    return;
  }
  const prompt = {
    id: `prompt_${crypto.randomBytes(5).toString('hex')}`,
    title: title.trim(),
    category: category ?? 'General',
    content: content.trim(),
    recommendedStrategy: recommendedStrategy ?? 'automatic',
    createdAt: Date.now(),
  };
  store.state.prompts.unshift(prompt);
  store.scheduleSave();
  res.json(prompt);
});

app.delete('/api/prompts/:id', (req, res) => {
  store.state.prompts = store.state.prompts.filter((p) => p.id !== req.params.id);
  store.scheduleSave();
  res.json({ ok: true });
});

// Settings & Gateway Controls
app.patch('/api/settings', (req, res) => {
  const patch = req.body as Partial<typeof store.state.settings>;
  const s = store.state.settings;

  if (typeof patch.strictZeroCostMode === 'boolean') {
    s.strictZeroCostMode = patch.strictZeroCostMode;
    if (s.strictZeroCostMode) {
      s.maxDailySpendInr = 0;
      s.maxCostPerRequestUsd = 0;
      for (const p of store.state.providers) {
        p.allowPaidFallback = false;
        p.maxDailySpendInr = 0;
      }
    }
    store.reconcileEnvironmentAccounts();
    store.pushEvent({
      taskId: null,
      level: s.strictZeroCostMode ? 'success' : 'warn',
      category: 'cost_guard',
      message: s.strictZeroCostMode
        ? 'Strict Zero-Cost Mode enabled. All paid and unverified-pricing models are blocked.'
        : 'Strict Zero-Cost Mode disabled by explicit user policy change.',
    });
  }
  if (patch.defaultRoutingStrategy) s.defaultRoutingStrategy = patch.defaultRoutingStrategy;
  if (patch.tokenCompressionMode && ['safe', 'balanced', 'aggressive'].includes(patch.tokenCompressionMode)) {
    s.tokenCompressionMode = patch.tokenCompressionMode as TokenCompressionMode;
  }
  if (typeof patch.gatewayEnabled === 'boolean') s.gatewayEnabled = patch.gatewayEnabled;
  if (typeof patch.gatewayRequireAuth === 'boolean') s.gatewayRequireAuth = patch.gatewayRequireAuth;
  if (typeof patch.localInferenceEnabled === 'boolean') s.localInferenceEnabled = patch.localInferenceEnabled;
  if (typeof patch.agentRequireApprovalForWrites === 'boolean') {
    s.agentRequireApprovalForWrites = patch.agentRequireApprovalForWrites;
  }
  if (typeof patch.agentRequireApprovalForTerminal === 'boolean') {
    s.agentRequireApprovalForTerminal = patch.agentRequireApprovalForTerminal;
  }
  if (typeof patch.contextBudgetTokens === 'number' && patch.contextBudgetTokens >= 4096) {
    s.contextBudgetTokens = Math.min(1048576, Math.round(patch.contextBudgetTokens));
  }
  if (typeof patch.redactLogs === 'boolean') s.redactLogs = patch.redactLogs;

  store.scheduleSave();
  res.json(s);
});

app.post('/api/gateway/rotate-key', (_req, res) => {
  store.state.settings.gatewayLocalKey = `nx_local_${crypto.randomBytes(12).toString('hex')}`;
  store.scheduleSave();
  store.pushEvent({
    taskId: null,
    level: 'info',
    category: 'discovery',
    message: 'Rotated local OpenAI/Anthropic gateway bearer key.',
  });
  res.json({ gatewayLocalKey: store.state.settings.gatewayLocalKey });
});

// Clean source ZIP download (excludes secrets, .env, node_modules, dist, .nexus-data)
app.get('/api/export/zip', (_req, res) => {
  try {
    const zipBuffer = buildProjectZipBuffer();
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="nexus-ai-source.zip"');
    res.setHeader('Content-Length', String(zipBuffer.length));
    res.send(zipBuffer);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to build ZIP archive',
    });
  }
});

// ============================================================================
// 3. VITE MIDDLEWARE (DEV) OR STATIC BUNDLE (PROD)
// ============================================================================

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[NEXUS AI] Full-stack Gateway & IDE server listening on http://127.0.0.1:${PORT}`);
    // Run initial non-blocking discovery check
    void refreshCatalogAndLocalDiscovery();
  });
}

startServer().catch((err) => {
  console.error('[NEXUS AI] Fatal boot error:', err);
  process.exit(1);
});
