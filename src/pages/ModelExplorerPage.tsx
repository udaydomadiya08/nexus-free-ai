import { ArrowUpDown, Pin, Play, Search, Star } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../lib/api';
import { BootstrapPayload, EconomicClassification, ModelDefinition } from '../shared/types';

interface ModelExplorerPageProps {
  data: BootstrapPayload;
  onRefresh: () => Promise<void>;
}

type FilterKey =
  | 'all'
  | 'free'
  | 'coding'
  | 'reasoning'
  | 'long_context'
  | 'vision'
  | 'tools'
  | 'nvidia'
  | 'local';

type SortKey = 'availability' | 'context' | 'speed' | 'reliability' | 'priority';

function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_048_576).toFixed(0)}M`;
  return `${Math.round(tokens / 1024)}K`;
}

function economicLabel(c: EconomicClassification): { text: string; tone: string } {
  switch (c) {
    case 'permanent_free_tier':
      return { text: 'Permanent Free Tier', tone: 'text-emerald-400' };
    case 'renewable_free_quota':
      return { text: 'Renewable Free Quota', tone: 'text-emerald-400' };
    case 'local_inference':
      return { text: 'Local Zero-Cost', tone: 'text-emerald-400' };
    case 'free_promotional_credits':
      return { text: 'Promotional Credits', tone: 'text-amber-400' };
    case 'subscription_included':
      return { text: 'Subscription Included', tone: 'text-amber-400' };
    case 'paid_api':
      return { text: 'Paid API', tone: 'text-red-400' };
    default:
      return { text: 'Unverified Pricing', tone: 'text-red-400' };
  }
}

export function ModelExplorerPage({ data, onRefresh }: ModelExplorerPageProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterKey>('free');
  const [sortBy, setSortBy] = useState<SortKey>('availability');
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testBanner, setTestBanner] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = data.models.filter((m) => {
      if (q) {
        const hay = `${m.displayName} ${m.modelId} ${m.providerName} ${m.family}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filter === 'free' && !m.freeVerified) return false;
      if (filter === 'coding' && !m.capabilities.coding) return false;
      if (filter === 'reasoning' && !m.capabilities.reasoning) return false;
      if (filter === 'long_context' && m.contextWindow < 128000) return false;
      if (filter === 'vision' && !m.capabilities.vision) return false;
      if (filter === 'tools' && !m.capabilities.toolCalling) return false;
      if (filter === 'nvidia' && m.providerId !== 'nvidia') return false;
      if (filter === 'local' && !m.isLocal) return false;
      return true;
    });

    const rankStatus = (s: ModelDefinition['runtimeStatus']) =>
      s === 'ready' || s === 'active' ? 0 : s === 'cooldown' ? 1 : s === 'unconfigured' ? 2 : 3;

    list.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (sortBy === 'availability') {
        const d = rankStatus(a.runtimeStatus) - rankStatus(b.runtimeStatus);
        if (d !== 0) return d;
        return b.userPriority - a.userPriority;
      }
      if (sortBy === 'context') return b.contextWindow - a.contextWindow;
      if (sortBy === 'speed') return b.speedTier - a.speedTier;
      if (sortBy === 'reliability') return b.reliabilityPct - a.reliabilityPct;
      return b.userPriority - a.userPriority;
    });
    return list;
  }, [data.models, search, filter, sortBy]);

  const comparedModels = data.models.filter((m) => compareIds.includes(m.id));

  const toggleCompare = (id: string) => {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 3) return [...prev.slice(1), id];
      return [...prev, id];
    });
  };

  const handleTestModel = async (model: ModelDefinition) => {
    setTestingId(model.id);
    setTestBanner(null);
    try {
      const res = await api.testModel(model.id);
      setTestBanner(
        `Verified ${res.routedModel} (${res.provider}) in ${res.latencyMs}ms · Reply: "${res.reply}"`,
      );
      await onRefresh();
    } catch (err) {
      setTestBanner(err instanceof Error ? err.message : 'Connectivity test failed');
    } finally {
      setTestingId(null);
    }
  };

  const handleUpdate = async (
    id: string,
    patch: { favorited?: boolean; pinned?: boolean; enabled?: boolean; userPriority?: number },
  ) => {
    try {
      await api.updateModel(id, patch);
      await onRefresh();
    } catch (err) {
      setTestBanner(err instanceof Error ? err.message : 'Policy rejected update');
    }
  };

  const filterButtons: Array<{ key: FilterKey; label: string }> = [
    { key: 'all', label: 'All' },
    { key: 'free', label: 'Verified Free' },
    { key: 'nvidia', label: 'NVIDIA Nemotron' },
    { key: 'coding', label: 'Coding' },
    { key: 'reasoning', label: 'Reasoning' },
    { key: 'long_context', label: 'Long Context' },
    { key: 'vision', label: 'Vision' },
    { key: 'tools', label: 'Tool Calling' },
    { key: 'local', label: 'Local' },
  ];

  return (
    <div className="space-y-6">
      {/* Search, Filter Segmented Bar & Sort */}
      <div className="rounded-lg border border-[#232A36] bg-[#141820] p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search models, providers, families (e.g. Nemotron, Gemini, Codestral, DeepSeek)..."
              className="w-full rounded-md border border-[#2A3342] bg-[#0B0D11] py-2 pl-9 pr-3 text-xs text-white placeholder-[#64748B] focus:border-[#3B82F6] focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-2 text-xs">
            <ArrowUpDown className="h-3.5 w-3.5 text-[#8B95A7]" />
            <span className="text-[#8B95A7]">Sort:</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              className="rounded-md border border-[#2A3342] bg-[#1A202B] px-2.5 py-1.5 text-xs text-white focus:outline-none"
            >
              <option value="availability">Availability</option>
              <option value="context">Context Window</option>
              <option value="speed">Inference Speed</option>
              <option value="reliability">Reliability</option>
              <option value="priority">User Priority</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {filterButtons.map((b) => (
            <button
              key={b.key}
              type="button"
              onClick={() => setFilter(b.key)}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                filter === b.key
                  ? 'bg-[#3B82F6] text-white'
                  : 'bg-[#1A202B] text-[#9AA4B2] hover:text-white'
              }`}
            >
              {b.label}
            </button>
          ))}
        </div>

        {testBanner && (
          <div className="rounded border border-[#2A3342] bg-[#0F131B] px-3 py-2 font-mono text-xs text-[#93C5FD]">
            {testBanner}
          </div>
        )}
      </div>

      {/* Side-by-Side Comparison Matrix (when 2+ models selected) */}
      {comparedModels.length > 0 && (
        <section className="rounded-lg border border-[#232A36] bg-[#141820] p-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-white">
              Model Comparison ({comparedModels.length}/3 selected)
            </h3>
            <button
              type="button"
              onClick={() => setCompareIds([])}
              className="text-xs text-[#8B95A7] hover:text-white"
            >
              Clear comparison
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 divide-y md:divide-y-0 md:divide-x divide-[#232A36]">
            {comparedModels.map((m) => {
              const econ = economicLabel(m.economicClassification);
              return (
                <div key={m.id} className="pt-3 md:pt-0 md:pl-4 first:pl-0 space-y-1.5 text-xs">
                  <div className="font-semibold text-white">{m.displayName}</div>
                  <div className="text-[#8B95A7]">
                    {m.providerName} · {m.version}
                  </div>
                  <div className={econ.tone}>{econ.text}</div>
                  <div className="font-mono tabular-nums text-[#CBD5E1] pt-1">
                    Context: {formatContext(m.contextWindow)} · Max Out: {formatContext(m.maxOutputTokens)}
                  </div>
                  <div className="font-mono tabular-nums text-[#8B95A7]">
                    RPM: {m.rateLimits.rpm ?? 'Unreported'} · RPD: {m.rateLimits.rpd ?? 'Unreported'}
                  </div>
                  <div className="text-[#9AA4B2]">
                    {[
                      m.capabilities.coding && 'Coding',
                      m.capabilities.reasoning && 'Reasoning',
                      m.capabilities.vision && 'Vision',
                      m.capabilities.toolCalling && 'Tools',
                      m.capabilities.streaming && 'Stream',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* High-Density Model Explorer Table */}
      <section className="rounded-lg border border-[#232A36] bg-[#141820] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#232A36] bg-[#11151D] text-xs font-medium text-[#8B95A7]">
                <th className="py-2.5 pl-5 pr-3">Model & Family</th>
                <th className="py-2.5 px-3">Economic Tier</th>
                <th className="py-2.5 px-3">Capabilities</th>
                <th className="py-2.5 px-3 text-right">Context</th>
                <th className="py-2.5 px-3 text-right">Rate Limits</th>
                <th className="py-2.5 px-3">Availability</th>
                <th className="py-2.5 px-3 text-right">Priority</th>
                <th className="py-2.5 pl-3 pr-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E2430] text-xs">
              {filtered.map((m) => {
                const econ = economicLabel(m.economicClassification);
                const caps = [
                  m.capabilities.coding && 'Coding',
                  m.capabilities.reasoning && 'Reasoning',
                  m.capabilities.vision && 'Vision',
                  m.capabilities.toolCalling && 'Tools',
                ].filter(Boolean);
                const isComparing = compareIds.includes(m.id);

                return (
                  <tr key={m.id} className="hover:bg-[#191F2A] transition-colors">
                    <td className="py-3 pl-5 pr-3">
                      <div className="font-medium text-white">{m.displayName}</div>
                      <div className="text-[11px] text-[#8B95A7]">
                        {m.providerName} · <span className="font-mono">{m.modelId}</span>
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className={`font-medium ${econ.tone}`}>{econ.text}</div>
                      <div className="font-mono tabular-nums text-[11px] text-[#64748B]">
                        {m.inputCostPer1M === 0
                          ? '$0 / 1M tokens'
                          : m.inputCostPer1M !== null
                            ? `$${m.inputCostPer1M} in / $${m.outputCostPer1M} out`
                            : 'Pricing unreported'}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-[#CBD5E1]">
                      {caps.length > 0 ? caps.join(' · ') : 'General Text'}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-[#E2E8F0]">
                      {formatContext(m.contextWindow)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-[#8B95A7]">
                      {m.rateLimits.rpm ? `${m.rateLimits.rpm} RPM` : 'Unreported'}
                      {m.rateLimits.rpd ? ` · ${m.rateLimits.rpd}/d` : ''}
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className={
                          m.runtimeStatus === 'ready' || m.runtimeStatus === 'active'
                            ? 'text-emerald-400 font-medium'
                            : m.runtimeStatus === 'cooldown'
                              ? 'text-amber-400 font-medium'
                              : m.runtimeStatus === 'blocked_cost' || m.runtimeStatus === 'circuit_open'
                                ? 'text-red-400 font-medium'
                                : 'text-[#8B95A7]'
                        }
                      >
                        {m.runtimeStatus === 'blocked_cost'
                          ? 'Blocked (Paid)'
                          : m.runtimeStatus.replace('_', ' ')}
                      </span>
                      {m.avgLatencyMs !== null && (
                        <div className="font-mono tabular-nums text-[11px] text-[#64748B]">
                          {m.avgLatencyMs}ms avg
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums">
                      <select
                        aria-label={`Priority for ${m.displayName}`}
                        value={m.userPriority}
                        onChange={(e) => void handleUpdate(m.id, { userPriority: Number(e.target.value) })}
                        className="rounded border border-[#2A3342] bg-[#1A202B] px-1.5 py-1 text-[11px] text-white focus:outline-none"
                      >
                        {[10, 5, 2, 0, -2, -5, -10].map((v) => (
                          <option key={v} value={v}>
                            {v > 0 ? `+${v}` : v}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-3 pl-3 pr-5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleUpdate(m.id, { favorited: !m.favorited })}
                          className={`p-1.5 rounded hover:bg-[#232B3A] ${
                            m.favorited ? 'text-amber-400' : 'text-[#64748B]'
                          }`}
                          title="Favorite model"
                        >
                          <Star className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleUpdate(m.id, { pinned: !m.pinned })}
                          className={`p-1.5 rounded hover:bg-[#232B3A] ${
                            m.pinned ? 'text-[#60A5FA]' : 'text-[#64748B]'
                          }`}
                          title="Pin preferred model"
                        >
                          <Pin className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleCompare(m.id)}
                          className={`rounded px-2 py-1 text-[11px] font-medium whitespace-nowrap ${
                            isComparing
                              ? 'bg-[#3B82F6] text-white'
                              : 'bg-[#1A202B] text-[#9AA4B2] hover:text-white'
                          }`}
                        >
                          {isComparing ? 'Comparing' : 'Compare'}
                        </button>
                        <button
                          type="button"
                          disabled={testingId === m.id || m.runtimeStatus === 'blocked_cost' || m.runtimeStatus === 'unconfigured' || m.runtimeStatus === 'offline'}
                          onClick={() => void handleTestModel(m)}
                          className="inline-flex items-center gap-1 rounded bg-[#1A202B] px-2 py-1 text-[11px] font-medium text-white hover:bg-[#252F42] disabled:opacity-35 whitespace-nowrap"
                        >
                          <Play className="h-3 w-3" />
                          <span>{testingId === m.id ? 'Testing' : 'Test'}</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
