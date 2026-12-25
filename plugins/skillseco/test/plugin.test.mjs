// SkillsEco Alma plugin tests: mocked Alma context + fake CLI executable.
// Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { activate, __test } from '../main.js';

function makeFakeCli(dir) {
  const script = join(dir, 'fake-skillseco.mjs');
  writeFileSync(script, `#!/usr/bin/env node
const args = process.argv.slice(2);
const cmd = args.find(a => ['checkup','select','record','policy','--version'].includes(a));
if (cmd === '--version') { console.log('skillseco 0.3.1'); process.exit(0); }
if (cmd === 'checkup') {
  console.log(JSON.stringify({
    population: { total: 12, active: 10, stopped: 2, meta: 0 },
    overall_score: 72.5, grade: 'B',
    dimensions: { duplicates: { score: 80, verdict: 'one overlap' } },
    issues: [{ severity: 'medium', dimension: 'duplicates', title: 'a/b overlap', fix: 'merge or retire one' }],
    top_actions: [{ severity: 'medium', dimension: 'duplicates', title: 'a/b overlap', fix: 'merge or retire one' }],
    approval_gate: 'checkup is read-only',
    argv: args,
  }));
  process.exit(0);
}
if (cmd === 'select') {
  console.log(JSON.stringify({
    run_id: 'run-test-1', selection_persisted: true,
    composition: [{ skill: 'frontend-design', role: 'visual', score: 0.42, exploration: false }],
    activation_chars: 3499, budget_chars: 32000, over_budget: false,
    complexity: 'simple', embedder: 'tfidf-fallback', argv: args,
  }));
  process.exit(0);
}
if (cmd === 'record') { console.log(JSON.stringify({ recorded: true, argv: args })); process.exit(0); }
if (cmd === 'policy') {
  console.log(JSON.stringify({
    quarantine: { quarantined: [], graduated: [] },
    actions: [{ action: 'retire_candidate', skill: 'old-skill', evidence: '0 runs in 90d' }],
    argv: args,
  }));
  process.exit(0);
}
console.error('unknown command', args);
process.exit(2);
`);
  chmodSync(script, 0o755);
  return script;
}

function mockContext({ command, roots }) {
  const tools = new Map();
  const commands = new Map();
  const store = new Map();
  const notifications = [];
  let statusText = null;
  const context = {
    id: 'skillseco',
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    settings: {
      get(key, fallback) {
        const values = {
          'skillseco.command': command,
          'skillseco.roots': roots,
          'skillseco.ledger': '',
          'skillseco.timeoutMs': 30000,
          'skillseco.remindRecord': true,
        };
        return key in values ? values[key] : fallback;
      },
    },
    storage: {
      local: {
        async get(k) { return store.get(k); },
        async set(k, v) { store.set(k, v); },
        async delete(k) { store.delete(k); },
      },
    },
    tools: {
      register(id, definition) {
        tools.set(id, definition);
        return { dispose() { tools.delete(id); } };
      },
    },
    commands: {
      register(id, handler) {
        commands.set(id, handler);
        return { dispose() { commands.delete(id); } };
      },
    },
    events: { on() { return { dispose() {} }; } },
    ui: {
      showNotification(msg) { notifications.push(msg); },
      showError(msg) { notifications.push('ERROR: ' + msg); },
      createStatusBarItem() {
        return {
          set text(v) { statusText = v; },
          get text() { return statusText; },
          tooltip: '',
          show() {},
          dispose() {},
        };
      },
    },
  };
  return { context, tools, commands, store, notifications, getStatus: () => statusText };
}

test('pure helpers', () => {
  assert.deepEqual(__test.cleanComposition(['a', 'b', 'a']), ['a', 'b']);
  assert.equal(__test.cleanComposition(['bad;rm -rf']), null);
  assert.equal(__test.cleanComposition([]), null);
  assert.equal(__test.cleanTask('  hi  '), 'hi');
  assert.equal(__test.cleanTask(''), null);
  assert.equal(__test.clampInt(999999, 1000, 200000, 32000), 200000);
  assert.deepEqual(__test.parseJson('noise {"a":1}'), { a: 1 });
  assert.equal(__test.parseJson('no json'), null);
});

test('activate registers five tools and the loop works end to end', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'skillseco-alma-test-'));
  const roots = join(dir, 'skills');
  mkdirSync(roots);
  const cli = makeFakeCli(dir);
  const { context, tools, commands, store, getStatus } = mockContext({ command: cli, roots: [roots] });

  const activation = await activate(context);
  assert.deepEqual(
    [...tools.keys()].sort(),
    ['skillseco_checkup', 'skillseco_policy', 'skillseco_record', 'skillseco_select', 'skillseco_status'],
  );
  assert.ok(commands.has('skillseco.checkup'));

  const status = await tools.get('skillseco_status').execute({});
  assert.equal(status.ok, true);
  assert.equal(status.cliAvailable, true);
  assert.equal(status.cliVersion, '0.3.1');
  assert.deepEqual(status.roots, [roots]);

  const checkup = await tools.get('skillseco_checkup').execute({});
  assert.equal(checkup.ok, true);
  assert.equal(checkup.summary.grade, 'B');
  assert.equal(checkup.summary.population.active, 10);
  assert.match(getStatus(), /SkillsEco: B/);

  const select = await tools.get('skillseco_select').execute(
    { task: 'design a landing page', budgetChars: 16000, taskType: 'visual' },
    { threadId: 'thread-1' },
  );
  assert.equal(select.ok, true);
  assert.equal(select.runId, 'run-test-1');
  assert.equal(select.composition[0].skill, 'frontend-design');
  assert.equal(store.get('pendingSelection')?.runId, 'run-test-1');

  // record without runId must fall back to the pending selection
  const record = await tools.get('skillseco_record').execute({
    composition: ['frontend-design'],
    outcome: 'success',
    note: 'shipped',
  });
  assert.equal(record.ok, true);
  assert.equal(record.recorded.runId, 'run-test-1');
  assert.ok(record.result.argv.includes('--harness'));
  assert.ok(record.result.argv.includes('alma'));
  assert.equal(store.get('pendingSelection'), undefined);

  const policy = await tools.get('skillseco_policy').execute({});
  assert.equal(policy.ok, true);
  assert.equal(policy.summary.actionCount, 1);
  assert.match(policy.summary.approvalGate, /approval/);

  // validation: shell metacharacters in skill names are rejected, never spawned
  const bad = await tools.get('skillseco_record').execute({
    composition: ['x; rm -rf ~'],
    outcome: 'success',
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'invalid_composition');

  const badOutcome = await tools.get('skillseco_record').execute({
    composition: ['frontend-design'],
    outcome: 'great',
  });
  assert.equal(badOutcome.ok, false);

  activation.dispose();
  assert.equal(tools.size, 0);
});

test('missing CLI returns a structured, actionable error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'skillseco-alma-test-'));
  const roots = join(dir, 'skills');
  mkdirSync(roots);
  const { context, tools } = mockContext({
    command: join(dir, 'does-not-exist-skillseco'),
    roots: [roots],
  });
  const activation = await activate(context);
  const status = await tools.get('skillseco_status').execute({});
  // Auto-detect may still find a real skillseco/uvx on this machine; either
  // way the contract is structured and never throws.
  assert.equal(typeof status.cliAvailable, 'boolean');
  assert.ok(status.hint.length > 0);
  activation.dispose();
});
