import assert from 'node:assert/strict';
import test from 'node:test';
import { isEconomicZeroCost } from '../server/catalog.ts';
import { buildRankedFallbackChain, classifyRequest } from '../server/routerEngine.ts';
import { store } from '../server/storage.ts';
import { getArchivedContext, optimizeConversationContext } from '../server/tokenOptimizer.ts';
import {
  ensureWorkspaceSeeded,
  executeSandboxedCommand,
  resolveSafeWorkspacePath,
} from '../server/workspaceTools.ts';

test('Strict Zero-Cost Mode blocks all paid and unknown-cost models', () => {
  store.state.settings.strictZeroCostMode = true;
  const chain = buildRankedFallbackChain({
    category: 'coding',
    strategy: 'best_coding',
    estimatedTokens: 1024,
  });

  const paidModels = chain.filter((c) => !isEconomicZeroCost(c.economicClassification));
  assert.ok(paidModels.length > 0, 'Catalog should include paid models to test blocking');
  for (const pm of paidModels) {
    assert.equal(pm.eligible, false, `Paid model ${pm.displayName} must be ineligible in Strict Zero-Cost Mode`);
    assert.equal(pm.status, 'blocked_cost');
  }
});

test('Request classifier distinguishes coding, reasoning, and fast Q&A', () => {
  assert.equal(classifyRequest([{ role: 'user', content: 'Refactor this TypeScript function and add unit tests.' }]), 'coding');
  assert.equal(classifyRequest([{ role: 'user', content: 'Compare the architectural tradeoffs and root cause.' }]), 'reasoning');
  assert.equal(classifyRequest([{ role: 'user', content: 'Hello there!' }]), 'fast_qa');
});

test('Token optimizer deduplicates context and preserves reversible archive', () => {
  const repeatedLog = Array.from({ length: 60 }, () => 'INFO: compiling module src/index.ts').join('\n');
  const res = optimizeConversationContext(
    [
      { role: 'system', content: 'You are a coding agent.' },
      { role: 'user', content: repeatedLog },
      { role: 'user', content: repeatedLog },
      { role: 'user', content: 'Fix the build error.' },
    ],
    'aggressive',
    4096,
  );

  assert.ok(res.estimatedTokensSaved > 0, 'Aggressive compression should save tokens on repetitive logs');
  assert.ok(res.reversibleArchiveId, 'Should create reversible archive ID');
  const archived = getArchivedContext(res.reversibleArchiveId!);
  assert.equal(archived?.length, 4, 'Archived copy should retain all original messages');
});

test('Workspace path confinement blocks path traversal escapes', () => {
  ensureWorkspaceSeeded();
  assert.throws(() => resolveSafeWorkspacePath('../../etc/passwd'), /Path traversal blocked/);
  assert.throws(() => resolveSafeWorkspacePath('../server.ts'), /Path traversal blocked/);
  const okPath = resolveSafeWorkspacePath('src/rateLimiter.mjs');
  assert.ok(okPath.endsWith('rateLimiter.mjs'));
});

test('Sandboxed test runner executes workspace unit tests cleanly', async () => {
  ensureWorkspaceSeeded();
  const out = await executeSandboxedCommand('run_tests');
  assert.equal(out.exitCode, 0, `Expected sandbox tests to pass, got stderr: ${out.stderr}`);
});
