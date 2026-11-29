import {
  Check,
  FileCode2,
  FilePlus2,
  Folder,
  GitCompare,
  Play,
  Save,
  Search,
  Send,
  Terminal,
  X,
} from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { api } from '../lib/api';
import {
  BootstrapPayload,
  FileDiffEntry,
  PersistentTask,
  WorkspaceNode,
} from '../shared/types';

interface WorkspacePageProps {
  data: BootstrapPayload;
  onRefresh: () => Promise<void>;
}

export function WorkspacePage({ data, onRefresh }: WorkspacePageProps) {
  const [tree, setTree] = useState<WorkspaceNode[]>([]);
  const [diffs, setDiffs] = useState<FileDiffEntry[]>([]);
  const [leftTab, setLeftTab] = useState<'files' | 'search' | 'diffs'>('files');
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [fileContents, setFileContents] = useState<Record<string, string>>({});
  const [savedContents, setSavedContents] = useState<Record<string, string>>({});
  const [showDiffMode, setShowDiffMode] = useState(false);

  const [newFilePath, setNewFilePath] = useState('');
  const [creatingFile, setCreatingFile] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatches, setSearchMatches] = useState<Array<{ path: string; line: number; text: string }>>([]);

  // Agentic panel
  const [selectedAgentId, setSelectedAgentId] = useState('agent-senior-dev');
  const [objective, setObjective] = useState('');
  const [agentRunning, setAgentRunning] = useState(false);
  const [agentSummary, setAgentSummary] = useState<string | null>(null);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [latestAgentTask, setLatestAgentTask] = useState<PersistentTask | null>(null);

  // Bottom terminal / test runner
  const [terminalRunning, setTerminalRunning] = useState(false);
  const [terminalLog, setTerminalLog] = useState<string>(
    'Sandboxed workspace ready (.nexus-workspace). Click "Run Tests" to execute node --test.',
  );
  const [lastExitCode, setLastExitCode] = useState<number | null>(null);

  const loadWorkspace = async () => {
    const res = await api.workspaceFiles();
    setTree(res.tree);
    setDiffs(res.diffs);
    if (!activeFile) {
      await openFile('src/rateLimiter.mjs');
    }
  };

  useEffect(() => {
    void loadWorkspace();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openFile = async (relPath: string) => {
    try {
      const f = await api.readFile(relPath);
      setFileContents((prev) => ({ ...prev, [f.path]: f.content }));
      setSavedContents((prev) => ({ ...prev, [f.path]: f.content }));
      setOpenTabs((prev) => (prev.includes(f.path) ? prev : [...prev, f.path]));
      setActiveFile(f.path);
    } catch {
      // file might not exist yet
    }
  };

  const handleSaveFile = async () => {
    if (!activeFile) return;
    const content = fileContents[activeFile] ?? '';
    const res = await api.saveFile(activeFile, content);
    setSavedContents((prev) => ({ ...prev, [activeFile]: content }));
    setTree(res.tree);
    setDiffs(res.diffs);
  };

  const handleCreateFile = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newFilePath.trim();
    if (!cleaned) return;
    const res = await api.saveFile(cleaned, '// Created in NEXUS AI Workspace\n');
    setTree(res.tree);
    setDiffs(res.diffs);
    setNewFilePath('');
    setCreatingFile(false);
    await openFile(cleaned);
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    const res = await api.searchWorkspace(searchQuery);
    setSearchMatches(res.matches);
  };

  const handleRunTests = async () => {
    setTerminalRunning(true);
    setTerminalLog('$ node --test ...\n');
    try {
      const res = await api.runWorkspaceTests();
      setLastExitCode(res.exitCode);
      setTerminalLog(
        `$ ${res.commandDisplay}\n${res.stdout}${res.stderr ? `\n${res.stderr}` : ''}\n[exit code ${res.exitCode}]`,
      );
    } catch (err) {
      setLastExitCode(1);
      setTerminalLog(err instanceof Error ? err.message : 'Test run failed');
    } finally {
      setTerminalRunning(false);
    }
  };

  const handleRunAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!objective.trim() || agentRunning) return;
    setAgentRunning(true);
    setAgentError(null);
    setAgentSummary(null);

    try {
      const res = await api.runCodingAgent({
        objective: objective.trim(),
        agentId: selectedAgentId,
      });
      setLatestAgentTask(res.task);
      setAgentSummary(res.summary);
      setTree(res.tree);
      setDiffs(res.diffs);

      if (res.appliedFiles.length > 0) {
        await openFile(res.appliedFiles[0]);
      }
      if (res.testOutput) {
        setLastExitCode(res.testOutput.exitCode);
        setTerminalLog(
          `$ ${res.testOutput.commandDisplay}\n${res.testOutput.stdout}${
            res.testOutput.stderr ? `\n${res.testOutput.stderr}` : ''
          }\n[exit code ${res.testOutput.exitCode}]`,
        );
      }
      setObjective('');
      await onRefresh();
    } catch (err) {
      setAgentError(err instanceof Error ? err.message : 'Agent run failed');
    } finally {
      setAgentRunning(false);
    }
  };

  const handleApprove = async (approvalId: string, approved: boolean) => {
    await api.resolveApproval(approvalId, approved);
    await onRefresh();
  };

  const renderTree = (nodes: WorkspaceNode[], depth = 0): React.ReactNode =>
    nodes.map((node) => {
      if (node.type === 'directory') {
        return (
          <div key={node.path}>
            <div
              className="flex items-center gap-2 py-1 text-xs text-[#9AA4B2]"
              style={{ paddingLeft: `${depth * 14 + 12}px` }}
            >
              <Folder className="h-3.5 w-3.5 text-[#64748B] shrink-0" />
              <span className="truncate">{node.name}</span>
            </div>
            {node.children && renderTree(node.children, depth + 1)}
          </div>
        );
      }
      const isSelected = activeFile === node.path;
      return (
        <button
          key={node.path}
          type="button"
          onClick={() => openFile(node.path)}
          style={{ paddingLeft: `${depth * 14 + 12}px` }}
          className={`flex w-full items-center justify-between gap-2 py-1.5 pr-3 text-left text-xs transition-colors ${
            isSelected ? 'bg-[#1D2534] text-white' : 'text-[#CBD5E1] hover:bg-[#171C26]'
          }`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <FileCode2 className="h-3.5 w-3.5 text-[#64748B] shrink-0" />
            <span className="truncate">{node.name}</span>
          </span>
          {node.modified && <span className="font-mono text-[10px] text-amber-400 shrink-0">M</span>}
        </button>
      );
    });

  const activeContent = activeFile ? (fileContents[activeFile] ?? '') : '';
  const isDirty = activeFile ? activeContent !== (savedContents[activeFile] ?? '') : false;
  const activeDiff = activeFile ? diffs.find((d) => d.path === activeFile) : undefined;
  const liveAgentTask =
    data.tasks.find((t) => t.kind === 'coding_agent' && t.status !== 'completed') ?? latestAgentTask;

  return (
    <div className="flex flex-col h-[calc(100vh-108px)] min-h-[640px] rounded-lg border border-[#232A36] bg-[#141820] overflow-hidden">
      {/* Main 3-Panel Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 flex-1 min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-[#232A36]">
        {/* LEFT PANEL: Explorer / Search / Diffs */}
        <div className="lg:col-span-3 flex flex-col min-h-0 bg-[#0F1218]">
          <div className="flex items-center justify-between border-b border-[#232A36] px-2 py-2">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'files', label: 'Files' },
                  { id: 'search', label: 'Search' },
                  { id: 'diffs', label: `Diffs (${diffs.length})` },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setLeftTab(t.id)}
                  className={`rounded px-2 py-1 text-xs font-medium whitespace-nowrap shrink-0 ${
                    leftTab === t.id ? 'bg-[#1E2534] text-white' : 'text-[#8B95A7] hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            {leftTab === 'files' && (
              <button
                type="button"
                onClick={() => setCreatingFile((v) => !v)}
                className="p-1 text-[#8B95A7] hover:text-white"
                title="New workspace file"
              >
                <FilePlus2 className="h-4 w-4" />
              </button>
            )}
          </div>

          {leftTab === 'files' && (
            <div className="flex-1 overflow-y-auto py-2">
              {creatingFile && (
                <form onSubmit={handleCreateFile} className="px-3 pb-2 flex gap-1.5">
                  <input
                    value={newFilePath}
                    onChange={(e) => setNewFilePath(e.target.value)}
                    placeholder="src/helper.mjs"
                    className="flex-1 min-w-0 rounded border border-[#2A3342] bg-[#141820] px-2 py-1 font-mono text-xs text-white focus:border-[#3B82F6] focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded bg-[#3B82F6] px-2 py-1 text-xs font-medium text-white shrink-0"
                  >
                    Add
                  </button>
                </form>
              )}
              {renderTree(tree)}
            </div>
          )}

          {leftTab === 'search' && (
            <div className="flex-1 flex flex-col min-h-0 p-3 space-y-3">
              <form onSubmit={handleSearch} className="flex gap-1.5">
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Grep workspace..."
                  className="flex-1 min-w-0 rounded border border-[#2A3342] bg-[#141820] px-2.5 py-1.5 text-xs text-white focus:border-[#3B82F6] focus:outline-none"
                />
                <button
                  type="submit"
                  className="rounded border border-[#2A3342] bg-[#1A202B] px-2.5 py-1.5 text-xs text-white hover:bg-[#242C3B]"
                >
                  <Search className="h-3.5 w-3.5" />
                </button>
              </form>
              <div className="flex-1 overflow-y-auto space-y-1.5">
                {searchMatches.map((m, idx) => (
                  <button
                    key={`${m.path}:${m.line}:${idx}`}
                    type="button"
                    onClick={() => openFile(m.path)}
                    className="block w-full rounded border border-[#1E2430] bg-[#141820] p-2 text-left hover:border-[#3B82F6]/50"
                  >
                    <div className="font-mono text-[11px] text-[#93C5FD]">
                      {m.path}:{m.line}
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-[#CBD5E1] truncate">{m.text}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {leftTab === 'diffs' && (
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {diffs.length === 0 ? (
                <p className="text-xs text-[#8B95A7] text-center py-6">Working tree clean.</p>
              ) : (
                diffs.map((d) => (
                  <button
                    key={d.path}
                    type="button"
                    onClick={() => {
                      void openFile(d.path);
                      setShowDiffMode(true);
                    }}
                    className="flex w-full items-center justify-between rounded border border-[#232A36] bg-[#141820] px-2.5 py-2 text-xs hover:border-[#3B82F6]/50"
                  >
                    <span className="font-mono truncate text-white">{d.path}</span>
                    <span className="font-mono tabular-nums text-[11px] shrink-0">
                      <span className="text-emerald-400">+{d.additions}</span>{' '}
                      <span className="text-red-400">-{d.deletions}</span>
                    </span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {/* CENTER PANEL: Code Editor & Unified Diff Viewer */}
        <div className="lg:col-span-5 flex flex-col min-h-0 bg-[#0B0D11]">
          <div className="flex items-center justify-between border-b border-[#232A36] bg-[#12161F] px-2">
            <div className="flex items-center overflow-x-auto">
              {openTabs.map((tab) => (
                <div
                  key={tab}
                  className={`flex items-center gap-2 border-r border-[#232A36] px-3 py-2 text-xs font-mono cursor-pointer whitespace-nowrap shrink-0 ${
                    activeFile === tab ? 'bg-[#0B0D11] text-white' : 'text-[#8B95A7] hover:text-white'
                  }`}
                  onClick={() => setActiveFile(tab)}
                >
                  <span>{tab.split('/').pop()}</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      const next = openTabs.filter((t) => t !== tab);
                      setOpenTabs(next);
                      if (activeFile === tab) setActiveFile(next[0] ?? null);
                    }}
                    className="text-[#64748B] hover:text-white"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
            <div className="flex items-center gap-2 py-1 pl-2 shrink-0">
              {activeDiff && (
                <button
                  type="button"
                  onClick={() => setShowDiffMode((v) => !v)}
                  className={`flex items-center gap-1 rounded px-2 py-1 text-xs whitespace-nowrap shrink-0 ${
                    showDiffMode ? 'bg-[#3B82F6] text-white' : 'bg-[#1A202B] text-[#9AA4B2] hover:text-white'
                  }`}
                >
                  <GitCompare className="h-3.5 w-3.5" />
                  <span>{showDiffMode ? 'Editor' : 'Diff'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleSaveFile}
                disabled={!isDirty}
                className="flex items-center gap-1 rounded bg-[#1A202B] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#252E40] disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{isDirty ? 'Save*' : 'Saved'}</span>
              </button>
            </div>
          </div>

          {!activeFile ? (
            <div className="flex flex-1 items-center justify-center text-xs text-[#64748B]">
              Select a file from .nexus-workspace to edit.
            </div>
          ) : showDiffMode && activeDiff ? (
            <pre className="flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed">
              {activeDiff.diff.split('\n').map((line, i) => (
                <div
                  key={i}
                  className={
                    line.startsWith('+ ')
                      ? 'bg-emerald-500/10 text-emerald-300'
                      : line.startsWith('- ')
                        ? 'bg-red-500/10 text-red-300'
                        : 'text-[#9AA4B2]'
                  }
                >
                  {line}
                </div>
              ))}
            </pre>
          ) : (
            <textarea
              value={activeContent}
              onChange={(e) => setFileContents((prev) => ({ ...prev, [activeFile]: e.target.value }))}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 's') {
                  e.preventDefault();
                  void handleSaveFile();
                }
              }}
              spellCheck={false}
              className="flex-1 w-full resize-none bg-[#0B0D11] p-4 font-mono text-[12.5px] leading-6 text-[#E2E8F0] focus:outline-none"
            />
          )}
        </div>

        {/* RIGHT PANEL: No-Stop Coding Agent + Approval Gate */}
        <div className="lg:col-span-4 flex flex-col min-h-0 bg-[#141820]">
          <div className="flex items-center justify-between border-b border-[#232A36] px-4 py-2.5">
            <div>
              <h3 className="text-xs font-semibold text-white">No-Stop Coding Agent</h3>
              <p className="text-[11px] text-[#8B95A7]">Persists plan & edits across model failovers</p>
            </div>
            <select
              aria-label="Select coding agent"
              value={selectedAgentId}
              onChange={(e) => setSelectedAgentId(e.target.value)}
              className="rounded border border-[#2A3342] bg-[#1A202B] px-2 py-1 text-xs text-white focus:outline-none max-w-[165px]"
            >
              {data.agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* Pending Human-in-the-Loop Approvals */}
            {data.pendingApprovals.map((apr) => (
              <div
                key={apr.id}
                className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 space-y-2.5"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-amber-300">
                    Approval Required · {apr.toolName}
                  </span>
                  <span className="font-mono text-[11px] text-amber-200">{apr.riskLevel} risk</span>
                </div>
                <p className="text-xs text-[#E2E8F0]">{apr.summary}</p>
                {apr.diffPreview && (
                  <pre className="max-h-36 overflow-auto rounded bg-[#0B0D11] p-2 font-mono text-[11px] text-[#CBD5E1]">
                    {apr.diffPreview}
                  </pre>
                )}
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => handleApprove(apr.id, true)}
                    className="flex items-center gap-1 rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>Approve</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleApprove(apr.id, false)}
                    className="flex items-center gap-1 rounded border border-[#2A3342] bg-[#1A202B] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>Reject</span>
                  </button>
                </div>
              </div>
            ))}

            {/* Persistent Execution Plan Steps */}
            {liveAgentTask?.planSteps && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#9AA4B2]">Persistent Task Plan</span>
                  <span className="font-mono tabular-nums text-[#8B95A7]">
                    {liveAgentTask.currentModelDisplay ?? 'Routing...'}
                  </span>
                </div>
                <div className="divide-y divide-[#1E2430] rounded border border-[#232A36] bg-[#10141C]">
                  {liveAgentTask.planSteps.map((step, i) => (
                    <div key={step.id} className="p-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#E2E8F0]">
                          {i + 1}. {step.title}
                        </span>
                        <span
                          className={`font-mono text-[11px] shrink-0 ${
                            step.status === 'completed'
                              ? 'text-emerald-400'
                              : step.status === 'in_progress'
                                ? 'text-[#60A5FA]'
                                : step.status === 'failed'
                                  ? 'text-red-400'
                                  : 'text-[#64748B]'
                          }`}
                        >
                          {step.status.replace('_', ' ')}
                        </span>
                      </div>
                      {step.summary && <div className="mt-1 text-[11px] text-[#8B95A7]">{step.summary}</div>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {agentSummary && (
              <div className="rounded border border-[#232A36] bg-[#10141C] p-3 text-xs leading-relaxed text-[#D8DFEA]">
                <div className="mb-1 font-semibold text-white">Agent Summary</div>
                {agentSummary}
              </div>
            )}

            {agentError && (
              <div className="rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300">
                {agentError}
              </div>
            )}

            {!liveAgentTask && !agentSummary && data.pendingApprovals.length === 0 && (
              <div className="py-6 text-xs text-[#8B95A7] space-y-2">
                <p>Assign a real coding task on the sandbox project, for example:</p>
                <button
                  type="button"
                  onClick={() =>
                    setObjective(
                      'Add a reset() method to SlidingWindowLimiter in src/rateLimiter.mjs and add a unit test for it in src/rateLimiter.test.mjs.',
                    )
                  }
                  className="block w-full rounded border border-[#232A36] bg-[#10141C] p-2.5 text-left text-[#CBD5E1] hover:border-[#3B82F6]/60"
                >
                  &quot;Add a reset() method to SlidingWindowLimiter and add a unit test for it.&quot;
                </button>
              </div>
            )}
          </div>

          <form onSubmit={handleRunAgent} className="border-t border-[#232A36] p-3 space-y-2">
            <textarea
              rows={3}
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              placeholder="Describe a feature, bug fix, or refactor for the workspace..."
              className="w-full resize-none rounded-md border border-[#2A3342] bg-[#0F1218] p-2.5 text-xs text-white placeholder-[#64748B] focus:border-[#3B82F6] focus:outline-none"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#64748B]">
                Writes require approval: {data.settings.agentRequireApprovalForWrites ? 'On' : 'Off'}
              </span>
              <button
                type="submit"
                disabled={agentRunning || !objective.trim()}
                className="flex items-center gap-1.5 rounded-md bg-[#3B82F6] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#2563EB] disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <Send className="h-3.5 w-3.5" />
                <span>{agentRunning ? 'Executing...' : 'Run Agent'}</span>
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* BOTTOM PANEL: Sandboxed Terminal & Test Output */}
      <div className="h-36 border-t border-[#232A36] bg-[#0B0D11] flex flex-col">
        <div className="flex items-center justify-between border-b border-[#232A36] bg-[#11151D] px-4 py-1.5">
          <div className="flex items-center gap-2 text-xs text-[#9AA4B2]">
            <Terminal className="h-3.5 w-3.5" />
            <span>Sandboxed Test Runner (.nexus-workspace)</span>
            {lastExitCode !== null && (
              <span className={`font-mono ${lastExitCode === 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                · exit {lastExitCode}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={handleRunTests}
            disabled={terminalRunning}
            className="flex items-center gap-1.5 rounded bg-[#1A202B] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#252E40] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Play className="h-3 w-3 text-emerald-400" />
            <span>{terminalRunning ? 'Running...' : 'Run Tests'}</span>
          </button>
        </div>
        <pre className="flex-1 overflow-auto px-4 py-2 font-mono text-[11.5px] leading-relaxed text-[#CBD5E1]">
          {terminalLog}
        </pre>
      </div>
    </div>
  );
}
