// Self-test for Alma Bridge Manager. No external test framework: `node test/selftest.mjs`.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { ADAPTERS } from '../lib/catalog.mjs';
import { detectPack, resolveNode, normalizePath } from '../lib/discover.mjs';
import { installBundled, ensureDoubaoPatch, buildRewrites, rewriteText } from '../lib/installer.mjs';
import { syncProviders, buildDesiredFromT3, buildDesiredFromCatalog } from '../lib/sync.mjs';
import { AlmaApi } from '../lib/alma-api.mjs';
import { quickVerify, deepVerify, pickTestModel } from '../lib/verifier.mjs';
import { activate } from '../main.mjs';

const PLUGIN_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'abm-test-'));
const log = (...a) => console.log('  ', ...a);

// ---------------- mock Alma REST server ----------------
function createMockAlma() {
  const providers = new Map();
  const threads = new Map();
  let tid = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { /* ignore */ }
      const url = new URL(req.url, 'http://127.0.0.1');
      const p = url.pathname;
      const send = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      let m;
      if (req.method === 'GET' && p === '/api/providers') return send(200, [...providers.values()]);
      if (req.method === 'POST' && p === '/api/providers') {
        if (!body.id) return send(400, { error: 'id required' });
        if (providers.has(body.id)) return send(409, { error: 'exists' });
        const rec = { availableModels: [], models: [], enabled: true, type: 'acp', ...body };
        providers.set(rec.id, rec);
        return send(201, rec);
      }
      if ((m = p.match(/^\/api\/providers\/([^/]+)$/))) {
        const id = decodeURIComponent(m[1]);
        if (req.method === 'PUT') {
          if (!providers.has(id)) return send(404, { error: 'not found' });
          const rec = { ...providers.get(id), ...body };
          providers.set(id, rec);
          return send(200, rec);
        }
        if (req.method === 'DELETE') { providers.delete(id); return send(200, { ok: true }); }
      }
      if ((m = p.match(/^\/api\/providers\/([^/]+)\/models\/fetch$/)) && req.method === 'POST') {
        const id = decodeURIComponent(m[1]);
        if (id === 'broken') return send(500, { error: 'bridge crashed' });
        const rec = providers.get(id);
        if (!rec) return send(404, { error: 'not found' });
        const models = [
          { id: `${id}-model-1`, name: 'M1' },
          { id: `${id}-model-2`, name: 'M2' },
          { id: `${id}-model-3`, name: 'M3' },
        ];
        rec.availableModels = models;
        rec.models = models.map((x) => x.id);
        return send(200, { data: rec.models, models });
      }
      if (req.method === 'POST' && p === '/api/threads') {
        const id = 'thread-' + (++tid);
        threads.set(id, { id, title: body.title, model: body.model, polls: 0, sent: '', reply: '', state: 'idle', busy: false, error: '' });
        return send(201, { id, title: body.title, model: body.model });
      }
      if ((m = p.match(/^\/api\/threads\/([^/]+)\/send$/)) && req.method === 'POST') {
        const t = threads.get(m[1]);
        if (!t) return send(404, { error: 'no thread' });
        t.sent = body.text || '';
        t.state = 'running';
        const isFail = String(t.model).includes('fail') || String(t.model).includes('quota');
        if (isFail) { t.state = 'error'; t.busy = false; t.error = 'quota exceeded'; }
        return send(200, { ok: true });
      }
      if ((m = p.match(/^\/api\/threads\/([^/]+)\/run-status$/)) && req.method === 'GET') {
        const t = threads.get(m[1]);
        if (!t) return send(404, { error: 'no thread' });
        t.polls++;
        if (t.state === 'running') {
          if (t.polls === 1) return send(200, { busy: true, state: 'running' });
          t.busy = false; t.state = 'done'; t.reply = { text: 'OK' };
        }
        return send(200, { busy: t.busy, state: t.state, reply: t.reply ? { text: t.reply.text } : null, error: t.error || undefined });
      }
      if ((m = p.match(/^\/api\/threads\/([^/]+)$/)) && req.method === 'DELETE') {
        threads.delete(m[1]);
        return send(200, { ok: true });
      }
      return send(404, { error: 'unknown ' + req.method + ' ' + p });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ server, base: `http://127.0.0.1:${port}`, providers, threads });
    });
  });
}

function makeFakePack(name, withSettings) {
  const root = path.join(tmpRoot, name);
  fs.mkdirSync(path.join(root, 'home', 'userdata'), { recursive: true });
  fs.mkdirSync(path.join(root, 'bridges'), { recursive: true });
  fs.mkdirSync(path.join(root, 'providers'), { recursive: true });
  fs.mkdirSync(path.join(root, 'runtime'), { recursive: true });
  fs.writeFileSync(path.join(root, 'runtime', 'node.exe'), 'fake-node');
  if (withSettings) {
    const settings = {
      providerInstances: {
        scnet: { enabled: true, displayName: 'SCNet', config: { commandPath: 'E:/T3Code/runtime/node.exe', commandArgs: ['E:/T3Code/bridges/scnet-acp.mjs'] } },
        workbuddy: { enabled: true, displayName: 'WorkBuddy', config: { commandPath: 'E:/T3Code/runtime/node.exe', commandArgs: ['E:/T3Code/providers/codebuddy-edition-launcher.mjs', 'cn'] } },
        team: { enabled: true, displayName: 'Team', config: { commandPath: 'E:/T3Code/runtime/node.exe', commandArgs: ['E:/T3Code/bridges/team-router-acp.mjs'] } },
        grok: { enabled: true, displayName: 'Grok', config: { commandPath: 'E:/T3Code/runtime/node.exe', commandArgs: ['E:/T3Code/bridges/grok.mjs'] } },
        teleagent: { enabled: false, displayName: 'TeleAgent', config: { commandPath: 'E:/T3Code/runtime/node.exe', commandArgs: ['E:/T3Code/bridges/teleagent-acp.mjs'] } },
      },
    };
    fs.writeFileSync(path.join(root, 'home', 'userdata', 'settings.json'), JSON.stringify(settings, null, 2));
  }
  return root;
}

let passed = 0;
function ok(name) { passed++; console.log('PASS', name); }

const mock = await createMockAlma();
try {
  // 1. bundled files exist and parse
  for (const a of ADAPTERS) {
    assert.ok(fs.existsSync(path.join(PLUGIN_ROOT, a.file)), `bundle missing ${a.file}`);
  }
  ok('all bundled bridge files exist');

  // 2. detect pack + runtime
  const packA = makeFakePack('packA', true);
  const detected = detectPack({ override: packA });
  assert.equal(detected.root, normalizePath(packA));
  assert.equal(detected.source, 'configured');
  assert.equal(detected.hasT3Settings, true);
  const defaultPack = detectPack({ home: 'C:/Users/Anyone' });
  assert.equal(defaultPack.root, 'C:/Users/Anyone/.alma-bridge-manager/pack');
  assert.equal(defaultPack.source, 'bundled');
  assert.equal(defaultPack.hasT3Settings, false);
  assert.equal(resolveNode({ packRoot: packA }), normalizePath(path.join(packA, 'runtime', 'node.exe')));
  ok('detectPack (bundled default, explicit override) / resolveNode');

  // 3. installer copies and rewrites machine paths
  const install1 = installBundled({
    pluginRoot: PLUGIN_ROOT,
    packRoot: packA,
    home: 'C:/Users/TestUser',
    apps: { scnet: 'F:/SCNet/app/计算服务.exe' },
    overwrite: false,
  });
  assert.ok(install1.copied >= 12, `expected copies, got ${install1.copied}`);
  assert.equal(install1.errors.length, 0);
  const scnetTxt = fs.readFileSync(path.join(packA, 'bridges', 'scnet-acp.mjs'), 'utf8');
  assert.ok(!scnetTxt.includes('C:/Users/ZhuanZ1'), 'home path should be rewritten');
  assert.ok(scnetTxt.includes('C:/Users/TestUser'), 'home rewrite target missing');
  assert.ok(scnetTxt.includes('F:/SCNet/app/计算服务.exe'), 'SCNet exe rewrite missing');
  const teleTxt = fs.readFileSync(path.join(packA, 'bridges', 'teleagent-acp.mjs'), 'utf8');
  // packRoot itself lives under the real user's temp dir on Windows, so strip it before checking leftovers.
  const teleNoPack = teleTxt.split(normalizePath(packA)).join('<PACK>');
  assert.ok(!teleNoPack.includes('C:/Users/ZhuanZ1'), 'teleagent home should be rewritten');
  assert.ok(teleNoPack.includes('C:/Users/TestUser'), 'teleagent home path');
  const qwenTxt = fs.readFileSync(path.join(packA, 'providers', 'qwenwork-acp.mjs'), 'utf8');
  assert.ok(!qwenTxt.includes('E:/T3Code'), 'root path should be rewritten');
  const install2 = installBundled({ pluginRoot: PLUGIN_ROOT, packRoot: packA, home: 'C:/Users/TestUser', apps: {}, overwrite: false });
  assert.equal(install2.copied, 0);
  assert.ok(install2.skipped >= 12);
  ok('installBundled copies + rewrites paths + idempotent');

  // 3b. rewrite rule unit check (any user name, any drive, slash + escaped backslash forms)
  const rules3b = buildRewrites({ packRoot: 'D:/pack', home: 'C:/Users/Z' });
  const rw = rewriteText("const a = 'C:\\\\Users\\\\ZhuanZ1\\\\x'; const b = 'E:/T3Code/y';", rules3b);
  assert.ok(rw.text.includes('C:/Users/Z') && rw.text.includes('D:/pack/y'));
  const rw2 = rewriteText("const c = 'F:/Users/SomeOtherUser/.office-raccoon'; const d = 'G:\\\\T3Code\\\\bridges';", rules3b);
  assert.ok(rw2.text.includes('C:/Users/Z/.office-raccoon'), 'any user name should map to current home');
  assert.ok(rw2.text.includes('D:/pack'), 'any drive letter T3Code root should map to pack root');
  ok('rewriteText: generic user/drive rewrites (slash + escaped backslash)');

  // 4. T3 settings sync (create / keep) + skip list
  const apiA = new AlmaApi(mock.base);
  const sync1 = await syncProviders({ api: apiA, packRoot: packA, skipIds: ['team', 'grok', 'traecn'] });
  assert.equal(sync1.source, 't3-settings');
  assert.equal(sync1.created, 2);
  assert.equal(sync1.failed, 0);
  assert.ok(mock.providers.has('scnet') && mock.providers.has('workbuddy'));
  assert.ok(!mock.providers.has('team') && !mock.providers.has('grok') && !mock.providers.has('teleagent'));
  const wb = mock.providers.get('workbuddy');
  assert.deepEqual(wb.acpArgs, ['E:/T3Code/providers/codebuddy-edition-launcher.mjs', 'cn']);
  const sync2 = await syncProviders({ api: apiA, packRoot: packA, skipIds: ['team', 'grok', 'traecn'] });
  assert.equal(sync2.created, 0);
  assert.equal(sync2.updated, 0);
  assert.equal(sync2.kept, 2);
  ok('syncProviders from T3 settings: create + idempotent keep + skip');

  // 4b. doubao patch applied when syncing older proxy
  const oldProxy = path.join(packA, 'providers', 'doubao-acp-proxy.mjs');
  fs.writeFileSync(oldProxy, [
    "import readline from 'node:readline';",
    'function handle(line) {',
    '  let out = line;',
    '  try {',
    '    const msg = JSON.parse(line);',
    '    out = JSON.stringify(msg);',
    '  } catch {}',
    '  return out;',
    '}',
  ].join('\n') + '\n');
  assert.equal(ensureDoubaoPatch(oldProxy), 'patched');
  assert.ok(fs.readFileSync(oldProxy, 'utf8').includes('injected clientInfo.name=alma'));
  assert.equal(ensureDoubaoPatch(oldProxy), 'already');
  assert.ok(fs.existsSync(oldProxy + '.bak-alma'));
  ok('ensureDoubaoPatch patches legacy proxy once');

  // 5. catalog sync on a fresh pack
  const packB = makeFakePack('packB', false);
  installBundled({ pluginRoot: PLUGIN_ROOT, packRoot: packB, home: 'C:/Users/TestUser', apps: {}, overwrite: false });
  const catSync = await syncProviders({ api: apiA, packRoot: packB, nodePath: 'C:/node/node.exe', pythonPath: 'C:/py/python.exe', skipIds: [] });
  assert.equal(catSync.source, 'catalog');
  assert.equal(catSync.desired, ADAPTERS.length);
  assert.equal(catSync.failed, 0);
  assert.equal(mock.providers.get('workbuddyai').acpArgs[1], 'ai');
  assert.equal(mock.providers.get('workbuddy').acpArgs[1], 'cn');
  assert.equal(mock.providers.get('phanthy').acpCommand, 'C:/py/python.exe');
  ok('syncProviders from catalog creates all adapters');

  // 6. quick + deep verify
  const q1 = await quickVerify(apiA, 'scnet');
  assert.equal(q1.ok, true);
  assert.equal(q1.count, 3);
  mock.providers.get('broken') || mock.providers.set('broken', { id: 'broken', type: 'acp' });
  const qBad = await quickVerify(apiA, 'broken');
  assert.equal(qBad.ok, false);
  assert.match(qBad.error, /bridge crashed|HTTP 500/);
  const d1 = await deepVerify(apiA, { providerId: 'teleagent', model: 'chat-flash', pollMs: 15, timeoutMs: 3000 });
  assert.equal(d1.ok, true);
  assert.equal(d1.matched, true);
  assert.equal(d1.reply, 'OK');
  assert.equal(mock.threads.size, 0, 'thread must be cleaned up');
  const dFail = await deepVerify(apiA, { providerId: 'scnet', model: 'quota-x', pollMs: 15, timeoutMs: 3000 });
  assert.equal(dFail.ok, false);
  assert.match(dFail.error, /quota/);
  assert.equal(mock.threads.size, 0);
  assert.equal(pickTestModel({ availableModels: [{ id: 'm1' }] }, null), 'm1');
  assert.equal(pickTestModel({}, { testModel: 'preset' }), 'preset');
  ok('quickVerify + deepVerify (pass/fail/cleanup)');

  // 7. plugin activation with mock context
  const posted = [];
  let panelHandler = null;
  const registeredCommands = {};
  const registeredTools = {};
  const notifications = [];
  const settingsValues = { 'bridgeManager.apiBase': mock.base, 'bridgeManager.packDir': packA, 'bridgeManager.prompt': '只回复 OK' };
  const statusItem = { text: '', tooltip: '', command: '', shown: false, show() { this.shown = true; }, hide() {}, dispose() {} };
  const panel = {
    shown: false,
    postMessage(m) { posted.push(m); return true; },
    onMessage(h) { panelHandler = h; return { dispose() {} }; },
    toggle() { this.shown = !this.shown; },
    show() { this.shown = true; },
    hide() { this.shown = false; },
    dispose() {},
  };
  const ctx = {
    id: 'alma-bridge-manager',
    extensionPath: PLUGIN_ROOT,
    storagePath: path.join(tmpRoot, 'storage'),
    globalStoragePath: path.join(tmpRoot, 'storage'),
    logger: { info() {}, warn() {}, error(...a) { console.error(...a); }, debug() {} },
    storage: {
      local: { async get(k, d) { return k in mockStorage ? mockStorage[k] : d; }, async set(k, v) { mockStorage[k] = v; } },
      workspace: { async get(k, d) { return d; }, async set() {} },
      secrets: { async get() { return undefined; }, async set() {}, async delete() {} },
    },
    tools: { register(id, def) { registeredTools[id] = def; return { dispose() {} }; } },
    commands: { register(id, fn) { registeredCommands[id] = fn; return { dispose() {} }; } },
    events: { on() { return { dispose() {} }; } },
    ui: {
      showNotification(msg, opts) { notifications.push({ msg, opts }); },
      showError(msg) { notifications.push({ msg, error: true }); },
      showWarning(msg) { notifications.push({ msg, warning: true }); },
      showQuickPick: async () => undefined,
      createPanel() { return panel; },
      createStatusBarItem() { return statusItem; },
      createToolbarButton() { return { icon: '', tooltip: '', show() {}, hide() {}, dispose() {} }; },
      withProgress: async (_o, task) => task({ report() {} }, { isCancellationRequested: false }),
    },
    settings: { get(k, d) { return k in settingsValues ? settingsValues[k] : d; }, async update(k, v) { settingsValues[k] = v; } },
  };
  const mockStorage = {};
  const act = await activate(ctx);
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(statusItem.shown);
  assert.match(statusItem.text, new RegExp(`^桥 \\d+/${ADAPTERS.length}`));
  assert.ok(registeredCommands.openPanel && registeredCommands.sync && registeredCommands.verifyAll && registeredCommands.installBridges && registeredCommands.deepTest);
  assert.ok(registeredTools.status && registeredTools.sync && registeredTools.verify);
  assert.ok(panelHandler, 'panel message handler registered');
  posted.length = 0;
  await panelHandler({ type: 'ready' });
  const stateMsg = posted.find((m) => m.type === 'state');
  assert.ok(stateMsg && stateMsg.state.rows.length === ADAPTERS.length);
  assert.equal(stateMsg.state.pack.root, normalizePath(packA));
  assert.ok(stateMsg.state.stats.installed >= 2);
  posted.length = 0;
  await panelHandler({ type: 'verify', id: 'scnet' });
  assert.ok(posted.some((m) => m.type === 'state' && m.state.rows.find((r) => r.id === 'scnet').lastQuick?.ok === true));
  const toolStatus = await registeredTools.status.execute({}, {});
  assert.equal(toolStatus.rows.length, ADAPTERS.length);
  act.dispose();
  ok('plugin activate: panel state, panel verify, commands, tools, status bar');

  console.log(`\nALL ${passed} TEST GROUPS PASSED`);
} finally {
  await new Promise((r) => mock.server.close(r));
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
}
