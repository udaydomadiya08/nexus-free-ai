import crypto from 'node:crypto';
import { TokenCompressionMode, TokenOptimizationResult } from '../src/shared/types.ts';

interface SimpleMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

// Reversible archive for compressed tool/terminal outputs during agentic sessions
const reversibleArchive = new Map<string, SimpleMessage[]>();
const MAX_ARCHIVE_ENTRIES = 100;

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export function getArchivedContext(archiveId: string): SimpleMessage[] | null {
  return reversibleArchive.get(archiveId) ?? null;
}

function compressTerminalBlocks(text: string, aggressive: boolean): { text: string; changed: boolean } {
  let changed = false;
  // Collapse repetitive blank lines & ANSI escape codes
  const stripped = text.replace(/\x1B\[[0-9;]*[A-Za-z]/g, '');
  if (stripped !== text) changed = true;

  const lines = stripped.split('\n');
  if (lines.length < 30) {
    return { text: stripped, changed };
  }

  // Deduplicate repeated consecutive lines (common in npm/build logs)
  const deduped: string[] = [];
  let repeatCount = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i > 0 && line.trim() && line.trim() === lines[i - 1].trim()) {
      repeatCount++;
      changed = true;
      continue;
    }
    if (repeatCount > 0) {
      deduped.push(`  [... repeated ${repeatCount} more time(s) ...]`);
      repeatCount = 0;
    }
    deduped.push(line);
  }
  if (repeatCount > 0) {
    deduped.push(`  [... repeated ${repeatCount} more time(s) ...]`);
  }

  if (aggressive && deduped.length > 90 && !text.includes('```ts') && !text.includes('```tsx')) {
    const head = deduped.slice(0, 35);
    const tail = deduped.slice(-35);
    const omitted = deduped.length - 70;
    changed = true;
    return {
      text: [...head, `\n[NEXUS Token Optimizer: compressed ${omitted} middle log lines — full output archived]\n`, ...tail].join('\n'),
      changed,
    };
  }

  return { text: deduped.join('\n'), changed };
}

function compressWhitespace(text: string): { text: string; changed: boolean } {
  // Never strip indentation inside fenced code blocks
  if (text.includes('```')) {
    const next = text.replace(/\n{4,}/g, '\n\n\n');
    return { text: next, changed: next !== text };
  }
  const next = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text: next, changed: next !== text };
}

export function optimizeConversationContext(
  messages: SimpleMessage[],
  mode: TokenCompressionMode,
  contextBudgetTokens = 64000,
): TokenOptimizationResult {
  const originalTokens = messages.reduce((sum, m) => sum + estimateTokens(m.content) + 4, 0);
  const appliedTransforms: string[] = [];

  if (mode === 'safe') {
    const cloned = messages.map((m) => ({ ...m }));
    return {
      mode,
      messages: cloned,
      estimatedOriginalTokens: originalTokens,
      estimatedOptimizedTokens: originalTokens,
      estimatedTokensSaved: 0,
      appliedTransforms: ['Safe mode: original prompt and code context preserved verbatim'],
    };
  }

  // Save reversible copy before modifying
  const archiveId = `arc_${crypto.randomBytes(6).toString('hex')}`;
  if (reversibleArchive.size >= MAX_ARCHIVE_ENTRIES) {
    const firstKey = reversibleArchive.keys().next().value;
    if (firstKey) reversibleArchive.delete(firstKey);
  }
  reversibleArchive.set(
    archiveId,
    messages.map((m) => ({ ...m })),
  );

  // 1. Prompt deduplication (remove exact duplicate historical turns, never remove latest user turn or system instructions)
  const seenHashes = new Set<string>();
  const deduped: SimpleMessage[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const isSystem = m.role === 'system';
    const isLatest = i === messages.length - 1;
    if (isSystem || isLatest) {
      deduped.push({ ...m });
      continue;
    }
    const hash = crypto.createHash('sha1').update(`${m.role}:${m.content.trim()}`).digest('hex');
    if (seenHashes.has(hash)) {
      if (!appliedTransforms.includes('Duplicate context removed')) {
        appliedTransforms.push('Duplicate context removed');
      }
      continue;
    }
    seenHashes.add(hash);
    deduped.push({ ...m });
  }

  // 2. Clean redundant blank lines & repetitive terminal output (preserve system & code blocks)
  const cleaned = deduped.map((m, idx) => {
    if (m.role === 'system') return m;
    const isLatest = idx === deduped.length - 1;
    let content = m.content;

    const ws = compressWhitespace(content);
    if (ws.changed) {
      content = ws.text;
      if (!appliedTransforms.includes('Redundant whitespace normalized')) {
        appliedTransforms.push('Redundant whitespace normalized');
      }
    }

    if (!isLatest || mode === 'aggressive') {
      const term = compressTerminalBlocks(content, mode === 'aggressive' && !isLatest);
      if (term.changed) {
        content = term.text;
        if (!appliedTransforms.includes('Repetitive tool/terminal output compacted')) {
          appliedTransforms.push('Repetitive tool/terminal output compacted');
        }
      }
    }
    return { ...m, content };
  });

  // 3. Adaptive context-window pruning if exceeding budget (keep all system messages + latest 6 turns)
  let currentTokens = cleaned.reduce((sum, m) => sum + estimateTokens(m.content) + 4, 0);
  let finalMessages = cleaned;

  if (currentTokens > contextBudgetTokens && cleaned.length > 8) {
    const systems = cleaned.filter((m) => m.role === 'system');
    const nonSystems = cleaned.filter((m) => m.role !== 'system');
    const recent = nonSystems.slice(-6);
    const older = nonSystems.slice(0, -6);

    const summaryLines = older.map(
      (m, idx) =>
        `Turn ${idx + 1} (${m.role}): ${m.content.slice(0, 140).replace(/\s+/g, ' ')}${m.content.length > 140 ? '...' : ''}`,
    );
    const prunedNotice: SimpleMessage = {
      role: 'system',
      content: `[NEXUS Adaptive Context Summary — ${older.length} earlier turns condensed; original context archived under ${archiveId}]\n${summaryLines.join('\n')}`,
    };
    finalMessages = [...systems, prunedNotice, ...recent];
    appliedTransforms.push(`Adaptive context pruning (${older.length} older turns condensed)`);
    currentTokens = finalMessages.reduce((sum, m) => sum + estimateTokens(m.content) + 4, 0);
  }

  const saved = Math.max(0, originalTokens - currentTokens);
  if (appliedTransforms.length === 0) {
    appliedTransforms.push('Analyzed context: already compact');
  }

  return {
    mode,
    messages: finalMessages,
    estimatedOriginalTokens: originalTokens,
    estimatedOptimizedTokens: currentTokens,
    estimatedTokensSaved: saved,
    appliedTransforms,
    reversibleArchiveId: archiveId,
  };
}
