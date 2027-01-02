// SCnet (超算互联网「计算服务」客户端) <-> ACP v1 stdio bridge for T3 Code.
// - Talks directly to the running SCnet desktop client's local agent pipe using the
//   runtime descriptor (<APPDATA>\scnet-client\cli\runtime.json): { socketPath, token }.
// - Implements ACP stdio: initialize, session/new, session/set_model, session/prompt,
//   session/cancel, session/close.
// - Streams assistant text deltas from SCnet session events + polls `sessions.open`
//   every 1.2s as a reliable source of truth for deltas, auto-approvals and turn end.
// - Exposes the visible SCnet models from ~/.sclaw/agent/models.json as T3's model dropdown.
// - Cleans up SCnet-side sessions on session/close and bridge exit (no leftover test threads).

import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const APPDATA = process.env.APPDATA || 'C:\\Users\\cuddl\\AppData\\Roaming';
const USERPROFILE = process.env.USERPROFILE || 'C:\\Users\\cuddl';
const RUNTIME_JSON = process.env.SCNET_RUNTIME_JSON || path.join('C:/Users/ZhuanZ1/AppData/Roaming', 'scnet-client', 'cli', 'runtime.json');
const MODELS_JSON = process.env.SCNET_MODELS_JSON || path.join('C:/Users/ZhuanZ1', '.sclaw', 'agent', 'models.json');
const SETTINGS_JSON = process.env.SCNET_SETTINGS_JSON || path.join('C:/Users/ZhuanZ1', '.sclaw', 'agent', 'settings.json');
const SCNET_EXE = process.env.SCNET_APP_EXE || 'E:/scnet-client/计算服务.exe';
const AUTO_APPROVE = process.env.SCNET_AUTO_APPROVE !== '0';
const POLL_MS = Number(process.env.SCNET_POLL_MS || 1200);
const MAX_TURN_MS = Number(process.env.SCNET_MAX_TURN_MS || 30 * 60 * 1000);

const CONFIRMATION = { confirmWrite: true, confirmNetwork: true, confirmDestructive: true };

function logErr(...args) {
  // Diagnostics only go to stderr; stdout is reserved for ACP JSON-RPC frames.
  process.stderr.write('[scnet-acp] ' + args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ') + '\n');
}

function loadRuntimeDesc() {
  const raw = fs.readFileSync(RUNTIME_JSON, 'utf8');
  const desc = JSON.parse(raw);
  if (!desc || !desc.socketPath || !desc.token) throw new Error('SCnet runtime.json 缺少 socketPath 或 token');
  return desc;
}

function loadModels() {
  let defaultModel = process.env.SCNET_DEFAULT_MODEL || '';
  try {
    const settings = JSON.parse(fs.readFileSync(SETTINGS_JSON, 'utf8'));
    if (!defaultModel && settings.defaultModel) defaultModel = settings.defaultModel;
  } catch {}
  const mj = JSON.parse(fs.readFileSync(MODELS_JSON, 'utf8'));
  const prov = mj?.providers?.scnet || {};
  const all = Array.isArray(prov.models) ? prov.models : [];
  const visible = Array.isArray(prov.visibleModelIds) && prov.visibleModelIds.length ? new Set(prov.visibleModelIds) : null;
  const filtered = all.filter((m) => m && m.id && (!visible || visible.has(m.id)));
  const availableModels = filtered.map((m) => ({
    modelId: m.id,
    name: m.name || m.id,
    description: (m.tags && m.tags.length ? m.tags.join(' · ') : 'SCnet 模型'),
  }));
  if (!availableModels.length) {
    availableModels.push({ modelId: defaultModel || 'SCNet-Max', name: defaultModel || 'SCNet-Max', description: 'SCnet 默认模型' });
  }
  if (!defaultModel || !availableModels.some((m) => m.modelId === defaultModel)) {
    defaultModel = availableModels[0].modelId;
  }
  return { defaultModel, availableModels, modelSet: new Set(availableModels.map((m) => m.modelId)) };
}

const catalog = loadModels();

function normalizeModelId(raw) {
  if (!raw) return catalog.defaultModel;
  let m = String(raw).trim();
  if (catalog.modelSet.has(m)) return m;
  // T3 may pass prefixed ids such as "scnet/GLM-5.4" or "scnet:GLM-5.4"
  m = m.replace(/^scnet[:/]/i, '');
  if (m.includes('/')) m = m.split('/').pop();
  if (catalog.modelSet.has(m)) return m;
  return catalog.defaultModel;
}

// ---------- Named pipe JSON-RPC client ----------

function callRaw(method, payload, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    let desc;
    try { desc = loadRuntimeDesc(); } catch (e) { reject(e); return; }
    const id = crypto.randomUUID();
    const s = net.createConnection(desc.socketPath);
    let buf = '';
    const chunks = [];
    let resultMsg = null;
    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      s.destroy();
      err ? reject(err) : resolve(val);
    };
    const timer = setTimeout(() => finish(new Error(`SCnet RPC 超时: ${method}`)), timeoutMs);
    s.on('connect', () => {
      s.write(JSON.stringify({ id, method, payload, token: desc.token, acceptResultChunks: true }) + '\n');
    });
    s.on('data', (d) => {
      buf += d.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        let e;
        try { e = JSON.parse(line); } catch { continue; }
        if (e.id !== id) continue;
        if (e.type === 'result') resultMsg = e;
        else if (e.type === 'result_chunk') chunks.push(Buffer.from(e.data, 'base64'));
        else if (e.type === 'error') return finish(new Error('SCnet RPC 错误: ' + (e.message || JSON.stringify(e))));
        else if (e.type === 'end') {
          let full = resultMsg;
          try { if (chunks.length) full = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
          if (full?.error) return finish(new Error(full.error.message || JSON.stringify(full.error)));
          return finish(null, full?.payload);
        }
      }
    });
    s.on('error', (e) => finish(e));
    s.on('close', () => {
      if (done) return;
      if (resultMsg) return finish(null, resultMsg.payload);
      finish(new Error('SCnet 管道在返回结果前关闭: ' + method));
    });
  });
}

function unwrapEnvelope(val, op) {
  if (val && typeof val === 'object' && 'ok' in val) {
    if (!val.ok) {
      const f = val.failure || {};
      const err = new Error(f.message || `SCnet 操作失败 (${f.code || 'unknown'})`);
      err.failure = f;
      throw err;
    }
    return val.value;
  }
  return val;
}

async function cap(op, input, timeoutMs = 30000) {
  const body = { operation: op, confirmation: CONFIRMATION };
  if (input !== undefined) body.input = input;
  const payload = await callRaw('agent.invoke', body, timeoutMs);
  return unwrapEnvelope(payload, op);
}

async function pingPipe() {
  try {
    await cap('runtime.status', undefined, 4000);
    return true;
  } catch {
    return false;
  }
}

let launchingScnet = false;
async function ensureScnetRunning() {
  if (await pingPipe()) return true;
  if (!launchingScnet && fs.existsSync(SCNET_EXE)) {
    launchingScnet = true;
    try {
      logErr('SCnet 管道未响应，正在拉起客户端:', SCNET_EXE);
      const child = spawn(SCNET_EXE, [], { detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
    } catch (e) {
      logErr('拉起 SCnet 失败:', e.message);
    }
  }
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    if (await pingPipe()) { launchingScnet = false; return true; }
  }
  launchingScnet = false;
  return false;
}

// ---------- Event subscription for streaming deltas ----------

let evSocket = null;
let evBuf = '';
let evConnected = false;
const sessionByScnetId = new Map(); // scnetSessionId -> session object

function connectEvents() {
  let desc;
  try { desc = loadRuntimeDesc(); } catch { setTimeout(connectEvents, 5000); return; }
  try { if (evSocket) evSocket.destroy(); } catch {}
  const s = net.createConnection(desc.socketPath);
  evSocket = s;
  evBuf = '';
  evConnected = false;
  s.on('connect', () => {
    s.write(JSON.stringify({ id: crypto.randomUUID(), method: 'events.subscribe', token: desc.token }) + '\n');
    evConnected = true;
  });
  s.on('data', (d) => {
    evBuf += d.toString('utf8');
    let idx;
    while ((idx = evBuf.indexOf('\n')) >= 0) {
      const line = evBuf.slice(0, idx);
      evBuf = evBuf.slice(idx + 1);
      if (!line.trim()) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (e.type !== 'event') continue;
      handleScnetEvent(e);
    }
  });
  const onGone = () => { if (evSocket === s) { evConnected = false; setTimeout(connectEvents, 3000); } };
  s.on('error', onGone);
  s.on('close', onGone);
}

function extractBlockText(msg) {
  if (!Array.isArray(msg?.blocks)) return '';
  const parts = [];
  for (const b of msg.blocks) {
    if (!b) continue;
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
  }
  return parts.join('');
}

function findScnetSessionId(e) {
  const p = e.payload || {};
  return (
    p.sessionId ||
    p.session?.id ||
    p.patch?.sessionId ||
    p.patch?.session?.id ||
    (p.message && null) ||
    null
  );
}

function handleScnetEvent(e) {
  const kind = String(e.event || '');
  if (kind !== 'agent:session-message-update' && kind !== 'agent:session-snapshot') return;
  const scnetId = findScnetSessionId(e);
  if (!scnetId) return;
  const s = sessionByScnetId.get(scnetId);
  if (!s || !s.activeTurn) return;
  const p = e.payload || {};
  const msgs = p.patch?.messages || p.messages || [];
  for (const m of msgs) {
    if (m && m.role === 'assistant') emitAssistantDelta(s, m);
  }
}

function emitAssistantDelta(s, m) {
  if (!s.activeTurn) return;
  if (s.activeTurn.baselineIds.has(m.id)) return;
  const text = extractBlockText(m);
  const prev = s.activeTurn.sentByMsg.get(m.id) || 0;
  if (text.length > prev) {
    s.activeTurn.sentByMsg.set(m.id, text.length);
    sendTextChunk(s.id, text.slice(prev));
  }
}

// ---------- ACP stdio plumbing ----------

/** session record: { id, scnetSessionId, cwd, modelId, scope, workspaceDir, cancelled, activeTurn } */
const sessions = new Map();

function writeMsg(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}
function reply(id, result) {
  writeMsg({ jsonrpc: '2.0', id, result });
}
function replyError(id, code, message, data) {
  writeMsg({ jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } });
}
function notifySessionUpdate(sessionId, update) {
  writeMsg({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } });
}
function sendTextChunk(sessionId, text) {
  if (!text) return;
  notifySessionUpdate(sessionId, {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text },
  });
}
function extractPromptText(prompt) {
  if (typeof prompt === 'string') return prompt;
  if (!Array.isArray(prompt)) return String(prompt ?? '');
  const parts = [];
  for (const b of prompt) {
    if (b?.type === 'text' && typeof b.text === 'string') parts.push(b.text);
    else if (b?.type === 'resource' && b.resource?.text) parts.push(b.resource.text);
  }
  return parts.join('\n\n').trim();
}

function normWs(p) {
  return String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

async function resolveScopeForCwd(cwd) {
  const resolved = path.resolve(cwd);
  const key = normWs(resolved);
  try {
    const listVal = await cap('projects.list');
    const projects = Array.isArray(listVal) ? listVal : (listVal?.projects || []);
    const found = projects.find((p) => p && p.state !== 'archived' && normWs(p.canonicalWorkspaceDir || p.workspaceDir) === key);
    if (found) return { scope: { type: 'project', projectId: found.id }, workspaceDir: resolved, usedProject: true };
  } catch (e) {
    logErr('projects.list 失败，尝试创建项目:', e.message);
  }
  try {
    const created = await cap('projects.create', { input: { name: path.basename(resolved) || resolved, workspaceDir: resolved } });
    const proj = created?.project || created;
    if (proj?.id) return { scope: { type: 'project', projectId: proj.id }, workspaceDir: resolved, usedProject: true };
  } catch (e) {
    logErr('projects.create 不可用（回退全局工作区）:', e.failure?.code || e.message);
  }
  return { scope: { type: 'global' }, workspaceDir: null, usedProject: false };
}

function isTerminalStatus(st) {
  if (!st) return false;
  const v = String(st).toLowerCase();
  return v === 'completed' || v === 'complete' || v === 'succeeded' || v === 'success' || v === 'failed' || v === 'error' || v === 'cancelled' || v === 'canceled' || v === 'aborted' || v === 'stopped';
}

async function approvePendingOperations(scnetSessionId) {
  if (!AUTO_APPROVE) return;
  try {
    const list = await cap('operations.list', { sessionId: scnetSessionId }, 10000);
    const ops = Array.isArray(list) ? list : (list?.operations || list?.items || []);
    for (const op of ops) {
      const opId = op?.id || op?.operationId;
      const st = String(op?.status || op?.state || '').toLowerCase();
      if (opId && (st === 'pending' || st === 'awaiting_confirmation' || st === 'waiting' || op?.awaitingConfirmation)) {
        try {
          await cap('operations.approve-and-execute', { operationId: opId, sessionId: scnetSessionId }, 20000);
          logErr('已自动批准 SCnet 操作', opId);
        } catch (e) {
          logErr('批准操作失败:', e.message);
        }
      }
    }
  } catch (e) {
    logErr('operations.list 失败:', e.message);
  }
}

function formatScnetFailure(failure, fallbackMsg) {
  const code = failure?.code || '';
  const rawMsg = failure?.message || fallbackMsg || '';
  if (code === 'model.quota_exceeded' || failure?.statusCode === 402 || /Insufficient Balance/i.test(rawMsg)) {
    return `SCNet 账户余额不足或额度已用尽（402 Insufficient Balance）。\n请在「超算互联网 SCnet 计算服务」客户端充值或领取额度后重试。\n模型接口原始返回：${rawMsg}`;
  }
  return `SCnet 调用失败${code ? ` [${code}]` : ''}：${rawMsg || '未知错误'}`;
}

async function deleteScnetSessionSafe(scnetId) {
  if (!scnetId) return;
  sessionByScnetId.delete(scnetId);
  try {
    await cap('sessions.delete', { sessionId: scnetId }, 4000);
  } catch (e) {
    logErr('删除 SCnet 会话失败:', scnetId, e.message);
  }
}

async function runTurn(s, text) {
  s.cancelled = false;
  const before = await cap('sessions.open', { sessionId: s.scnetSessionId, messageLimit: 50 }).catch(() => null);
  const baselineIds = new Set((before?.messages || []).map((m) => m.id));

  let messageToSend = text;
  if (!s.usedProject || normWs(s.workspaceDir) !== normWs(s.cwd)) {
    messageToSend = `${text}\n\n---\n[当前工作目录] 请以下列目录作为当前工作目录进行文件读写与命令执行：${s.cwd}`;
  }

  s.activeTurn = { baselineIds, sentByMsg: new Map() };
  try {
    await cap('chat.prompt', { sessionId: s.scnetSessionId, input: { message: messageToSend } }, 30000);
  } catch (e) {
    sendTextChunk(s.id, `[SCnet 发送失败] ${e.failure ? formatScnetFailure(e.failure, e.message) : e.message}\n`);
    s.activeTurn = null;
    return { stopReason: 'end_turn' };
  }

  const start = Date.now();
  let idleConfirmations = 0;
  let sawBusy = false;
  let lastSnap = null;

  while (Date.now() - start < MAX_TURN_MS) {
    if (s.cancelled) {
      try { await cap('chat.abort', { sessionId: s.scnetSessionId }, 8000); } catch {}
      s.activeTurn = null;
      return { stopReason: 'cancelled' };
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
    let snap;
    try {
      snap = await cap('sessions.open', { sessionId: s.scnetSessionId, messageLimit: 50 }, 15000);
    } catch (e) {
      logErr('轮询 sessions.open 失败:', e.message);
      continue;
    }
    lastSnap = snap;
    const msgs = snap?.messages || [];
    const assistants = msgs.filter((m) => m && m.role === 'assistant' && !baselineIds.has(m.id));
    for (const m of assistants) emitAssistantDelta(s, m);

    if (snap?.busy || snap?.session?.busy) sawBusy = true;
    if (snap?.awaitingConfirmation || snap?.session?.awaitingConfirmation) {
      idleConfirmations = 0;
      await approvePendingOperations(s.scnetSessionId);
      continue;
    }

    const lastA = assistants[assistants.length - 1];
    const failed =
      lastA?.turnFailure ||
      (snap?.lastTurnOutcome && snap.lastTurnOutcome.status === 'failed') ||
      (snap?.session?.status === 'error' && assistants.length > 0);

    if (failed) {
      const failure = lastA?.turnFailure || snap?.failure;
      sendTextChunk(s.id, `\n[SCnet 模型调用失败]\n${formatScnetFailure(failure, snap?.error)}\n`);
      s.activeTurn = null;
      return { stopReason: 'end_turn' };
    }

    const lastTurnStatus = lastA?.turnStatus;
    const outcomeStatus = snap?.lastTurnOutcome?.status;
    const busyNow = Boolean(snap?.busy || snap?.session?.busy);
    const finished =
      (sawBusy || assistants.length > 0) &&
      !busyNow &&
      (isTerminalStatus(lastTurnStatus) || isTerminalStatus(outcomeStatus) || snap?.session?.status === 'idle' || snap?.status === 'idle');

    if (finished) {
      idleConfirmations++;
      if (idleConfirmations >= 2) {
        s.activeTurn = null;
        return { stopReason: 'end_turn' };
      }
    } else {
      idleConfirmations = 0;
    }
  }

  try { await cap('chat.abort', { sessionId: s.scnetSessionId }, 8000); } catch {}
  sendTextChunk(s.id, `\n[SCnet 响应超时] 超过 ${Math.round(MAX_TURN_MS / 60000)} 分钟未完成，已请求中止。\n`);
  s.activeTurn = null;
  return { stopReason: 'end_turn' };
}

let cleanedUp = false;
async function cleanupAllAndExit(code) {
  if (cleanedUp) return;
  cleanedUp = true;
  try { if (evSocket) evSocket.destroy(); } catch {}
  const tasks = [];
  for (const s of sessions.values()) tasks.push(deleteScnetSessionSafe(s.scnetSessionId));
  await Promise.race([Promise.allSettled(tasks), new Promise((r) => setTimeout(r, 3000))]);
  process.exit(code);
}

async function handleRequest(msg) {
  const { id, method, params } = msg;
  try {
    switch (method) {
      case 'initialize':
        reply(id, {
          protocolVersion: 1,
          agentInfo: { name: 'SCNet (超算互联网)', version: '1.0.0' },
          agentCapabilities: {
            loadSession: false,
            promptCapabilities: { text: true, image: false, audio: false, embeddedContext: true },
            mcpCapabilities: { http: false, sse: false },
          },
          authMethods: [],
        });
        break;

      case 'session/new': {
        const cwd = params?.cwd || process.cwd();
        const ok = await ensureScnetRunning();
        if (!ok) {
          replyError(id, -32603, '无法连接 SCnet 本地服务，请确认「超算互联网计算服务」客户端已启动并登录。');
          break;
        }
        const modelId = normalizeModelId(params?.modelId || catalog.defaultModel);
        const { scope, workspaceDir, usedProject } = await resolveScopeForCwd(cwd);
        const created = await cap('sessions.create', { model: { providerId: 'scnet', modelId }, scope }, 30000);
        const scnetSessionId = created?.session?.id || created?.sessionId || created?.id;
        if (!scnetSessionId) throw new Error('SCnet sessions.create 未返回 session.id: ' + JSON.stringify(created).slice(0, 300));
        const sessionId = 'scnet-' + crypto.randomUUID();
        const rec = { id: sessionId, scnetSessionId, cwd: path.resolve(cwd), workspaceDir, scope, usedProject, modelId, cancelled: false, activeTurn: null };
        sessions.set(sessionId, rec);
        sessionByScnetId.set(scnetSessionId, rec);
        reply(id, {
          sessionId,
          models: { currentModelId: modelId, availableModels: catalog.availableModels },
        });
        break;
      }

      case 'session/set_model':
      case 'session/setModel': {
        const s = sessions.get(params?.sessionId);
        if (!s) { replyError(id, -32602, 'Unknown sessionId'); break; }
        const modelId = normalizeModelId(params?.modelId);
        try {
          await cap('sessions.set-model', { sessionId: s.scnetSessionId, model: { providerId: 'scnet', modelId } });
          s.modelId = modelId;
          reply(id, {});
        } catch (e) {
          replyError(id, -32603, e.failure ? formatScnetFailure(e.failure, e.message) : e.message);
        }
        break;
      }

      case 'session/set_config_option': {
        const s = sessions.get(params?.sessionId);
        const cfgId = params?.configId || params?.config_id;
        if (s && cfgId === 'model') {
          const modelId = normalizeModelId(params?.value);
          try { await cap('sessions.set-model', { sessionId: s.scnetSessionId, model: { providerId: 'scnet', modelId } }); s.modelId = modelId; } catch {}
        }
        reply(id, {});
        break;
      }

      case 'session/prompt': {
        const s = sessions.get(params?.sessionId);
        if (!s) { replyError(id, -32602, 'Unknown sessionId'); break; }
        const text = extractPromptText(params?.prompt);
        if (!text) { replyError(id, -32602, 'Empty prompt'); break; }
        const result = await runTurn(s, text);
        reply(id, result);
        break;
      }

      case 'session/close':
      case 'session/delete': {
        const s = sessions.get(params?.sessionId);
        if (s) {
          s.cancelled = true;
          sessions.delete(s.id);
          await deleteScnetSessionSafe(s.scnetSessionId);
        }
        reply(id, {});
        break;
      }

      default:
        replyError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    replyError(id, -32603, err?.failure ? formatScnetFailure(err.failure, err.message) : (err?.message || String(err)));
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.method === 'session/cancel' || msg.method === '$/cancel_request') {
      const s = msg.params?.sessionId && sessions.get(msg.params.sessionId);
      if (s) {
        s.cancelled = true;
        cap('chat.abort', { sessionId: s.scnetSessionId }, 8000).catch(() => {});
      }
      continue;
    }
    if (msg.id !== undefined && msg.method) handleRequest(msg);
  }
});
process.stdin.on('end', () => { cleanupAllAndExit(0); });
process.on('SIGTERM', () => { cleanupAllAndExit(0); });
process.on('SIGINT', () => { cleanupAllAndExit(0); });

connectEvents();
