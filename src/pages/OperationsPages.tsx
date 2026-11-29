import { Check, Copy, Play, Plus, Power, RotateCw, Trash2 } from 'lucide-react';
import React, { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../lib/api';
import {
  BootstrapPayload,
  PromptTemplate,
  RoutingStrategy,
  TokenCompressionMode,
} from '../shared/types';

// ============================================================================
// 1. AGENT MANAGER
// ============================================================================

export function AgentManagerView({
  data,
  onRefresh,
  onLaunchWorkspace,
}: {
  data: BootstrapPayload;
  onRefresh: () => Promise<void>;
  onLaunchWorkspace: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [systemInstruction, setSystemInstruction] = useState('');
  const [routingStrategy, setRoutingStrategy] = useState<RoutingStrategy>('best_coding');

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !systemInstruction.trim()) return;
    await api.createAgent({
      name: name.trim(),
      role: role.trim() || 'Custom Specialist',
      systemInstruction: systemInstruction.trim(),
      routingStrategy,
    });
    setName('');
    setRole('');
    setSystemInstruction('');
    setCreating(false);
    await onRefresh();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#232A36] bg-[#141820] p-5">
        <div>
          <h2 className="text-base font-semibold text-white">Specialized AI Agents ({data.agents.length})</h2>
          <p className="mt-0.5 text-xs text-[#8B95A7]">
            Task-routed coding and reasoning specialists with scoped workspace tool permissions and approval gates.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onLaunchWorkspace}
            className="rounded-md border border-[#2A3342] bg-[#1A202B] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#242D3E] whitespace-nowrap shrink-0"
          >
            Open Coding Workspace
          </button>
          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="flex items-center gap-1.5 rounded-md bg-[#3B82F6] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#2563EB] whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New Agent</span>
          </button>
        </div>
      </div>

      {creating && (
        <form
          onSubmit={handleCreate}
          className="rounded-lg border border-[#232A36] bg-[#141820] p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-white">Create Custom Agent</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Agent Name (e.g. Performance Engineer)"
              className="rounded-md border border-[#2A3342] bg-[#0B0D11] px-3 py-2 text-xs text-white focus:border-[#3B82F6] focus:outline-none"
            />
            <input
              value={role}
              onChange={(e) => setRole(e.target.value)}
              placeholder="Role (e.g. Profiling & Memory Optimization)"
              className="rounded-md border border-[#2A3342] bg-[#0B0D11] px-3 py-2 text-xs text-white focus:border-[#3B82F6] focus:outline-none"
            />
            <select
              value={routingStrategy}
              onChange={(e) => setRoutingStrategy(e.target.value as RoutingStrategy)}
              className="rounded-md border border-[#2A3342] bg-[#0B0D11] px-3 py-2 text-xs text-white focus:outline-none"
            >
              <option value="best_coding">Strategy: Best Free Coding</option>
              <option value="best_reasoning">Strategy: Best Reasoning</option>
              <option value="highest_context">Strategy: Highest Context</option>
              <option value="fastest">Strategy: Fastest</option>
              <option value="balanced">Strategy: Balanced</option>
            </select>
          </div>
          <textarea
            required
            rows={3}
            value={systemInstruction}
            onChange={(e) => setSystemInstruction(e.target.value)}
            placeholder="Dedicated system instructions..."
            className="w-full rounded-md border border-[#2A3342] bg-[#0B0D11] p-3 text-xs text-white focus:border-[#3B82F6] focus:outline-none"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setCreating(false)}
              className="rounded-md border border-[#2A3342] bg-[#1A202B] px-3.5 py-2 text-xs text-[#CBD5E1]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-md bg-[#3B82F6] px-4 py-2 text-xs font-medium text-white hover:bg-[#2563EB]"
            >
              Save Agent
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {data.agents.map((agent) => (
          <div
            key={agent.id}
            className="rounded-lg border border-[#232A36] bg-[#141820] p-4 flex flex-col justify-between gap-3"
          >
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">{agent.name}</h3>
                  <div className="text-xs text-[#8B95A7]">{agent.role}</div>
                </div>
                <span className="font-mono text-[11px] text-[#60A5FA] shrink-0">
                  {agent.routingStrategy.replace('_', ' ')}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-[#CBD5E1]">{agent.description}</p>
              <div className="pt-1 font-mono text-[11px] text-[#64748B]">
                Tools: {agent.allowedTools.join(' · ')}
              </div>
            </div>

            <div className="flex items-center justify-between pt-3 border-t border-[#1E2430] text-xs">
              <label className="flex items-center gap-2 text-[#9AA4B2] cursor-pointer">
                <input
                  type="checkbox"
                  checked={agent.requireApprovalForWrites}
                  onChange={(e) =>
                    void api.updateAgent(agent.id, { requireApprovalForWrites: e.target.checked }).then(onRefresh)
                  }
                  className="rounded border-[#2A3342] bg-[#0B0D11]"
                />
                <span>Approve Writes</span>
              </label>
              <span className="font-mono tabular-nums text-[11px] text-[#64748B]">
                Max {agent.maxIterations} steps
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ============================================================================
// 2. USAGE & QUOTA INTELLIGENCE
// ============================================================================

export function UsageQuotasView({ data }: { data: BootstrapPayload }) {
  const { analytics, requestLogs } = data;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-5 border border-[#232A36] bg-[#141820] rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-[#232A36]">
        <div className="p-4">
          <div className="text-xs text-[#8B95A7]">Provider-Reported Tokens</div>
          <div className="mt-1 font-mono tabular-nums text-xl font-semibold text-white">
            {analytics.totalReportedTokens.toLocaleString()}
          </div>
          <div className="text-[11px] text-[#64748B]">Measured from API usage headers</div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#8B95A7]">Estimated Tokens</div>
          <div className="mt-1 font-mono tabular-nums text-xl font-semibold text-[#CBD5E1]">
            {analytics.totalEstimatedTokens.toLocaleString()}
          </div>
          <div className="text-[11px] text-[#64748B]">Heuristic when unreported</div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#8B95A7]">Tokens Saved (RTK)</div>
          <div className="mt-1 font-mono tabular-nums text-xl font-semibold text-emerald-400">
            {analytics.totalTokensSaved.toLocaleString()}
          </div>
          <div className="text-[11px] text-[#64748B]">Estimated pre-request compression</div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#8B95A7]">Fallback Recoveries</div>
          <div className="mt-1 font-mono tabular-nums text-xl font-semibold text-amber-400">
            {analytics.totalFallbacks}
          </div>
          <div className="text-[11px] text-[#64748B]">Zero-stop switches</div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#8B95A7]">Cumulative Cost</div>
          <div className="mt-1 font-mono tabular-nums text-xl font-semibold text-emerald-400">
            ₹{analytics.totalSpendInr.toFixed(2)}
          </div>
          <div className="text-[11px] text-[#64748B]">Cap: ₹{data.settings.maxDailySpendInr}/day</div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-lg border border-[#232A36] bg-[#141820] p-5">
          <h3 className="text-sm font-semibold text-white mb-4">Tokens & Requests by Model</h3>
          {analytics.byModel.length === 0 ? (
            <p className="py-12 text-center text-xs text-[#8B95A7]">
              No requests logged yet. Usage breakdown populates from live calls.
            </p>
          ) : (
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={analytics.byModel} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                  <CartesianGrid stroke="#1E2430" strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="modelId" tick={{ fill: '#8B95A7', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fill: '#8B95A7', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0F1218',
                      border: '1px solid #232A36',
                      borderRadius: '6px',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="tokens" name="Tokens" fill="#3B82F6" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        <section className="rounded-lg border border-[#232A36] bg-[#141820] overflow-hidden">
          <div className="border-b border-[#232A36] px-5 py-3.5">
            <h3 className="text-sm font-semibold text-white">Recent Request Inspector</h3>
          </div>
          <div className="max-h-64 overflow-y-auto">
            {requestLogs.length === 0 ? (
              <p className="py-12 text-center text-xs text-[#8B95A7]">No API calls logged yet.</p>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#232A36] bg-[#11151D] text-[#8B95A7]">
                    <th className="py-2 pl-4 pr-2">Model</th>
                    <th className="py-2 px-2">Source</th>
                    <th className="py-2 px-2 text-right">Status</th>
                    <th className="py-2 px-2 text-right">Tokens</th>
                    <th className="py-2 pl-2 pr-4 text-right">Latency</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E2430] font-mono tabular-nums">
                  {requestLogs.slice(0, 30).map((r) => (
                    <tr key={r.id}>
                      <td className="py-2 pl-4 pr-2 text-white truncate max-w-[160px]">{r.modelId}</td>
                      <td className="py-2 px-2 text-[#8B95A7]">{r.source}</td>
                      <td className={`py-2 px-2 text-right ${r.success ? 'text-emerald-400' : 'text-red-400'}`}>
                        {r.statusCode}
                      </td>
                      <td className="py-2 px-2 text-right text-[#CBD5E1]">
                        {r.inputTokens + r.outputTokens}
                        <span className="text-[#64748B] ml-1">
                          ({r.tokenSource === 'provider_reported' ? 'rep' : 'est'})
                        </span>
                      </td>
                      <td className="py-2 pl-2 pr-4 text-right text-[#8B95A7]">{r.latencyMs}ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

// ============================================================================
// 3. GATEWAY CONTROL CENTER & EXTERNAL TOOL INTEGRATIONS
// ============================================================================

export function IntegrationsGatewayView({
  data,
  onRefresh,
}: {
  data: BootstrapPayload;
  onRefresh: () => Promise<void>;
}) {
  const [selectedClient, setSelectedClient] = useState<
    'claude_code' | 'codex' | 'cursor' | 'cline' | 'aider' | 'curl'
  >('claude_code');
  const [copied, setCopied] = useState(false);
  const [healthResponse, setHealthResponse] = useState<string | null>(null);

  const openAiUrl = data.gateway.baseUrlOpenAI;
  const localKey = data.settings.gatewayLocalKey;

  const snippets: Record<typeof selectedClient, { title: string; protocol: string; code: string }> = {
    claude_code: {
      title: 'Claude Code (Anthropic Messages Compatibility)',
      protocol: 'Anthropic Messages API (/v1/messages)',
      code: `# Uses NEXUS Anthropic-compatible bridge (routes across free models)
export ANTHROPIC_BASE_URL="${openAiUrl.replace(/\/v1$/, '')}"
export ANTHROPIC_API_KEY="${localKey}"
export ANTHROPIC_MODEL="nexus-coding"
claude`,
    },
    codex: {
      title: 'OpenAI Codex CLI',
      protocol: 'OpenAI Chat Completions (/v1/chat/completions)',
      code: `export OPENAI_BASE_URL="${openAiUrl}"
export OPENAI_API_KEY="${localKey}"
codex --model nexus-coding`,
    },
    cursor: {
      title: 'Cursor IDE Custom OpenAI Endpoint',
      protocol: 'OpenAI Compatible (/v1)',
      code: `Settings -> Models -> OpenAI API Key Override:
Base URL: ${openAiUrl}
API Key:  ${localKey}
Model:    nexus-auto`,
    },
    cline: {
      title: 'Cline / Roo Code / Continue',
      protocol: 'OpenAI Compatible (/v1)',
      code: JSON.stringify(
        {
          provider: 'openai-compatible',
          baseUrl: openAiUrl,
          apiKey: localKey,
          model: 'nexus-coding',
        },
        null,
        2,
      ),
    },
    aider: {
      title: 'Aider CLI',
      protocol: 'OpenAI Compatible (/v1)',
      code: `OPENAI_API_BASE="${openAiUrl}" \\
OPENAI_API_KEY="${localKey}" \\
aider --model openai/nexus-coding`,
    },
    curl: {
      title: 'Direct cURL Verification',
      protocol: 'OpenAI Streaming Chat Completions',
      code: `curl -X POST "${openAiUrl}/chat/completions" \\
  -H "Authorization: Bearer ${localKey}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "nexus-auto",
    "messages": [{"role": "user", "content": "Hello from external client"}]
  }'`,
    },
  };

  const handleCopy = () => {
    void navigator.clipboard.writeText(snippets[selectedClient].code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleTestGatewayHealth = async () => {
    try {
      const res = await fetch('/v1/health');
      const json = await res.json();
      setHealthResponse(JSON.stringify(json, null, 2));
    } catch (err) {
      setHealthResponse(err instanceof Error ? err.message : 'Health probe failed');
    }
  };

  return (
    <div className="space-y-6">
      {/* Gateway Control Panel */}
      <section className="rounded-lg border border-[#232A36] bg-[#141820] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-white">Local OpenAI & Anthropic Gateway Control Center</h2>
            <p className="mt-0.5 text-xs text-[#8B95A7]">
              Status:{' '}
              <span className={data.gateway.running ? 'text-emerald-400 font-medium' : 'text-red-400 font-medium'}>
                {data.gateway.running ? 'Listening' : 'Stopped'}
              </span>{' '}
              · Uptime <span className="font-mono tabular-nums">{data.gateway.uptimeSec}s</span> ·{' '}
              <span className="font-mono tabular-nums">{data.gateway.requestsPerMinute} RPM</span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleTestGatewayHealth}
              className="flex items-center gap-1.5 rounded-md border border-[#2A3342] bg-[#1A202B] px-3 py-2 text-xs font-medium text-white hover:bg-[#242D3E] whitespace-nowrap shrink-0"
            >
              <Play className="h-3.5 w-3.5 text-emerald-400" />
              <span>Test /v1/health</span>
            </button>
            <button
              type="button"
              onClick={() => void api.rotateGatewayKey().then(onRefresh)}
              className="flex items-center gap-1.5 rounded-md border border-[#2A3342] bg-[#1A202B] px-3 py-2 text-xs font-medium text-white hover:bg-[#242D3E] whitespace-nowrap shrink-0"
            >
              <RotateCw className="h-3.5 w-3.5" />
              <span>Rotate Local Key</span>
            </button>
            <button
              type="button"
              onClick={() => void api.updateSettings({ gatewayEnabled: !data.gateway.running }).then(onRefresh)}
              className={`flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-medium text-white whitespace-nowrap shrink-0 ${
                data.gateway.running ? 'bg-red-600 hover:bg-red-500' : 'bg-emerald-600 hover:bg-emerald-500'
              }`}
            >
              <Power className="h-3.5 w-3.5" />
              <span>{data.gateway.running ? 'Stop Gateway' : 'Start Gateway'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 border-t border-[#232A36] pt-4 text-xs">
          <div>
            <div className="text-[#8B95A7]">OpenAI-Compatible Endpoint</div>
            <div className="mt-1 font-mono text-[#93C5FD] break-all">{openAiUrl}</div>
          </div>
          <div>
            <div className="text-[#8B95A7]">Anthropic Messages Endpoint</div>
            <div className="mt-1 font-mono text-[#93C5FD] break-all">{data.gateway.baseUrlAnthropic}</div>
          </div>
          <div>
            <div className="text-[#8B95A7]">Local Gateway Bearer Key</div>
            <div className="mt-1 font-mono text-white break-all">{localKey}</div>
          </div>
        </div>

        {healthResponse && (
          <pre className="rounded border border-[#232A36] bg-[#0B0D11] p-3 font-mono text-xs text-emerald-300 overflow-x-auto">
            {healthResponse}
          </pre>
        )}
      </section>

      {/* External Coding Tool Configuration Generators */}
      <section className="rounded-lg border border-[#232A36] bg-[#141820] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#232A36] px-5 py-3.5">
          <div>
            <h3 className="text-sm font-semibold text-white">External Tool Integration Profiles</h3>
            <p className="text-xs text-[#8B95A7]">
              Connect external coding agents without overwriting existing user configurations automatically.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'claude_code', label: 'Claude Code' },
                { id: 'codex', label: 'Codex CLI' },
                { id: 'cursor', label: 'Cursor' },
                { id: 'cline', label: 'Cline / Roo' },
                { id: 'aider', label: 'Aider' },
                { id: 'curl', label: 'cURL' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelectedClient(item.id)}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                  selectedClient === item.id
                    ? 'bg-[#3B82F6] text-white'
                    : 'bg-[#1A202B] text-[#9AA4B2] hover:text-white'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-sm font-medium text-white">{snippets[selectedClient].title}</div>
              <div className="text-xs text-[#8B95A7]">{snippets[selectedClient].protocol}</div>
            </div>
            <button
              type="button"
              onClick={handleCopy}
              className="flex items-center gap-1.5 rounded-md border border-[#2A3342] bg-[#1A202B] px-3 py-1.5 text-xs text-white hover:bg-[#242D3E] whitespace-nowrap shrink-0"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied ? 'Copied' : 'Copy Config'}</span>
            </button>
          </div>
          <pre className="rounded-md border border-[#232A36] bg-[#0B0D11] p-4 font-mono text-xs leading-relaxed text-[#E2E8F0] overflow-x-auto">
            {snippets[selectedClient].code}
          </pre>
        </div>
      </section>
    </div>
  );
}

// ============================================================================
// 4. PROMPT LIBRARY
// ============================================================================

export function PromptLibraryView({
  data,
  onRefresh,
  onUsePrompt,
}: {
  data: BootstrapPayload;
  onRefresh: () => Promise<void>;
  onUsePrompt: (content: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<PromptTemplate['category']>('Architecture');
  const [content, setContent] = useState('');

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    await api.createPrompt({
      title: title.trim(),
      category,
      content: content.trim(),
      recommendedStrategy: 'best_reasoning',
    });
    setTitle('');
    setContent('');
    await onRefresh();
  };

  return (
    <div className="space-y-6">
      <form onSubmit={handleAdd} className="rounded-lg border border-[#232A36] bg-[#141820] p-5 space-y-3">
        <h2 className="text-sm font-semibold text-white">Save Reusable Developer Prompt</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <input
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Prompt Title"
            className="md:col-span-2 rounded-md border border-[#2A3342] bg-[#0B0D11] px-3 py-2 text-xs text-white focus:border-[#3B82F6] focus:outline-none"
          />
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as PromptTemplate['category'])}
            className="rounded-md border border-[#2A3342] bg-[#0B0D11] px-3 py-2 text-xs text-white focus:outline-none"
          >
            {(['Architecture', 'Debugging', 'Refactoring', 'Testing', 'Security', 'General'] as const).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <textarea
          required
          rows={3}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="Write prompt template..."
          className="w-full rounded-md border border-[#2A3342] bg-[#0B0D11] p-3 text-xs text-white focus:border-[#3B82F6] focus:outline-none"
        />
        <div className="flex justify-end">
          <button
            type="submit"
            className="rounded-md bg-[#3B82F6] px-4 py-2 text-xs font-medium text-white hover:bg-[#2563EB]"
          >
            Save Prompt
          </button>
        </div>
      </form>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {data.prompts.map((p) => (
          <div
            key={p.id}
            className="rounded-lg border border-[#232A36] bg-[#141820] p-4 flex flex-col justify-between gap-3"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-white">{p.title}</h3>
                <span className="text-xs text-[#8B95A7]">{p.category}</span>
              </div>
              <p className="text-xs leading-relaxed text-[#CBD5E1]">{p.content}</p>
            </div>
            <div className="flex items-center justify-between pt-3 border-t border-[#1E2430]">
              <button
                type="button"
                onClick={() => onUsePrompt(p.content)}
                className="rounded bg-[#1A202B] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#252E40]"
              >
                Open in Conversations
              </button>
              <button
                type="button"
                onClick={() => void api.deletePrompt(p.id).then(onRefresh)}
                className="p-1.5 text-[#64748B] hover:text-red-400"
                title="Delete prompt"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ============================================================================
// 5. SETTINGS
// ============================================================================

export function SettingsView({
  data,
  onRefresh,
}: {
  data: BootstrapPayload;
  onRefresh: () => Promise<void>;
}) {
  const s = data.settings;

  const update = async (patch: Partial<typeof s>) => {
    await api.updateSettings(patch);
    await onRefresh();
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <section className="rounded-lg border border-[#232A36] bg-[#141820] divide-y divide-[#232A36]">
        <div className="p-5">
          <h2 className="text-base font-semibold text-white">Economic & Zero-Cost Governance</h2>
          <p className="mt-1 text-xs text-[#8B95A7]">
            Default policy enforces Strict Zero-Cost Mode. Paid and unverified-pricing endpoints are blocked before dispatch and prohibited from fallback chains.
          </p>
        </div>

        <div className="flex items-center justify-between gap-4 p-5">
          <div>
            <div className="text-sm font-medium text-white">Strict Zero-Cost Mode</div>
            <div className="text-xs text-[#8B95A7]">
              Blocks all Paid API and Unknown-cost models; enforces ₹0.00 daily expenditure cap.
            </div>
          </div>
          <button
            type="button"
            onClick={() => void update({ strictZeroCostMode: !s.strictZeroCostMode })}
            className={`rounded-md px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 ${
              s.strictZeroCostMode
                ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                : 'border border-[#2A3342] bg-[#1A202B] text-[#CBD5E1]'
            }`}
          >
            {s.strictZeroCostMode ? 'Strict Zero-Cost: ON' : 'Strict Zero-Cost: OFF'}
          </button>
        </div>

        <div className="flex items-center justify-between gap-4 p-5">
          <div>
            <div className="text-sm font-medium text-white">Token Optimization Engine (RTK Compression)</div>
            <div className="text-xs text-[#8B95A7]">
              Reversibly compacts repeated logs, duplicate turns, and long terminal output before routing.
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {(['safe', 'balanced', 'aggressive'] as TokenCompressionMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => void update({ tokenCompressionMode: mode })}
                className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize whitespace-nowrap ${
                  s.tokenCompressionMode === mode
                    ? 'bg-[#3B82F6] text-white'
                    : 'bg-[#1A202B] text-[#9AA4B2] hover:text-white'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 p-5">
          <div>
            <div className="text-sm font-medium text-white">Local Inference Fallback (Ollama / LM Studio)</div>
            <div className="text-xs text-[#8B95A7]">
              Automatically include locally running quantized models in the fallback pool.
            </div>
          </div>
          <button
            type="button"
            onClick={() => void update({ localInferenceEnabled: !s.localInferenceEnabled })}
            className={`rounded-md px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 ${
              s.localInferenceEnabled
                ? 'bg-[#3B82F6] text-white'
                : 'border border-[#2A3342] bg-[#1A202B] text-[#9AA4B2]'
            }`}
          >
            {s.localInferenceEnabled ? 'Enabled' : 'Disabled'}
          </button>
        </div>
      </section>

      <section className="rounded-lg border border-[#232A36] bg-[#141820] divide-y divide-[#232A36]">
        <div className="p-5">
          <h2 className="text-base font-semibold text-white">Agent Safety & Security Controls</h2>
          <p className="mt-1 text-xs text-[#8B95A7]">
            Workspace file tools are strictly confined inside .nexus-workspace with symlink validation and non-shell test execution.
          </p>
        </div>

        <div className="flex items-center justify-between gap-4 p-5">
          <div>
            <div className="text-sm font-medium text-white">Require Explicit Approval Before File Writes</div>
            <div className="text-xs text-[#8B95A7]">Displays a unified diff preview before writing any file.</div>
          </div>
          <button
            type="button"
            onClick={() => void update({ agentRequireApprovalForWrites: !s.agentRequireApprovalForWrites })}
            className={`rounded-md px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 ${
              s.agentRequireApprovalForWrites
                ? 'bg-[#3B82F6] text-white'
                : 'border border-[#2A3342] bg-[#1A202B] text-[#9AA4B2]'
            }`}
          >
            {s.agentRequireApprovalForWrites ? 'Approval Required' : 'Auto-Apply Writes'}
          </button>
        </div>

        <div className="flex items-center justify-between gap-4 p-5">
          <div>
            <div className="text-sm font-medium text-white">Require Approval for Sandboxed Test Execution</div>
            <div className="text-xs text-[#8B95A7]">Prompts before executing allowlisted test commands.</div>
          </div>
          <button
            type="button"
            onClick={() =>
              void update({ agentRequireApprovalForTerminal: !s.agentRequireApprovalForTerminal })
            }
            className={`rounded-md px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 ${
              s.agentRequireApprovalForTerminal
                ? 'bg-[#3B82F6] text-white'
                : 'border border-[#2A3342] bg-[#1A202B] text-[#9AA4B2]'
            }`}
          >
            {s.agentRequireApprovalForTerminal ? 'Approval Required' : 'Auto-Run Tests'}
          </button>
        </div>

        <div className="flex items-center justify-between gap-4 p-5">
          <div>
            <div className="text-sm font-medium text-white">Require Bearer Authentication on Local Gateway</div>
            <div className="text-xs text-[#8B95A7]">
              Protects /v1/chat/completions, /v1/messages, and /v1/models with constant-time key verification.
            </div>
          </div>
          <button
            type="button"
            onClick={() => void update({ gatewayRequireAuth: !s.gatewayRequireAuth })}
            className={`rounded-md px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 ${
              s.gatewayRequireAuth
                ? 'bg-[#3B82F6] text-white'
                : 'border border-[#2A3342] bg-[#1A202B] text-[#9AA4B2]'
            }`}
          >
            {s.gatewayRequireAuth ? 'Auth Enforced' : 'Auth Disabled'}
          </button>
        </div>
      </section>
    </div>
  );
}
