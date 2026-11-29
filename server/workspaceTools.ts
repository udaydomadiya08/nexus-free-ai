import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AgentDefinition,
  AgentPlanStep,
  FileDiffEntry,
  PersistentTask,
  ToolApprovalRequest,
  WorkspaceNode,
} from '../src/shared/types.ts';
import { orchestrateNonStopInference } from './routerEngine.ts';
import { store } from './storage.ts';

const execFileAsync = promisify(execFile);

export const WORKSPACE_ROOT = path.resolve(process.cwd(), '.nexus-workspace');
const BASELINE_SNAPSHOTS = new Map<string, string>();

const STARTER_FILES: Record<string, string> = {
  'package.json': JSON.stringify(
    {
      name: 'nexus-sandbox-project',
      version: '1.0.0',
      type: 'module',
      scripts: {
        test: 'node --test src/*.test.mjs',
      },
    },
    null,
    2,
  ),
  'README.md': `# NEXUS Sandbox Project

This is a real, isolated workspace directory managed by NEXUS AI.
You can edit files in the Code Editor, view unified diffs, run tests, and assign multi-step coding tasks to the No-Stop Coding Agent.
`,
  'src/rateLimiter.mjs': `/**
 * Sliding-window rate limiter with retry-after calculation.
 */
export class SlidingWindowLimiter {
  constructor(maxRequests, windowMs) {
    if (maxRequests <= 0 || windowMs <= 0) {
      throw new Error('maxRequests and windowMs must be positive numbers');
    }
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.timestamps = [];
  }

  check(now = Date.now()) {
    const cutoff = now - this.windowMs;
    this.timestamps = this.timestamps.filter((t) => t > cutoff);
    if (this.timestamps.length >= this.maxRequests) {
      const oldest = this.timestamps[0];
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs: Math.max(0, oldest + this.windowMs - now),
      };
    }
    this.timestamps.push(now);
    return {
      allowed: true,
      remaining: this.maxRequests - this.timestamps.length,
      retryAfterMs: 0,
    };
  }
}
`,
  'src/rateLimiter.test.mjs': `import assert from 'node:assert/strict';
import test from 'node:test';
import { SlidingWindowLimiter } from './rateLimiter.mjs';

test('allows requests within capacity and blocks when full', () => {
  const limiter = new SlidingWindowLimiter(2, 1000);
  const r1 = limiter.check(100);
  const r2 = limiter.check(200);
  const r3 = limiter.check(300);

  assert.equal(r1.allowed, true);
  assert.equal(r1.remaining, 1);
  assert.equal(r2.allowed, true);
  assert.equal(r2.remaining, 0);
  assert.equal(r3.allowed, false);
  assert.equal(r3.retryAfterMs, 800);
});

test('recovers capacity after window expires', () => {
  const limiter = new SlidingWindowLimiter(1, 500);
  assert.equal(limiter.check(100).allowed, true);
  assert.equal(limiter.check(400).allowed, false);
  assert.equal(limiter.check(601).allowed, true);
});
`,
};

export function ensureWorkspaceSeeded(): void {
  if (!fs.existsSync(WORKSPACE_ROOT)) {
    fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });
    for (const [relPath, content] of Object.entries(STARTER_FILES)) {
      const abs = resolveSafeWorkspacePath(relPath);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, 'utf-8');
      BASELINE_SNAPSHOTS.set(relPath, content);
    }
  } else if (BASELINE_SNAPSHOTS.size === 0) {
    // Capture initial snapshot of existing workspace files for diff tracking
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) {
          const rel = path.relative(WORKSPACE_ROOT, full).replace(/\\/g, '/');
          BASELINE_SNAPSHOTS.set(rel, fs.readFileSync(full, 'utf-8'));
        }
      }
    };
    walk(WORKSPACE_ROOT);
  }
}

/**
 * Strictly confines any path inside WORKSPACE_ROOT using path.resolve + trailing path.sep
 * and realpath symlink verification.
 */
export function resolveSafeWorkspacePath(relativePath: string): string {
  const cleaned = (relativePath || '').replace(/^\/+/, '').trim();
  const resolvedRoot = fs.existsSync(WORKSPACE_ROOT) ? fs.realpathSync(WORKSPACE_ROOT) : WORKSPACE_ROOT;
  const candidate = path.resolve(resolvedRoot, cleaned);

  if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Path traversal blocked: "${relativePath}" escapes workspace boundary.`);
  }

  // Verify symlinks on existing target or nearest existing parent directory
  let checkPath = candidate;
  while (!fs.existsSync(checkPath)) {
    const parent = path.dirname(checkPath);
    if (parent === checkPath) break;
    checkPath = parent;
  }
  if (fs.existsSync(checkPath)) {
    const real = fs.realpathSync(checkPath);
    if (real !== resolvedRoot && !real.startsWith(resolvedRoot + path.sep)) {
      throw new Error(`Symlink escape blocked: "${relativePath}" points outside workspace.`);
    }
  }

  return candidate;
}

export function listWorkspaceTree(subPath = ''): WorkspaceNode[] {
  ensureWorkspaceSeeded();
  const rootTarget = resolveSafeWorkspacePath(subPath);
  if (!fs.existsSync(rootTarget) || !fs.statSync(rootTarget).isDirectory()) {
    return [];
  }

  const walk = (dir: string): WorkspaceNode[] => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const nodes: WorkspaceNode[] = [];
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const abs = path.join(dir, entry.name);
      const rel = path.relative(WORKSPACE_ROOT, abs).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        nodes.push({
          name: entry.name,
          path: rel,
          type: 'directory',
          children: walk(abs),
        });
      } else if (entry.isFile()) {
        const content = fs.readFileSync(abs, 'utf-8');
        const baseline = BASELINE_SNAPSHOTS.get(rel);
        nodes.push({
          name: entry.name,
          path: rel,
          type: 'file',
          size: Buffer.byteLength(content, 'utf-8'),
          modified: baseline === undefined || baseline !== content,
        });
      }
    }
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return nodes;
  };

  return walk(rootTarget);
}

export function readWorkspaceFile(relativePath: string): { path: string; content: string; size: number } {
  ensureWorkspaceSeeded();
  const abs = resolveSafeWorkspacePath(relativePath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new Error(`File not found: ${relativePath}`);
  }
  const content = fs.readFileSync(abs, 'utf-8');
  return {
    path: path.relative(WORKSPACE_ROOT, abs).replace(/\\/g, '/'),
    content,
    size: Buffer.byteLength(content, 'utf-8'),
  };
}

export function writeWorkspaceFile(relativePath: string, content: string): { path: string; diff: string } {
  ensureWorkspaceSeeded();
  const abs = resolveSafeWorkspacePath(relativePath);
  const rel = path.relative(WORKSPACE_ROOT, abs).replace(/\\/g, '/');
  const prev = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf-8') : '';
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
  return {
    path: rel,
    diff: computeUnifiedDiff(rel, prev, content),
  };
}

export function deleteWorkspaceFile(relativePath: string): void {
  ensureWorkspaceSeeded();
  const abs = resolveSafeWorkspacePath(relativePath);
  if (abs === WORKSPACE_ROOT) {
    throw new Error('Cannot delete workspace root.');
  }
  if (!fs.existsSync(abs)) {
    throw new Error(`File not found: ${relativePath}`);
  }
  fs.rmSync(abs, { recursive: false });
}

export function searchWorkspaceCode(query: string): Array<{ path: string; line: number; text: string }> {
  ensureWorkspaceSeeded();
  const trimmed = query.trim();
  if (!trimmed) return [];
  const lower = trimmed.toLowerCase();
  const matches: Array<{ path: string; line: number; text: string }> = [];

  const scan = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scan(abs);
      } else if (entry.isFile()) {
        const rel = path.relative(WORKSPACE_ROOT, abs).replace(/\\/g, '/');
        const lines = fs.readFileSync(abs, 'utf-8').split('\n');
        lines.forEach((line, idx) => {
          if (line.toLowerCase().includes(lower) && matches.length < 80) {
            matches.push({ path: rel, line: idx + 1, text: line.trim().slice(0, 160) });
          }
        });
      }
    }
  };
  scan(WORKSPACE_ROOT);
  return matches;
}

export function computeUnifiedDiff(filePath: string, before: string, after: string): string {
  const beforeLines = before ? before.split('\n') : [];
  const afterLines = after ? after.split('\n') : [];
  const out: string[] = [`--- a/${filePath}`, `+++ b/${filePath}`];
  const maxLen = Math.max(beforeLines.length, afterLines.length);
  for (let i = 0; i < maxLen; i++) {
    const b = beforeLines[i];
    const a = afterLines[i];
    if (b === a) {
      out.push(`  ${a ?? ''}`);
    } else {
      if (b !== undefined) out.push(`- ${b}`);
      if (a !== undefined) out.push(`+ ${a}`);
    }
  }
  return out.join('\n');
}

export function getWorkspaceDiffs(): FileDiffEntry[] {
  ensureWorkspaceSeeded();
  const diffs: FileDiffEntry[] = [];
  const seen = new Set<string>();

  const scan = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) scan(abs);
      else if (entry.isFile()) {
        const rel = path.relative(WORKSPACE_ROOT, abs).replace(/\\/g, '/');
        seen.add(rel);
        const current = fs.readFileSync(abs, 'utf-8');
        const baseline = BASELINE_SNAPSHOTS.get(rel);
        if (baseline === undefined) {
          diffs.push({
            path: rel,
            status: 'created',
            additions: current.split('\n').length,
            deletions: 0,
            diff: computeUnifiedDiff(rel, '', current),
          });
        } else if (baseline !== current) {
          const diff = computeUnifiedDiff(rel, baseline, current);
          const additions = diff.split('\n').filter((l) => l.startsWith('+ ')).length;
          const deletions = diff.split('\n').filter((l) => l.startsWith('- ')).length;
          diffs.push({ path: rel, status: 'modified', additions, deletions, diff });
        }
      }
    }
  };
  scan(WORKSPACE_ROOT);

  for (const [rel, baseline] of BASELINE_SNAPSHOTS.entries()) {
    if (!seen.has(rel)) {
      diffs.push({
        path: rel,
        status: 'deleted',
        additions: 0,
        deletions: baseline.split('\n').length,
        diff: computeUnifiedDiff(rel, baseline, ''),
      });
    }
  }

  return diffs;
}

/**
 * Strictly sandboxed non-shell command execution (execFile with shell: false).
 * Only allowlisted safe developer commands are permitted.
 */
export async function executeSandboxedCommand(
  commandKey: 'run_tests' | 'node_check' | 'list_files',
  targetFile?: string,
): Promise<{ exitCode: number; stdout: string; stderr: string; commandDisplay: string }> {
  ensureWorkspaceSeeded();
  let bin = process.execPath;
  let args: string[] = [];
  let commandDisplay = '';

  if (commandKey === 'run_tests') {
    // Collect *.test.mjs files safely inside workspace
    const testFiles: string[] = [];
    const findTests = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules') continue;
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) findTests(abs);
        else if (entry.isFile() && (entry.name.endsWith('.test.mjs') || entry.name.endsWith('.test.js'))) {
          testFiles.push(path.relative(WORKSPACE_ROOT, abs));
        }
      }
    };
    findTests(WORKSPACE_ROOT);
    if (testFiles.length === 0) {
      return { exitCode: 0, stdout: 'No *.test.mjs files found in workspace.', stderr: '', commandDisplay: 'node --test' };
    }
    args = ['--test', ...testFiles];
    commandDisplay = `node --test ${testFiles.join(' ')}`;
  } else if (commandKey === 'node_check') {
    const safeFile = resolveSafeWorkspacePath(targetFile || 'src/rateLimiter.mjs');
    args = ['--check', safeFile];
    commandDisplay = `node --check ${path.relative(WORKSPACE_ROOT, safeFile)}`;
  } else {
    bin = 'ls';
    args = ['-la'];
    commandDisplay = 'ls -la';
  }

  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      cwd: WORKSPACE_ROOT,
      timeout: 15_000,
      maxBuffer: 512 * 1024,
      shell: false,
    });
    return { exitCode: 0, stdout: stdout.trim(), stderr: stderr.trim(), commandDisplay };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
    return {
      exitCode: typeof e.code === 'number' ? e.code : 1,
      stdout: (e.stdout ?? '').trim(),
      stderr: (e.stderr ?? e.message ?? 'Command failed').trim(),
      commandDisplay,
    };
  }
}

async function requestHumanApproval(req: Omit<ToolApprovalRequest, 'id' | 'status' | 'createdAt'>): Promise<boolean> {
  const approval: ToolApprovalRequest = {
    id: `apr_${crypto.randomBytes(6).toString('hex')}`,
    status: 'pending',
    createdAt: Date.now(),
    ...req,
  };
  store.pendingApprovals.set(approval.id, approval);
  store.events.emit('approval_requested', approval);

  store.pushEvent({
    taskId: req.taskId,
    level: 'warn',
    category: 'agent_tool',
    message: `Approval required for ${req.toolName} (${req.riskLevel} risk): ${req.summary}`,
  });

  return new Promise<boolean>((resolve) => {
    store.approvalResolvers.set(approval.id, (approved: boolean) => {
      approval.status = approved ? 'approved' : 'rejected';
      approval.resolvedAt = Date.now();
      store.pendingApprovals.delete(approval.id);
      store.approvalResolvers.delete(approval.id);
      store.events.emit('approval_resolved', approval);
      resolve(approved);
    });
  });
}

export function resolveApproval(approvalId: string, approved: boolean): boolean {
  const resolver = store.approvalResolvers.get(approvalId);
  if (!resolver) return false;
  resolver(approved);
  return true;
}

interface ProposedAgentEdit {
  path: string;
  content: string;
  explanation: string;
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const fenced = raw.match(/```json\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw.trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * No-Stop Coding Agent Loop:
 * 1. Inspects actual workspace files.
 * 2. Generates a persistent step-by-step plan via the Non-Stop Routing Engine.
 * 3. Proposes concrete file edits with unified diffs & requests approval when policy requires.
 * 4. Preserves plan, completed steps, idempotent tool IDs, and modified files across model switches.
 * 5. Runs real sandboxed tests (`node --test`) and summarizes results.
 */
export async function runNoStopCodingAgent(params: {
  objective: string;
  agent: AgentDefinition;
  preferredModelKey?: string | null;
}): Promise<{
  task: PersistentTask;
  summary: string;
  appliedFiles: string[];
  testOutput?: { exitCode: number; stdout: string; stderr: string; commandDisplay: string };
}> {
  ensureWorkspaceSeeded();
  const taskId = `agent_task_${crypto.randomBytes(6).toString('hex')}`;
  const planSteps: AgentPlanStep[] = [
    { id: 'step-inspect', title: 'Inspect workspace structure and source files', status: 'in_progress' },
    { id: 'step-plan', title: 'Generate implementation plan & code edits', status: 'pending' },
    { id: 'step-apply', title: 'Validate and apply approved file modifications', status: 'pending' },
    { id: 'step-verify', title: 'Run sandboxed test verification', status: 'pending' },
  ];

  const task: PersistentTask = {
    id: taskId,
    title: `${params.agent.name}: ${params.objective.slice(0, 60)}`,
    kind: 'coding_agent',
    status: 'running',
    originalPrompt: params.objective,
    category: 'coding',
    strategy: params.agent.routingStrategy,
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
    progressPct: 15,
    currentStepLabel: 'Reading workspace files...',
    nextRetryAt: null,
    agentId: params.agent.id,
    planSteps,
    completedToolCallIds: [],
    modifiedFiles: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    completedAt: null,
  };
  store.upsertTask(task);

  // Step 1: Real workspace inspection
  const files: Array<{ path: string; content: string }> = [];
  const collectFiles = (nodes: WorkspaceNode[]) => {
    for (const n of nodes) {
      if (n.type === 'directory' && n.children) collectFiles(n.children);
      else if (n.type === 'file' && files.length < 10) {
        try {
          const f = readWorkspaceFile(n.path);
          files.push({ path: f.path, content: f.content.slice(0, 6000) });
        } catch {
          // ignore unreadable
        }
      }
    }
  };
  collectFiles(listWorkspaceTree());

  planSteps[0].status = 'completed';
  planSteps[0].summary = `Indexed ${files.length} workspace file(s)`;
  planSteps[1].status = 'in_progress';
  task.progressPct = 35;
  task.currentStepLabel = 'Synthesizing plan & edits across eligible coding models...';
  store.upsertTask(task);

  const workspaceContext = files
    .map((f) => `FILE: ${f.path}\n\`\`\`\n${f.content}\n\`\`\``)
    .join('\n\n');

  // Step 2: Orchestrate across Non-Stop Multi-Provider Routing Engine
  const inference = await orchestrateNonStopInference({
    taskId: `${taskId}_plan`,
    title: `Plan: ${params.objective.slice(0, 50)}`,
    kind: 'coding_agent',
    source: 'coding_agent',
    strategy: params.agent.routingStrategy,
    preferredModelKey: params.preferredModelKey ?? params.agent.preferredModelKey,
    messages: [
      {
        role: 'system',
        content: `${params.agent.systemInstruction}

You are operating inside a sandboxed Node.js ES Modules workspace (.mjs files).
Return a valid JSON object ONLY (inside a \`\`\`json code fence) with this exact schema:
{
  "plan": ["short step 1", "short step 2"],
  "summary": "concise technical explanation of changes",
  "edits": [
    {
      "path": "relative/path/inside/workspace.mjs",
      "explanation": "why this edit is needed",
      "content": "complete updated file content"
    }
  ],
  "runTests": true
}
Keep edits minimal, clean, syntactically valid Node.js ESM, and strictly confined to workspace relative paths. If the user only asked for analysis or review, return "edits": [].`,
      },
      {
        role: 'user',
        content: `Objective: ${params.objective}\n\nCurrent Workspace Files:\n${workspaceContext}`,
      },
    ],
  });

  task.currentProviderId = inference.providerId;
  task.currentProviderName = inference.providerName;
  task.currentModelKey = inference.modelKey;
  task.currentModelDisplay = inference.modelDisplay;
  task.fallbackAttempts += inference.fallbackAttempts;
  planSteps[1].status = 'completed';
  planSteps[1].assignedModel = inference.modelDisplay;

  const parsed = extractJsonObject(inference.text);
  const rawEdits = Array.isArray(parsed?.edits) ? (parsed.edits as ProposedAgentEdit[]) : [];
  const summary =
    typeof parsed?.summary === 'string' && parsed.summary.trim()
      ? parsed.summary.trim()
      : inference.text.slice(0, 800);

  planSteps[1].summary = `Proposed ${rawEdits.length} file edit(s) via ${inference.modelDisplay}`;
  planSteps[2].status = 'in_progress';
  task.progressPct = 60;
  task.currentStepLabel =
    rawEdits.length > 0 ? `Reviewing ${rawEdits.length} proposed file edit(s)...` : 'No file edits required.';
  store.upsertTask(task);

  const appliedFiles: string[] = [];

  // Step 3: Apply edits with idempotency tracking & approval gates
  for (let i = 0; i < rawEdits.length; i++) {
    const edit = rawEdits[i];
    if (!edit || typeof edit.path !== 'string' || typeof edit.content !== 'string') continue;

    const toolCallId = `${taskId}:write:${edit.path}:${i}`;
    if (task.completedToolCallIds?.includes(toolCallId)) {
      continue; // Idempotency guard: never replay completed side-effecting tool calls
    }

    let safeAbs: string;
    try {
      safeAbs = resolveSafeWorkspacePath(edit.path);
    } catch (err) {
      store.pushEvent({
        taskId,
        level: 'error',
        category: 'agent_tool',
        message: `Blocked unsafe file path from agent: ${err instanceof Error ? err.message : edit.path}`,
      });
      continue;
    }

    const prevContent = fs.existsSync(safeAbs) ? fs.readFileSync(safeAbs, 'utf-8') : '';
    const diffPreview = computeUnifiedDiff(edit.path, prevContent, edit.content);

    const needsApproval =
      store.state.settings.agentRequireApprovalForWrites || params.agent.requireApprovalForWrites;

    let approved = true;
    if (needsApproval) {
      task.status = 'awaiting_approval';
      task.currentStepLabel = `Awaiting approval to write ${edit.path}`;
      store.upsertTask(task);

      approved = await requestHumanApproval({
        taskId,
        agentName: params.agent.name,
        toolName: 'write_file',
        riskLevel: 'medium',
        summary: `Write ${edit.path}: ${edit.explanation || 'Apply code edit'}`,
        arguments: { path: edit.path, bytes: Buffer.byteLength(edit.content, 'utf-8') },
        diffPreview,
      });

      task.status = 'running';
      store.upsertTask(task);
    }

    if (approved) {
      const written = writeWorkspaceFile(edit.path, edit.content);
      appliedFiles.push(written.path);
      task.completedToolCallIds?.push(toolCallId);
      if (!task.modifiedFiles?.includes(written.path)) {
        task.modifiedFiles?.push(written.path);
      }
      store.pushEvent({
        taskId,
        level: 'success',
        category: 'agent_tool',
        message: `Applied approved write_file to ${written.path}.`,
      });
    } else {
      store.pushEvent({
        taskId,
        level: 'warn',
        category: 'agent_tool',
        message: `User rejected write_file on ${edit.path}.`,
      });
    }
  }

  planSteps[2].status = 'completed';
  planSteps[2].summary =
    appliedFiles.length > 0 ? `Modified ${appliedFiles.join(', ')}` : 'No files modified';

  // Step 4: Sandboxed test verification
  let testOutput: { exitCode: number; stdout: string; stderr: string; commandDisplay: string } | undefined;
  const shouldTest = parsed?.runTests !== false && (appliedFiles.length > 0 || params.objective.toLowerCase().includes('test'));

  if (shouldTest) {
    planSteps[3].status = 'in_progress';
    task.progressPct = 85;
    task.currentStepLabel = 'Awaiting/running sandboxed test suite (node --test)...';
    store.upsertTask(task);

    let runApproved = true;
    if (store.state.settings.agentRequireApprovalForTerminal || params.agent.requireApprovalForTerminal) {
      task.status = 'awaiting_approval';
      store.upsertTask(task);
      runApproved = await requestHumanApproval({
        taskId,
        agentName: params.agent.name,
        toolName: 'run_tests',
        riskLevel: 'low',
        summary: 'Execute sandboxed Node.js unit test suite inside .nexus-workspace',
        arguments: { command: 'node --test src/*.test.mjs' },
      });
      task.status = 'running';
      store.upsertTask(task);
    }

    if (runApproved) {
      testOutput = await executeSandboxedCommand('run_tests');
      planSteps[3].status = testOutput.exitCode === 0 ? 'completed' : 'failed';
      planSteps[3].summary =
        testOutput.exitCode === 0 ? 'All workspace tests passed' : `Tests exited with code ${testOutput.exitCode}`;
      store.pushEvent({
        taskId,
        level: testOutput.exitCode === 0 ? 'success' : 'error',
        category: 'agent_tool',
        message: `Test verification finished (exit ${testOutput.exitCode}).`,
      });
    } else {
      planSteps[3].status = 'completed';
      planSteps[3].summary = 'Test execution skipped by user';
    }
  } else {
    planSteps[3].status = 'completed';
    planSteps[3].summary = 'No test execution required';
  }

  task.status = 'completed';
  task.progressPct = 100;
  task.completedAt = Date.now();
  task.updatedAt = Date.now();
  task.currentStepLabel = `Agent finished via ${inference.modelDisplay} (${appliedFiles.length} file(s) updated)`;
  store.upsertTask(task);

  return {
    task,
    summary,
    appliedFiles,
    testOutput,
  };
}
