import { Cpu, ExternalLink, RefreshCw, RotateCcw, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { BootstrapPayload } from '../shared/types';

interface ProvidersPageProps {
  data: BootstrapPayload;
  mode: 'providers' | 'local';
  onRefresh: () => Promise<void>;
}

export function ProvidersPage({ data, mode, onRefresh }: ProvidersPageProps) {
  const [discovering, setDiscovering] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const handleDiscover = async () => {
    setDiscovering(true);
    setStatusMessage(null);
    try {
      const res = await api.discoverProviders();
      setStatusMessage(
        `Discovery finished: ${res.discoveredRemote} verified remote model(s) · Ollama ${
          res.localOnline.ollama ? 'Online' : 'Offline'
        } · LM Studio ${res.localOnline.lmStudio ? 'Online' : 'Offline'}`,
      );
      await onRefresh();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Discovery failed');
    } finally {
      setDiscovering(false);
    }
  };

  const handleToggleProvider = async (providerId: string, enabled: boolean) => {
    await api.updateProviderPolicy(providerId, { enabled });
    await onRefresh();
  };

  const handleResetBreaker = async (providerId: string) => {
    await api.updateProviderPolicy(providerId, { resetCircuitBreaker: true });
    await onRefresh();
  };

  if (mode === 'local') {
    const localModels = data.models.filter((m) => m.isLocal);
    const localProviders = data.providers.filter((p) => p.protocol === 'ollama' || p.protocol === 'lmstudio');

    return (
      <div className="space-y-6">
        <section className="rounded-lg border border-[#232A36] bg-[#141820] p-5">
          <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#232A36]">
            <div>
              <h2 className="text-base font-semibold text-white">Local Inference Engine (Ollama & LM Studio)</h2>
              <p className="mt-0.5 text-xs text-[#8B95A7]">
                Zero-cost offline fallback endpoints · Sized for Apple Silicon M1 (8 GB Unified Memory)
              </p>
            </div>
            <button
              type="button"
              onClick={handleDiscover}
              disabled={discovering}
              className="flex items-center gap-1.5 rounded-md bg-[#3B82F6] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#2563EB] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${discovering ? 'animate-spin' : ''}`} />
              <span>{discovering ? 'Probing Localhost...' : 'Probe Local Servers'}</span>
            </button>
          </div>

          {statusMessage && (
            <div className="mt-4 rounded border border-[#2A3342] bg-[#0F131B] px-3 py-2 font-mono text-xs text-[#93C5FD]">
              {statusMessage}
            </div>
          )}

          <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
            {localProviders.map((lp) => {
              const online = lp.accounts[0]?.configured;
              return (
                <div key={lp.id} className="rounded-md border border-[#232A36] bg-[#10141C] p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-white">{lp.name}</span>
                    <span className={`font-mono text-xs ${online ? 'text-emerald-400' : 'text-[#8B95A7]'}`}>
                      {online ? 'Running on Localhost' : 'Not Detected'}
                    </span>
                  </div>
                  <div className="font-mono text-xs text-[#93C5FD]">{lp.baseUrl}</div>
                  <p className="text-xs text-[#8B95A7]">{lp.freeTierSummary}</p>
                </div>
              );
            })}
          </div>
        </section>

        <section className="rounded-lg border border-[#232A36] bg-[#141820] overflow-hidden">
          <div className="border-b border-[#232A36] px-5 py-3.5">
            <h3 className="text-sm font-semibold text-white">
              Recommended 8 GB Apple Silicon Quantized Models
            </h3>
            <p className="text-xs text-[#8B95A7]">
              Models exceeding 5.2 GB are flagged so 8 GB unified memory stays responsive alongside your IDE. Pull models explicitly via CLI (`ollama pull &lt;model&gt;`).
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#232A36] bg-[#11151D] text-xs font-medium text-[#8B95A7]">
                  <th className="py-2.5 pl-5 pr-3">Model</th>
                  <th className="py-2.5 px-3">Quantization</th>
                  <th className="py-2.5 px-3 text-right">Disk Size</th>
                  <th className="py-2.5 px-3 text-right">Min RAM</th>
                  <th className="py-2.5 px-3">M1 8 GB Safety</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 pl-3 pr-5 text-right">CLI Pull Command</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2430] text-xs">
                {localModels.map((m) => (
                  <tr key={m.id} className="hover:bg-[#191F2A]">
                    <td className="py-3 pl-5 pr-3">
                      <div className="font-medium text-white">{m.displayName}</div>
                      <div className="font-mono text-[11px] text-[#8B95A7]">{m.modelId}</div>
                    </td>
                    <td className="py-3 px-3 font-mono text-[#CBD5E1]">{m.localMeta?.quantization ?? 'Q4_K_M'}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-[#E2E8F0]">
                      {m.localMeta?.sizeGb ?? '—'} GB
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-[#8B95A7]">
                      {m.localMeta?.minRamGb ?? 8} GB
                    </td>
                    <td className="py-3 px-3">
                      <span className={m.localMeta?.appleSilicon8GbSafe ? 'text-emerald-400' : 'text-amber-400'}>
                        {m.localMeta?.appleSilicon8GbSafe ? 'Safe for 8 GB M1' : 'Requires 16 GB+'}
                      </span>
                    </td>
                    <td className="py-3 px-3">
                      <span className={m.localMeta?.installed ? 'text-emerald-400 font-medium' : 'text-[#8B95A7]'}>
                        {m.localMeta?.installed ? 'Installed & Ready' : 'Not Installed'}
                      </span>
                    </td>
                    <td className="py-3 pl-3 pr-5 text-right font-mono text-[11px] text-[#93C5FD]">
                      ollama pull {m.modelId}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    );
  }

  const remoteProviders = data.providers.filter((p) => p.protocol !== 'ollama' && p.protocol !== 'lmstudio');

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-[#232A36] bg-[#141820] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-white">
              Provider Registry & Multi-Account Credential Status
            </h2>
            <p className="mt-1 text-xs text-[#8B95A7] max-w-3xl leading-relaxed">
              Credentials stay strictly on the server via environment secrets (never stored in browser state or plaintext database fields). Configure additional free-tier providers in{' '}
              <span className="font-medium text-white">Settings &gt; Secrets</span> using the variable names below, then click Refresh Catalog.
            </p>
          </div>
          <button
            type="button"
            onClick={handleDiscover}
            disabled={discovering}
            className="flex items-center gap-1.5 rounded-md bg-[#3B82F6] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#2563EB] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${discovering ? 'animate-spin' : ''}`} />
            <span>{discovering ? 'Refreshing Catalog...' : 'Refresh Provider Catalog'}</span>
          </button>
        </div>

        {statusMessage && (
          <div className="mt-4 rounded border border-[#2A3342] bg-[#0F131B] px-3 py-2 font-mono text-xs text-[#93C5FD]">
            {statusMessage}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {remoteProviders.map((provider) => {
          const configuredCount = provider.accounts.filter((a) => a.configured).length;
          const providerModels = data.models.filter((m) => m.providerId === provider.id);

          return (
            <div
              key={provider.id}
              className="rounded-lg border border-[#232A36] bg-[#141820] p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-white">{provider.name}</h3>
                      <span className="text-xs text-[#64748B]">·</span>
                      <span
                        className={`text-xs font-medium ${
                          configuredCount > 0 ? 'text-emerald-400' : 'text-[#8B95A7]'
                        }`}
                      >
                        {configuredCount > 0 ? `${configuredCount} Account(s) Active` : 'Secret Not Set'}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#8B95A7] leading-relaxed">{provider.freeTierSummary}</p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {provider.circuitBreaker !== 'closed' && (
                      <button
                        type="button"
                        onClick={() => void handleResetBreaker(provider.id)}
                        className="flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-300 hover:bg-amber-500/20"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>Reset Breaker</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleToggleProvider(provider.id, !provider.enabled)}
                      className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                        provider.enabled
                          ? 'bg-[#1E2534] text-white hover:bg-[#263042]'
                          : 'bg-[#10141C] text-[#64748B] hover:text-white'
                      }`}
                    >
                      {provider.enabled ? 'Enabled' : 'Disabled'}
                    </button>
                  </div>
                </div>

                {/* Unboxed Metadata Line */}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono tabular-nums text-[#8B95A7]">
                  <span>Health {provider.healthScore}%</span>
                  <span>·</span>
                  <span>Breaker: {provider.circuitBreaker}</span>
                  <span>·</span>
                  <span>{providerModels.length} models</span>
                  <span>·</span>
                  <span>Multi-account: {provider.multiAccountPermitted ? 'Permitted' : 'Single'}</span>
                </div>

                {/* Account Slots Table */}
                <div className="divide-y divide-[#1E2430] border-t border-b border-[#1E2430]">
                  {provider.accounts.map((acct) => (
                    <div key={acct.id} className="flex items-center justify-between py-2 text-xs">
                      <div className="min-w-0">
                        <span className="font-mono text-[#E2E8F0]">{acct.envVar}</span>
                        <span className="ml-2 text-[#64748B]">{acct.label}</span>
                      </div>
                      <div className="flex items-center gap-3 font-mono tabular-nums text-[11px] shrink-0">
                        {acct.configured && (
                          <span className="text-[#8B95A7]">
                            {acct.requestsToday} req ·{' '}
                            {acct.estimatedRemainingQuotaPct !== null
                              ? `${acct.estimatedRemainingQuotaPct}% est. quota`
                              : 'quota unreported'}
                          </span>
                        )}
                        <span
                          className={
                            acct.status === 'ready' || acct.status === 'active'
                              ? 'text-emerald-400'
                              : acct.status === 'cooldown' || acct.status === 'quota_exhausted'
                                ? 'text-amber-400'
                                : 'text-[#64748B]'
                          }
                        >
                          {acct.configured ? acct.status.replace('_', ' ') : 'Unset in Secrets'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-[11px] text-[#64748B]">{provider.rateLimitSummary}</span>
                <div className="flex items-center gap-3 shrink-0">
                  <a
                    href={provider.docsUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[#9AA4B2] hover:text-white"
                  >
                    <span>Docs</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                  <a
                    href={provider.apiKeyUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[#60A5FA] hover:text-[#93C5FD]"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>Official Portal</span>
                  </a>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Quick link note for local inference */}
      <div className="rounded-lg border border-[#232A36] bg-[#11151D] p-4 flex items-center gap-3 text-xs text-[#9AA4B2]">
        <Cpu className="h-4 w-4 text-[#60A5FA] shrink-0" />
        <span>
          Multi-account rotation strictly respects each provider&apos;s published terms of service and tracks per-account cooldowns and quotas independently.
        </span>
      </div>
    </div>
  );
}
