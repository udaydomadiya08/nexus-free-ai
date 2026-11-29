import { AlertTriangle, Play, RotateCcw, ShieldAlert, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, streamChatRequest } from '../lib/api';
import {
  BootstrapPayload,
  FaultInjectionMode,
  RoutingCandidateScore,
  RoutingStrategy,
} from '../shared/types';

interface LiveRouterPageProps {
  data: BootstrapPayload;
  onRefresh: () => Promise<void>;
}

const STRATEGIES: Array<{ id: RoutingStrategy; label: string }> = [
  { id: 'automatic', label: 'Automatic' },
  { id: 'best_quality', label: 'Best Quality' },
  { id: 'best_coding', label: 'Best Free Coding' },
  { id: 'best_reasoning', label: 'Best Reasoning' },
  { id: 'fastest', label: 'Fastest' },
  { id: 'highest_context', label: 'Highest Context' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'quota_weighted', label: 'Quota Weighted' },
  { id: 'strict_free', label: 'Strict Free' },
  { id: 'local_first', label: 'Local First' },
];

const CATEGORIES = ['coding', 'reasoning', 'general', 'fast_qa', 'long_context', 'vision'] as const;

const FAULT_OPTIONS: Array<{ value: FaultInjectionMode; label: string }> = [
  { value: 'none', label: 'Normal (No Fault)' },
  { value: 'rate_limit_429', label: 'Simulate HTTP 429' },
  { value: 'quota_exhausted', label: 'Simulate Quota Exhausted' },
  { value: 'provider_503', label: 'Simulate 503 Overload' },
  { value: 'stream_interruption', label: 'Simulate Mid-Stream Drop' },
  { value: 'context_too_large', label: 'Simulate Context Overflow' },
];

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function LiveRouterPage({ data, onRefresh }: LiveRouterPageProps) {
  const [strategy, setStrategy] = useState<RoutingStrategy>(data.settings.defaultRoutingStrategy);
  const [category, setCategory] = useState<string>('coding');
  const [chain, setChain] = useState<RoutingCandidateScore[]>(data.fallbackChainPreview);
  const [failoverRunning, setFailoverRunning] = useState(false);
  const [failoverStreamOutput, setFailoverStreamOutput] = useState('');
  const [failoverStatusLine, setFailoverStatusLine] = useState<string | null>(null);
  const [resumedNotice, setResumedNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .getRoutingChain(strategy, category, 1024)
      .then((res) => {
        if (active) setChain(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [strategy, category, data.models, data.providers, data.settings.strictZeroCostMode]);

  const eligibleCount = chain.filter((c) => c.eligible).length;
  const exhaustedCount = chain.filter(
    (c) => c.status === 'cooldown' || c.status === 'quota_exhausted' || c.status === 'circuit_open',
  ).length;
  const activeTask =
    data.tasks.find((t) =>
      ['running', 'streaming', 'resuming', 'waiting_cooldown', 'awaiting_approval'].includes(t.status),
    ) ?? data.tasks[0];

  const handleSetDefaultStrategy = async (next: RoutingStrategy) => {
    setStrategy(next);
    await api.updateSettings({ defaultRoutingStrategy: next });
    await onRefresh();
  };

  const handleInjectFault = async (modelKey: string, fault: FaultInjectionMode) => {
    await api.injectFault(modelKey, fault);
    await onRefresh();
  };

  const handleResetBreakers = async () => {
    await api.resetBreakers();
    await onRefresh();
  };

  const handleRunLiveFailoverTest = async () => {
    setFailoverRunning(true);
    setFailoverStreamOutput('');
    setResumedNotice(null);
    setFailoverStatusLine('Dispatching live multi-model orchestration request...');

    try {
      await streamChatRequest(
        {
          message:
            'Explain in 4 concise bullet points how circuit breakers and exponential backoff with jitter protect a multi-provider AI gateway.',
          strategy,
        },
        {
          onAttemptStarted: (info) => {
            setFailoverStatusLine(
              `Attempt #${info.attemptNumber}: ${info.modelDisplay} (${info.providerName}) · Score ${info.score}${
                info.resumedFromPartial ? ' · Resuming partial output' : ''
              }`,
            );
          },
          onPartialInterrupted: (info) => {
            setResumedNotice(
              `Mid-stream drop on ${info.failedModel} (${info.preservedChars} chars preserved). Continuing seamlessly without duplicate text...`,
            );
          },
          onDelta: (delta) => {
            setFailoverStreamOutput((prev) => prev + delta);
          },
          onDone: (payload) => {
            setFailoverStatusLine(
              `Completed via ${payload.task.currentModelDisplay} · ${payload.task.fallbackAttempts} fallback switch(es)${
                payload.task.resumedFromPartial ? ' · Seamless stream continuation verified' : ''
              }`,
            );
          },
          onError: (msg) => {
            setFailoverStatusLine(`Stopped: ${msg}`);
          },
        },
      );
      await onRefresh();
    } finally {
      setFailoverRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Live Routing Monitor Header (Section 12 Specification) */}
      <section className="rounded-lg border border-[#232A36] bg-[#141820]">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#232A36] px-5 py-4">
          <div>
            <div className="flex items-center gap-2.5">
              {failoverRunning && <span className="h-2 w-2 rounded-full bg-emerald-400" />}
              <h2 className="text-base font-semibold text-white">NEXUS Inference Engine — Live Routing Monitor</h2>
            </div>
            <p className="mt-0.5 text-xs text-[#8B95A7]">
              Unlimited dynamic fallback chain · Never repeats exhausted endpoints · Strict Zero-Cost enforcement
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleResetBreakers}
              className="flex items-center gap-1.5 rounded-md border border-[#2A3342] bg-[#1A202B] px-3 py-2 text-xs font-medium text-[#D8DFEA] hover:bg-[#232B3A] whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Cooldowns & Breakers</span>
            </button>
            <button
              type="button"
              onClick={handleRunLiveFailoverTest}
              disabled={failoverRunning}
              className="flex items-center gap-1.5 rounded-md bg-[#3B82F6] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#2563EB] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{failoverRunning ? 'Streaming...' : 'Dispatch Live Failover Test'}</span>
            </button>
          </div>
        </div>

        {/* Live Telemetry Counters */}
        <div className="grid grid-cols-2 md:grid-cols-6 divide-y md:divide-y-0 md:divide-x divide-[#232A36] border-b border-[#232A36]">
          <div className="p-4">
            <div className="text-xs text-[#8B95A7]">Engine Status</div>
            <div className="mt-1 font-mono text-sm font-semibold text-emerald-400">
              {failoverRunning ? 'STREAMING' : activeTask?.status === 'waiting_cooldown' ? 'QUEUED' : 'ACTIVE'}
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-[#8B95A7]">Current Model</div>
            <div className="mt-1 text-sm font-medium text-white truncate">
              {activeTask?.currentModelDisplay ?? chain.find((c) => c.eligible)?.displayName ?? 'None'}
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-[#8B95A7]">Current Provider</div>
            <div className="mt-1 text-sm font-medium text-[#D8DFEA] truncate">
              {activeTask?.currentProviderName ?? chain.find((c) => c.eligible)?.providerName ?? 'None'}
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-[#8B95A7]">Fallback Attempts</div>
            <div className="mt-1 font-mono tabular-nums text-sm font-semibold text-white">
              {activeTask?.fallbackAttempts ?? 0}
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-[#8B95A7]">Available Endpoints</div>
            <div className="mt-1 font-mono tabular-nums text-sm font-semibold text-emerald-400">
              {eligibleCount}
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-[#8B95A7]">Exhausted / Cooldown</div>
            <div className="mt-1 font-mono tabular-nums text-sm font-semibold text-amber-400">
              {exhaustedCount}
            </div>
          </div>
        </div>

        {/* Live Failover Test Output Drawer (when triggered) */}
        {(failoverStatusLine || failoverStreamOutput) && (
          <div className="border-b border-[#232A36] bg-[#0F131B] px-5 py-4 space-y-2.5">
            <div className="flex items-center justify-between gap-3 text-xs font-mono text-[#93C5FD]">
              <span>{failoverStatusLine}</span>
              {failoverRunning && <span className="text-emerald-400">Live SSE Stream</span>}
            </div>
            {resumedNotice && (
              <div className="flex items-center gap-2 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{resumedNotice}</span>
              </div>
            )}
            {failoverStreamOutput && (
              <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded border border-[#232A36] bg-[#0B0D11] p-3 font-sans text-xs leading-relaxed text-[#E2E8F0]">
                {failoverStreamOutput}
              </pre>
            )}
          </div>
        )}

        {/* Strategy & Task Category Selectors */}
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 bg-[#11151D]">
          <div className="flex flex-wrap items-center gap-1.5">
            {STRATEGIES.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => handleSetDefaultStrategy(s.id)}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  strategy === s.id
                    ? 'bg-[#3B82F6] text-white'
                    : 'bg-[#1A202B] text-[#9AA4B2] hover:text-white'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-[#8B95A7]">Task Profile:</span>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="rounded-md border border-[#2A3342] bg-[#1A202B] px-2.5 py-1.5 text-xs text-white focus:border-[#3B82F6] focus:outline-none"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c.replace('_', ' ')}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Unlimited Dynamic Fallback Chain & Live Fault Injection Table */}
      <section className="rounded-lg border border-[#232A36] bg-[#141820] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#232A36] px-5 py-3.5">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Dynamic Fallback Chain ({chain.length} Evaluated Endpoints)
            </h3>
            <p className="text-xs text-[#8B95A7]">
              Arm a fault test on the primary endpoint and click &quot;Dispatch Live Failover Test&quot; to verify zero-stop switching and partial-stream continuation.
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#232A36] bg-[#11151D] text-xs font-medium text-[#8B95A7]">
                <th className="py-2.5 pl-5 pr-3">#</th>
                <th className="py-2.5 px-3">Model & Provider</th>
                <th className="py-2.5 px-3">State & Eligibility</th>
                <th className="py-2.5 px-3 text-right">Total Score</th>
                <th className="py-2.5 px-3">Explainable Score Breakdown</th>
                <th className="py-2.5 pl-3 pr-5 text-right">Failover Chaos Test</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E2430] text-xs">
              {chain.map((item, idx) => {
                const fullModel = data.models.find((m) => m.id === item.modelKey);
                return (
                  <tr key={item.modelKey} className="hover:bg-[#191F2A] transition-colors">
                    <td className="py-2.5 pl-5 pr-3 font-mono tabular-nums text-[#64748B]">{idx + 1}</td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-white">{item.displayName}</div>
                      <div className="text-[#8B95A7]">
                        {item.providerName}
                        {item.accountLabel ? ` · ${item.accountLabel}` : ''}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div
                        className={`font-medium ${
                          item.eligible
                            ? 'text-emerald-400'
                            : item.status === 'cooldown'
                              ? 'text-amber-400'
                              : item.status === 'blocked_cost' || item.status === 'circuit_open'
                                ? 'text-red-400'
                                : 'text-[#8B95A7]'
                        }`}
                      >
                        {item.eligible
                          ? idx === 0
                            ? 'Primary Eligible'
                            : 'Ready Fallback'
                          : item.status === 'cooldown'
                            ? `Suspended (${item.cooldownRemainingSec}s)`
                            : item.status === 'blocked_cost'
                              ? 'Blocked (Paid)'
                              : item.status.replace('_', ' ')}
                      </div>
                      {item.ineligibleReason && (
                        <div className="text-[11px] text-[#64748B] max-w-xs truncate" title={item.ineligibleReason}>
                          {item.ineligibleReason}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-white">
                      {item.totalScore.toFixed(1)}
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-[11px] text-[#8B95A7]">
                      Q:{item.breakdown.quality} · Task:{item.breakdown.taskCompatibility} · H:{item.breakdown.providerHealth} ·
                      Quota:{item.breakdown.availableQuota} · Ctx:{item.breakdown.contextCompatibility} · Lat:{item.breakdown.latency}
                    </td>
                    <td className="py-2.5 pl-3 pr-5 text-right">
                      {item.eligible || (fullModel && fullModel.injectedFault !== 'none') ? (
                        <select
                          aria-label={`Fault injection for ${item.displayName}`}
                          value={fullModel?.injectedFault ?? 'none'}
                          onChange={(e) => handleInjectFault(item.modelKey, e.target.value as FaultInjectionMode)}
                          className={`rounded border px-2 py-1 text-[11px] focus:outline-none ${
                            fullModel?.injectedFault && fullModel.injectedFault !== 'none'
                              ? 'border-amber-500/50 bg-amber-500/10 text-amber-300'
                              : 'border-[#2A3342] bg-[#1A202B] text-[#CBD5E1]'
                          }`}
                        >
                          {FAULT_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-[#475569]">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Split Bottom: Live Event Timeline + Persistent Task Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 rounded-lg border border-[#232A36] bg-[#141820] p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-white">Live Routing Events</h3>
            <span className="font-mono text-xs tabular-nums text-[#8B95A7]">
              {data.routingEvents.length} events
            </span>
          </div>
          <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
            {data.routingEvents.length === 0 ? (
              <p className="py-8 text-center text-xs text-[#8B95A7]">
                Events appear in real time as requests are routed, rate-limited, or resumed.
              </p>
            ) : (
              data.routingEvents.map((evt) => (
                <div key={evt.id} className="flex items-start gap-3 border-b border-[#1C222E] pb-2 text-xs">
                  <span className="font-mono tabular-nums text-[#64748B] shrink-0">
                    {formatTime(evt.timestamp)}
                  </span>
                  <div className="min-w-0">
                    <span
                      className={
                        evt.level === 'success'
                          ? 'text-emerald-400'
                          : evt.level === 'warn'
                            ? 'text-amber-400'
                            : evt.level === 'error'
                              ? 'text-red-400'
                              : 'text-[#E2E8F0]'
                      }
                    >
                      {evt.message}
                    </span>
                    {evt.details && (
                      <div className="mt-0.5 font-mono text-[11px] text-[#64748B] truncate">{evt.details}</div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="lg:col-span-5 rounded-lg border border-[#232A36] bg-[#141820] p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-white">Persistent Task Ledger</h3>
            <span className="font-mono text-xs tabular-nums text-[#8B95A7]">{data.tasks.length} tracked</span>
          </div>
          <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
            {data.tasks.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 text-center">
                <ShieldAlert className="h-5 w-5 text-[#475569] mb-2" />
                <p className="text-xs text-[#8B95A7]">
                  Every inference and agent task is persisted with execution IDs and partial responses.
                </p>
              </div>
            ) : (
              data.tasks.slice(0, 12).map((task) => (
                <div key={task.id} className="rounded-md border border-[#232A36] bg-[#10141C] p-3 text-xs space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-white truncate">{task.title}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`font-mono ${
                          task.status === 'completed'
                            ? 'text-emerald-400'
                            : task.status === 'failed'
                              ? 'text-red-400'
                              : 'text-amber-400'
                        }`}
                      >
                        {task.status}
                      </span>
                      {['running', 'streaming', 'waiting_cooldown', 'queued'].includes(task.status) && (
                        <button
                          type="button"
                          onClick={() => api.cancelTask(task.id).then(onRefresh)}
                          className="text-red-400 hover:text-red-300"
                          title="Cancel task"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="text-[11px] text-[#8B95A7]">
                    {task.currentModelDisplay ?? 'Pending'} · {task.fallbackAttempts} fallback(s)
                    {task.resumedFromPartial ? ' · Resumed partial stream' : ''}
                  </div>
                  <div className="h-1 w-full rounded-full bg-[#1E2430] overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        task.status === 'failed' ? 'bg-red-500' : 'bg-[#3B82F6]'
                      }`}
                      style={{ width: `${task.progressPct}%` }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
