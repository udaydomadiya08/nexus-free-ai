export type EconomicClassification =
  | 'permanent_free_tier'
  | 'renewable_free_quota'
  | 'free_promotional_credits'
  | 'subscription_included'
  | 'paid_api'
  | 'local_inference'
  | 'unknown';

export type RoutingStrategy =
  | 'automatic'
  | 'best_quality'
  | 'best_coding'
  | 'best_reasoning'
  | 'fastest'
  | 'highest_context'
  | 'balanced'
  | 'quota_weighted'
  | 'strict_free'
  | 'local_first';

export type TaskCategory =
  | 'coding'
  | 'reasoning'
  | 'long_context'
  | 'vision'
  | 'fast_qa'
  | 'general';

export type CircuitBreakerState = 'closed' | 'open' | 'half_open';

export type EndpointStatus =
  | 'ready'
  | 'active'
  | 'cooldown'
  | 'quota_exhausted'
  | 'circuit_open'
  | 'unconfigured'
  | 'blocked_cost'
  | 'offline';

export type FaultInjectionMode =
  | 'none'
  | 'rate_limit_429'
  | 'quota_exhausted'
  | 'provider_503'
  | 'stream_interruption'
  | 'context_too_large';

export type TokenCompressionMode = 'safe' | 'balanced' | 'aggressive';

export interface ProviderAccount {
  id: string;
  providerId: string;
  label: string;
  envVar: string;
  configured: boolean;
  authType: 'api_key' | 'oauth_token' | 'local_none';
  status: EndpointStatus;
  estimatedRemainingQuotaPct: number | null;
  quotaSource: 'provider_reported' | 'estimated' | 'unreported';
  cooldownUntil: number | null;
  consecutiveFailures: number;
  requestsToday: number;
  tokensToday: number;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  lastError: string | null;
}

export interface ProviderDefinition {
  id: string;
  name: string;
  websiteUrl: string;
  docsUrl: string;
  registrationUrl: string;
  apiKeyUrl: string;
  baseUrl: string;
  protocol: 'gemini_sdk' | 'openai_compatible' | 'ollama' | 'lmstudio';
  authType: 'api_key' | 'oauth_token' | 'local_none';
  economicClassification: EconomicClassification;
  freeTierSummary: string;
  rateLimitSummary: string;
  regionalRestrictions: string;
  multiAccountPermitted: boolean;
  enabled: boolean;
  allowPaidFallback: boolean;
  maxDailySpendInr: number;
  healthScore: number; // 0..100
  circuitBreaker: CircuitBreakerState;
  lastVerifiedAt: number;
  accounts: ProviderAccount[];
}

export interface ModelCapability {
  coding: boolean;
  reasoning: boolean;
  vision: boolean;
  toolCalling: boolean;
  streaming: boolean;
  structuredOutput: boolean;
  multimodal: boolean;
}

export interface ModelDefinition {
  id: string; // e.g. "gemini:gemini-4-hydrogen"
  modelId: string; // upstream API model string
  displayName: string;
  providerId: string;
  providerName: string;
  family: string;
  version: string;
  economicClassification: EconomicClassification;
  freeVerified: boolean;
  contextWindow: number;
  maxOutputTokens: number;
  inputCostPer1M: number | null; // USD, null if unknown
  outputCostPer1M: number | null;
  rateLimits: {
    rpm: number | null;
    tpm: number | null;
    rpd: number | null;
    source: 'published' | 'unreported';
  };
  capabilities: ModelCapability;
  qualityTier: number; // internal routing heuristic 1..100 (not displayed as fake benchmark)
  speedTier: number; // 1..100
  avgLatencyMs: number | null;
  reliabilityPct: number;
  isLocal: boolean;
  localMeta?: {
    sizeGb: number;
    quantization: string;
    minRamGb: number;
    appleSilicon8GbSafe: boolean;
    installed: boolean;
  };
  enabled: boolean;
  favorited: boolean;
  pinned: boolean;
  userPriority: number; // -10..+10
  lastVerifiedAt: number;
  // Live runtime registry fields
  runtimeStatus: EndpointStatus;
  cooldownUntil: number | null;
  activeRequests: number;
  injectedFault: FaultInjectionMode;
  lastSuccessAt: number | null;
  lastFailureAt: number | null;
  lastError: string | null;
  supportedApiFormat: string;
}

export interface RoutingCandidateScore {
  modelKey: string;
  modelId: string;
  displayName: string;
  providerId: string;
  providerName: string;
  accountId: string | null;
  accountLabel: string | null;
  eligible: boolean;
  ineligibleReason?: string;
  totalScore: number;
  breakdown: {
    quality: number;
    taskCompatibility: number;
    providerHealth: number;
    availableQuota: number;
    contextCompatibility: number;
    latency: number;
    reliability: number;
    priorityBonus: number;
  };
  status: EndpointStatus;
  cooldownRemainingSec: number;
  economicClassification: EconomicClassification;
}

export interface RoutingEvent {
  id: string;
  timestamp: number;
  taskId: string | null;
  level: 'info' | 'warn' | 'error' | 'success';
  category:
    | 'dispatch'
    | 'classification'
    | 'rate_limit'
    | 'quota'
    | 'circuit_breaker'
    | 'fallback'
    | 'continuation'
    | 'discovery'
    | 'queue'
    | 'cost_guard'
    | 'completed'
    | 'agent_tool';
  providerId?: string;
  modelId?: string;
  message: string;
  details?: string;
}

export interface TaskAttempt {
  attemptNumber: number;
  providerId: string;
  providerName: string;
  accountLabel: string;
  modelKey: string;
  modelId: string;
  startedAt: number;
  endedAt: number | null;
  outcome: 'running' | 'success' | 'partial_interrupted' | 'failed';
  errorCode?: string;
  errorMessage?: string;
  latencyMs?: number;
  resumedFromPartial?: boolean;
}

export interface PersistentTask {
  id: string;
  title: string;
  kind: 'chat' | 'gateway' | 'coding_agent';
  status:
    | 'queued'
    | 'running'
    | 'streaming'
    | 'resuming'
    | 'waiting_cooldown'
    | 'awaiting_approval'
    | 'completed'
    | 'failed'
    | 'cancelled';
  originalPrompt: string;
  category: TaskCategory;
  strategy: RoutingStrategy;
  currentProviderId: string | null;
  currentProviderName: string | null;
  currentModelKey: string | null;
  currentModelDisplay: string | null;
  fallbackAttempts: number;
  continuationCount: number;
  failedEndpoints: string[];
  successfulEndpoints: string[];
  attempts: TaskAttempt[];
  partialResponse: string;
  resumedFromPartial: boolean;
  progressPct: number;
  currentStepLabel: string;
  nextRetryAt: number | null;
  // Coding agent persistence
  agentId?: string;
  planSteps?: AgentPlanStep[];
  completedToolCallIds?: string[];
  modifiedFiles?: string[];
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  errorSummary?: string;
}

export interface AgentPlanStep {
  id: string;
  title: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  assignedModel?: string;
  summary?: string;
}

export interface ChatMessage {
  id: string;
  role: 'system' | 'user' | 'assistant';
  content: string;
  timestamp: number;
  providerId?: string;
  providerName?: string;
  modelId?: string;
  modelDisplay?: string;
  fallbackCount?: number;
  resumedFromPartial?: boolean;
  latencyMs?: number;
  tokensReported?: {
    input: number;
    output: number;
    total: number;
  };
  tokensEstimated?: {
    input: number;
    output: number;
    savedByCompression: number;
  };
  routingExplanation?: string;
  taskId?: string;
  attachments?: Array<{
    name: string;
    mimeType: string;
    sizeBytes: number;
    textPreview?: string;
  }>;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  strategy: RoutingStrategy;
  preferredModelKey: string | null;
  messages: ChatMessage[];
}

export interface AgentDefinition {
  id: string;
  name: string;
  role: string;
  description: string;
  systemInstruction: string;
  routingStrategy: RoutingStrategy;
  preferredModelKey: string | null;
  allowedTools: string[];
  requireApprovalForWrites: boolean;
  requireApprovalForTerminal: boolean;
  maxIterations: number;
  active: boolean;
  isDefault: boolean;
}

export interface ToolApprovalRequest {
  id: string;
  taskId: string;
  agentName: string;
  toolName: string;
  riskLevel: 'low' | 'medium' | 'high';
  summary: string;
  arguments: Record<string, unknown>;
  diffPreview?: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: number;
  resolvedAt?: number;
}

export interface RequestLogRecord {
  id: string;
  timestamp: number;
  source: 'chat' | 'gateway_openai' | 'gateway_anthropic' | 'coding_agent' | 'model_test';
  taskId: string | null;
  providerId: string;
  providerName: string;
  accountLabel: string;
  modelId: string;
  statusCode: number;
  success: boolean;
  latencyMs: number;
  fallbackCount: number;
  inputTokens: number;
  outputTokens: number;
  tokenSource: 'provider_reported' | 'estimated';
  tokensSavedByCompression: number;
  estimatedCostUsd: number;
  errorType?: string;
}

export interface PromptTemplate {
  id: string;
  title: string;
  category: 'Architecture' | 'Debugging' | 'Refactoring' | 'Testing' | 'Security' | 'General';
  content: string;
  recommendedStrategy: RoutingStrategy;
  createdAt: number;
}

export interface NexusSettings {
  strictZeroCostMode: boolean;
  maxDailySpendInr: number;
  maxCostPerRequestUsd: number;
  defaultRoutingStrategy: RoutingStrategy;
  tokenCompressionMode: TokenCompressionMode;
  gatewayEnabled: boolean;
  gatewayPortDisplay: number;
  gatewayRequireAuth: boolean;
  gatewayLocalKey: string;
  localInferenceEnabled: boolean;
  ollamaBaseUrl: string;
  lmStudioBaseUrl: string;
  agentMaxIterations: number;
  agentTimeoutSec: number;
  agentAutoApproveReads: boolean;
  agentRequireApprovalForWrites: boolean;
  agentRequireApprovalForTerminal: boolean;
  redactLogs: boolean;
  dataRetentionDays: number;
  contextBudgetTokens: number;
}

export interface TokenOptimizationResult {
  mode: TokenCompressionMode;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  estimatedOriginalTokens: number;
  estimatedOptimizedTokens: number;
  estimatedTokensSaved: number;
  appliedTransforms: string[];
  reversibleArchiveId?: string;
}

export interface WorkspaceNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size?: number;
  modified?: boolean;
  children?: WorkspaceNode[];
}

export interface FileDiffEntry {
  path: string;
  status: 'modified' | 'created' | 'deleted';
  additions: number;
  deletions: number;
  diff: string;
}

export interface AnalyticsSummary {
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  successRatePct: number;
  totalFallbacks: number;
  totalReportedTokens: number;
  totalEstimatedTokens: number;
  totalTokensSaved: number;
  totalSpendInr: number;
  avgLatencyMs: number;
  byProvider: Array<{
    providerId: string;
    providerName: string;
    requests: number;
    failures: number;
    fallbacks: number;
    avgLatencyMs: number;
    tokens: number;
  }>;
  byModel: Array<{
    modelId: string;
    providerName: string;
    requests: number;
    tokens: number;
    avgLatencyMs: number;
  }>;
  recentTimeline: Array<{
    label: string;
    requests: number;
    fallbacks: number;
    latencyMs: number;
  }>;
}

export interface BootstrapPayload {
  settings: NexusSettings;
  gateway: {
    running: boolean;
    startedAt: number;
    uptimeSec: number;
    baseUrlOpenAI: string;
    baseUrlAnthropic: string;
    activeConnections: number;
    requestsPerMinute: number;
  };
  providers: ProviderDefinition[];
  models: ModelDefinition[];
  fallbackChainPreview: RoutingCandidateScore[];
  routingEvents: RoutingEvent[];
  tasks: PersistentTask[];
  pendingApprovals: ToolApprovalRequest[];
  conversations: Conversation[];
  agents: AgentDefinition[];
  prompts: PromptTemplate[];
  analytics: AnalyticsSummary;
  requestLogs: RequestLogRecord[];
}
