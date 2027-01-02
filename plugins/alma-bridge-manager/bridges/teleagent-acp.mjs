// TeleAgent (星辰) <-> ACP v1 stdio bridge for T3 Code
// Starts the TeleAgent Go kernel (OpenCode-based HTTP server) on demand,
// decrypts the locally stored TeleAgent login token (DPAPI -> AES-256-GCM),
// encrypts it with an ephemeral session key, and bridges ACP sessions
// to TeleAgent HTTP sessions + SSE event stream.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';

const BIN = process.env.TELEAGENT_BRIDGE_BIN || 'E:/T3Code/providers/teleagent/bin/TeleAgent.exe';
const KEY_FILE = process.env.TELEAGENT_BRIDGE_KEY_FILE || 'E:/T3Code/providers/teleagent/.oscrypt-key';
const TA_BASE = process.env.TELEAGENT_HOME || 'C:/Users/ZhuanZ1/.local/share/TeleAgent';
const TA_CFG = process.env.TELEAGENT_CONFIG_HOME || 'C:/Users/ZhuanZ1/.config/TeleAgent';
const PROFILE_ROOT = 'E:/T3Code/providers/profiles/teleagent';
const DATA_DIR = path.join(PROFILE_ROOT, 'data');
const CONFIG_DIR = path.join(PROFILE_ROOT, 'config');
const LOG_DIR = path.join(DATA_DIR, 'log');
const FALLBACK_WORKDIR = path.join(PROFILE_ROOT, 'workspace');
const CACHE_DIR = 'C:/Users/ZhuanZ1/.cache/TeleAgent';
const NEWAPI_BASE = 'https://agent.teleai.com.cn/superCowork/sapi/api/v1';
const NEWAPI_APIKEY = 'sk-qvp4m6h9g20uM6PgYP7E';
const KERNEL_VERSION = '2.7.1';
const TURN_TIMEOUT_MS = 15 * 60 * 1000;

const MODELS = [
  { modelId: 'chat-pro', name: '智能 (chat-pro 默认)', description: 'TeleAgent 智能路由默认模型' },
  { modelId: 'chat-flagship', name: '旗舰 (chat-flagship)', description: 'TeleAgent 旗舰模型' },
  { modelId: 'chat-flash', name: '极速 (chat-flash)', description: 'TeleAgent 极速模型' },
  { modelId: 'chat-lite', name: '轻量 (chat-lite)', description: '轻量快速模型' },
  { modelId: 'chat-nano', name: '轻速 (chat-nano)', description: '最轻量低延迟模型' },
  { modelId: 'kimi-k3.1-pro-a', name: 'Kimi K3.1 Pro', description: 'Kimi K3.1 Pro 模型' },
  { modelId: 'qwen4-max', name: 'Qwen4-Max', description: '通义千问 Qwen4-Max 模型' },
  { modelId: 'xing4.1-preview', name: 'Xing4.1-Preview (星辰)', description: '星辰 Xing4.1 预览版（超长上下文）' },
];
const MODEL_IDS = new Set(MODELS.map((m) => m.modelId));

function normalizeModelId(raw) {
  if (!raw) return 'chat-pro';
  let m = String(raw).trim();
  m = m.replace(/^teleagent[:/]/i, '');
  if (m.includes('/')) m = m.split('/').pop();
  return MODEL_IDS.has(m) ? m : 'chat-pro';
}

function logErr(...args) {
  try { process.stderr.write('[teleagent-acp] ' + args.map(String).join(' ') + '\n'); } catch {}
}

for (const d of [DATA_DIR, CONFIG_DIR, LOG_DIR, FALLBACK_WORKDIR]) fs.mkdirSync(d, { recursive: true });

function decryptTeleAgentToken() {
  const key = Buffer.from(fs.readFileSync(KEY_FILE, 'ascii').trim(), 'base64');
  const ownerFile = path.join(TA_BASE, 'current-owner.json');
  const owner = JSON.parse(fs.readFileSync(ownerFile, 'utf8')).ownerDir;
  const tj = JSON.parse(fs.readFileSync(path.join(TA_BASE, 'users', owner, 'app-auth', 'token.json'), 'utf8'));
  if (!tj.encryptedToken || tj.scheme !== 'safe_storage') throw new Error('TeleAgent token file uses unsupported scheme');
  const blob = Buffer.from(tj.encryptedToken, 'base64');
  const dec = crypto.createDecipheriv('aes-256-gcm', key, blob.subarray(3, 15));
  dec.setAuthTag(blob.subarray(blob.length - 16));
  const token = Buffer.concat([dec.update(blob.subarray(15, blob.length - 16)), dec.final()]).toString('utf8');
  // Check JWT exp (format: "<tenant>:<jwt>")
  const jwtPart = token.includes(':') ? token.slice(token.indexOf(':') + 1) : token;
  const segs = jwtPart.split('.');
  if (segs.length === 3) {
    const payload = JSON.parse(Buffer.from(segs[1], 'base64url').toString('utf8'));
    if (payload.exp && payload.exp * 1000 < Date.now() + 60000) {
      throw new Error('TeleAgent 登录凭据已过期，请先打开 TeleAgent 桌面版重新登录后再使用。');
    }
  }
  return token;
}

function encryptAuthState(state, sessionKey) {
  const cipherKey = crypto.createHash('sha256').update(sessionKey).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', cipherKey, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(state), 'utf8'), cipher.final()]);
  return {
    version: 'v1',
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
    ciphertext: ct.toString('base64url'),
  };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

let kernelPromise = null;
let kernelState = null; // { child, baseUrl, sessionKey }

function buildKernelEnv(port, sessionKey, authStateEncrypted) {
  const sysPath = 'C:/Windows/System32;C:/Windows;C:/Windows/System32/Wbem;C:/Windows/System32/WindowsPowerShell/v1.0';
  const sysRoot = process.env.SystemRoot || 'C:/Windows';
  const userProfile = process.env.USERPROFILE || 'C:/Users/ZhuanZ1';
  const modelMap = {};
  for (const m of MODELS) {
    const ctx = m.modelId === 'xing4.1-preview' ? 1024000 : m.modelId.startsWith('chat-') ? 400000 : 200000;
    const out = m.modelId.startsWith('chat-lite') || m.modelId.startsWith('chat-nano') ? 16384 : m.modelId === 'xing4.1-preview' ? 128000 : 65536;
    modelMap[m.modelId] = {
      id: m.modelId,
      name: m.name,
      limit: { context: ctx, output: out },
      options: { tool_stream: true },
    };
  }
  const configContent = JSON.stringify({
    provider: {
      NewApi: {
        id: 'new-api',
        name: '预置模型',
        options: {
          baseURL: NEWAPI_BASE,
          apiKey: NEWAPI_APIKEY,
          headers: { 'X-Route-Target': 'ops-gateway' },
          useSuperAgentAuth: true,
          timeout: 1200000,
          chunkTimeout: 900000,
        },
        models: modelMap,
      },
    },
    enabled_providers: ['NewApi'],
    model: 'NewApi/chat-pro',
    small_model: 'NewApi/chat-lite',
    autoupdate: false,
    formatter: false,
    lsp: false,
    mcp: {},
    command: {},
    keybinds: {},
    permission: { '*': 'allow' },
    compaction: { reserved: 32000 },
    watcher: { ignore: ['node_modules/**', 'dist/**', '.git/**'] },
  });

  let deviceId = '';
  try {
    deviceId = JSON.parse(fs.readFileSync(path.join(TA_BASE, 'app-auth', 'device-meta.json'), 'utf8')).deviceId || '';
  } catch {}

  fs.writeFileSync(path.join(DATA_DIR, 'user-agent-config.json'), '{"features":{"watermark":{"aiWatermarkEnabled":true}}}');

  return {
    SystemRoot: sysRoot,
    WINDIR: sysRoot,
    ComSpec: path.join(sysRoot, 'System32', 'cmd.exe'),
    PATHEXT: '.COM;.EXE;.BAT;.CMD;.PS1',
    USERPROFILE: userProfile,
    APPDATA: process.env.APPDATA || path.join(userProfile, 'AppData', 'Roaming'),
    LOCALAPPDATA: process.env.LOCALAPPDATA || path.join(userProfile, 'AppData', 'Local'),
    TEMP: process.env.TEMP || path.join(userProfile, 'AppData', 'Local', 'Temp'),
    TMP: process.env.TMP || path.join(userProfile, 'AppData', 'Local', 'Temp'),
    PATH: sysPath,
    Path: sysPath,
    NO_PROXY: '127.0.0.1,localhost',
    NO_COLOR: '1',
    OPENCODE_CONFIG_CONTENT: configContent,
    XDG_DATA_HOME: DATA_DIR,
    XDG_CONFIG_HOME: CONFIG_DIR,
    XDG_CACHE_HOME: CACHE_DIR,
    SUPER_AGENT_APP_DATA_DIR: TA_BASE,
    SUPER_AGENT_APP_CONFIG_DIR: TA_CFG,
    TELEAGENT_DATA_DIR: DATA_DIR,
    TELEAGENT_CONFIG_DIR: CONFIG_DIR,
    OPENCODE_CONFIG_DIR: CONFIG_DIR,
    USER_AGENT_CONFIG_PATH: path.join(DATA_DIR, 'user-agent-config.json'),
    OPENCODE_MODELS_EXTRA_CONTENT: '{}',
    OPENCODE_TOOLS_PROVIDER_CONTENT: JSON.stringify({
      NewApi: {
        baseURL: NEWAPI_BASE,
        apiKey: NEWAPI_APIKEY,
        headers: { 'X-Route-Target': 'ops-gateway' },
        useSuperAgentAuth: true,
      },
    }),
    SERVER_PORT: String(port),
    SUPER_AGENT_LOG_DIR: LOG_DIR,
    OPENCODE_CLIENT: 'desktop',
    SUPER_AGENT_SERVER_URL: `http://127.0.0.1:${port}`,
    SUPER_AGENT_APP_VERSION: KERNEL_VERSION,
    SUPER_AGENT_INSTRUCTION_REVIEW_APP_ID: deviceId,
    SUPER_AGENT_LOCAL_SESSION_KEY: sessionKey,
    SUPER_AGENT_AUTH_STATE: JSON.stringify(authStateEncrypted),
    OPENCODE_DISABLE_CLAUDE_CODE: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
    OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
    SUPER_AGENT_IGNORE_DOT_GIT: '1',
    OPENCODE_DISABLE_EXTERNAL_SKILLS: 'true',
    OPENCODE_SHELL_PATH_PERMISSION_MODE: 'all',
    OPENCODE_SERVER_USERNAME: '',
    OPENCODE_SERVER_PASSWORD: '',
  };
}

function ensureKernel() {
  if (kernelState && kernelState.child.exitCode === null && !kernelState.child.killed) {
    return Promise.resolve(kernelState);
  }
  if (kernelPromise) return kernelPromise;

  kernelPromise = (async () => {
    const token = decryptTeleAgentToken(); // throws on missing/expired token
    let deviceId = '', installId = '';
    try {
      const dm = JSON.parse(fs.readFileSync(path.join(TA_BASE, 'app-auth', 'device-meta.json'), 'utf8'));
      deviceId = dm.deviceId || '';
      installId = dm.installId || '';
    } catch {}

    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const sessionKey = crypto.randomBytes(32).toString('base64url');
    const encAuth = encryptAuthState({ token, deviceId, installId }, sessionKey);
    const mergedEnv = buildKernelEnv(port, sessionKey, encAuth);

    const child = spawn(BIN, [], {
      cwd: FALLBACK_WORKDIR,
      env: {
        SystemRoot: mergedEnv.SystemRoot,
        WINDIR: mergedEnv.WINDIR,
        ComSpec: mergedEnv.ComSpec,
        PATHEXT: mergedEnv.PATHEXT,
        USERPROFILE: mergedEnv.USERPROFILE,
        APPDATA: mergedEnv.APPDATA,
        LOCALAPPDATA: mergedEnv.LOCALAPPDATA,
        TEMP: mergedEnv.TEMP,
        TMP: mergedEnv.TMP,
        PATH: mergedEnv.PATH,
        Path: mergedEnv.Path,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    child.stdout.on('data', () => {}); // drain so pipe never blocks
    child.stderr.on('data', () => {});
    child.on('exit', (code) => {
      logErr('kernel exited code=', code);
      if (kernelState && kernelState.child === child) {
        for (const s of sessions.values()) {
          if (s.pendingTurn) {
            s.pendingTurn.fail(new Error('TeleAgent 内核进程意外退出'));
            s.pendingTurn = null;
          }
        }
        kernelState = null;
      }
      kernelPromise = null;
    });

    const payload = Buffer.from(JSON.stringify(mergedEnv), 'utf8');
    const hdr = Buffer.alloc(4);
    hdr.writeUInt32BE(payload.length, 0);
    child.stdin.end(Buffer.concat([hdr, payload]));

    const startAt = Date.now();
    let ready = false;
    while (Date.now() - startAt < 60000) {
      if (child.exitCode !== null) throw new Error(`TeleAgent 内核启动即退出 (code=${child.exitCode})`);
      try {
        const r = await fetch(`${baseUrl}/ready`, { signal: AbortSignal.timeout(800) });
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!ready) {
      try { child.kill('SIGKILL'); } catch {}
      throw new Error('TeleAgent 内核启动超时');
    }

    const ks = { child, baseUrl, sessionKey };
    kernelState = ks;
    startEventLoop(ks).catch((e) => logErr('event loop crashed:', e?.message));
    return ks;
  })().finally(() => {
    // keep kernelPromise while running; reset on failure so retry is possible
  });

  kernelPromise.catch(() => { kernelPromise = null; });
  return kernelPromise;
}

function signHeaders(ks, method, urlStr) {
  const u = new URL(urlStr);
  const pathQuery = `${u.pathname}${u.search}`;
  const ts = String(Date.now());
  const nonce = crypto.randomBytes(12).toString('hex');
  const msg = ['local-v1', method.toUpperCase(), pathQuery, ts, nonce].join('\n');
  const sig = crypto.createHmac('sha256', ks.sessionKey).update(msg).digest('base64url');
  return {
    'X-SA-Sign-Version': 'local-v1',
    'X-SA-Timestamp': ts,
    'X-SA-Nonce': nonce,
    'X-SA-Signature': sig,
  };
}

async function kernelApi(ks, method, apiPath, cwd, body) {
  const sep = apiPath.includes('?') ? '&' : '?';
  const dirQs = cwd ? `${sep}directory=${encodeURIComponent(cwd)}` : '';
  const fullUrl = `${ks.baseUrl}${apiPath}${dirQs}`;
  const headers = {
    ...signHeaders(ks, method, fullUrl),
    'Content-Type': 'application/json',
  };
  const res = await fetch(fullUrl, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text.slice(0, 500) }; }
  if (!res.ok) {
    const msg = json?.error?.message || json?.message || json?.error || (typeof json === 'object' ? JSON.stringify(json).slice(0, 300) : text.slice(0, 300));
    throw new Error(`TeleAgent HTTP ${res.status}: ${msg}`);
  }
  return json;
}

// Map backend session ID -> bridge session
const backendToLocal = new Map();
const sessions = new Map(); // localSessionId -> { id, cwd, backendId, modelId, partEmitted: Map<string, number>, seenDelta: Set<string>, pendingTurn: null|{resolve, fail, aborted} }

function handleEvent(ev) {
  const type = ev?.type;
  const props = ev?.properties || {};

  if (type === 'message.updated') {
    const info = props.info;
    if (info?.role === 'assistant' && info.sessionID) {
      const local = backendToLocal.get(info.sessionID);
      if (local) local.assistantIds.add(info.id);
    }
    return;
  }

  if (type === 'message.part.delta') {
    const local = backendToLocal.get(props.sessionID);
    if (!local || !local.pendingTurn || local.pendingTurn.aborted) return;
    if (props.field !== 'text') return;
    if (props.messageID && local.assistantIds.size > 0 && !local.assistantIds.has(props.messageID)) return;
    const delta = props.delta || '';
    if (!delta) return;
    const partId = props.partID || '';
    const cur = local.partDeltaText.get(partId) || '';
    local.partDeltaText.set(partId, cur + delta);
    sendTextChunk(local.id, delta);
    return;
  }

  if (type === 'message.part.updated') {
    const part = props.part;
    if (!part?.sessionID) return;
    const local = backendToLocal.get(part.sessionID);
    if (!local || !local.pendingTurn || local.pendingTurn.aborted) return;
    if (part.messageID && local.assistantIds.has(part.messageID) === false) return;

    const partId = part.id;
    if (part.type === 'text') {
      // Reconcile only missing tail (in case part.updated finishes without deltas)
      const text = String(part.text || '');
      const streamed = local.partDeltaText.get(partId) || '';
      if (!streamed) {
        // No deltas ever seen for this part: emit via cumulative snapshot diff
        const prev = local.partEmitted.get(partId) || 0;
        if (text.length > prev) {
          local.partEmitted.set(partId, text.length);
          sendTextChunk(local.id, text.slice(prev));
        }
      } else if (part.time?.end && text.length > streamed.length && text.startsWith(streamed)) {
        const tail = text.slice(streamed.length);
        local.partDeltaText.set(partId, text);
        sendTextChunk(local.id, tail);
      }
    } else if (part.type === 'reasoning') {
      const prev = local.partEmitted.get(partId) || 0;
      const text = String(part.text || '');
      if (text.length > prev) {
        local.partEmitted.set(partId, text.length);
        notifySessionUpdate(local.id, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: text.slice(prev) } });
      }
    }
    return;
  }

  if (type === 'session.status') {
    const local = backendToLocal.get(props.sessionID);
    if (!local) return;
    if (props.status?.type === 'idle' && local.pendingTurn) {
      const t = local.pendingTurn;
      local.pendingTurn = null;
      if (t.aborted) t.resolve({ stopReason: 'cancelled' });
      else t.resolve({ stopReason: 'end_turn' });
    }
    return;
  }

  if (type === 'session.error') {
    const local = backendToLocal.get(props.sessionID);
    if (!local || !local.pendingTurn) return;
    const errObj = props.error;
    const msg = errObj?.data?.message || errObj?.message || JSON.stringify(errObj || '未知错误');
    const t = local.pendingTurn;
    local.pendingTurn = null;
    sendTextChunk(local.id, `\n[TeleAgent 错误] ${msg}\n`);
    t.resolve({ stopReason: 'end_turn' });
  }
}

async function startEventLoop(ks) {
  let retryDelay = 500;
  while (kernelState === ks && ks.child.exitCode === null) {
    try {
      const url = `${ks.baseUrl}/event`;
      const res = await fetch(url, {
        headers: signHeaders(ks, 'GET', url),
      });
      if (!res.ok || !res.body) throw new Error(`SSE status ${res.status}`);
      retryDelay = 500;
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf8');
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        // normalize CRLF
        buf = buf.replace(/\r\n/g, '\n');
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const dataLines = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart());
          if (!dataLines.length) continue;
          const dataStr = dataLines.join('\n');
          try { handleEvent(JSON.parse(dataStr)); } catch {}
        }
      }
    } catch (e) {
      // reconnect if kernel still alive
    }
    if (kernelState !== ks || ks.child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, retryDelay));
    retryDelay = Math.min(retryDelay * 2, 5000);
  }
}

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
  notifySessionUpdate(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
}
function extractPromptText(prompt) {
  if (!Array.isArray(prompt)) return String(prompt ?? '');
  const parts = [];
  for (const block of prompt) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (block?.type === 'resource' && block.resource?.text) parts.push(block.resource.text);
  }
  return parts.join('\n\n').trim();
}

async function runTurn(local, text) {
  const ks = await ensureKernel();
  if (!local.backendId) {
    const sess = await kernelApi(ks, 'POST', '/session', local.cwd, { title: text.slice(0, 40) || 'T3 Session' });
    local.backendId = sess.id;
    backendToLocal.set(sess.id, local);
  }
  local.partEmitted.clear();
  local.partDeltaText.clear();
  local.assistantIds.clear();
  const turnPromise = new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (local.pendingTurn === t) {
        local.pendingTurn = null;
        kernelApi(ks, 'POST', `/session/${local.backendId}/abort`, local.cwd).catch(() => {});
        resolve({ stopReason: 'end_turn', error: 'TeleAgent 请求超时（15 分钟），已中止。' });
      }
    }, TURN_TIMEOUT_MS);
    const t = {
      aborted: false,
      resolve: (r) => { clearTimeout(timer); resolve(r); },
      fail: (err) => { clearTimeout(timer); resolve({ stopReason: 'end_turn', error: err.message }); },
    };
    local.pendingTurn = t;
  });

  try {
    await kernelApi(ks, 'POST', `/session/${local.backendId}/prompt_async`, local.cwd, {
      model: { providerID: 'NewApi', modelID: local.modelId || 'chat-pro' },
      parts: [{ type: 'text', text }],
    });
  } catch (err) {
    const t = local.pendingTurn;
    local.pendingTurn = null;
    if (t) t.resolve({ stopReason: 'end_turn' });
    return { ok: false, error: err.message };
  }

  const res = await turnPromise;
  if (res.error) return { ok: false, error: res.error };
  return { ok: true, cancelled: res.stopReason === 'cancelled' };
}

async function handleRequest(msg) {
  const { id, method, params } = msg;
  try {
    switch (method) {
      case 'initialize':
        reply(id, {
          protocolVersion: 1,
          agentInfo: { name: 'TeleAgent (星辰)', version: KERNEL_VERSION },
          agentCapabilities: {
            loadSession: false,
            promptCapabilities: { text: true, image: false, audio: false, embeddedContext: true },
            mcpCapabilities: { http: false, sse: false },
          },
          authMethods: [],
        });
        break;

      case 'session/new': {
        const sessionId = 'teleagent-' + crypto.randomUUID();
        const cwd = params?.cwd || FALLBACK_WORKDIR;
        const local = {
          id: sessionId,
          cwd,
          backendId: null,
          modelId: 'chat-pro',
          partEmitted: new Map(),
          partDeltaText: new Map(),
          assistantIds: new Set(),
          pendingTurn: null,
        };
        sessions.set(sessionId, local);
        try {
          const ks = await ensureKernel();
          const sess = await kernelApi(ks, 'POST', '/session', cwd, { title: 'T3 TeleAgent' });
          local.backendId = sess.id;
          backendToLocal.set(sess.id, local);
        } catch (e) {
          sessions.delete(sessionId);
          replyError(id, -32603, `启动 TeleAgent 失败：${e.message}`);
          break;
        }
        reply(id, {
          sessionId,
          models: { currentModelId: local.modelId, availableModels: MODELS },
        });
        break;
      }

      case 'session/set_model':
      case 'session/setModel': {
        const s = sessions.get(params?.sessionId);
        if (!s) { replyError(id, -32602, 'Unknown sessionId'); break; }
        s.modelId = normalizeModelId(params?.modelId);
        reply(id, {});
        break;
      }

      case 'session/set_config_option': {
        const s = sessions.get(params?.sessionId);
        if (!s) { replyError(id, -32602, 'Unknown sessionId'); break; }
        const cfgId = params?.configId || params?.config_id;
        if (cfgId === 'model') s.modelId = normalizeModelId(params?.value);
        reply(id, {});
        break;
      }

      case 'session/prompt': {
        const s = sessions.get(params?.sessionId);
        if (!s) { replyError(id, -32602, 'Unknown sessionId'); break; }
        const text = extractPromptText(params?.prompt);
        if (!text) { replyError(id, -32602, 'Empty prompt'); break; }
        if (s.pendingTurn) { replyError(id, -32600, 'Session is busy'); break; }
        try {
          const result = await runTurn(s, text);
          if (result.error) {
            sendTextChunk(s.id, `\n[TeleAgent 执行失败] ${result.error}\n`);
          }
          reply(id, { stopReason: result.cancelled ? 'cancelled' : 'end_turn' });
        } catch (e) {
          sendTextChunk(s.id, `\n[TeleAgent 执行失败] ${e.message}\n`);
          reply(id, { stopReason: 'end_turn' });
        }
        break;
      }

      default:
        replyError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    replyError(id, -32603, err?.message || String(err));
  }
}

function killKernelTree() {
  if (!kernelState?.child?.pid) return;
  const pid = kernelState.child.pid;
  try {
    spawn('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true });
  } catch {}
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
    if (msg.method === 'session/cancel') {
      const sid = msg.params?.sessionId;
      const s = sid && sessions.get(sid);
      if (s) {
        if (s.pendingTurn) {
          s.pendingTurn.aborted = true;
          const t = s.pendingTurn;
          s.pendingTurn = null;
          t.resolve({ stopReason: 'cancelled' });
        }
        if (s.backendId && kernelState) {
          kernelApi(kernelState, 'POST', `/session/${s.backendId}/abort`, s.cwd).catch(() => {});
        }
      }
      continue;
    }
    if (msg.id !== undefined && msg.method) handleRequest(msg);
  }
});
process.stdin.on('end', () => { killKernelTree(); setTimeout(() => process.exit(0), 300); });
process.on('SIGTERM', () => { killKernelTree(); setTimeout(() => process.exit(0), 300); });
process.on('SIGINT', () => { killKernelTree(); setTimeout(() => process.exit(0), 300); });
process.on('exit', killKernelTree);
