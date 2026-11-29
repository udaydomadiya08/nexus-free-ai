import crypto from 'node:crypto';
import {
  ModelDefinition,
  PersistentTask,
  ProviderAccount,
  ProviderDefinition,
  RoutingCandidateScore,
  RoutingStrategy,
  TaskAttempt,
  TaskCategory,
} from '../src/shared/types.ts';
import { isEconomicZeroCost } from './catalog.ts';
import {
  discoverRemoteModelsForProvider,
  invokeProviderModel,
  NormalizedMessage,
  probeLocalServers,
  ProviderCallError,
} from './providers.ts';
import { store } from './storage.ts';
import { estimateTokens, optimizeConversationContext } from './tokenOptimizer.ts';

export interface OrchestrateOptions {
  taskId?: string;
  title?: string;
  kind: 'chat' | 'gateway' | 'coding_agent';
  source: 'chat' | 'gateway_openai' | 'gateway_anthropic' | 'coding_agent' | 'model_test';
  messages: NormalizedMessage[];
  strategy?: RoutingStrategy;
  preferredModelKey?: string | null;
  requireTools?: boolean;
  requireVision?: boolean;
  maxWaitMs?: number;
  onEvent?: (eventType: string, payload: unknown) => void;
  onChunk?: (delta: string, meta: { modelKey: string; providerName: string; resumed: boolean }) => void;
}

export interface OrchestrateResult {
  task: PersistentTask;
  text: string;
  providerId: string;
  providerName: string;
  accountLabel: string;
  modelKey: string;
  modelId: string;
  modelDisplay: string;
  latencyMs: number;
  fallbackAttempts: number;
  resumedFromPartial: boolean;
  inputTokens: number;
  outputTokens: number;
  tokenSource: 'provider_reported' | 'estimated';
  tokensSavedByCompression: number;
  routingExplanation: string;
  candidatesEvaluated: RoutingCandidateScore[];
}

export function classifyRequest(messages: NormalizedMessage[], requireVision = false): TaskCategory {
  if (requireVision) return 'vision';
  const combined = messages.map((m) => m.content).join('\n');
  const estimated = estimateTokens(combined);
  if (estimated > 16000) return 'long_context';

  const latestUser = [...messages].reverse().find((m) => m.role === 'user')?.content.toLowerCase() ?? '';
  if (
    /\b(code|typescript|javascript|python|rust|react|refactor|bug|debug|function|api|sql|test|compile|endpoint|dockerfile|git|workspace|file)\b/.test(
      latestUser,
    ) ||
    latestUser.includes('```')
  ) {
    return 'coding';
  }
  if (
    /\b(architect|reason|prove|analyze|security|tradeoff|compare|design|plan|root cause|strategy|audit|math)\b/.test(
      latestUser,
    )
  ) {
    return 'reasoning';
  }
  if (latestUser.length < 110) {
    return 'fast_qa';
  }
  return 'general';
}

function getAvailableAccountForProvider(provider: ProviderDefinition, now: number): ProviderAccount | null {
  if (provider.protocol === 'ollama' || provider.protocol === 'lmstudio') {
    return provider.accounts[0] ?? null;
  }
  // Pick the highest-remaining-quota configured account that is not on cooldown
  const eligible = provider.accounts.filter((a) => {
    if (!a.configured) return false;
    if (a.cooldownUntil && a.cooldownUntil > now) return false;
    if (a.status === 'quota_exhausted') return false;
    return true;
  });
  if (eligible.length === 0) return null;
  eligible.sort((a, b) => (b.estimatedRemainingQuotaPct ?? 50) - (a.estimatedRemainingQuotaPct ?? 50));
  return eligible[0];
}

export function buildRankedFallbackChain(params: {
  category: TaskCategory;
  strategy: RoutingStrategy;
  estimatedTokens: number;
  preferredModelKey?: string | null;
  requireTools?: boolean;
  requireVision?: boolean;
  excludeModelKeys?: Set<string>;
}): RoutingCandidateScore[] {
  const now = Date.now();
  const settings = store.state.settings;
  const strictFree = settings.strictZeroCostMode || params.strategy === 'strict_free';
  const results: RoutingCandidateScore[] = [];

  for (const model of store.state.models) {
    const provider = store.state.providers.find((p) => p.id === model.providerId);
    if (!provider) continue;

    let eligible = true;
    let ineligibleReason: string | undefined;
    let status = model.runtimeStatus;
    let cooldownRemainingSec = 0;

    // Auto-expire cooldowns cleanly
    if (model.cooldownUntil && model.cooldownUntil <= now) {
      model.cooldownUntil = null;
      if (model.runtimeStatus === 'cooldown' || model.runtimeStatus === 'quota_exhausted') {
        model.runtimeStatus = 'ready';
        status = 'ready';
      }
    }
    if (provider.circuitBreaker === 'open') {
      const latestCooldown = Math.max(
        0,
        ...provider.accounts.map((a) => a.cooldownUntil ?? 0),
        model.cooldownUntil ?? 0,
      );
      if (latestCooldown > 0 && latestCooldown <= now) {
        provider.circuitBreaker = 'half_open';
      }
    }

    const account = getAvailableAccountForProvider(provider, now);

    // Hard Eligibility Constraints (evaluated strictly BEFORE scoring)
    if (strictFree && !isEconomicZeroCost(model.economicClassification)) {
      eligible = false;
      status = 'blocked_cost';
      ineligibleReason = 'Blocked by Strict Zero-Cost Mode (non-free or unverified pricing)';
    } else if (!provider.enabled || !model.enabled) {
      eligible = false;
      ineligibleReason = 'Disabled by user policy';
    } else if (model.isLocal && (!settings.localInferenceEnabled || !model.localMeta?.installed)) {
      eligible = false;
      status = 'offline';
      ineligibleReason = settings.localInferenceEnabled
        ? 'Local model not detected on localhost daemon'
        : 'Local inference disabled in settings';
    } else if (!model.isLocal && !provider.accounts.some((a) => a.configured)) {
      eligible = false;
      status = 'unconfigured';
      ineligibleReason = `Configure ${provider.accounts[0]?.envVar ?? 'API key'} in server environment`;
    } else if (provider.circuitBreaker === 'open') {
      eligible = false;
      status = 'circuit_open';
      ineligibleReason = 'Circuit breaker open due to upstream failures';
    } else if (model.cooldownUntil && model.cooldownUntil > now) {
      eligible = false;
      status = 'cooldown';
      cooldownRemainingSec = Math.ceil((model.cooldownUntil - now) / 1000);
      ineligibleReason = `In cooldown (${cooldownRemainingSec}s remaining)`;
    } else if (!model.isLocal && !account) {
      const soonest = Math.min(
        ...provider.accounts
          .filter((a) => a.configured && a.cooldownUntil)
          .map((a) => a.cooldownUntil as number),
      );
      eligible = false;
      status = 'cooldown';
      cooldownRemainingSec = Number.isFinite(soonest) ? Math.max(1, Math.ceil((soonest - now) / 1000)) : 30;
      ineligibleReason = `All configured accounts on cooldown (${cooldownRemainingSec}s)`;
    } else if (params.estimatedTokens > model.contextWindow * 0.9) {
      eligible = false;
      ineligibleReason = `Context size (${params.estimatedTokens} est. tokens) exceeds window (${model.contextWindow})`;
    } else if (params.requireVision && !model.capabilities.vision) {
      eligible = false;
      ineligibleReason = 'Model does not support vision input';
    } else if (params.excludeModelKeys?.has(model.id)) {
      eligible = false;
      ineligibleReason = 'Already attempted in this execution';
    } else {
      status = model.activeRequests > 0 ? 'active' : 'ready';
    }

    // Explainable Multi-Factor Routing Score
    const quality = model.qualityTier * 0.3;

    let taskCompatibility = 14;
    if (params.category === 'coding' && model.capabilities.coding) taskCompatibility = 22;
    if (params.category === 'reasoning' && model.capabilities.reasoning) taskCompatibility = 22;
    if (params.category === 'vision' && model.capabilities.vision) taskCompatibility = 24;
    if (params.category === 'fast_qa') taskCompatibility = model.speedTier * 0.22;
    if (params.category === 'long_context') taskCompatibility = Math.min(24, Math.log2(model.contextWindow / 4096) * 4);
    if (params.requireTools && model.capabilities.toolCalling) taskCompatibility += 5;

    const providerHealth = (provider.healthScore / 100) * 14;
    const quotaPct = account?.estimatedRemainingQuotaPct ?? (model.isLocal ? 100 : 75);
    const availableQuota = (quotaPct / 100) * 12;
    const contextCompatibility =
      model.contextWindow >= params.estimatedTokens * 4 ? 10 : model.contextWindow >= params.estimatedTokens ? 6 : 0;
    const latency =
      model.avgLatencyMs !== null
        ? Math.max(2, 12 - model.avgLatencyMs / 600)
        : (model.speedTier / 100) * 10;
    const reliability = (model.reliabilityPct / 100) * 10;

    // Strategy-specific weighting
    let strategyAdjustment = 0;
    switch (params.strategy) {
      case 'best_quality':
        strategyAdjustment = model.qualityTier * 0.25;
        break;
      case 'best_coding':
        strategyAdjustment = (model.capabilities.coding ? 18 : -15) + model.qualityTier * 0.15;
        break;
      case 'best_reasoning':
        strategyAdjustment = (model.capabilities.reasoning ? 20 : -15) + model.qualityTier * 0.15;
        break;
      case 'fastest':
        strategyAdjustment = model.speedTier * 0.3;
        break;
      case 'highest_context':
        strategyAdjustment = Math.log2(Math.max(4096, model.contextWindow)) * 2.2;
        break;
      case 'quota_weighted':
        strategyAdjustment = (quotaPct / 100) * 22;
        break;
      case 'local_first':
        strategyAdjustment = model.isLocal ? 35 : 0;
        break;
      case 'balanced':
      case 'strict_free':
      case 'automatic':
      default:
        strategyAdjustment = 0;
        break;
    }

    let priorityBonus = model.userPriority * 2 + (model.pinned ? 8 : 0) + (model.favorited ? 2 : 0);
    if (params.preferredModelKey && model.id === params.preferredModelKey) {
      priorityBonus += 40;
    }

    const totalScore = Math.round(
      (quality +
        taskCompatibility +
        providerHealth +
        availableQuota +
        contextCompatibility +
        latency +
        reliability +
        strategyAdjustment +
        priorityBonus) *
        10,
    ) / 10;

    results.push({
      modelKey: model.id,
      modelId: model.modelId,
      displayName: model.displayName,
      providerId: provider.id,
      providerName: provider.name,
      accountId: account?.id ?? null,
      accountLabel: account?.label ?? null,
      eligible,
      ineligibleReason,
      totalScore,
      breakdown: {
        quality: Math.round(quality * 10) / 10,
        taskCompatibility: Math.round(taskCompatibility * 10) / 10,
        providerHealth: Math.round(providerHealth * 10) / 10,
        availableQuota: Math.round(availableQuota * 10) / 10,
        contextCompatibility: Math.round(contextCompatibility * 10) / 10,
        latency: Math.round(latency * 10) / 10,
        reliability: Math.round(reliability * 10) / 10,
        priorityBonus: Math.round((priorityBonus + strategyAdjustment) * 10) / 10,
      },
      status,
      cooldownRemainingSec,
      economicClassification: model.economicClassification,
    });
  }

  // Sort eligible candidates highest score first, then ineligible by score
  results.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    return b.totalScore - a.totalScore;
  });

  return results;
}

export async function refreshCatalogAndLocalDiscovery(): Promise<{
  discoveredRemote: number;
  localOnline: { ollama: boolean; lmStudio: boolean };
}> {
  store.reconcileEnvironmentAccounts();
  let discoveredRemote = 0;
  const now = Date.now();

  // 1. Probe local Ollama & LM Studio servers
  const localProbe = await probeLocalServers(
    store.state.settings.ollamaBaseUrl,
    store.state.settings.lmStudioBaseUrl,
  );

  const ollamaProvider = store.state.providers.find((p) => p.id === 'ollama');
  if (ollamaProvider) {
    ollamaProvider.lastVerifiedAt = now;
    if (ollamaProvider.accounts[0]) {
      ollamaProvider.accounts[0].configured = localProbe.ollamaOnline;
      ollamaProvider.accounts[0].status = localProbe.ollamaOnline ? 'ready' : 'offline';
    }
    for (const model of store.state.models.filter((m) => m.providerId === 'ollama')) {
      const found = localProbe.ollamaModels.find((om) => om.name.startsWith(model.modelId.split(':')[0]));
      if (model.localMeta) {
        model.localMeta.installed = Boolean(found);
      }
      model.runtimeStatus = found ? 'ready' : 'offline';
    }
    // Add any newly installed local Ollama models automatically
    for (const om of localProbe.ollamaModels) {
      const key = `ollama:${om.name}`;
      if (!store.state.models.some((m) => m.id === key)) {
        store.state.models.push({
          id: key,
          modelId: om.name,
          displayName: `${om.name} (Ollama Local)`,
          providerId: 'ollama',
          providerName: 'Ollama Local Server',
          family: 'Local Ollama',
          version: 'Installed',
          economicClassification: 'local_inference',
          freeVerified: true,
          contextWindow: 32768,
          maxOutputTokens: 8192,
          inputCostPer1M: 0,
          outputCostPer1M: 0,
          rateLimits: { rpm: null, tpm: null, rpd: null, source: 'unreported' },
          capabilities: {
            coding: om.name.toLowerCase().includes('coder') || om.name.toLowerCase().includes('qwen'),
            reasoning: om.name.toLowerCase().includes('r1') || om.name.toLowerCase().includes('qwq'),
            vision: om.name.toLowerCase().includes('vl') || om.name.toLowerCase().includes('llava'),
            toolCalling: true,
            streaming: true,
            structuredOutput: true,
            multimodal: false,
          },
          qualityTier: 79,
          speedTier: 80,
          avgLatencyMs: null,
          reliabilityPct: 100,
          isLocal: true,
          localMeta: {
            sizeGb: om.sizeGb,
            quantization: 'Local',
            minRamGb: Math.ceil(om.sizeGb * 1.6),
            appleSilicon8GbSafe: om.sizeGb <= 5.2,
            installed: true,
          },
          enabled: true,
          favorited: false,
          pinned: false,
          userPriority: 0,
          lastVerifiedAt: now,
          runtimeStatus: 'ready',
          cooldownUntil: null,
          activeRequests: 0,
          injectedFault: 'none',
          lastSuccessAt: null,
          lastFailureAt: null,
          lastError: null,
          supportedApiFormat: 'Ollama REST / OpenAI v1',
        });
      }
    }
  }

  const lmProvider = store.state.providers.find((p) => p.id === 'lmstudio');
  if (lmProvider) {
    lmProvider.lastVerifiedAt = now;
    if (lmProvider.accounts[0]) {
      lmProvider.accounts[0].configured = localProbe.lmStudioOnline;
      lmProvider.accounts[0].status = localProbe.lmStudioOnline ? 'ready' : 'offline';
    }
  }

  // 2. Validate remote configured provider catalogs
  for (const provider of store.state.providers) {
    if (provider.protocol === 'ollama' || provider.protocol === 'lmstudio') continue;
    const configuredAcct = provider.accounts.find((a) => a.configured);
    if (!configuredAcct) continue;
    const remoteIds = await discoverRemoteModelsForProvider(provider, configuredAcct);
    provider.lastVerifiedAt = now;
    discoveredRemote += remoteIds.length;
  }

  store.pushEvent({
    taskId: null,
    level: 'info',
    category: 'discovery',
    message: `Catalog refresh complete: ${discoveredRemote} verified remote endpoint model(s); Ollama ${localProbe.ollamaOnline ? 'online' : 'not detected'}, LM Studio ${localProbe.lmStudioOnline ? 'online' : 'not detected'}.`,
  });

  store.scheduleSave();
  return {
    discoveredRemote,
    localOnline: { ollama: localProbe.ollamaOnline, lmStudio: localProbe.lmStudioOnline },
  };
}

function applyEndpointFailurePolicy(
  provider: ProviderDefinition,
  account: ProviderAccount,
  model: ModelDefinition,
  err: ProviderCallError,
  taskId: string,
): void {
  const now = Date.now();
  account.consecutiveFailures++;
  account.lastFailureAt = now;
  account.lastError = err.message;
  model.lastFailureAt = now;
  model.lastError = err.message;

  // Exponential backoff + jitter
  const baseBackoffSec = Math.min(180, 15 * Math.pow(2, Math.min(4, account.consecutiveFailures - 1)));
  const jitterSec = Math.floor(Math.random() * 6);
  const cooldownSec = err.retryAfterSec ?? baseBackoffSec + jitterSec;

  if (err.kind === 'rate_limit_429') {
    model.runtimeStatus = 'cooldown';
    model.cooldownUntil = now + cooldownSec * 1000;
    account.cooldownUntil = now + cooldownSec * 1000;
    account.status = 'cooldown';
    if (account.estimatedRemainingQuotaPct !== null) {
      account.estimatedRemainingQuotaPct = Math.max(0, account.estimatedRemainingQuotaPct - 25);
    }
    store.pushEvent({
      taskId,
      level: 'warn',
      category: 'rate_limit',
      providerId: provider.id,
      modelId: model.modelId,
      message: `Rate limit detected on ${model.displayName}. Endpoint suspended for ${cooldownSec}s cooldown.`,
      details: err.message,
    });
  } else if (err.kind === 'quota_exhausted') {
    model.runtimeStatus = 'quota_exhausted';
    model.cooldownUntil = now + Math.max(cooldownSec, 60) * 1000;
    account.status = 'quota_exhausted';
    account.cooldownUntil = now + Math.max(cooldownSec, 60) * 1000;
    account.estimatedRemainingQuotaPct = 0;
    store.pushEvent({
      taskId,
      level: 'warn',
      category: 'quota',
      providerId: provider.id,
      modelId: model.modelId,
      message: `Quota exhausted on ${provider.name} (${account.label}). Switching provider.`,
      details: err.message,
    });
  } else if (err.kind === 'provider_overload_5xx' || err.kind === 'timeout' || err.kind === 'stream_interrupted') {
    provider.healthScore = Math.max(20, provider.healthScore - 18);
    model.reliabilityPct = Math.max(50, model.reliabilityPct - 4);
    model.cooldownUntil = now + cooldownSec * 1000;
    model.runtimeStatus = 'cooldown';
    if (account.consecutiveFailures >= 2 || err.kind === 'provider_overload_5xx') {
      provider.circuitBreaker = 'open';
      account.cooldownUntil = now + Math.max(cooldownSec, 30) * 1000;
      store.pushEvent({
        taskId,
        level: 'error',
        category: 'circuit_breaker',
        providerId: provider.id,
        modelId: model.modelId,
        message: `Circuit breaker opened for ${provider.name} after upstream failure (${err.statusCode}).`,
        details: err.message,
      });
    }
  } else if (err.kind === 'auth_error') {
    account.status = 'offline';
    store.pushEvent({
      taskId,
      level: 'error',
      category: 'fallback',
      providerId: provider.id,
      modelId: model.modelId,
      message: `Authentication rejected on ${provider.name} (${account.label}); skipping account without blind retries.`,
      details: err.message,
    });
  } else if (err.kind === 'model_unavailable') {
    model.runtimeStatus = 'offline';
    model.cooldownUntil = now + 120_000;
    store.pushEvent({
      taskId,
      level: 'warn',
      category: 'fallback',
      providerId: provider.id,
      modelId: model.modelId,
      message: `Model ${model.displayName} unavailable upstream; excluding from pool temporarily.`,
    });
  }

  // Clear one-shot fault injection after it has genuinely triggered once so recovery works cleanly
  if (model.injectedFault !== 'none') {
    model.injectedFault = 'none';
  }
}

function buildContinuationMessages(
  originalMessages: NormalizedMessage[],
  partialOutput: string,
): NormalizedMessage[] {
  return [
    ...originalMessages,
    { role: 'assistant', content: partialOutput },
    {
      role: 'user',
      content:
        'The previous inference stream was interrupted mid-response. Continue seamlessly from the exact character where the previous assistant message ended. Do NOT repeat or summarize text already written above.',
    },
  ];
}

export async function orchestrateNonStopInference(options: OrchestrateOptions): Promise<OrchestrateResult> {
  const settings = store.state.settings;
  const strategy = options.strategy ?? settings.defaultRoutingStrategy;
  const taskId = options.taskId ?? `task_${crypto.randomBytes(6).toString('hex')}`;
  const abortController = new AbortController();
  store.activeAbortControllers.set(taskId, abortController);

  const userPrompt = [...options.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const category = classifyRequest(options.messages, options.requireVision);

  // Token optimization before routing
  let compressionMode = settings.tokenCompressionMode;
  let optimized = optimizeConversationContext(options.messages, compressionMode, settings.contextBudgetTokens);

  const task: PersistentTask = {
    id: taskId,
    title: options.title ?? (userPrompt.slice(0, 68) || 'Inference Request'),
    kind: options.kind,
    status: 'running',
    originalPrompt: userPrompt,
    category,
    strategy,
    currentProviderId: null,
    currentProviderName: null,
    currentModelKey: null,
    currentModelDisplay: null,
    fallbackAttempts: 0,
    continuationCount: 0,
    failedEndpoints: [],
    successfulEndpoints: [],
    attempts: [],
    partialResponse: '',
    resumedFromPartial: false,
    progressPct: 10,
    currentStepLabel: `Classified as ${category} — building dynamic fallback chain`,
    nextRetryAt: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    completedAt: null,
  };
  store.upsertTask(task);

  store.pushEvent({
    taskId,
    level: 'info',
    category: 'dispatch',
    message: `Request dispatched (${category}, strategy: ${strategy}). Estimated input: ${optimized.estimatedOptimizedTokens} tokens (${optimized.estimatedTokensSaved} saved by ${compressionMode} compression).`,
  });

  const attemptedModelKeys = new Set<string>();
  let discoveryRefreshed = false;
  const maxQueueWaitMs = options.maxWaitMs ?? 20_000;
  const queueStartedAt = Date.now();
  let lastEvaluatedChain: RoutingCandidateScore[] = [];

  try {
    while (true) {
      if (abortController.signal.aborted) {
        task.status = 'cancelled';
        task.currentStepLabel = 'Cancelled by user';
        task.updatedAt = Date.now();
        store.upsertTask(task);
        throw new ProviderCallError('Task cancelled by user', 'non_recoverable', 499);
      }

      const chain = buildRankedFallbackChain({
        category,
        strategy,
        estimatedTokens: optimized.estimatedOptimizedTokens,
        preferredModelKey: attemptedModelKeys.size === 0 ? options.preferredModelKey : null,
        requireTools: options.requireTools,
        requireVision: options.requireVision,
        excludeModelKeys: attemptedModelKeys,
      });
      lastEvaluatedChain = chain;

      const eligibleCandidates = chain.filter((c) => c.eligible);
      options.onEvent?.('fallback_chain', { taskId, chain });

      // Continuous Model Discovery if every currently eligible endpoint is exhausted
      if (eligibleCandidates.length === 0) {
        if (!discoveryRefreshed) {
          discoveryRefreshed = true;
          task.currentStepLabel = 'All known endpoints exhausted — running continuous model discovery';
          task.updatedAt = Date.now();
          store.upsertTask(task);

          store.pushEvent({
            taskId,
            level: 'warn',
            category: 'discovery',
            message: 'All currently eligible endpoints exhausted. Refreshing provider catalog and local servers.',
          });
          await refreshCatalogAndLocalDiscovery();
          continue;
        }

        // Queue & Wait System: check if any endpoint is merely on temporary cooldown
        const coolingCandidates = chain.filter((c) => c.status === 'cooldown' && c.cooldownRemainingSec > 0);
        const elapsedWait = Date.now() - queueStartedAt;

        if (coolingCandidates.length > 0 && elapsedWait < maxQueueWaitMs) {
          const soonestSec = Math.min(...coolingCandidates.map((c) => c.cooldownRemainingSec));
          const sleepMs = Math.min(soonestSec * 1000 + 300, maxQueueWaitMs - elapsedWait, 5000);
          task.status = 'waiting_cooldown';
          task.nextRetryAt = Date.now() + sleepMs;
          task.currentStepLabel = `Queued: waiting ${Math.ceil(sleepMs / 1000)}s for endpoint cooldown expiry`;
          task.updatedAt = Date.now();
          store.upsertTask(task);

          store.pushEvent({
            taskId,
            level: 'info',
            category: 'queue',
            message: `Task queued. Monitoring cooldown expiry (${Math.ceil(sleepMs / 1000)}s) without hammering providers.`,
          });
          options.onEvent?.('queued', { taskId, retryInMs: sleepMs });

          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, sleepMs);
            abortController.signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true },
            );
          });
          // Allow previously cooled endpoints to be re-evaluated once cooldown clears
          attemptedModelKeys.clear();
          continue;
        }

        // No eligible endpoint remains (and Strict Zero-Cost Mode refuses paid fallback)
        const blockedPaidCount = chain.filter((c) => c.status === 'blocked_cost').length;
        const unconfiguredCount = chain.filter((c) => c.status === 'unconfigured').length;
        const summary =
          settings.strictZeroCostMode && blockedPaidCount > 0
            ? `No eligible zero-cost endpoint available (${blockedPaidCount} paid model(s) strictly blocked, ${unconfiguredCount} free provider(s) unconfigured). Configure additional free providers in Settings > Secrets or wait for cooldown recovery.`
            : `No eligible endpoint available (${unconfiguredCount} provider(s) unconfigured). Configure at least one free provider key or start Ollama locally.`;

        task.status = 'failed';
        task.errorSummary = summary;
        task.currentStepLabel = 'Stopped: no eligible zero-cost endpoint available';
        task.updatedAt = Date.now();
        store.upsertTask(task);

        store.pushEvent({
          taskId,
          level: 'error',
          category: 'cost_guard',
          message: summary,
        });
        throw new ProviderCallError(summary, 'non_recoverable', 503);
      }

      const candidate = eligibleCandidates[0];
      const provider = store.state.providers.find((p) => p.id === candidate.providerId)!;
      const model = store.state.models.find((m) => m.id === candidate.modelKey)!;
      const account =
        provider.accounts.find((a) => a.id === candidate.accountId) ?? provider.accounts[0];

      // Pre-request strict zero-cost enforcement
      if (settings.strictZeroCostMode && !isEconomicZeroCost(model.economicClassification)) {
        attemptedModelKeys.add(model.id);
        store.pushEvent({
          taskId,
          level: 'warn',
          category: 'cost_guard',
          providerId: provider.id,
          modelId: model.modelId,
          message: `Strict Zero-Cost Guard blocked ${model.displayName} (${model.economicClassification}).`,
        });
        continue;
      }

      const isContinuation = task.partialResponse.length > 0;
      const attemptNumber = task.attempts.length + 1;

      if (attemptNumber > 1) {
        task.fallbackAttempts++;
        store.pushEvent({
          taskId,
          level: 'info',
          category: isContinuation ? 'continuation' : 'fallback',
          providerId: provider.id,
          modelId: model.modelId,
          message: isContinuation
            ? `Resuming partial response (${task.partialResponse.length} chars preserved) on ${model.displayName} (${provider.name}).`
            : `Switching to fallback endpoint #${attemptNumber}: ${model.displayName} (${provider.name}).`,
        });
      }

      task.status = isContinuation ? 'resuming' : 'streaming';
      task.currentProviderId = provider.id;
      task.currentProviderName = provider.name;
      task.currentModelKey = model.id;
      task.currentModelDisplay = model.displayName;
      task.resumedFromPartial = isContinuation;
      task.progressPct = Math.min(85, 25 + attemptNumber * 12);
      task.currentStepLabel = isContinuation
        ? `Resuming from partial output via ${model.displayName}`
        : `Streaming response via ${model.displayName} (${provider.name})`;
      task.updatedAt = Date.now();

      const attempt: TaskAttempt = {
        attemptNumber,
        providerId: provider.id,
        providerName: provider.name,
        accountLabel: account.label,
        modelKey: model.id,
        modelId: model.modelId,
        startedAt: Date.now(),
        endedAt: null,
        outcome: 'running',
        resumedFromPartial: isContinuation,
      };
      task.attempts.push(attempt);
      store.upsertTask(task);

      options.onEvent?.('attempt_started', {
        taskId,
        attemptNumber,
        providerId: provider.id,
        providerName: provider.name,
        modelKey: model.id,
        modelId: model.modelId,
        modelDisplay: model.displayName,
        resumedFromPartial: isContinuation,
        score: candidate.totalScore,
      });

      const messagesToSend = isContinuation
        ? buildContinuationMessages(optimized.messages, task.partialResponse)
        : optimized.messages;

      model.activeRequests++;
      model.runtimeStatus = 'active';
      store.activeConnections++;

      try {
        const result = await invokeProviderModel({
          provider,
          account,
          model,
          messages: messagesToSend,
          signal: abortController.signal,
          onChunk: (delta) => {
            task.partialResponse += delta;
            options.onChunk?.(delta, {
              modelKey: model.id,
              providerName: provider.name,
              resumed: isContinuation,
            });
          },
        });

        model.activeRequests = Math.max(0, model.activeRequests - 1);
        store.activeConnections = Math.max(0, store.activeConnections - 1);

        // Success bookkeeping
        const now = Date.now();
        model.runtimeStatus = 'ready';
        model.lastSuccessAt = now;
        model.lastError = null;
        model.avgLatencyMs =
          model.avgLatencyMs === null
            ? result.latencyMs
            : Math.round(model.avgLatencyMs * 0.7 + result.latencyMs * 0.3);
        model.reliabilityPct = Math.min(100, model.reliabilityPct + 1);

        provider.circuitBreaker = 'closed';
        provider.healthScore = Math.min(100, provider.healthScore + 2);
        account.consecutiveFailures = 0;
        account.lastSuccessAt = now;
        account.lastError = null;
        account.requestsToday++;
        account.tokensToday += result.inputTokens + result.outputTokens;
        if (account.estimatedRemainingQuotaPct !== null) {
          account.estimatedRemainingQuotaPct = Math.max(5, account.estimatedRemainingQuotaPct - 1);
        }

        attempt.endedAt = now;
        attempt.outcome = 'success';
        attempt.latencyMs = result.latencyMs;

        const finalFullText = task.partialResponse || result.text;
        task.status = 'completed';
        task.progressPct = 100;
        task.completedAt = now;
        task.updatedAt = now;
        task.currentStepLabel = `Completed via ${model.displayName} (${result.latencyMs}ms)`;
        if (!task.successfulEndpoints.includes(model.id)) {
          task.successfulEndpoints.push(model.id);
        }
        store.upsertTask(task);

        const costUsd = isEconomicZeroCost(model.economicClassification)
          ? 0
          : ((result.inputTokens * (model.inputCostPer1M ?? 0) +
              result.outputTokens * (model.outputCostPer1M ?? 0)) /
              1_000_000);

        store.recordRequestLog({
          timestamp: now,
          source: options.source,
          taskId,
          providerId: provider.id,
          providerName: provider.name,
          accountLabel: account.label,
          modelId: model.modelId,
          statusCode: 200,
          success: true,
          latencyMs: result.latencyMs,
          fallbackCount: task.fallbackAttempts,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          tokenSource: result.tokenSource,
          tokensSavedByCompression: optimized.estimatedTokensSaved,
          estimatedCostUsd: costUsd,
        });

        store.pushEvent({
          taskId,
          level: 'success',
          category: 'completed',
          providerId: provider.id,
          modelId: model.modelId,
          message: `Completed on ${model.displayName} in ${result.latencyMs}ms (${task.fallbackAttempts} fallback(s)${task.resumedFromPartial ? ', resumed from partial stream' : ''}).`,
        });

        const explanation = `Selected ${model.displayName} (${provider.name}) with score ${candidate.totalScore} for ${category} task under ${strategy} strategy.${
          task.fallbackAttempts > 0
            ? ` Recovered automatically across ${task.fallbackAttempts} fallback switch(es).`
            : ''
        }`;

        return {
          task,
          text: finalFullText,
          providerId: provider.id,
          providerName: provider.name,
          accountLabel: account.label,
          modelKey: model.id,
          modelId: model.modelId,
          modelDisplay: model.displayName,
          latencyMs: result.latencyMs,
          fallbackAttempts: task.fallbackAttempts,
          resumedFromPartial: task.resumedFromPartial,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          tokenSource: result.tokenSource,
          tokensSavedByCompression: optimized.estimatedTokensSaved,
          routingExplanation: explanation,
          candidatesEvaluated: lastEvaluatedChain,
        };
      } catch (err) {
        model.activeRequests = Math.max(0, model.activeRequests - 1);
        store.activeConnections = Math.max(0, store.activeConnections - 1);

        const callErr =
          err instanceof ProviderCallError
            ? err
            : new ProviderCallError(err instanceof Error ? err.message : String(err), 'provider_overload_5xx', 500);

        attempt.endedAt = Date.now();
        attempt.errorCode = callErr.kind;
        attempt.errorMessage = callErr.message;

        if (callErr.kind === 'stream_interrupted' && task.partialResponse.length > 0) {
          attempt.outcome = 'partial_interrupted';
          task.continuationCount++;
          task.resumedFromPartial = true;
          options.onEvent?.('partial_interrupted', {
            taskId,
            failedModel: model.displayName,
            preservedChars: task.partialResponse.length,
            reason: callErr.message,
          });
        } else {
          attempt.outcome = 'failed';
        }

        if (!task.failedEndpoints.includes(model.id)) {
          task.failedEndpoints.push(model.id);
        }

        store.recordRequestLog({
          timestamp: Date.now(),
          source: options.source,
          taskId,
          providerId: provider.id,
          providerName: provider.name,
          accountLabel: account.label,
          modelId: model.modelId,
          statusCode: callErr.statusCode,
          success: false,
          latencyMs: Date.now() - attempt.startedAt,
          fallbackCount: task.fallbackAttempts,
          inputTokens: 0,
          outputTokens: 0,
          tokenSource: 'estimated',
          tokensSavedByCompression: 0,
          estimatedCostUsd: 0,
          errorType: callErr.kind,
        });

        // If user explicitly cancelled, stop immediately
        if (abortController.signal.aborted || callErr.statusCode === 499) {
          task.status = 'cancelled';
          task.currentStepLabel = 'Cancelled by user';
          store.upsertTask(task);
          throw callErr;
        }

        // Special handling: Context Window Exceeded -> upgrade compression & switch to higher-context model
        if (callErr.kind === 'context_too_large') {
          attemptedModelKeys.add(model.id);
          if (compressionMode !== 'aggressive') {
            compressionMode = 'aggressive';
            optimized = optimizeConversationContext(options.messages, 'aggressive', Math.floor(settings.contextBudgetTokens * 0.6));
          }
          store.pushEvent({
            taskId,
            level: 'warn',
            category: 'fallback',
            providerId: provider.id,
            modelId: model.modelId,
            message: `Context too large for ${model.displayName}. Applied aggressive token compression and rerouting to larger-context model.`,
          });
          if (model.injectedFault !== 'none') model.injectedFault = 'none';
          continue;
        }

        // Update registry health / cooldown / circuit breaker so exhausted endpoint is never repeated
        applyEndpointFailurePolicy(provider, account, model, callErr, taskId);
        attemptedModelKeys.add(model.id);
        store.upsertTask(task);

        // Continue loop automatically to next eligible endpoint!
      }
    }
  } finally {
    store.activeAbortControllers.delete(taskId);
  }
}
