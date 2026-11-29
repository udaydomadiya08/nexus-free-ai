import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import {
  AgentDefinition,
  AnalyticsSummary,
  Conversation,
  ModelDefinition,
  NexusSettings,
  PersistentTask,
  PromptTemplate,
  ProviderDefinition,
  RequestLogRecord,
  RoutingEvent,
  ToolApprovalRequest,
} from '../src/shared/types.ts';
import { buildInitialModels, buildInitialProviders, isEconomicZeroCost } from './catalog.ts';

const DATA_DIR = path.resolve(process.cwd(), '.nexus-data');
const DB_PATH = path.join(DATA_DIR, 'nexus-db.json');

export interface PersistedState {
  settings: NexusSettings;
  providers: ProviderDefinition[];
  models: ModelDefinition[];
  tasks: PersistentTask[];
  conversations: Conversation[];
  agents: AgentDefinition[];
  prompts: PromptTemplate[];
  routingEvents: RoutingEvent[];
  requestLogs: RequestLogRecord[];
}

function defaultSettings(): NexusSettings {
  const envGatewayKey = process.env.NEXUS_GATEWAY_KEY?.trim();
  return {
    strictZeroCostMode: true,
    maxDailySpendInr: 0,
    maxCostPerRequestUsd: 0,
    defaultRoutingStrategy: 'automatic',
    tokenCompressionMode: 'balanced',
    gatewayEnabled: true,
    gatewayPortDisplay: 3000,
    gatewayRequireAuth: true,
    gatewayLocalKey: envGatewayKey || `nx_local_${crypto.randomBytes(12).toString('hex')}`,
    localInferenceEnabled: true,
    ollamaBaseUrl: 'http://127.0.0.1:11434',
    lmStudioBaseUrl: 'http://127.0.0.1:1234',
    agentMaxIterations: 12,
    agentTimeoutSec: 90,
    agentAutoApproveReads: true,
    agentRequireApprovalForWrites: true,
    agentRequireApprovalForTerminal: true,
    redactLogs: true,
    dataRetentionDays: 30,
    contextBudgetTokens: 64000,
  };
}

function defaultAgents(): AgentDefinition[] {
  return [
    {
      id: 'agent-architect',
      name: 'Architect Agent',
      role: 'System Architecture & Planning',
      description: 'Analyzes repository structure, defines interfaces, and creates multi-step implementation plans.',
      systemInstruction:
        'You are the NEXUS Architect Agent. Analyze the codebase carefully before suggesting changes, produce minimal well-structured technical plans, and identify edge cases and security boundaries.',
      routingStrategy: 'best_reasoning',
      preferredModelKey: null,
      allowedTools: ['list_directory', 'read_file', 'search_code', 'git_status'],
      requireApprovalForWrites: true,
      requireApprovalForTerminal: true,
      maxIterations: 8,
      active: true,
      isDefault: true,
    },
    {
      id: 'agent-senior-dev',
      name: 'Senior Developer Agent',
      role: 'Full-Stack Implementation',
      description: 'Writes production TypeScript, Node.js, and React code with multi-file workspace editing and test verification.',
      systemInstruction:
        'You are the NEXUS Senior Developer Agent. Read existing files first, make clean surgical edits, preserve existing conventions, and validate with tests.',
      routingStrategy: 'best_coding',
      preferredModelKey: null,
      allowedTools: ['list_directory', 'read_file', 'search_code', 'write_file', 'edit_file', 'create_directory', 'run_tests', 'git_diff'],
      requireApprovalForWrites: true,
      requireApprovalForTerminal: true,
      maxIterations: 12,
      active: true,
      isDefault: true,
    },
    {
      id: 'agent-frontend',
      name: 'Frontend Developer Agent',
      role: 'UI Engineering & Accessibility',
      description: 'Specializes in React components, responsive layouts, state management, and keyboard accessibility.',
      systemInstruction:
        'You are the NEXUS Frontend Developer Agent. Build accessible, cleanly typed React components with strict semantic HTML and zero dead controls.',
      routingStrategy: 'best_coding',
      preferredModelKey: null,
      allowedTools: ['list_directory', 'read_file', 'search_code', 'write_file', 'edit_file', 'run_tests'],
      requireApprovalForWrites: true,
      requireApprovalForTerminal: true,
      maxIterations: 10,
      active: true,
      isDefault: true,
    },
    {
      id: 'agent-backend',
      name: 'Backend Developer Agent',
      role: 'APIs, Gateways & Data Integrity',
      description: 'Designs resilient Express routes, input validation, streaming protocols, and persistent storage.',
      systemInstruction:
        'You are the NEXUS Backend Developer Agent. Enforce strict input validation, safe path confinement, proper HTTP status codes, and structured error handling.',
      routingStrategy: 'best_coding',
      preferredModelKey: null,
      allowedTools: ['list_directory', 'read_file', 'search_code', 'write_file', 'edit_file', 'run_tests'],
      requireApprovalForWrites: true,
      requireApprovalForTerminal: true,
      maxIterations: 10,
      active: true,
      isDefault: true,
    },
    {
      id: 'agent-debugger',
      name: 'Debugging Agent',
      role: 'Root-Cause Analysis & Fixes',
      description: 'Diagnoses stack traces, failing tests, race conditions, and type errors with targeted fixes.',
      systemInstruction:
        'You are the NEXUS Debugging Agent. Reproduce and isolate the exact root cause before editing any file. Never mask errors with empty catch blocks.',
      routingStrategy: 'best_reasoning',
      preferredModelKey: null,
      allowedTools: ['list_directory', 'read_file', 'search_code', 'edit_file', 'run_tests', 'git_diff'],
      requireApprovalForWrites: true,
      requireApprovalForTerminal: true,
      maxIterations: 10,
      active: true,
      isDefault: true,
    },
    {
      id: 'agent-reviewer',
      name: 'Code Reviewer Agent',
      role: 'Security & Quality Audit',
      description: 'Audits diffs for correctness, security vulnerabilities, memory leaks, and maintainability.',
      systemInstruction:
        'You are the NEXUS Code Reviewer Agent. Inspect workspace files and diffs for bugs, missing edge cases, and security issues. Provide concrete actionable findings.',
      routingStrategy: 'best_reasoning',
      preferredModelKey: null,
      allowedTools: ['list_directory', 'read_file', 'search_code', 'git_diff'],
      requireApprovalForWrites: true,
      requireApprovalForTerminal: true,
      maxIterations: 6,
      active: true,
      isDefault: true,
    },
    {
      id: 'agent-testing',
      name: 'Testing Agent',
      role: 'Unit & Integration Test Authoring',
      description: 'Creates deterministic test suites, verifies assertions, and covers failure paths.',
      systemInstruction:
        'You are the NEXUS Testing Agent. Write thorough unit and integration tests using node:test and assert, covering happy paths and failure cases.',
      routingStrategy: 'best_coding',
      preferredModelKey: null,
      allowedTools: ['list_directory', 'read_file', 'search_code', 'write_file', 'edit_file', 'run_tests'],
      requireApprovalForWrites: true,
      requireApprovalForTerminal: true,
      maxIterations: 10,
      active: true,
      isDefault: true,
    },
    {
      id: 'agent-research',
      name: 'Research Agent',
      role: 'API & Specification Synthesis',
      description: 'Compares architectures, protocols, and model tradeoffs concisely using high-context routing.',
      systemInstruction:
        'You are the NEXUS Research Agent. Produce concise, evidence-grounded technical comparisons without inventing metrics or benchmarks.',
      routingStrategy: 'highest_context',
      preferredModelKey: null,
      allowedTools: ['list_directory', 'read_file', 'search_code'],
      requireApprovalForWrites: true,
      requireApprovalForTerminal: true,
      maxIterations: 6,
      active: true,
      isDefault: true,
    },
    {
      id: 'agent-docs',
      name: 'Documentation Agent',
      role: 'Technical Docs & Runbooks',
      description: 'Generates clear READMEs, OpenAPI references, architecture diagrams, and onboarding guides.',
      systemInstruction:
        'You are the NEXUS Documentation Agent. Document only verified implemented behavior and exact file paths.',
      routingStrategy: 'balanced',
      preferredModelKey: null,
      allowedTools: ['list_directory', 'read_file', 'search_code', 'write_file', 'edit_file'],
      requireApprovalForWrites: true,
      requireApprovalForTerminal: true,
      maxIterations: 6,
      active: true,
      isDefault: true,
    },
  ];
}

function defaultPrompts(): PromptTemplate[] {
  const now = Date.now();
  return [
    {
      id: 'prompt-arch-review',
      title: 'Zero-Cost Resilience Architecture Audit',
      category: 'Architecture',
      content:
        'Review this system architecture for single points of failure, rate-limit handling, circuit-breaker recovery, and memory overhead on an 8 GB RAM machine. Provide concrete engineering recommendations.',
      recommendedStrategy: 'best_reasoning',
      createdAt: now,
    },
    {
      id: 'prompt-ts-refactor',
      title: 'Surgical TypeScript Refactor',
      category: 'Refactoring',
      content:
        'Refactor the selected module to eliminate duplicated state transitions, tighten TypeScript discriminated unions, and keep public exports backward-compatible.',
      recommendedStrategy: 'best_coding',
      createdAt: now,
    },
    {
      id: 'prompt-test-gen',
      title: 'Deterministic Edge-Case Test Suite',
      category: 'Testing',
      content:
        'Write comprehensive unit tests covering boundary inputs, retry/backoff transitions, and error propagation without relying on wall-clock sleeps.',
      recommendedStrategy: 'best_coding',
      createdAt: now,
    },
    {
      id: 'prompt-sec-check',
      title: 'API Route Security Checklist',
      category: 'Security',
      content:
        'Inspect the request handlers for path traversal, command injection, secret leakage in logs, and unvalidated JSON payloads. Propose minimal fixes.',
      recommendedStrategy: 'best_reasoning',
      createdAt: now,
    },
  ];
}

class NexusStore {
  public state: PersistedState;
  public readonly events = new EventEmitter();
  public readonly pendingApprovals = new Map<string, ToolApprovalRequest>();
  public readonly approvalResolvers = new Map<string, (approved: boolean) => void>();
  public readonly activeAbortControllers = new Map<string, AbortController>();
  public readonly gatewayStartedAt = Date.now();
  public activeConnections = 0;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.events.setMaxListeners(100);
    this.state = this.loadOrInit();
    this.reconcileEnvironmentAccounts();
    this.recoverInterruptedTasks();
  }

  private loadOrInit(): PersistedState {
    try {
      if (fs.existsSync(DB_PATH)) {
        const raw = fs.readFileSync(DB_PATH, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<PersistedState>;
        const freshProviders = buildInitialProviders();
        const freshModels = buildInitialModels(freshProviders);

        // Merge saved policies/stats into fresh catalog so newly added models/providers appear cleanly
        const providers = freshProviders.map((fp) => {
          const saved = parsed.providers?.find((p) => p.id === fp.id);
          if (!saved) return fp;
          return {
            ...fp,
            enabled: saved.enabled ?? fp.enabled,
            allowPaidFallback: saved.allowPaidFallback ?? fp.allowPaidFallback,
            maxDailySpendInr: saved.maxDailySpendInr ?? fp.maxDailySpendInr,
            healthScore: saved.healthScore ?? fp.healthScore,
            circuitBreaker: saved.circuitBreaker ?? 'closed',
            accounts: fp.accounts.map((fa) => {
              const sa = saved.accounts?.find((a) => a.id === fa.id);
              if (!sa) return fa;
              return {
                ...fa,
                requestsToday: sa.requestsToday ?? 0,
                tokensToday: sa.tokensToday ?? 0,
                lastSuccessAt: sa.lastSuccessAt ?? null,
                lastFailureAt: sa.lastFailureAt ?? null,
                lastError: sa.lastError ?? null,
                cooldownUntil: sa.cooldownUntil && sa.cooldownUntil > Date.now() ? sa.cooldownUntil : null,
              };
            }),
          };
        });

        const models = freshModels.map((fm) => {
          const saved = parsed.models?.find((m) => m.id === fm.id);
          if (!saved) return fm;
          return {
            ...fm,
            enabled: saved.enabled ?? fm.enabled,
            favorited: saved.favorited ?? false,
            pinned: saved.pinned ?? false,
            userPriority: saved.userPriority ?? 0,
            avgLatencyMs: saved.avgLatencyMs ?? fm.avgLatencyMs,
            reliabilityPct: saved.reliabilityPct ?? fm.reliabilityPct,
            lastSuccessAt: saved.lastSuccessAt ?? null,
            lastFailureAt: saved.lastFailureAt ?? null,
            lastError: saved.lastError ?? null,
            cooldownUntil: saved.cooldownUntil && saved.cooldownUntil > Date.now() ? saved.cooldownUntil : null,
          };
        });

        return {
          settings: { ...defaultSettings(), ...(parsed.settings ?? {}) },
          providers,
          models,
          tasks: Array.isArray(parsed.tasks) ? parsed.tasks.slice(0, 100) : [],
          conversations: Array.isArray(parsed.conversations) ? parsed.conversations.slice(0, 50) : [],
          agents: Array.isArray(parsed.agents) && parsed.agents.length > 0 ? parsed.agents : defaultAgents(),
          prompts: Array.isArray(parsed.prompts) && parsed.prompts.length > 0 ? parsed.prompts : defaultPrompts(),
          routingEvents: Array.isArray(parsed.routingEvents) ? parsed.routingEvents.slice(0, 200) : [],
          requestLogs: Array.isArray(parsed.requestLogs) ? parsed.requestLogs.slice(0, 500) : [],
        };
      }
    } catch {
      // Fall back to fresh initialization if corrupted
    }

    const providers = buildInitialProviders();
    const models = buildInitialModels(providers);
    return {
      settings: defaultSettings(),
      providers,
      models,
      tasks: [],
      conversations: [],
      agents: defaultAgents(),
      prompts: defaultPrompts(),
      routingEvents: [],
      requestLogs: [],
    };
  }

  public reconcileEnvironmentAccounts(): void {
    const now = Date.now();
    for (const provider of this.state.providers) {
      for (const acct of provider.accounts) {
        if (acct.authType === 'local_none') continue;
        const val = process.env[acct.envVar]?.trim();
        const isSet = Boolean(val && !(val.startsWith('MY_') && val.endsWith('_KEY')));
        acct.configured = isSet;
        if (!isSet) {
          acct.status = 'unconfigured';
          acct.estimatedRemainingQuotaPct = null;
        } else if (acct.cooldownUntil && acct.cooldownUntil > now) {
          acct.status = 'cooldown';
        } else {
          acct.cooldownUntil = null;
          acct.status = provider.circuitBreaker === 'open' ? 'circuit_open' : 'ready';
          if (acct.estimatedRemainingQuotaPct === null) {
            acct.estimatedRemainingQuotaPct = 100;
            acct.quotaSource = 'estimated';
          }
        }
      }
    }

    for (const model of this.state.models) {
      const provider = this.state.providers.find((p) => p.id === model.providerId);
      const isFree = isEconomicZeroCost(model.economicClassification);
      if (this.state.settings.strictZeroCostMode && !isFree) {
        model.runtimeStatus = 'blocked_cost';
        continue;
      }
      if (model.isLocal) {
        model.runtimeStatus = model.localMeta?.installed ? 'ready' : 'offline';
        continue;
      }
      const hasAccount = provider?.accounts.some((a) => a.configured) ?? false;
      if (!hasAccount) {
        model.runtimeStatus = 'unconfigured';
      } else if (provider?.circuitBreaker === 'open') {
        model.runtimeStatus = 'circuit_open';
      } else if (model.cooldownUntil && model.cooldownUntil > now) {
        model.runtimeStatus = 'cooldown';
      } else {
        model.cooldownUntil = null;
        model.runtimeStatus = 'ready';
      }
    }
  }

  private recoverInterruptedTasks(): void {
    let recovered = 0;
    for (const task of this.state.tasks) {
      if (task.status === 'running' || task.status === 'streaming' || task.status === 'awaiting_approval') {
        task.status = 'resuming';
        task.currentStepLabel = 'Recovered after restart — ready to resume without discarding partial progress';
        task.updatedAt = Date.now();
        recovered++;
      }
    }
    if (recovered > 0) {
      this.pushEvent({
        taskId: null,
        level: 'warn',
        category: 'queue',
        message: `Recovered ${recovered} interrupted task(s) from persistent storage after restart.`,
      });
    }
  }

  public scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 300);
  }

  public saveNow(): void {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      // Keep runtime bearer keys strictly in memory; never persist secrets to disk
      const { gatewayLocalKey: _omitKey, ...safeSettings } = this.state.settings;
      const serializable = {
        ...this.state,
        settings: safeSettings,
      };
      const tmpPath = `${DB_PATH}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(serializable, null, 2), 'utf-8');
      fs.renameSync(tmpPath, DB_PATH);
    } catch (err) {
      console.error('[NEXUS Store] Failed to persist state:', err instanceof Error ? err.message : 'unknown error');
    }
  }

  public pushEvent(input: Omit<RoutingEvent, 'id' | 'timestamp'>): RoutingEvent {
    const evt: RoutingEvent = {
      id: `evt_${crypto.randomBytes(6).toString('hex')}`,
      timestamp: Date.now(),
      ...input,
    };
    this.state.routingEvents.unshift(evt);
    if (this.state.routingEvents.length > 200) {
      this.state.routingEvents = this.state.routingEvents.slice(0, 200);
    }
    this.events.emit('routing_event', evt);
    this.scheduleSave();
    return evt;
  }

  public upsertTask(task: PersistentTask): void {
    const idx = this.state.tasks.findIndex((t) => t.id === task.id);
    if (idx >= 0) {
      this.state.tasks[idx] = task;
    } else {
      this.state.tasks.unshift(task);
      if (this.state.tasks.length > 100) {
        this.state.tasks = this.state.tasks.slice(0, 100);
      }
    }
    this.events.emit('task_update', task);
    this.scheduleSave();
  }

  public recordRequestLog(log: Omit<RequestLogRecord, 'id'>): RequestLogRecord {
    const rec: RequestLogRecord = {
      id: `req_${crypto.randomBytes(6).toString('hex')}`,
      ...log,
    };
    this.state.requestLogs.unshift(rec);
    if (this.state.requestLogs.length > 500) {
      this.state.requestLogs = this.state.requestLogs.slice(0, 500);
    }
    this.events.emit('request_log', rec);
    this.scheduleSave();
    return rec;
  }

  public computeAnalytics(): AnalyticsSummary {
    const logs = this.state.requestLogs;
    const totalRequests = logs.length;
    const successfulRequests = logs.filter((l) => l.success).length;
    const failedRequests = totalRequests - successfulRequests;
    const successRatePct = totalRequests > 0 ? Math.round((successfulRequests / totalRequests) * 1000) / 10 : 100;
    const totalFallbacks = logs.reduce((s, l) => s + l.fallbackCount, 0);
    const totalReportedTokens = logs
      .filter((l) => l.tokenSource === 'provider_reported')
      .reduce((s, l) => s + l.inputTokens + l.outputTokens, 0);
    const totalEstimatedTokens = logs
      .filter((l) => l.tokenSource === 'estimated')
      .reduce((s, l) => s + l.inputTokens + l.outputTokens, 0);
    const totalTokensSaved = logs.reduce((s, l) => s + l.tokensSavedByCompression, 0);
    const totalSpendUsd = logs.reduce((s, l) => s + l.estimatedCostUsd, 0);
    const avgLatencyMs =
      successfulRequests > 0
        ? Math.round(
            logs.filter((l) => l.success).reduce((s, l) => s + l.latencyMs, 0) / successfulRequests,
          )
        : 0;

    const providerMap = new Map<
      string,
      {
        providerId: string;
        providerName: string;
        requests: number;
        failures: number;
        fallbacks: number;
        latencySum: number;
        successCount: number;
        tokens: number;
      }
    >();

    const modelMap = new Map<
      string,
      {
        modelId: string;
        providerName: string;
        requests: number;
        tokens: number;
        latencySum: number;
        successCount: number;
      }
    >();

    for (const l of logs) {
      const pEntry = providerMap.get(l.providerId) ?? {
        providerId: l.providerId,
        providerName: l.providerName,
        requests: 0,
        failures: 0,
        fallbacks: 0,
        latencySum: 0,
        successCount: 0,
        tokens: 0,
      };
      pEntry.requests++;
      if (!l.success) pEntry.failures++;
      else {
        pEntry.latencySum += l.latencyMs;
        pEntry.successCount++;
      }
      pEntry.fallbacks += l.fallbackCount;
      pEntry.tokens += l.inputTokens + l.outputTokens;
      providerMap.set(l.providerId, pEntry);

      const mKey = `${l.providerId}:${l.modelId}`;
      const mEntry = modelMap.get(mKey) ?? {
        modelId: l.modelId,
        providerName: l.providerName,
        requests: 0,
        tokens: 0,
        latencySum: 0,
        successCount: 0,
      };
      mEntry.requests++;
      mEntry.tokens += l.inputTokens + l.outputTokens;
      if (l.success) {
        mEntry.latencySum += l.latencyMs;
        mEntry.successCount++;
      }
      modelMap.set(mKey, mEntry);
    }

    // Build chronological buckets from last 12 logs (real DB data, never fabricated)
    const recentTimeline = logs
      .slice(0, 12)
      .reverse()
      .map((l) => {
        const d = new Date(l.timestamp);
        const label = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
        return {
          label,
          requests: 1,
          fallbacks: l.fallbackCount,
          latencyMs: l.latencyMs,
        };
      });

    return {
      totalRequests,
      successfulRequests,
      failedRequests,
      successRatePct,
      totalFallbacks,
      totalReportedTokens,
      totalEstimatedTokens,
      totalTokensSaved,
      totalSpendInr: Math.round(totalSpendUsd * 84 * 100) / 100,
      avgLatencyMs,
      byProvider: Array.from(providerMap.values()).map((p) => ({
        providerId: p.providerId,
        providerName: p.providerName,
        requests: p.requests,
        failures: p.failures,
        fallbacks: p.fallbacks,
        avgLatencyMs: p.successCount > 0 ? Math.round(p.latencySum / p.successCount) : 0,
        tokens: p.tokens,
      })),
      byModel: Array.from(modelMap.values())
        .map((m) => ({
          modelId: m.modelId,
          providerName: m.providerName,
          requests: m.requests,
          tokens: m.tokens,
          avgLatencyMs: m.successCount > 0 ? Math.round(m.latencySum / m.successCount) : 0,
        }))
        .sort((a, b) => b.requests - a.requests),
      recentTimeline,
    };
  }

  public getRequestsPerMinute(): number {
    const cutoff = Date.now() - 60_000;
    return this.state.requestLogs.filter((l) => l.timestamp >= cutoff).length;
  }
}

export const store = new NexusStore();
