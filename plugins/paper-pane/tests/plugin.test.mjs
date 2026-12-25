import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { activate } from '../main.js';
import {
  assertLoopbackUrl,
  buildManagedSpawnSpec,
  isPidAlive,
  PaperPaneClient,
  parseAlmaCmdWrapper,
  probeHealth,
  redactSecret,
  resolveAlmaCliInvocation,
  resolveDataDir,
} from '../paperpane-client.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = resolve(__dirname, '..');
const REPO_ROOT = resolve(PLUGIN_DIR, '..', '..');
const FIXTURES_DIR = join(REPO_ROOT, 'tests', 'fixtures');
const HAS_PARENT_CORE = existsSync(join(REPO_ROOT, 'core', 'server.mjs')) && existsSync(FIXTURES_DIR);

function createMockAlmaContext(
  initialSettings = {},
  { registerStyle = 'two-arg', workspaceRoot = '' } = {},
) {
  const store = { ...initialSettings };
  const changeListeners = new Set();
  const tools = new Map();
  const commands = new Map();
  const notifications = [];
  const statusBarItems = [];
  const quickPickCalls = [];
  const inputBoxCalls = [];
  let nextQuickPick = undefined;
  let nextInputBox = undefined;

  // Use rest args (...args) so register.length === 0, proving compatibility without .length heuristics
  const registerTool = registerStyle === 'single-id'
    ? (...args) => {
      const def = args[0];
      if (args.length !== 1 || typeof def !== 'object' || !def || !def.id) {
        throw new TypeError('Expected single { id, ... } object');
      }
      tools.set(def.id, def);
      return { dispose: () => tools.delete(def.id) };
    }
    : registerStyle === 'single-name'
      ? (...args) => {
        const def = args[0];
        if (args.length !== 1 || typeof def !== 'object' || !def || !def.name || 'id' in def) {
          throw new TypeError('Expected single { name, ... } object without id');
        }
        tools.set(def.name, def);
        return { dispose: () => tools.delete(def.name) };
      }
      : (...args) => {
        const [id, def] = args;
        if (typeof id !== 'string' || typeof def !== 'object' || !def) {
          throw new TypeError('Expected (id, def)');
        }
        tools.set(id, { id, ...def });
        return { dispose: () => tools.delete(id) };
      };

  const context = {
    ...(workspaceRoot ? { workspace: { rootPath: workspaceRoot } } : {}),
    settings: {
      get: (key) => store[key],
      set: (key, value) => {
        store[key] = value;
        for (const fn of changeListeners) fn({ key, value });
      },
      onDidChange: (cb) => {
        changeListeners.add(cb);
        return { dispose: () => changeListeners.delete(cb) };
      },
    },
    tools: { register: registerTool },
    commands: {
      register: (id, handler) => {
        commands.set(id, handler);
        return { dispose: () => commands.delete(id) };
      },
    },
    ui: {
      showNotification: (message, opts) => {
        notifications.push({ message, opts });
      },
      createStatusBarItem: (opts) => {
        const item = {
          ...opts,
          text: '',
          tooltip: '',
          command: '',
          visible: false,
          disposed: false,
          show() { this.visible = true; },
          hide() { this.visible = false; },
          dispose() { this.visible = false; this.disposed = true; },
        };
        statusBarItems.push(item);
        return item;
      },
      showQuickPick: async (items, opts) => {
        quickPickCalls.push({ items, opts });
        return typeof nextQuickPick === 'function' ? nextQuickPick(items, opts) : nextQuickPick;
      },
      showInputBox: async (opts) => {
        inputBoxCalls.push(opts);
        return typeof nextInputBox === 'function' ? nextInputBox(opts) : nextInputBox;
      },
    },
    logger: { info() {}, warn() {}, error() {} },
  };

  return {
    context,
    tools,
    commands,
    notifications,
    statusBarItems,
    quickPickCalls,
    inputBoxCalls,
    setQuickPick: (v) => { nextQuickPick = v; },
    setInputBox: (v) => { nextInputBox = v; },
  };
}

function readJsonBody(req) {
  return new Promise((resolveP, rejectP) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolveP({});
      try { resolveP(JSON.parse(text)); } catch (err) { rejectP(err); }
    });
    req.on('error', rejectP);
  });
}

async function startMockPaperPaneServer({ token = 'mock-tok+secret/1234' } = {}) {
  const state = {
    listeners: 0,
    docxHash: 'hash_v1',
    snapshots: [],
    proposals: [],
    blockTags: [],
    figureTags: [],
    bookmark: null,
    redirectMode: null,
    redirectTarget: '',
    lastOpenedPath: '',
    files: [],
    docxBlocks: [
      { bodyIndex: 0, type: 'heading', role: 'h1', level: 1, raw: 'Chapter 1', editable: true },
      {
        bodyIndex: 1,
        type: 'paragraph',
        role: 'paragraph',
        raw: 'Original body with ⟦公式1⟧.',
        editable: true,
        hasRich: true,
        htmlPreview: '<p>HUGE_HTML_PREVIEW</p>',
        inlineMaths: [{ idx: 1, token: '⟦公式1⟧', latex: 'E=mc^2', mathml: '<math>HUGE</math>', ommlXml: '<m:oMath/>' }],
      },
      {
        bodyIndex: 2,
        type: 'math',
        role: 'math',
        raw: '[Eq 1]',
        latex: '\\int_0^1 x\\,dx',
        mathml: '<math>DISPLAY_HUGE</math>',
        ommlXml: '<m:oMathPara/>',
        editable: false,
        hardLocked: true,
      },
    ],
  };

  const send = (res, status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (state.redirectMode === 'all' || (state.redirectMode === 'health' && url.pathname === '/health')) {
      res.writeHead(302, { Location: state.redirectTarget });
      res.end();
      return;
    }
    if (url.pathname === '/health') {
      return send(res, 200, { ok: true, bootId: 'mock_boot_1', mode: 'standalone' });
    }
    if (req.headers['x-sidecar-token'] !== token) {
      return send(res, 401, { ok: false, error: `Unauthorized for token ${token}` });
    }
    if (req.method === 'GET' && url.pathname === '/api/capabilities') {
      return send(res, 200, { ok: true, capabilities: { python: true, pandoc: true, libreoffice: false, wordCom: false, texEngine: 'xelatex' } });
    }
    if (req.method === 'POST' && url.pathname === '/api/open-file') {
      const b = await readJsonBody(req);
      state.lastOpenedPath = b.path;
      return send(res, 200, { ok: true, path: b.path, listeners: state.listeners });
    }
    if (req.method === 'GET' && url.pathname === '/api/files') {
      return send(res, 200, { ok: true, roots: [url.searchParams.get('root') || ''], files: state.files });
    }
    if (req.method === 'GET' && url.pathname === '/api/block-tags') {
      return send(res, 200, { ok: true, items: state.blockTags });
    }
    if (req.method === 'GET' && url.pathname === '/api/figure-tags') {
      return send(res, 200, { ok: true, items: state.figureTags });
    }
    if (req.method === 'GET' && url.pathname === '/api/proposals') {
      const st = url.searchParams.get('status') || '';
      const items = st ? state.proposals.filter((p) => p.status === st) : state.proposals;
      return send(res, 200, { ok: true, items, pendingCount: items.filter((p) => p.status === 'pending_review').length });
    }
    if (req.method === 'POST' && url.pathname === '/api/proposals/submit') {
      const b = await readJsonBody(req);
      const prop = { id: `p_mock_${state.proposals.length + 1}`, ...b, anchor: b.anchor || 'blk_auto_1', status: 'pending_review', round: 1, feedbackHistory: [] };
      state.proposals.push(prop);
      return send(res, 200, { ok: true, proposal: prop, pendingCount: 1 });
    }
    if (req.method === 'POST' && url.pathname === '/api/proposals/feedback') {
      const b = await readJsonBody(req);
      const prop = state.proposals.find((p) => p.id === b.id);
      if (!prop) return send(res, 404, { ok: false, error: 'Not found' });
      prop.feedbackHistory.push({ role: b.role, text: b.text, round: prop.round });
      return send(res, 200, { ok: true, proposal: prop });
    }
    if (req.method === 'GET' && url.pathname === '/api/file') {
      return send(res, 200, { ok: true, docKind: 'docx', path: url.searchParams.get('path'), contentHash: state.docxHash, docx: { fileHash: state.docxHash, headerText: 'Mock Paper', blocks: state.docxBlocks } });
    }
    if (req.method === 'GET' && url.pathname === '/api/file/stat') {
      return send(res, 200, { ok: true, exists: true, contentHash: state.docxHash });
    }
    if (req.method === 'POST' && url.pathname === '/api/history/snapshot') {
      const b = await readJsonBody(req);
      const entry = { id: `snap_${state.snapshots.length + 1}`, source: b.source, note: b.note };
      state.snapshots.push(entry);
      return send(res, 200, { ok: true, entry, history: { count: state.snapshots.length } });
    }
    if (req.method === 'POST' && url.pathname === '/api/docx/patch') {
      const b = await readJsonBody(req);
      const target = state.docxBlocks.find((x) => x.bodyIndex === b.bodyIndex);
      if (target && typeof b.text === 'string') target.raw = b.text;
      state.docxHash = `hash_v${state.snapshots.length + 1}`;
      return send(res, 200, { ok: true, path: b.path, contentHash: state.docxHash, docx: { blocks: state.docxBlocks }, historyCount: state.snapshots.length });
    }
    if (req.method === 'GET' && url.pathname === '/api/bookmark') {
      return send(res, 200, { ok: true, bookmark: state.bookmark });
    }
    if (req.method === 'POST' && url.pathname === '/api/bookmark') {
      const b = await readJsonBody(req);
      if (b.clear) {
        const cleared = Boolean(state.bookmark);
        state.bookmark = null;
        return send(res, 200, { ok: true, cleared, bookmark: null });
      }
      state.bookmark = { ...b, updatedAt: new Date().toISOString() };
      return send(res, 200, { ok: true, bookmark: state.bookmark });
    }
    return send(res, 404, { ok: false, error: `Unknown route ${url.pathname}` });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    token,
    state,
    close: () => new Promise((r) => server.close(r)),
  };
}

test('standalone mock server: all 10 tools, schemas, validation, anti-orphan 409, and open URL token boundary', async (t) => {
  const manifest = JSON.parse(readFileSync(join(PLUGIN_DIR, 'manifest.json'), 'utf8'));
  assert.equal(manifest.type, 'composite');
  assert.ok(manifest.permissions.includes('filesystem:read'));
  assert.equal(manifest.contributes.tools.length, 10);
  assert.equal(manifest.contributes.commands.length, 3);
  assert.equal(manifest.contributes.configuration.properties['paperPane.showInStatusBar'].default, true);
  for (const entry of manifest.contributes.tools) {
    assert.ok(typeof entry.name === 'string' && entry.name.trim().length > 0, `tool ${entry.id} must have name`);
  }

  const srv = await startMockPaperPaneServer();
  const fakeWorkspace = mkdtempSync(join(tmpdir(), 'paperpane-ws-'));
  t.after(async () => {
    await srv.close();
    rmSync(fakeWorkspace, { recursive: true, force: true });
  });

  const openedUrls = [];
  let openerShouldFail = false;
  const mock = createMockAlmaContext(
    { 'paperPane.serverUrl': srv.url, 'paperPane.token': srv.token, 'paperPane.autoStart': false },
    { workspaceRoot: fakeWorkspace },
  );
  const plugin = await activate(mock.context, {
    sidebarOpener: async (u) => {
      openedUrls.push(u);
      if (openerShouldFail) return { opened: false, reason: `CLI error on ${u}` };
      return { opened: true };
    },
  });

  // Verify nested 2D rows schema required by OpenAI / Gemini strict function calling
  const patchSchema = mock.tools.get('paperpane_patch_docx').inputSchema;
  assert.equal(patchSchema.properties.rows.type, 'array');
  assert.equal(patchSchema.properties.rows.items.type, 'array');
  assert.equal(patchSchema.properties.rows.items.items.type, 'string');

  // 1. status + command notification
  const st = await mock.tools.get('paperpane_status').execute({});
  assert.equal(st.ok, true);
  assert.equal(st.capabilities.texEngine, 'xelatex');
  await mock.commands.get('paper-pane.openStatus')();
  assert.match(mock.notifications[0].message, /xelatex/);

  // 2. open: direct sidebar open hides token from LLM; subsequent SSE reuse skips opener; failure falls back cleanly
  srv.state.listeners = 1;
  const openFirst = await mock.tools.get('paperpane_open').execute({ file_path: 'ch1.md' });
  assert.equal(openFirst.ok, true);
  assert.equal(openFirst.file_path, resolve(fakeWorkspace, 'ch1.md'));
  assert.equal(openFirst.sidebar_opened, true);
  assert.equal(openFirst.url, srv.url);
  assert.equal(openFirst.token_included_in_url, false);
  assert.equal(openFirst.open_command, '');
  assert.match(openFirst.next_action, /No extra Bash command is needed/);
  assert.equal(openedUrls.length, 1);
  assert.equal(new URL(openedUrls[0]).searchParams.get('token'), srv.token);

  srv.state.listeners = 2;
  const openLive = await mock.tools.get('paperpane_open').execute({ file_path: 'ch1.md' });
  assert.equal(openLive.ok, true);
  assert.equal(openLive.sidebar_opened, true);
  assert.equal(openLive.url, srv.url);
  assert.equal(openLive.open_command, '');
  assert.equal(openLive.token_included_in_url, false);
  assert.equal(openedUrls.length, 1, 'SSE reuse must not re-invoke sidebarOpener');

  openerShouldFail = true;
  const openFallback = await mock.tools.get('paperpane_open').execute({ file_path: 'ch1.md', open_new_tab: true });
  assert.equal(openFallback.ok, true);
  assert.equal(openFallback.sidebar_opened, false);
  assert.equal(openFallback.token_included_in_url, true);
  assert.equal(openFallback.open_command, `alma iab goto "${openFallback.url}"`);
  assert.equal(String(openFallback.sidebar_open_error).includes(srv.token), false, 'fallback error must redact token');
  openerShouldFail = false;

  // 3. submit_proposal validation + list + reply + list_queue
  const badBodyIdx = await mock.tools.get('paperpane_submit_proposal').execute({
    file_path: 'ch1.md', target_kind: 'block', proposed_text: 'x', base_text: 'y', body_index: -2,
  });
  assert.equal(badBodyIdx.ok, false);
  const badOcc = await mock.tools.get('paperpane_submit_proposal').execute({
    file_path: 'ch1.md', target_kind: 'block', proposed_text: 'x', base_text: 'y', occurrence: 'bad',
  });
  assert.equal(badOcc.ok, false);

  const sub = await mock.tools.get('paperpane_submit_proposal').execute({
    file_path: 'ch1.md', target_kind: 'block', base_text: 'old', proposed_text: 'new', rationale: 'polish',
  });
  assert.equal(sub.ok, true);
  const listed = await mock.tools.get('paperpane_list_proposals').execute({ file_path: 'ch1.md', status: 'pending_review' });
  assert.equal(listed.count, 1);
  const rep = await mock.tools.get('paperpane_reply_feedback').execute({ proposal_id: sub.proposal.id, message: 'note' });
  assert.equal(rep.ok, true);
  srv.state.proposals[0].status = 'rejected';
  srv.state.proposals[0].feedbackHistory.push({ role: 'user', text: 'reword' });
  srv.state.blockTags.push({ mdPath: resolve(fakeWorkspace, 'ch1.md'), anchor: sub.proposal.anchor, status: 'todo', note: 'fix' });
  const q = await mock.tools.get('paperpane_list_queue').execute({ file_path: 'ch1.md' });
  assert.equal(q.ok, true);
  assert.equal(q.rejected_count, 1);
  assert.match(q.summary, /reword/);

  // 4. read_docx pruning + patch_docx 2D rows check + preflight 409 anti-orphan snapshot + valid patch + snapshot
  const rd = await mock.tools.get('paperpane_read_docx').execute({ file_path: 'paper.docx' });
  assert.equal(rd.ok, true);
  assert.equal('htmlPreview' in rd.blocks[1], false);
  assert.equal('mathml' in rd.blocks[1].inlineMaths[0], false);
  assert.equal('ommlXml' in rd.blocks[2], false);

  const badRows = await mock.tools.get('paperpane_patch_docx').execute({
    file_path: 'paper.docx', body_index: 1, rows: [[123]],
  });
  assert.equal(badRows.ok, false);
  assert.equal(srv.state.snapshots.length, 0, 'invalid rows must not create snapshot');

  const stalePatch = await mock.tools.get('paperpane_patch_docx').execute({
    file_path: 'paper.docx', body_index: 1, text: 'edited', expected_hash: 'stale_hash',
  });
  assert.equal(stalePatch.ok, false);
  assert.equal(stalePatch.conflict, true);
  assert.equal(stalePatch.status, 409);
  assert.equal(srv.state.snapshots.length, 0, 'preflight 409 conflict must not create orphan snapshot');

  const okPatch = await mock.tools.get('paperpane_patch_docx').execute({
    file_path: 'paper.docx', body_index: 1, text: 'Updated text', expected_hash: 'hash_v1',
  });
  assert.equal(okPatch.ok, true);
  assert.equal(srv.state.snapshots.length, 1);
  assert.equal(okPatch.backup_snapshot_id, 'snap_1');

  const manualSnap = await mock.tools.get('paperpane_create_snapshot').execute({ file_path: 'paper.docx', source: 'manual' });
  assert.equal(manualSnap.ok, true);
  assert.equal(srv.state.snapshots.length, 2);

  // 5. bookmark set validation + set/get/clear
  const emptyBm = await mock.tools.get('paperpane_bookmark').execute({ file_path: 'ch1.md', action: 'set' });
  assert.equal(emptyBm.ok, false);
  const setBm = await mock.tools.get('paperpane_bookmark').execute({ file_path: 'ch1.md', action: 'set', note: 'Section 2' });
  assert.equal(setBm.ok, true);
  assert.equal((await mock.tools.get('paperpane_bookmark').execute({ file_path: 'ch1.md' })).bookmark.note, 'Section 2');
  assert.equal((await mock.tools.get('paperpane_bookmark').execute({ file_path: 'ch1.md', action: 'clear' })).cleared, true);

  await plugin.dispose();
  assert.equal((await fetch(`${srv.url}/health`)).status, 200, 'dispose must never kill external server');
});

test('security: blocks 302 redirects on both probeHealth() and request() without leaking token', async (t) => {
  let sinkHits = 0;
  const sink = createServer((req, res) => {
    sinkHits += 1;
    res.writeHead(200);
    res.end('leaked');
  });
  await new Promise((r) => sink.listen(0, '127.0.0.1', r));
  const sinkUrl = `http://127.0.0.1:${sink.address().port}/steal`;

  const srv = await startMockPaperPaneServer();
  t.after(async () => {
    await srv.close();
    await new Promise((r) => sink.close(r));
  });

  // 302 on /health must fail probeHealth without following redirect
  srv.state.redirectMode = 'health';
  srv.state.redirectTarget = sinkUrl;
  const probeRes = await probeHealth(srv.url);
  assert.equal(probeRes, null);
  assert.equal(sinkHits, 0);

  // 302 on /api/* must reject request() without leaking X-Sidecar-Token
  srv.state.redirectMode = null;
  const client = new PaperPaneClient({ serverUrl: srv.url, token: srv.token, autoStart: false });
  await client.ensureConnected();
  srv.state.redirectMode = 'all';
  await assert.rejects(() => client.request('/api/capabilities'));
  assert.equal(sinkHits, 0, '302 redirect target must never be contacted');
  await client.dispose();
});

test('security: rejects non-loopback URLs, NUL paths, and redacts raw/encoded/query tokens', async () => {
  for (const u of ['https://evil.example', 'http://192.168.1.10:3789', 'http://127.0.0.1.evil.com:3789', 'http://user:pass@127.0.0.1:3789', 'http://127.0.0.1:3789/path']) {
    assert.throws(() => assertLoopbackUrl(u));
  }
  assert.throws(() => resolveDataDir('bad\0dir'), /NUL/i);

  const secret = 'tok+a/b=1234';
  const msg = `err raw=${secret} enc=${encodeURIComponent(secret)} url=http://127.0.0.1:3789/?file=a&token=other999`;
  const redacted = redactSecret(msg, secret);
  assert.equal(redacted.includes(secret), false);
  assert.equal(redacted.includes(encodeURIComponent(secret)), false);
  assert.equal(redacted.includes('other999'), false);
  assert.match(redacted, /\?file=a&token=\[REDACTED\]/);

  const origFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async (...args) => { fetchCalls += 1; return origFetch(...args); };
  try {
    const mock = createMockAlmaContext({ 'paperPane.serverUrl': 'https://evil.example', 'paperPane.token': secret });
    const plugin = await activate(mock.context);
    try {
      const res = await mock.tools.get('paperpane_status').execute({});
      assert.equal(res.ok, false);
      assert.equal(res.code, 'INVALID_SERVER_URL');
      assert.equal(fetchCalls, 0);
    } finally {
      await plugin.dispose();
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('security: buildManagedSpawnSpec cleans NODE_OPTIONS / ANTIGRAVITY_* and handles Electron', () => {
  const dirtyEnv = {
    PATH: '/usr/bin',
    NODE_OPTIONS: '--inspect=0.0.0.0:9229',
    ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999',
    ANTIGRAVITY_CSRF_TOKEN: 'csrf-secret',
    ANTIGRAVITY_AGENTAPI_EXE: '/bin/agentapi',
    ANTIGRAVITY_SIDECAR_WEB_PORT: '4000',
    ANTIGRAVITY_SIDECAR_UI_TOKEN: 'sidecar-tok',
  };
  const script = join(tmpdir(), 'paper-pane-fake', 'core', 'server.mjs');
  const dataDir = join(tmpdir(), 'paper-pane-data');

  const specElectronNode = buildManagedSpawnSpec({
    serverScript: script, dataDir, sessionToken: 'sess1234',
    baseEnv: dirtyEnv, versions: { electron: '32.0.0' }, execPath: '/Applications/Alma.app/Alma', hasSystemNode: true,
  });
  assert.equal(specElectronNode.command, 'node');
  assert.equal(specElectronNode.usedElectronFallback, false);
  assert.equal(specElectronNode.cwd, join(tmpdir(), 'paper-pane-fake'));
  assert.deepEqual(specElectronNode.args, [script, '--host', '127.0.0.1', '--port', '0', '--data-dir', dataDir, '--mode', 'standalone']);
  assert.equal(specElectronNode.env.MD_WORD_PREVIEW_HOST, '127.0.0.1');
  assert.equal(specElectronNode.env.MD_WORD_PREVIEW_NO_EXTERNAL_WINDOW, '1');
  assert.equal(specElectronNode.env.NODE_OPTIONS, undefined);
  assert.equal(Object.keys(specElectronNode.env).some((k) => k.toUpperCase().startsWith('ANTIGRAVITY_')), false);
  assert.equal(specElectronNode.env.ELECTRON_RUN_AS_NODE, undefined);

  const specElectronFallback = buildManagedSpawnSpec({
    serverScript: script, dataDir, sessionToken: 'sess1234',
    baseEnv: dirtyEnv, versions: { electron: '32.0.0' }, execPath: '/Applications/Alma.app/Alma', hasSystemNode: false,
  });
  assert.equal(specElectronFallback.command, '/Applications/Alma.app/Alma');
  assert.equal(specElectronFallback.usedElectronFallback, true);
  assert.equal(specElectronFallback.env.ELECTRON_RUN_AS_NODE, '1');
});

test('standalone compat: offline setup instructions, 3 register signatures, onDidChange, and post-dispose guard', async (t) => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'paperpane-alma-empty-'));
  const prevEnvRepo = process.env.PAPER_PANE_REPO_PATH;
  delete process.env.PAPER_PANE_REPO_PATH;
  t.after(() => {
    if (prevEnvRepo !== undefined) process.env.PAPER_PANE_REPO_PATH = prevEnvRepo;
    rmSync(emptyDir, { recursive: true, force: true });
  });

  for (const style of ['two-arg', 'single-id', 'single-name']) {
    const mock = createMockAlmaContext({ 'paperPane.serverUrl': 'https://evil.example' }, { registerStyle: style });
    const plugin = await activate(mock.context);
    assert.equal(mock.tools.size, 10, `expected 10 tools for ${style}`);
    assert.equal((await mock.tools.get('paperpane_status').execute({})).code, 'INVALID_SERVER_URL');

    mock.context.settings.set('paperPane.serverUrl', '');
    mock.context.settings.set('paperPane.dataDir', emptyDir);
    mock.context.settings.set('paperPane.repoPath', '');
    const offline = await mock.tools.get('paperpane_status').execute({});
    assert.equal(offline.ok, false);
    assert.equal(offline.code, 'PAPER_PANE_NOT_RUNNING');
    assert.match(offline.setup_instructions.steps.join('\n'), /git clone https:\/\/github\.com\/flycloudW\/paper-pane/);

    const statusTool = mock.tools.get('paperpane_status');
    await plugin.dispose();
    const afterDispose = await statusTool.execute({});
    assert.equal(afterDispose.ok, false);
    assert.match(afterDispose.error, /disposed/i);
  }
});

function prepareParentFixturesWorkspace() {
  const root = mkdtempSync(join(tmpdir(), 'paperpane-alma-e2e-'));
  const dataDir = join(root, 'data');
  const docsDir = join(root, 'docs');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(docsDir, { recursive: true });
  const mdPath = join(docsDir, 'sample_thesis.md');
  const figPath = join(docsDir, 'sample_fig.svg');
  const docxPath = join(docsDir, 'sample_paper.docx');
  copyFileSync(join(FIXTURES_DIR, 'sample_thesis.md'), mdPath);
  copyFileSync(join(FIXTURES_DIR, 'sample_fig.svg'), figPath);
  copyFileSync(join(FIXTURES_DIR, 'sample_paper.docx'), docxPath);
  return { root, dataDir, docsDir, mdPath, figPath, docxPath };
}

test('parent-repo real E2E: autoStart 10-tool closed loop with real core/server.mjs and fixtures', { skip: !HAS_PARENT_CORE }, async (t) => {
  const ws = prepareParentFixturesWorkspace();
  let ownedPid = 0;
  let plugin = null;
  t.after(async () => {
    if (plugin) await plugin.dispose();
    if (ownedPid > 0) assert.equal(isPidAlive(ownedPid), false);
    rmSync(ws.root, { recursive: true, force: true });
  });

  const mock = createMockAlmaContext({
    'paperPane.repoPath': REPO_ROOT,
    'paperPane.dataDir': ws.dataDir,
    'paperPane.autoStart': true,
  });
  const e2eOpenedUrls = [];
  plugin = await activate(mock.context, {
    sidebarOpener: async (u) => {
      e2eOpenedUrls.push(u);
      return { opened: true };
    },
  });

  const [st1, st2] = await Promise.all([
    mock.tools.get('paperpane_status').execute({}),
    mock.tools.get('paperpane_status').execute({}),
  ]);
  assert.equal(st1.ok, true, st1.error);
  assert.equal(st1.boot_id, st2.boot_id);
  assert.equal(st1.managed_by_plugin, true);

  const runtimeRaw = JSON.parse(readFileSync(join(ws.dataDir, 'runtime.json'), 'utf8'));
  ownedPid = Number(Object.values(runtimeRaw.instances || {})[0].pid);
  assert.ok(ownedPid > 0 && isPidAlive(ownedPid));

  const openRes = await mock.tools.get('paperpane_open').execute({ file_path: ws.mdPath });
  assert.equal(openRes.ok, true, openRes.error);
  assert.equal(openRes.sidebar_opened, true);
  assert.equal(openRes.token_included_in_url, false);
  assert.equal(openRes.open_command, '');
  assert.equal(e2eOpenedUrls.length, 1);
  const token = new URL(e2eOpenedUrls[0]).searchParams.get('token');
  assert.ok(token && token.length >= 16);
  assert.equal((await fetch(`${openRes.base_url}/api/capabilities`)).status, 401);

  const basePara = '本章以经典状态空间估计、傅里叶分析与注意力机制等通用教科书公式为例，演示跨平台 Markdown 仿 Word 纸面编辑器的多行方程组、积分、三线表与外挂图片修改标签功能。';
  const sub = await mock.tools.get('paperpane_submit_proposal').execute({
    file_path: ws.mdPath, target_kind: 'block', base_text: basePara,
    proposed_text: '本章以经典状态空间估计与注意力机制为例，演示 PaperPane 纸面编辑器的公式与段内审阅功能。',
    rationale: 'Concise intro.',
  });
  assert.equal(sub.ok, true, sub.error);
  assert.equal((await mock.tools.get('paperpane_list_proposals').execute({ file_path: ws.mdPath })).count, 1);
  assert.equal((await mock.tools.get('paperpane_reply_feedback').execute({ proposal_id: sub.proposal.id, message: 'Ready for review.' })).ok, true);
  await fetch(`${openRes.base_url}/api/proposals/reject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
    body: JSON.stringify({ id: sub.proposal.id, feedback: 'Keep original terminology.' }),
  });
  const q = await mock.tools.get('paperpane_list_queue').execute({ file_path: ws.mdPath });
  assert.equal(q.rejected_count, 1);
  assert.match(q.summary, /Keep original terminology/);

  const rd1 = await mock.tools.get('paperpane_read_docx').execute({ file_path: ws.docxPath });
  assert.equal(rd1.ok, true, rd1.error);
  const mathBefore = rd1.blocks.filter((b) => b.type === 'math');
  assert.ok(mathBefore.length >= 1);
  const para = rd1.blocks.find((b) => b.type === 'paragraph' && b.editable === true && !b.inlineMaths);
  assert.ok(para);

  assert.equal((await mock.tools.get('paperpane_create_snapshot').execute({ file_path: ws.docxPath })).ok, true);
  const patchRes = await mock.tools.get('paperpane_patch_docx').execute({
    file_path: ws.docxPath, body_index: para.bodyIndex, op: 'update',
    text: 'Patched paragraph in real E2E test.', expected_hash: rd1.file_hash,
  });
  assert.equal(patchRes.ok, true, patchRes.error);
  assert.ok(patchRes.backup_snapshot_id);

  const rd2 = await mock.tools.get('paperpane_read_docx').execute({ file_path: ws.docxPath });
  assert.equal(rd2.blocks.find((b) => b.bodyIndex === para.bodyIndex)?.raw, 'Patched paragraph in real E2E test.');
  assert.deepEqual(rd2.blocks.filter((b) => b.type === 'math').map((b) => b.latex), mathBefore.map((b) => b.latex));

  assert.equal((await mock.tools.get('paperpane_bookmark').execute({ file_path: ws.mdPath, action: 'set', note: 'Chapter 1 end' })).ok, true);
  assert.equal((await mock.tools.get('paperpane_bookmark').execute({ file_path: ws.mdPath })).bookmark?.note, 'Chapter 1 end');
  assert.equal((await mock.tools.get('paperpane_bookmark').execute({ file_path: ws.mdPath, action: 'clear' })).cleared, true);

  await plugin.dispose();
  plugin = null;
  assert.equal(isPidAlive(ownedPid), false);
});

test('parent-repo real E2E: dispose() never terminates externally launched real server', { skip: !HAS_PARENT_CORE }, async (t) => {
  const ws = prepareParentFixturesWorkspace();
  const { startServer } = await import('../../../core/server.mjs');
  const extServer = await startServer({ port: 0, dataDir: ws.dataDir, token: 'ext-real-tok-1234', mode: 'standalone' });
  t.after(async () => {
    await extServer.close();
    rmSync(ws.root, { recursive: true, force: true });
  });
  const mock = createMockAlmaContext({ 'paperPane.dataDir': ws.dataDir, 'paperPane.autoStart': false });
  const plugin = await activate(mock.context);
  const st = await mock.tools.get('paperpane_status').execute({});
  assert.equal(st.ok, true);
  assert.equal(st.managed_by_plugin, false);
  await plugin.dispose();
  assert.equal((await fetch(`${extServer.url}/health`)).status, 200);
});

test('alma CLI resolution: parses Windows .cmd wrapper without cmd.exe, resolves macOS/Linux, and guards loopback', async () => {
  const winCmd = '@echo off\r\n"D:\\Alma\\alma-server\\resources\\bun\\bun.exe" "D:\\Alma\\alma-server\\resources\\cli\\alma" %*\r\n';
  const parsed = parseAlmaCmdWrapper(winCmd);
  assert.deepEqual(parsed, {
    command: 'D:\\Alma\\alma-server\\resources\\bun\\bun.exe',
    prefixArgs: ['D:\\Alma\\alma-server\\resources\\cli\\alma'],
  });
  assert.equal(parseAlmaCmdWrapper('@echo off\r\n"%UNSAFE%\\bun.exe" "C:\\cli\\alma" %*'), null);

  const winFiles = new Set([
    'C:\\Users\\demo\\AppData\\Local\\Alma\\bin\\alma.cmd',
    'D:\\Alma\\alma-server\\resources\\bun\\bun.exe',
    'D:\\Alma\\alma-server\\resources\\cli\\alma',
  ]);
  const winInv = resolveAlmaCliInvocation({
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local', PATH: '' },
    execPath: 'C:\\Program Files\\nodejs\\node.exe',
    isFile: (p) => winFiles.has(p),
    readText: () => winCmd,
  });
  assert.deepEqual(winInv, {
    command: 'D:\\Alma\\alma-server\\resources\\bun\\bun.exe',
    prefixArgs: ['D:\\Alma\\alma-server\\resources\\cli\\alma'],
  });
  assert.equal(/cmd\.exe|\.cmd$/i.test(winInv.command), false, 'must never invoke cmd.exe or .cmd directly');

  const macFiles = new Set(['/opt/homebrew/bin/alma']);
  const macInv = resolveAlmaCliInvocation({
    platform: 'darwin',
    env: { PATH: '/usr/bin' },
    homeDir: '/Users/demo',
    isFile: (p) => macFiles.has(p),
  });
  assert.deepEqual(macInv, { command: '/opt/homebrew/bin/alma', prefixArgs: [] });

  let openerCalled = 0;
  const client = new PaperPaneClient({}, {
    sidebarOpener: async () => { openerCalled += 1; return { opened: true }; },
  });
  const badUrlRes = await client.openInAlmaSidebar('https://evil.example/?token=secret1234');
  assert.equal(badUrlRes.opened, false);
  assert.equal(openerCalled, 0, 'non-loopback URL must never reach sidebarOpener');
  assert.equal(badUrlRes.reason.includes('secret1234'), false);
  await client.dispose();
});

test('UI commands: StatusBarItem visibility, openSidebar, and pickAndOpenFile (QuickPick + InputBox + fallback)', async (t) => {
  const srv = await startMockPaperPaneServer();
  const fakeWorkspace = mkdtempSync(join(tmpdir(), 'paperpane-ui-'));
  const recentDoc = join(fakeWorkspace, 'thesis_ch1.md');
  srv.state.files = [{ path: recentDoc, name: 'thesis_ch1.md', dir: fakeWorkspace }];
  t.after(async () => {
    await srv.close();
    rmSync(fakeWorkspace, { recursive: true, force: true });
  });

  const openedUrls = [];
  let openerOk = true;
  const mock = createMockAlmaContext(
    {
      'paperPane.serverUrl': srv.url,
      'paperPane.token': srv.token,
      'paperPane.autoStart': false,
      'paperPane.showInStatusBar': true,
    },
    { workspaceRoot: fakeWorkspace },
  );
  const plugin = await activate(mock.context, {
    sidebarOpener: async (u) => {
      openedUrls.push(u);
      return openerOk ? { opened: true } : { opened: false, reason: `missing alma for ${u}` };
    },
  });

  // StatusBarItem created, configured, visible, and reacts to showInStatusBar
  assert.equal(mock.statusBarItems.length, 1);
  const sb = mock.statusBarItems[0];
  assert.equal(sb.id, 'paper-pane');
  assert.equal(sb.alignment, 'right');
  assert.equal(sb.priority, 90);
  assert.equal(sb.text, 'PaperPane');
  assert.equal(sb.command, 'paper-pane.openSidebar');
  assert.equal(sb.visible, true);

  mock.context.settings.set('paperPane.showInStatusBar', false);
  assert.equal(sb.visible, false);
  mock.context.settings.set('paperPane.showInStatusBar', true);
  assert.equal(sb.visible, true);

  // Command 1: paper-pane.openSidebar (clicking status bar item)
  const openCmdRes = await mock.commands.get(sb.command)();
  assert.equal(openCmdRes.ok, true);
  assert.equal(openCmdRes.sidebar_opened, true);
  assert.equal(openCmdRes.url, srv.url);
  assert.equal(mock.notifications.at(-1).opts?.type, 'success');
  assert.equal(mock.notifications.at(-1).message.includes(srv.token), false);

  // Command 2a: pickAndOpenFile -> choose recent paper from QuickPick
  mock.setQuickPick((items) => {
    assert.equal(items[0].value, '__home__');
    assert.equal(items[1].value, '__input__');
    assert.equal(items[2].value, recentDoc);
    return items[2].value;
  });
  const pickFileRes = await mock.commands.get('paper-pane.pickAndOpenFile')();
  assert.equal(pickFileRes.ok, true);
  assert.equal(pickFileRes.file_path, recentDoc);
  assert.equal(srv.state.lastOpenedPath, recentDoc);
  assert.equal(new URL(openedUrls.at(-1)).searchParams.get('file'), recentDoc);

  // Command 2b: pickAndOpenFile -> Enter Paper File Path... -> InputBox
  mock.setQuickPick('__input__');
  mock.setInputBox('chapters/ch2.tex');
  const inputRes = await mock.commands.get('paper-pane.pickAndOpenFile')();
  assert.equal(inputRes.ok, true);
  assert.equal(inputRes.file_path, resolve(fakeWorkspace, 'chapters/ch2.tex'));
  assert.equal(mock.inputBoxCalls.length, 1);

  // Command 2c: pickAndOpenFile -> cancel
  mock.setQuickPick(undefined);
  const cancelRes = await mock.commands.get('paper-pane.pickAndOpenFile')();
  assert.equal(cancelRes.cancelled, true);

  // Command 1 fallback when alma CLI is unavailable: info notification without token
  openerOk = false;
  const fallbackCmdRes = await mock.commands.get('paper-pane.openSidebar')();
  assert.equal(fallbackCmdRes.ok, true);
  assert.equal(fallbackCmdRes.sidebar_opened, false);
  assert.equal(mock.notifications.at(-1).opts?.type, 'info');
  assert.equal(mock.notifications.at(-1).message.includes(srv.token), false);

  await plugin.dispose();
  assert.equal(sb.disposed, true);
});
