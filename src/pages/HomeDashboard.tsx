import { ArrowRight, Play, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../lib/api';
import { BootstrapPayload } from '../shared/types';

interface HomeDashboardProps {
  data: BootstrapPayload;
  onRefresh: () => Promise<void>;
  onNavigate: (tab: string) => void;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function statusTextColor(status: string): string {
  if (status === 'active' || status === 'ready' || status === 'completed') return 'text-emerald-400';
  if (status === 'cooldown' || status === 'waiting_cooldown' || status === 'resuming' || status === 'awaiting_approval') {
    return 'text-amber-400';
  }
  if (status === 'circuit_open' || status === 'failed' || status === 'blocked_cost') return 'text-red-400';
  return 'text-[#8B95A7]';
}

export function HomeDashboard({ data, onRefresh, onNavigate }: HomeDashboardProps) {
  const [testingPing, setTestingPing] = useState(false);
  const [pingResult, setPingResult] = useState<string | null>(null);

  const connectedProviders = data.providers.filter((p) => p.accounts.some((a) => a.configured));
  const eligibleModels = data.fallbackChainPreview.filter((c) => c.eligible);
  const exhaustedModels = data.fallbackChainPreview.filter(
    (c) => c.status === 'cooldown' || c.status === 'quota_exhausted' || c.status === 'circuit_open',
  );
  const freeModelsCount = data.models.filter((m) => m.freeVerified).length;
  const activeTask =
    data.tasks.find((t) =>
      ['running', 'streaming', 'resuming', 'waiting_cooldown', 'awaiting_approval'].includes(t.status),
    ) ?? data.tasks[0];

  const handleQuickTest = async () => {
    const primary = eligibleModels[0];
    if (!primary) {
      setPingResult('No eligible free model configured yet. Check Providers & Accounts.');
      return;
    }
    setTestingPing(true);
    setPingResult(null);
    try {
      const res = await api.testModel(primary.modelKey);
      setPingResult(
        `Verified live response from ${res.routedModel} (${res.provider}) in ${res.latencyMs}ms · ${res.fallbackAttempts ?? 0} fallback(s)`,
      );
      await onRefresh();
    } catch (err) {
      setPingResult(err instanceof Error ? err.message : 'Test request failed');
    } finally {
      setTestingPing(false);
    }
  };

  const handleCancelTask = async (taskId: string) => {
    await api.cancelTask(taskId);
    await onRefresh();
  };

  return (
    <div className="space-y-6">
      {/* Top Operational KPI Strip (single-elevation hairline panel, no nested cards) */}
      <div className="grid grid-cols-2 lg:grid-cols-6 border border-[#232A36] bg-[#141820] rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-[#232A36]">
        <div className="p-4">
          <div className="text-xs text-[#8B95A7]">Connected Providers</div>
          <div className="mt-1.5 flex items-baseline gap-1.5 font-mono tabular-nums">
            <span className="text-2xl font-semibold text-white">{connectedProviders.length}</span>
            <span className="text-xs text-[#64748B]">/ {data.providers.length}</span>
          </div>
          <div className="mt-1 text-xs text-[#8B95A7] truncate">
            {connectedProviders.map((p) => p.name.split(' ')[0]).join(' · ') || 'None configured'}
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs text-[#8B95A7]">Eligible Free Endpoints</div>
          <div className="mt-1.5 flex items-baseline gap-1.5 font-mono tabular-nums">
            <span className="text-2xl font-semibold text-emerald-400">{eligibleModels.length}</span>
            <span className="text-xs text-[#64748B]">/ {freeModelsCount} free</span>
          </div>
          <div className="mt-1 text-xs text-[#8B95A7] tabular-nums">
            {exhaustedModels.length} temporarily exhausted
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs text-[#8B95A7]">Total Requests</div>
          <div className="mt-1.5 flex items-baseline gap-2 font-mono tabular-nums">
            <span className="text-2xl font-semibold text-white">{data.analytics.totalRequests}</span>
            <span className="text-xs text-emerald-400">{data.analytics.successRatePct}% ok</span>
          </div>
          <div className="mt-1 text-xs text-[#8B95A7] tabular-nums">
            {data.analytics.totalFallbacks} fallback switch(es)
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs text-[#8B95A7]">Average Latency</div>
          <div className="mt-1.5 font-mono tabular-nums text-2xl font-semibold text-white">
            {data.analytics.avgLatencyMs > 0 ? `${data.analytics.avgLatencyMs}ms` : '—'}
          </div>
          <div className="mt-1 text-xs text-[#8B95A7] tabular-nums">
            {data.gateway.requestsPerMinute} req/min live
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs text-[#8B95A7]">Tokens Saved (RTK)</div>
          <div className="mt-1.5 font-mono tabular-nums text-2xl font-semibold text-white">
            {data.analytics.totalTokensSaved.toLocaleString()}
          </div>
          <div className="mt-1 text-xs text-[#8B95A7]">
            Mode: {data.settings.tokenCompressionMode}
          </div>
        </div>

        <div className="p-4">
          <div className="text-xs text-[#8B95A7]">Daily API Spend</div>
          <div className="mt-1.5 font-mono tabular-nums text-2xl font-semibold text-emerald-400">
            ₹{data.analytics.totalSpendInr.toFixed(2)}
          </div>
          <div className="mt-1 text-xs text-[#8B95A7]">
            {data.settings.strictZeroCostMode ? 'Strict Zero-Cost Active' : 'Custom Policy'}
          </div>
        </div>
      </div>

      {/* Primary Focal Anchor: Live NEXUS Inference Engine Monitor */}
      <section className="rounded-lg border border-[#232A36] bg-[#141820]">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#232A36] px-5 py-3.5">
          <div>
            <h2 className="text-base font-semibold text-white">NEXUS Inference Engine</h2>
            <p className="text-xs text-[#8B95A7]">
              Persistent multi-model fallback orchestration · Zero-Stop Routing Policy ·{' '}
              <span className={data.gateway.running ? 'text-emerald-400' : 'text-amber-400'}>
                {data.gateway.running ? 'Gateway Active' : 'Gateway Stopped'}
              </span>
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleQuickTest}
              disabled={testingPing}
              className="flex items-center gap-2 rounded-md bg-[#3B82F6] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-[#2563EB] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{testingPing ? 'Testing Route...' : 'Run Live Route Test'}</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('router')}
              className="flex items-center gap-1.5 rounded-md border border-[#2A3342] bg-[#1A202B] px-3.5 py-2 text-xs font-medium text-[#D8DFEA] transition-colors hover:bg-[#222A38] whitespace-nowrap shrink-0"
            >
              <span>Open Full Router</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {pingResult && (
          <div className="border-b border-[#232A36] bg-[#101520] px-5 py-2.5 font-mono text-xs text-[#93C5FD]">
            {pingResult}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-[#232A36]">
          {/* Left: Current Execution & Live Fallback Chain */}
          <div className="lg:col-span-7 p-5 space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pb-4 border-b border-[#232A36]">
              <div>
                <div className="text-xs text-[#8B95A7]">Current Task</div>
                <div className="mt-1 text-sm font-medium text-white truncate">
                  {activeTask ? activeTask.title : 'Idle — Ready for dispatch'}
                </div>
              </div>
              <div>
                <div className="text-xs text-[#8B95A7]">Active Model</div>
                <div className="mt-1 text-sm font-medium text-white truncate">
                  {activeTask?.currentModelDisplay ?? eligibleModels[0]?.displayName ?? 'None'}
                </div>
              </div>
              <div>
                <div className="text-xs text-[#8B95A7]">Active Provider</div>
                <div className="mt-1 text-sm font-medium text-[#D8DFEA] truncate">
                  {activeTask?.currentProviderName ?? eligibleModels[0]?.providerName ?? 'Unconfigured'}
                </div>
              </div>
              <div>
                <div className="text-xs text-[#8B95A7]">Task Progress</div>
                <div className="mt-1 flex items-center gap-2 font-mono tabular-nums text-sm">
                  <span className={statusTextColor(activeTask?.status ?? 'ready')}>
                    {activeTask ? `${activeTask.progressPct}%` : 'Ready'}
                  </span>
                  {activeTask && ['running', 'streaming', 'waiting_cooldown'].includes(activeTask.status) && (
                    <button
                      type="button"
                      onClick={() => handleCancelTask(activeTask.id)}
                      className="text-xs text-red-400 hover:text-red-300"
                      title="Cancel task"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-2.5">
                <h3 className="text-xs font-medium text-[#9AA4B2]">
                  Dynamic Fallback Sequence ({data.settings.defaultRoutingStrategy.replace('_', ' ')})
                </h3>
                <span className="font-mono text-xs tabular-nums text-[#64748B]">
                  {eligibleModels.length} ready · {exhaustedModels.length} suspended
                </span>
              </div>

              <div className="divide-y divide-[#1E2430] border-t border-[#1E2430]">
                {data.fallbackChainPreview.slice(0, 7).map((item, idx) => (
                  <div
                    key={item.modelKey}
                    className="flex items-center justify-between gap-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-5 font-mono tabular-nums text-[#64748B]">{idx + 1}.</span>
                      <span className="font-medium text-[#E6EAF2] truncate">{item.displayName}</span>
                      <span className="text-[#64748B] hidden sm:inline">·</span>
                      <span className="text-[#8B95A7] truncate hidden sm:inline">{item.providerName}</span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
                      <span className="text-[#64748B]">Score {item.totalScore.toFixed(1)}</span>
                      <span className={statusTextColor(item.status)}>
                        {item.status === 'ready' && idx === 0
                          ? 'Primary'
                          : item.status === 'cooldown'
                            ? `Cooldown ${item.cooldownRemainingSec}s`
                            : item.status === 'blocked_cost'
                              ? 'Blocked (Paid)'
                              : item.status.replace('_', ' ')}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Right: Live Routing Events Stream */}
          <div className="lg:col-span-5 p-5 flex flex-col">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-xs font-medium text-[#9AA4B2]">Live Routing Events</h3>
              <button
                type="button"
                onClick={onRefresh}
                className="flex items-center gap-1 text-xs text-[#8B95A7] hover:text-white"
              >
                <RefreshCw className="h-3 w-3" />
                <span>Sync</span>
              </button>
            </div>
            {data.routingEvents.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center py-10 text-center">
                <ShieldCheck className="h-6 w-6 text-[#475569] mb-2" />
                <p className="text-xs text-[#8B95A7]">
                  No routing events recorded yet. Run a live route test or start a conversation.
                </p>
              </div>
            ) : (
              <div className="space-y-2 max-h-[290px] overflow-y-auto pr-1">
                {data.routingEvents.slice(0, 14).map((evt) => (
                  <div key={evt.id} className="flex items-start gap-2.5 text-xs leading-relaxed">
                    <span className="font-mono tabular-nums text-[#64748B] shrink-0">
                      {formatTime(evt.timestamp)}
                    </span>
                    <span
                      className={
                        evt.level === 'success'
                          ? 'text-emerald-400'
                          : evt.level === 'warn'
                            ? 'text-amber-400'
                            : evt.level === 'error'
                              ? 'text-red-400'
                              : 'text-[#CBD5E1]'
                      }
                    >
                      {evt.message}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Real Database Telemetry Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-lg border border-[#232A36] bg-[#141820] p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-semibold text-white">Requests by Provider</h3>
              <p className="text-xs text-[#8B95A7]">Measured live request distribution across connected providers</p>
            </div>
            <span className="font-mono text-xs tabular-nums text-[#8B95A7]">
              {data.analytics.totalRequests} total
            </span>
          </div>
          {data.analytics.byProvider.length === 0 ? (
            <div className="flex h-52 flex-col items-center justify-center text-center">
              <p className="text-xs text-[#8B95A7]">No live requests recorded yet.</p>
              <button
                type="button"
                onClick={() => onNavigate('chat')}
                className="mt-3 rounded-md border border-[#2A3342] bg-[#1A202B] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#222A38]"
              >
                Start First Conversation
              </button>
            </div>
          ) : (
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.analytics.byProvider} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                  <CartesianGrid stroke="#1E2430" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="providerName" tick={{ fill: '#8B95A7', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fill: '#8B95A7', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0F1218',
                      border: '1px solid #232A36',
                      borderRadius: '6px',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="requests" name="Requests" fill="#3B82F6" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="fallbacks" name="Fallbacks" fill="#F59E0B" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-lg border border-[#232A36] bg-[#141820] p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-semibold text-white">Measured Request Latency</h3>
              <p className="text-xs text-[#8B95A7]">End-to-end completion latency (ms) across recent requests</p>
            </div>
            <span className="font-mono text-xs tabular-nums text-[#8B95A7]">
              Avg {data.analytics.avgLatencyMs}ms
            </span>
          </div>
          {data.analytics.recentTimeline.length === 0 ? (
            <div className="flex h-52 flex-col items-center justify-center text-center">
              <p className="text-xs text-[#8B95A7]">Latency series populates automatically from real requests.</p>
              <button
                type="button"
                onClick={handleQuickTest}
                className="mt-3 rounded-md border border-[#2A3342] bg-[#1A202B] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#222A38]"
              >
                Ping Primary Endpoint
              </button>
            </div>
          ) : (
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={data.analytics.recentTimeline} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                  <CartesianGrid stroke="#1E2430" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="label" tick={{ fill: '#8B95A7', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fill: '#8B95A7', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0F1218',
                      border: '1px solid #232A36',
                      borderRadius: '6px',
                      fontSize: '12px',
                    }}
                  />
                  <Line
                    type="monotone"
                    dataKey="latencyMs"
                    name="Latency (ms)"
                    stroke="#10B981"
                    strokeWidth={2}
                    dot={{ r: 3, fill: '#10B981' }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
