import {
  Activity,
  BarChart3,
  BookOpen,
  Bot,
  Code2,
  Cpu,
  Download,
  Globe,
  Home,
  MessageSquare,
  Plug,
  RefreshCw,
  Server,
  Settings,
  ShieldCheck,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { api } from './lib/api';
import { ConversationsPage } from './pages/ConversationsPage';
import { HomeDashboard } from './pages/HomeDashboard';
import { LiveRouterPage } from './pages/LiveRouterPage';
import { ModelExplorerPage } from './pages/ModelExplorerPage';
import {
  AgentManagerView,
  IntegrationsGatewayView,
  PromptLibraryView,
  SettingsView,
  UsageQuotasView,
} from './pages/OperationsPages';
import { ProvidersPage } from './pages/ProvidersPage';
import { WorkspacePage } from './pages/WorkspacePage';
import { BootstrapPayload, PersistentTask, RoutingEvent, ToolApprovalRequest } from './shared/types';

type NavTab =
  | 'home'
  | 'workspace'
  | 'chat'
  | 'router'
  | 'models'
  | 'providers'
  | 'local'
  | 'agents'
  | 'usage'
  | 'integrations'
  | 'prompts'
  | 'settings';

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'router', label: 'Intelligent Router', icon: Activity },
  { id: 'workspace', label: 'AI Workspace', icon: Code2 },
  { id: 'chat', label: 'Conversations', icon: MessageSquare },
  { id: 'models', label: 'Model Explorer', icon: Globe },
  { id: 'providers', label: 'Providers', icon: Server },
  { id: 'local', label: 'Local Models', icon: Cpu },
  { id: 'agents', label: 'Agent Manager', icon: Bot },
  { id: 'usage', label: 'Usage & Quotas', icon: BarChart3 },
  { id: 'integrations', label: 'Gateway & Tools', icon: Plug },
  { id: 'prompts', label: 'Prompt Library', icon: BookOpen },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [queuedPrompt, setQueuedPrompt] = useState<string | null>(null);

  const fetchAll = useCallback(async () => {
    try {
      const payload = await api.bootstrap();
      setData(payload);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to connect to NEXUS backend');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAll();
  }, [fetchAll]);

  // Live SSE event stream subscription for real-time routing monitor & approvals
  useEffect(() => {
    const es = new EventSource('/api/events/stream');

    es.addEventListener('routing_event', (e) => {
      try {
        const evt = JSON.parse((e as MessageEvent).data) as RoutingEvent;
        setData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            routingEvents: [evt, ...prev.routingEvents.filter((x) => x.id !== evt.id)].slice(0, 80),
          };
        });
      } catch {
        // ignore
      }
    });

    es.addEventListener('task_update', (e) => {
      try {
        const task = JSON.parse((e as MessageEvent).data) as PersistentTask;
        setData((prev) => {
          if (!prev) return prev;
          const rest = prev.tasks.filter((t) => t.id !== task.id);
          return { ...prev, tasks: [task, ...rest].slice(0, 30) };
        });
      } catch {
        // ignore
      }
    });

    es.addEventListener('approval_requested', (e) => {
      try {
        const apr = JSON.parse((e as MessageEvent).data) as ToolApprovalRequest;
        setData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            pendingApprovals: [apr, ...prev.pendingApprovals.filter((a) => a.id !== apr.id)],
          };
        });
      } catch {
        // ignore
      }
    });

    es.addEventListener('approval_resolved', (e) => {
      try {
        const apr = JSON.parse((e as MessageEvent).data) as ToolApprovalRequest;
        setData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            pendingApprovals: prev.pendingApprovals.filter((a) => a.id !== apr.id),
          };
        });
      } catch {
        // ignore
      }
    });

    return () => {
      es.close();
    };
  }, []);

  const handleToggleStrictZeroCost = async () => {
    if (!data) return;
    await api.updateSettings({ strictZeroCostMode: !data.settings.strictZeroCostMode });
    await fetchAll();
  };

  const handleSyncCatalog = async () => {
    setSyncing(true);
    try {
      await api.discoverProviders();
      await fetchAll();
    } finally {
      setSyncing(false);
    }
  };

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#0B0D11] text-xs font-mono text-[#8B95A7]">
        Initializing NEXUS AI Gateway & Persistent Routing Engine...
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex h-screen flex-col items-center justify-center bg-[#0B0D11] p-6 text-center space-y-3">
        <h1 className="text-lg font-semibold text-white">NEXUS AI Backend Unavailable</h1>
        <p className="text-xs text-[#8B95A7] max-w-md">{error}</p>
        <button
          type="button"
          onClick={() => void fetchAll()}
          className="rounded-md bg-[#3B82F6] px-4 py-2 text-xs font-medium text-white"
        >
          Retry Connection
        </button>
      </div>
    );
  }

  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab)!;
  const eligibleCount = data.fallbackChainPreview.filter((c) => c.eligible).length;
  const primaryModel = data.fallbackChainPreview.find((c) => c.eligible);

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[#0B0D11] text-[#E6EAF2]">
      {/* Persistent Left Sidebar (236px) */}
      <aside className="hidden md:flex w-[236px] shrink-0 flex-col border-r border-[#232A36] bg-[#0F1218]">
        <div className="flex h-14 items-center px-5 border-b border-[#232A36]">
          <span className="font-display text-[15px] font-bold tracking-tight text-white whitespace-nowrap">
            NEXUS AI
          </span>
        </div>

        <nav className="flex-1 overflow-y-auto px-2.5 py-3 space-y-0.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            const hasApprovals = item.id === 'workspace' && data.pendingApprovals.length > 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center justify-between gap-2.5 rounded-md px-3 py-2 text-[13px] font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#1A2232] text-white'
                    : 'text-[#9AA4B2] hover:bg-[#151A24] hover:text-[#E6EAF2]'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-[#60A5FA]' : 'text-[#64748B]'}`} />
                  <span className="truncate">{item.label}</span>
                </span>
                {hasApprovals && (
                  <span className="font-mono text-[11px] text-amber-400 shrink-0">
                    {data.pendingApprovals.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Sidebar Real Gateway Anchor */}
        <div className="border-t border-[#232A36] p-3.5 text-xs space-y-1.5 bg-[#0D1016]">
          <div className="flex items-center justify-between">
            <span className="text-[#8B95A7]">Gateway</span>
            <span className={`font-mono ${data.gateway.running ? 'text-emerald-400' : 'text-red-400'}`}>
              {data.gateway.running ? 'Active :3000' : 'Stopped'}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[#8B95A7]">Strategy</span>
            <span className="font-mono text-[#CBD5E1] truncate max-w-[125px]">
              {data.settings.defaultRoutingStrategy.replace('_', ' ')}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[#8B95A7]">Primary</span>
            <span className="font-mono text-white truncate max-w-[125px]">
              {primaryModel ? primaryModel.displayName : 'None ready'}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[#8B95A7]">Eligible Pool</span>
            <span className="font-mono tabular-nums text-emerald-400">{eligibleCount} ready</span>
          </div>
          <a
            href="/api/export/zip"
            download="nexus-ai-source.zip"
            className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-md border border-[#2A3342] bg-[#141820] px-3 py-1.5 text-xs font-medium text-[#E2E8F0] transition-colors hover:bg-[#1E2534] hover:text-white whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Download Source (.zip)</span>
          </a>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex flex-1 flex-col min-w-0 overflow-hidden">
        {/* Top Bar Contract: Breadcrumb on left + 2 functional single-line actions on right */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-[#232A36] bg-[#0F1218] px-6">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs text-[#64748B] whitespace-nowrap">NEXUS AI</span>
            <span className="text-xs text-[#475569]">/</span>
            <h1 className="text-sm font-semibold text-white truncate">{currentNav.label}</h1>
          </div>

          {/* Mobile quick tab switcher */}
          <select
            aria-label="Navigate section"
            value={activeTab}
            onChange={(e) => setActiveTab(e.target.value as NavTab)}
            className="md:hidden rounded border border-[#2A3342] bg-[#1A202B] px-2 py-1 text-xs text-white"
          >
            {NAV_ITEMS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleToggleStrictZeroCost}
              className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                data.settings.strictZeroCostMode
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15'
                  : 'border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/15'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>{data.settings.strictZeroCostMode ? 'Strict Zero-Cost: ON' : 'Strict Zero-Cost: OFF'}</span>
            </button>

            <button
              type="button"
              onClick={handleSyncCatalog}
              disabled={syncing}
              className="flex items-center gap-1.5 rounded-md border border-[#2A3342] bg-[#1A202B] px-3 py-1.5 text-xs font-medium text-[#E2E8F0] hover:bg-[#232B3A] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">{syncing ? 'Discovering...' : 'Refresh Catalog'}</span>
            </button>
          </div>
        </header>

        {/* Scrollable Workspace Canvas */}
        <main className="flex-1 overflow-y-auto p-6">
          <div className="mx-auto max-w-[1440px]">
            {activeTab === 'home' && (
              <HomeDashboard
                data={data}
                onRefresh={fetchAll}
                onNavigate={(tab) => setActiveTab(tab as NavTab)}
              />
            )}
            {activeTab === 'router' && <LiveRouterPage data={data} onRefresh={fetchAll} />}
            {activeTab === 'workspace' && <WorkspacePage data={data} onRefresh={fetchAll} />}
            {activeTab === 'chat' && (
              <ConversationsPage
                data={data}
                onRefresh={fetchAll}
                initialPrompt={queuedPrompt}
                onClearInitialPrompt={() => setQueuedPrompt(null)}
              />
            )}
            {activeTab === 'models' && <ModelExplorerPage data={data} onRefresh={fetchAll} />}
            {activeTab === 'providers' && (
              <ProvidersPage data={data} mode="providers" onRefresh={fetchAll} />
            )}
            {activeTab === 'local' && <ProvidersPage data={data} mode="local" onRefresh={fetchAll} />}
            {activeTab === 'agents' && (
              <AgentManagerView
                data={data}
                onRefresh={fetchAll}
                onLaunchWorkspace={() => setActiveTab('workspace')}
              />
            )}
            {activeTab === 'usage' && <UsageQuotasView data={data} />}
            {activeTab === 'integrations' && (
              <IntegrationsGatewayView data={data} onRefresh={fetchAll} />
            )}
            {activeTab === 'prompts' && (
              <PromptLibraryView
                data={data}
                onRefresh={fetchAll}
                onUsePrompt={(content) => {
                  setQueuedPrompt(content);
                  setActiveTab('chat');
                }}
              />
            )}
            {activeTab === 'settings' && <SettingsView data={data} onRefresh={fetchAll} />}
          </div>
        </main>
      </div>
    </div>
  );
}
