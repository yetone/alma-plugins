#!/usr/bin/env node
// 智谱清言桌面端 <-> ACP v1 stdio bridge for T3 Code (CDP / Chromium DevTools Protocol)
// 原理：智谱清言桌面端是 Electron 壳，页面为 https://agentmore.chatglm.cn/（C 端账号登录态）。
// 桥接器以 --remote-debugging-port 启动（或附着到已开的）官方桌面端，通过 CDP 驱动界面：
//   1. 新建/打开对话（URL /chat/general/<id> 即会话 id，用于同一 ACP 会话续聊）
//   2. 按需切换模型（GLM-5.4 / GLM-5.3 / GLM-5.3-Flash）
//   3. 在输入框填入提示词并点发送
//   4. 轮询最后一条 assistant 消息的 markdown 文本，增量流式回传，直到发送键不再是「停止」
// 属于 R 类（桌面 UI 桥）：只经界面输入框派任务、读回复；不改配置/不调内部接口；单账号、不并发、人工在场。
// 同一时间只允许一个任务（跨进程文件锁 + 进程内队列），因为桌面端只有一个窗口。
//
// ACP methods: initialize, session/new, session/set_model, session/set_config_option,
//              session/prompt, session/cancel, session/close, session/delete.
// Stdout 只写 ACP JSON-RPC；诊断信息一律写 stderr。

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { PAGE_PLUGIN_SOURCE, PLUGIN_VERSION } from './plugins/zhipu-md-reader.mjs';

const ZHIPU_APP_EXE = process.env.ZHIPU_APP_EXE || 'D:/ZP/chatglm/智谱清言.exe';
const ZHIPU_USER_DATA = process.env.ZHIPU_USER_DATA || 'C:/Users/ZhuanZ1/AppData/Roaming/ChatGLM';
const CDP_PORT = Number(process.env.ZHIPU_CDP_PORT || 9333);
const CDP_HOST = '127.0.0.1';
const HOME_URL = 'https://agentmore.chatglm.cn/';
const PROMPT_TIMEOUT_MS = Number(process.env.ZHIPU_STAGE_TIMEOUT_MS || 30 * 60 * 1000);
const APP_WAIT_MS = Number(process.env.ZHIPU_APP_WAIT_MS || 40000);
const LOCK_PATH = path.join(ZHIPU_USER_DATA || process.cwd(), '.t3-zhipu-bridge.lock');
const LOCK_STALE_MS = 10 * 60 * 1000;
const LOCK_WAIT_MS = Number(process.env.ZHIPU_LOCK_WAIT_MS || 15 * 60 * 1000);

// 原生 UI 模型（经智谱清言桌面端界面派发）
const NATIVE_MODELS = [
  { modelId: 'GLM-5.3-Flash', name: 'GLM-5.3-Flash (快速/低耗)', description: '智谱清言默认模型，速度快、额度省（L 档推荐）' },
  { modelId: 'GLM-5.3', name: 'GLM-5.3 (标准)', description: '智谱清言 GLM-5.3' },
  { modelId: 'GLM-5.4', name: 'GLM-5.4 (最强)', description: '智谱清言 GLM-5.4（NEW）' },
];
const NATIVE_MODEL_IDS = new Set(NATIVE_MODELS.map((m) => m.modelId));
const DEFAULT_MODEL = 'GLM-5.3-Flash';

// magpie 网关（本机 127.0.0.1:3425）：用户要求智谱下拉也包含 magpie 全部模型。
// 缓存 + 重试加固：先用上次成功的本地缓存，避免 magpie 瞬时超时/限流时回退到 3 个原生模型。
const MAGPIE_BASE = process.env.ZHIPU_MAGPIE_BASE || 'http://127.0.0.1:3425';
const MAGPIE_API_KEY = process.env.ZHIPU_MAGPIE_KEY || 'magpie';
const MAGPIE_CACHE_FILE = process.env.ZHIPU_MAGPIE_MODEL_CACHE || 'E:/T3Code/home/caches/zhipu-magpie-models.json';
function normalizeMagpieModels(list) {
  return (Array.isArray(list) ? list : [])
    .map((m) => ({ modelId: String(m.id), name: m.display_name ? `magpie · ${m.display_name} (${m.owned_by || ''})` : `magpie · ${m.id}`, description: `magpie · owned_by=${m.owned_by || ''}` }))
    .filter((m) => m.modelId && m.modelId.includes('/'));
}
let MAGPIE_MODELS = [];
try {
  const cached = JSON.parse(fs.readFileSync(MAGPIE_CACHE_FILE, 'utf8'));
  const arr = normalizeMagpieModels(cached);
  if (arr.length) {
    MAGPIE_MODELS = arr;
    logErr(`使用缓存 magpie 模型 ${arr.length} 个，后台刷新中`);
  }
} catch {}
const magpieModelsReady = (async () => {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`${MAGPIE_BASE}/v1/models`, { headers: { 'x-api-key': MAGPIE_API_KEY, authorization: `Bearer ${MAGPIE_API_KEY}` }, signal: AbortSignal.timeout(4000) });
      const j = await res.json();
      const arr = normalizeMagpieModels(j.data || []);
      if (arr.length) {
        MAGPIE_MODELS = arr;
        try { fs.mkdirSync(path.dirname(MAGPIE_CACHE_FILE), { recursive: true }); fs.writeFileSync(MAGPIE_CACHE_FILE, JSON.stringify(arr, null, 1), 'utf8'); } catch {}
        logErr(`已加载 magpie 全部模型 ${arr.length} 个`);
        return;
      }
    } catch (e) {
      logErr(`拉取 magpie 模型列表失败(第 ${attempt} 次): ${e?.message || e}`);
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  logErr('拉取 magpie 模型列表失败，使用缓存/原生模型');
})();
const currentModels = () => [...NATIVE_MODELS, ...MAGPIE_MODELS];
const isMagpieModel = (modelId) => typeof modelId === 'string' && modelId.includes('/') && !NATIVE_MODEL_IDS.has(modelId);

function logErr(...args) {
  try { process.stderr.write('[zhipu-ui-acp] ' + args.map(String).join(' ') + '\n'); } catch {}
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 未登录/登录失效：必须明确报错给 T3，而不是静默等待（页面处于游客态时点发送只会清空输入并弹出登录框）
const LOGIN_REQUIRED_MSG = '智谱清言未登录或登录已失效：请打开智谱清言桌面端完成登录（扫码/手机号）后重试，登录后桥接会自动沿用登录态。';

// 去掉智谱前端 UI 噪声（思考状态标签、暂停提示、重新回答按钮等），只保留真正的回答内容
function sanitizeAnswer(text) {
  let s = String(text == null ? '' : text);
  if (!s) return '';
  s = s.replace(/\r\n?/g, '\n');
  s = s.replace(/^[ \t]*(?:正在思考|思考结束|思考了一会儿|思考中|重新回答)[ \t]*$/gm, '');
  s = s.replace(/已暂停回答。可调整和补充信息，或换个任务。/g, '');
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

// 模型名精确匹配：避免 GLM-5.3 误命中 GLM-5.3-Flash
function modelNameRegexSource(want) {
  const esc = String(want).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return '(^|[^A-Za-z0-9.\\-])' + esc + '($|[^A-Za-z0-9\\-])';
}

// ---------------- ACP plumbing ----------------
function writeMsg(obj) {
  try { process.stdout.write(JSON.stringify(obj) + '\n'); } catch {}
}
function reply(id, result) { writeMsg({ jsonrpc: '2.0', id, result }); }
function replyError(id, code, message) { writeMsg({ jsonrpc: '2.0', id, error: { code, message } }); }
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

// ---------------- HTTP / CDP helpers ----------------
function httpGetJson(url, timeoutMs = 2000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      const req = http.get(url, (res) => {
        let s = '';
        res.setEncoding('utf8');
        res.on('data', (d) => { s += d; });
        res.on('end', () => { try { finish(JSON.parse(s)); } catch { finish(null); } });
      });
      req.setTimeout(timeoutMs, () => { try { req.destroy(); } catch {} finish(null); });
      req.on('error', () => finish(null));
    } catch { finish(null); }
  });
}

async function cdpAlive() {
  const v = await httpGetJson(`http://${CDP_HOST}:${CDP_PORT}/json/version`, 1500);
  return Boolean(v && v.Browser);
}

async function findAgentTarget() {
  const list = await httpGetJson(`http://${CDP_HOST}:${CDP_PORT}/json/list`, 3000);
  if (!Array.isArray(list)) return null;
  return list.find((t) => t && t.type === 'page' && typeof t.url === 'string' && t.url.includes('agentmore.chatglm.cn')) || null;
}

function cleanLaunchEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|CODEBUDDY_|VSCODE_|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|http_proxy|https_proxy|all_proxy)$/i.test(k)) delete env[k];
  }
  return env;
}

function isExeFile(p) {
  try { return Boolean(p) && fs.statSync(p).isFile(); } catch { return false; }
}

// 智谱清言进程是否在运行（Windows）
function isZhipuRunning() {
  if (process.platform !== 'win32') return false;
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq 智谱清言.exe', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    return /智谱清言\.exe/i.test(out);
  } catch { return false; }
}

// 启动哨兵降级修复：startup-guard.json 处于 inprocess/safe 时，Electron 会带 --in-process-gpu 启动，
// 在部分机器上表现为窗口内容区整片空白（CDP 截图正常、屏幕上看不到内容）。重新以 normal 模式启动；
// 若 GPU 确实不可用，应用自身会在连续两次坏启动后重新降级，不会把客户端卡死。
function resetStartupGuardIfDegraded() {
  try {
    const file = path.join(ZHIPU_USER_DATA, 'startup-guard.json');
    if (!fs.existsSync(file)) return false;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
    if (raw.mode !== 'inprocess' && raw.mode !== 'safe') return false;
    fs.writeFileSync(file, JSON.stringify({ badStarts: 0, lastStartAt: Date.now(), mode: 'normal', modeAt: 0, modeVersion: '' }), 'utf8');
    logErr(`startup-guard was in "${raw.mode}" fallback mode (causes blank window); reset to normal GPU mode`);
    return true;
  } catch { return false; }
}

// 结束未开启调试端口的旧实例（普通方式启动/开机自启常驻托盘），以便带 --remote-debugging-port 重启
function killZhipuProcesses() {
  if (process.platform !== 'win32') return;
  try {
    execFileSync('taskkill', ['/F', '/IM', '智谱清言.exe'], { stdio: 'ignore', windowsHide: true, timeout: 8000 });
  } catch {}
}

// 确保桌面端以调试端口运行
async function ensureApp() {
  if (await cdpAlive()) return;
  if (!isExeFile(ZHIPU_APP_EXE)) {
    throw new Error(`未找到智谱清言桌面端：${ZHIPU_APP_EXE || '(未配置 ZHIPU_APP_EXE)'}。请先安装/重新部署（deploy.mjs 会自动检测），或用环境变量 ZHIPU_APP_EXE 指定 智谱清言.exe`);
  }
  // 已有实例但没开调试端口（普通方式启动/开机自启常驻托盘）：桥接无法附着，自动结束旧实例再带端口重启
  if (isZhipuRunning()) {
    logErr('detected 智谱清言 running without CDP port; restarting it with debug port ...');
    killZhipuProcesses();
    const killDeadline = Date.now() + 8000;
    while (Date.now() < killDeadline) {
      await sleep(400);
      if (!isZhipuRunning() && !(await cdpAlive())) break;
    }
  }
  resetStartupGuardIfDegraded();
  logErr(`launching 智谱清言 with --remote-debugging-port=${CDP_PORT} ...`);
  try {
    const child = spawn(ZHIPU_APP_EXE, [`--remote-debugging-port=${CDP_PORT}`], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env: cleanLaunchEnv(),
    });
    child.unref();
  } catch (e) {
    logErr('spawn failed:', e?.message || String(e));
  }
  const deadline = Date.now() + APP_WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(1200);
    if (await cdpAlive()) return;
  }
  throw new Error(
    `无法连接智谱清言调试端口（${CDP_HOST}:${CDP_PORT}）。` +
    `请双击 E:/T3Code/Login-Zhipu.cmd 打开/修复智谱清言桌面端（会清理干扰环境变量并重置白屏降级模式）后重试。`
  );
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 0;
    this.pending = new Map();
    this.closed = false;
  }
  async connect() {
    await new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => {
        if (!settled) { settled = true; try { ws.close(); } catch {} reject(new Error('CDP 连接超时')); }
      }, 10000);
      ws.onopen = () => { if (!settled) { settled = true; clearTimeout(timer); resolve(); } };
      ws.onerror = () => { if (!settled) { settled = true; clearTimeout(timer); reject(new Error('CDP 连接失败')); } };
      ws.onclose = () => {
        this.closed = true;
        for (const p of this.pending.values()) p.reject(new Error('CDP 连接已断开'));
        this.pending.clear();
      };
      ws.onmessage = (ev) => {
        let m;
        try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
        if (m.id !== undefined && this.pending.has(m.id)) {
          const p = this.pending.get(m.id);
          this.pending.delete(m.id);
          if (m.error) p.reject(new Error(m.error.message || JSON.stringify(m.error)));
          else p.resolve(m.result);
        }
      };
    });
  }
  send(method, params = {}, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.closed) { reject(new Error('CDP 未连接')); return; }
      const id = ++this.nextId;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP ${method} 超时`)); }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try { this.ws.send(JSON.stringify({ id, method, params })); }
      catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }
  async evalJs(expression, timeoutMs = 20000) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
    if (r && r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('页面脚本异常: ' + (d.exception?.description || d.text || JSON.stringify(d)).slice(0, 300));
    }
    return r && r.result ? r.result.value : undefined;
  }
  close() { try { if (this.ws) this.ws.close(); } catch {} this.closed = true; }
}

// 轮询等待登录态就绪（非游客态且登录框未弹出）；超时返回 { ok:false }
async function pollLoggedIn(evalFn, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let st = null;
  while (Date.now() < deadline) {
    try { st = await evalFn(JS.state, 8000); } catch { st = null; }
    if (st && !st.loginModal && !st.guest) return { ok: true, st };
    await sleep(500);
  }
  return { ok: false, st };
}

let cdpClient = null;
async function ensureConnected() {
  if (cdpClient && !cdpClient.closed && cdpClient.ws && cdpClient.ws.readyState === 1) return cdpClient;
  await ensureApp();
  let target = null;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    target = await findAgentTarget();
    if (target && target.webSocketDebuggerUrl) break;
    await sleep(800);
  }
  if (!target) throw new Error('智谱清言页面未就绪（未找到 agentmore.chatglm.cn 页面），请确认桌面端已打开。');
  const c = new CdpClient(target.webSocketDebuggerUrl);
  await c.connect();
  cdpClient = c;
  const readyDeadline = Date.now() + 25000;
  let ready = false;
  while (Date.now() < readyDeadline) {
    try {
      const ok = await c.evalJs(`document.readyState === 'complete' && !!document.querySelector('textarea.el-textarea__inner')`);
      if (ok) { ready = true; break; }
    } catch {}
    await sleep(600);
  }
  if (ready) {
    // 登录态校验：冷启动瞬间页面可能短暂处于游客态（token 同步需要 0.5~1s），先轮询等待登录态就绪；
    // 若持续未登录/登录框可见，直接明确报错，避免 T3 侧长时间无任何输出（用户以为桥接卡死）。
    const login = await pollLoggedIn((expr, t) => c.evalJs(expr, t), 5000);
    if (!login.ok) {
      c.close();
      cdpClient = null;
      throw new Error(LOGIN_REQUIRED_MSG);
    }
    // 安装 Markdown 回执插件（DOM → Markdown 序列化器；页面重载后由 getState 惰性重装）
    try {
      if (!login.st || login.st.mdPluginVersion !== PLUGIN_VERSION) {
        await c.evalJs(PAGE_PLUGIN_SOURCE, 8000);
      }
    } catch (e) {
      logErr('md reader plugin install failed:', e?.message || String(e));
    }
    return c;
  }
  let hasTa = false;
  try { hasTa = await c.evalJs(`!!document.querySelector('textarea.el-textarea__inner')`); } catch {}
  if (!hasTa) {
    c.close();
    cdpClient = null;
    throw new Error('智谱清言未登录或页面异常：请先打开智谱清言桌面端并完成登录（本机已登录的账号会自动沿用），然后重试。');
  }
  return c;
}

// 每次操作前确保连接可用（页面跳转/重载后 WS 可能断开，自动重连一次）
async function ev(expr, timeoutMs) {
  let c = await ensureConnected();
  try {
    return await c.evalJs(expr, timeoutMs);
  } catch (e) {
    const m = String(e?.message || e);
    if (/CDP 未连接|连接已断开/.test(m)) {
      cdpClient = null;
      c = await ensureConnected();
      return c.evalJs(expr, timeoutMs);
    }
    throw e;
  }
}

// ---------------- Page scripts (evaluated inside the renderer) ----------------
const JS = {
  state: `(() => {
    const ta = document.querySelector('textarea.el-textarea__inner');
    const send = document.querySelector('.send-button');
    const modelBtn = document.querySelector('.think-mode-button');
    const items = [...document.querySelectorAll('.assistant-message-item')];
    const last = items[items.length - 1];
    const generating = !!(send && String(send.className).includes('--stop'));
    const isVisible = (el) => { if (!el) return false; try { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity || 1) > 0; } catch { return false; } };
    const loginModal = !!([...document.querySelectorAll('.login-container, .login-box, .login-background')].find(isVisible));
    const guest = !!([...document.querySelectorAll('.sidebar-profile__guest-ava, .general-home__login-button')].find(isVisible));
    const paused = !!(last && /已暂停回答/.test(String(last.innerText || '')));
    let lastText = '';
    let lastTextStable = '';
    if (last) {
      const reader = window.__zhipuMdReader;
      if (reader && typeof reader.extractStableFromAssistantItem === 'function') {
        // Markdown 回执插件：DOM → 规范 Markdown（标题/加粗/列表/代码块/表格/引用）
        const r = reader.extractStableFromAssistantItem(last, generating);
        lastText = r.full || '';
        lastTextStable = r.stable || '';
      } else {
        // 只取「答案」块：排除思考过程块（.part-bubble-container.is-full-width / task-process-* / 带 think 的容器）
        const mds = [...last.querySelectorAll('.markdown-body')].filter((m) => !m.closest('[class*=task-process], [class*=think], [class*=reason]'));
        lastText = mds.length ? mds.map((e) => e.innerText || '').join('\\n') : '';
        lastTextStable = generating ? '' : lastText;
      }
    }
    const convId = (location.pathname.match(/\\/chat\\/general\\/([0-9a-fA-F]+)/) || [])[1] || '';
    return {
      url: location.href,
      path: location.pathname,
      ready: document.readyState,
      hasTextarea: !!ta,
      rows: document.querySelectorAll('.chat-list__message-row').length,
      assistantCount: items.length,
      generating,
      sendDisabled: !!(send && String(send.className).includes('--disabled')),
      sendExists: !!send,
      modelText: modelBtn ? String(modelBtn.innerText || '').replace(/\\n/g, ' ') : '',
      convId,
      lastText,
      lastTextStable,
      mdPlugin: !!window.__zhipuMdReader,
      mdPluginVersion: (window.__zhipuMdReader && window.__zhipuMdReader.version) || '',
      loginModal,
      guest,
      paused,
    };
  })()`,

  closePopups: `(() => {
    let n = 0;
    try { const b = document.querySelector('.login-reward-card__close'); if (b) { b.click(); n++; } } catch {}
    try { const b = document.querySelector('.el-dialog__headerbtn'); if (b && (b.offsetWidth || b.offsetHeight)) { b.click(); n++; } } catch {}
    return n;
  })()`,

  ensureChatMode: `(() => {
    const act = document.querySelector('.mode-switch__item--active');
    if (!act) return 'no-switch';
    if (String(act.innerText || '').trim() === '对话') return 'already';
    const items = [...document.querySelectorAll('.mode-switch__item')];
    const dlg = items.find((x) => String(x.innerText || '').trim() === '对话');
    if (dlg) { dlg.click(); return 'clicked'; }
    return 'not-found';
  })()`,

  newConversation: `(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === '新对话' && (x.offsetWidth || x.offsetHeight));
    if (b) { b.click(); return 'clicked'; }
    location.href = '${HOME_URL}';
    return 'navigated';
  })()`,

  modelOpen: (want) => `(() => {
    const btn = document.querySelector('.think-mode-button');
    if (!btn) return { ok: false, reason: 'no-model-button' };
    if (new RegExp(${JSON.stringify(modelNameRegexSource(want))}).test(String(btn.innerText || ''))) return { ok: true, changed: false };
    btn.click();
    return { ok: true, changed: true };
  })()`,

  modelPick: (want) => `(() => {
    const rows = [...document.querySelectorAll('.sender-think-menu__row--model')];
    const re = new RegExp(${JSON.stringify(modelNameRegexSource(want))});
    const hit = rows.find((r) => { const s = r.querySelector('strong'); return s && re.test(String(s.textContent || '').trim()); });
    if (!hit) return { ok: false, found: rows.map((r) => { const s = r.querySelector('strong'); return s ? String(s.textContent || '').trim() : ''; }) };
    hit.click();
    return { ok: true };
  })()`,

  setPrompt: (text) => `(() => {
    const ta = document.querySelector('textarea.el-textarea__inner');
    if (!ta) return { ok: false, error: 'no-textarea' };
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(text)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return { ok: true, len: ta.value.length };
  })()`,

  clickSend: `(() => {
    const b = document.querySelector('.send-button');
    if (!b) return 'no-send-button';
    if (String(b.className).includes('--disabled')) return 'disabled';
    b.click();
    return 'clicked';
  })()`,

  clickStop: `(() => {
    const b = document.querySelector('.send-button');
    if (b && String(b.className).includes('--stop')) { b.click(); return 'clicked'; }
    return 'no-stop';
  })()`,
};

const openConversationJs = (convId) => `(() => {
  const want = '/chat/general/${convId}';
  if (location.pathname.includes(want)) return 'same';
  location.href = '${HOME_URL.slice(0, -1)}' + want;
  return 'navigated';
})()`;

async function getState() {
  const st = await ev(JS.state);
  if (st && st.mdPluginVersion !== PLUGIN_VERSION) {
    // 页面刷新/跳转后插件丢失或版本过期时惰性重装，下一轮轮询生效
    try { await ev(PAGE_PLUGIN_SOURCE, 8000); } catch {}
  }
  return st;
}

async function waitFor(predicate, timeoutMs, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const st = await getState();
      if (predicate(st)) return st;
    } catch {}
    await sleep(intervalMs);
  }
  return null;
}

async function ensureNewConversation() {
  const st0 = await getState();
  if (st0.rows === 0 && !st0.convId && st0.hasTextarea) return true;
  await ev(JS.newConversation);
  const st = await waitFor((s) => s.hasTextarea && s.rows === 0 && !s.convId, 12000);
  if (st) return true;
  await ev(`location.href = '${HOME_URL}'`);
  const st2 = await waitFor((s) => s.hasTextarea && s.rows === 0, 12000);
  return Boolean(st2);
}

async function openConversation(convId) {
  const st0 = await getState();
  if (st0.convId === convId && st0.hasTextarea) return true;
  await ev(openConversationJs(convId));
  const st = await waitFor((s) => s.hasTextarea && s.convId === convId && s.rows > 0, 25000);
  if (st) return true;
  const cur = await getState().catch(() => null);
  if (cur && cur.convId !== convId) return false; // 对话已被删除/失效
  return Boolean(cur && cur.hasTextarea && cur.convId === convId);
}

async function ensureModel(want) {
  if (!want || !NATIVE_MODEL_IDS.has(want)) return false;
  try {
    const r = await ev(JS.modelOpen(want));
    if (!r || !r.ok) { logErr('model switch: no model button'); return false; }
    if (!r.changed) return true;
    await sleep(500);
    const pick = await ev(JS.modelPick(want));
    if (!pick || !pick.ok) {
      logErr('model switch: option not found', JSON.stringify(pick && pick.found));
      await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`).catch(() => {});
      return false;
    }
    await sleep(400);
    const st = await getState();
    if (!new RegExp(modelNameRegexSource(want)).test(String(st.modelText || ''))) {
      logErr('model switch: verify failed, current =', st.modelText);
      return false;
    }
    return true;
  } catch (e) {
    logErr('model switch error:', e?.message || String(e));
    return false;
  }
}

// ---------------- Cross-process UI lock (single desktop window) ----------------
let lockHeld = false;
async function acquireFileLock() {
  if (lockHeld) return true;
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      const fd = fs.openSync(LOCK_PATH, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      fs.closeSync(fd);
      lockHeld = true;
      return true;
    } catch (e) {
      if (e && e.code !== 'EEXIST') return false;
      try {
        const st = fs.statSync(LOCK_PATH);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) { fs.rmSync(LOCK_PATH, { force: true }); continue; }
        // 死进程检测：持锁进程已退出时立即清锁，不必等 10 分钟
        let dead = false;
        try {
          const info = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'));
          if (info && Number(info.pid) > 0) {
            try { process.kill(Number(info.pid), 0); }
            catch (ke) { if (ke && ke.code === 'ESRCH') dead = true; }
          }
        } catch {}
        if (dead) { logErr('removing stale lock of dead pid'); fs.rmSync(LOCK_PATH, { force: true }); continue; }
      } catch {}
      await sleep(700);
    }
  }
  return false;
}
function releaseFileLock() {
  if (!lockHeld) return;
  try { fs.rmSync(LOCK_PATH, { force: true }); } catch {}
  lockHeld = false;
}

// ---------------- Prompt execution ----------------
const sessions = new Map();
let uiQueue = Promise.resolve();
function withUiQueue(fn) {
  const run = uiQueue.then(fn, fn);
  uiQueue = run.then(() => {}, () => {});
  return run;
}

// ---------------- magpie HTTP 通道（智谱 provider 内的 magpie 模型走这里，不占用桌面端 UI 锁） ----------------
async function runMagpiePrompt(session, text) {
  const modelId = session.modelId;
  if (!Array.isArray(session.magpieHistory)) session.magpieHistory = [];
  session.magpieHistory.push({ role: 'user', content: text });
  const ac = new AbortController();
  session.magpieAbort = ac;
  let full = '';
  try {
    const res = await fetch(`${MAGPIE_BASE}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': MAGPIE_API_KEY,
        authorization: `Bearer ${MAGPIE_API_KEY}`,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model: modelId, max_tokens: 16384, stream: true, messages: session.magpieHistory }),
      signal: ac.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      let msg = body;
      try { const j = JSON.parse(body); msg = j?.error?.message || body; } catch {}
      throw new Error(`magpie ${res.status}: ${String(msg).slice(0, 500)}`);
    }
    const ct = String(res.headers.get('content-type') || '');
    if (ct.includes('text/event-stream')) {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).replace(/\r$/, '');
          buf = buf.slice(idx + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let evt;
          try { evt = JSON.parse(data); } catch { continue; }
          if (evt.type === 'content_block_delta') {
            const d = evt.delta || {};
            if (d.type === 'text_delta' && d.text) { full += d.text; sendTextChunk(session.id, d.text); }
          } else if (evt.type === 'content_block_start') {
            const cb = evt.content_block || {};
            if (cb.type === 'text' && cb.text) { full += cb.text; sendTextChunk(session.id, cb.text); }
          } else if (evt.type === 'error') {
            throw new Error(`magpie stream error: ${evt.error?.message || JSON.stringify(evt.error || evt).slice(0, 300)}`);
          }
        }
      }
    } else {
      const j = await res.json();
      const parts = Array.isArray(j.content) ? j.content : [];
      const t = parts.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('');
      if (t) { full += t; sendTextChunk(session.id, t); }
      else if (j.error) throw new Error(`magpie error: ${j.error.message || JSON.stringify(j.error)}`);
    }
    if (full) session.magpieHistory.push({ role: 'assistant', content: full });
    return { text: full };
  } catch (e) {
    if (session.aborted || ac.signal.aborted) {
      session.magpieHistory.pop();
      return { cancelled: true };
    }
    session.magpieHistory.pop();
    throw e;
  } finally {
    session.magpieAbort = null;
  }
}

async function runPrompt(session, text) {
  session.aborted = false;
  if (isMagpieModel(session.modelId)) return runMagpiePrompt(session, text);
  await ev(JS.closePopups).catch(() => {});
  try { await ev(JS.ensureChatMode); } catch {}

  // 0) 登录态：未登录时页面点发送只会清空输入并弹登录框，不会产生任何回复 —— 必须明确报错而不是空等
  {
    const login = await pollLoggedIn((expr, t) => ev(expr, t), 3000);
    if (!login.ok) throw new Error(LOGIN_REQUIRED_MSG);
  }

  // 1) 对话定位：已有 convId → 打开；否则新建
  if (session.convId) {
    const ok = await openConversation(session.convId);
    if (!ok) {
      logErr(`conversation ${session.convId} not found, starting a new one`);
      session.convId = null;
    }
  }
  if (!session.convId) {
    const ok = await ensureNewConversation();
    if (!ok) {
      const st = await getState();
      if (!st.hasTextarea) throw new Error('智谱清言页面未就绪（找不到输入框），请确认桌面端已登录并停留在对话页。');
    }
  }

  // 2) 模型
  if (session.modelId) await ensureModel(session.modelId);

  // 3) 发送
  const before = await getState();
  const set = await ev(JS.setPrompt(text));
  if (!set || !set.ok) throw new Error('填写输入框失败（' + (set && set.error) + '）');
  await sleep(250);
  let clickRes = await ev(JS.clickSend);
  if (clickRes === 'disabled') {
    await ev(JS.setPrompt(text));
    await sleep(400);
    clickRes = await ev(JS.clickSend);
  }
  if (clickRes !== 'clicked') {
    throw new Error('发送按钮不可点击（' + clickRes + '），可能未登录或页面状态异常。');
  }
  logErr('prompt sent, waiting for reply ...');

  // 4) 流式读取
  let lastText = '';
  let stable = 0;
  let gotReply = false;
  const start = Date.now();
  while (true) {
    if (session.aborted) {
      try { await ev(JS.clickStop); } catch {}
      return { cancelled: true };
    }
    if (Date.now() - start > PROMPT_TIMEOUT_MS) {
      return { timedOut: true, text: lastText };
    }
    await sleep(400);
    let st;
    try { st = await getState(); } catch (e) { logErr('state poll error:', e?.message || String(e)); continue; }
    // 取消后不再回传任何内容（智谱被停止后会显示「已暂停回答…重新回答」，不能当作回答发给 T3）
    if (session.aborted) {
      try { await ev(JS.clickStop); } catch {}
      return { cancelled: true };
    }
    if (!session.convId && st.convId) session.convId = st.convId;
    if (st.assistantCount > before.assistantCount) {
      gotReply = true;
      const full = sanitizeAnswer(st.lastText || '');
      // 流式阶段只发送已完成的 Markdown 顶层块（lastTextStable），保证追加到 T3 的文本
      // 始终是最终结果的严格前缀；生成结束后再一次性补齐剩余部分。
      const emit = sanitizeAnswer(st.generating ? (st.lastTextStable || '') : full);
      if (emit) {
        if (emit.startsWith(lastText)) {
          if (emit.length > lastText.length) {
            sendTextChunk(session.id, emit.slice(lastText.length));
            lastText = emit;
          }
        } else if (!lastText) {
          sendTextChunk(session.id, emit);
          lastText = emit;
        } else {
          logErr('markdown stream changed non-prefix; waiting for final sync');
        }
      }
      if (!st.generating && st.paused && !full.trim()) {
        // 非 T3 取消、但智谱自己停在「已暂停回答」（服务端终止/页面被中断）：立即报错而不是空等 30 分钟
        throw new Error('智谱清言已暂停回答（可能被服务端终止或页面被中断），请在 T3 重试。');
      }
      if (!st.generating && full.trim()) {
        stable++;
        if (stable >= 2) {
          if (full.startsWith(lastText)) {
            if (full.length > lastText.length) {
              sendTextChunk(session.id, full.slice(lastText.length));
              lastText = full;
            }
          } else if (!lastText) {
            sendTextChunk(session.id, full);
            lastText = full;
          } else {
            logErr('final markdown is not a prefix of streamed text; keeping streamed blocks');
          }
          break;
        }
      } else {
        stable = 0;
      }
    } else {
      const waited = Date.now() - start;
      // 发送后消息没被接收（仍停留首页、输入框被清空、无新消息、登录框弹出/游客态）→ 未登录，快速失败
      if (waited > 4000 && !st.generating && !st.convId && st.rows === 0 && (st.loginModal || st.guest)) {
        throw new Error(LOGIN_REQUIRED_MSG);
      }
      if (waited > 12000 && !st.generating && st.sendDisabled) {
        if (st.loginModal || st.guest) throw new Error(LOGIN_REQUIRED_MSG);
        const bodyHint = await ev(`(document.body.innerText || '').slice(0, 4000)`).catch(() => '');
        if (/额度|积分不足|登录|验证|频繁|上限/.test(String(bodyHint))) {
          throw new Error('智谱清言未返回内容：可能积分不足/未登录/触发验证，请查看桌面端窗口提示。');
        }
      }
    }
  }
  if (!gotReply) throw new Error('未捕获到智谱清言的回复（可能发送失败或页面异常）。');
  return { text: lastText };
}

// ---------------- ACP request handling ----------------
async function handleRequest(msg) {
  const { id, method, params } = msg;
  try {
    switch (method) {
      case 'initialize':
        reply(id, {
          protocolVersion: 1,
          agentInfo: { name: '智谱清言 (via T3 UI bridge)', version: '2.2.1' },
          agentCapabilities: {
            loadSession: false,
            promptCapabilities: { text: true, image: false, audio: false, embeddedContext: true },
            mcpCapabilities: { http: false, sse: false },
          },
          authMethods: [],
        });
        break;

      case 'session/new': {
        if (MAGPIE_MODELS.length === 0) await Promise.race([magpieModelsReady, sleep(4000)]);
        const sessionId = 'zhipu-' + randomUUID();
        sessions.set(sessionId, {
          id: sessionId,
          cwd: params?.cwd || process.cwd(),
          modelId: DEFAULT_MODEL,
          convId: null,
          aborted: false,
          busy: false,
          magpieHistory: [],
          magpieAbort: null,
        });
        reply(id, {
          sessionId,
          models: { currentModelId: DEFAULT_MODEL, availableModels: currentModels() },
          modes: { currentModeId: 'ui', availableModes: [{ id: 'ui', name: '智谱清言桌面 UI 桥 (R 类)' }] },
        });
        break;
      }

      case 'session/set_model':
      case 'session/setModel': {
        const s = sessions.get(params?.sessionId);
        if (!s) { replyError(id, -32602, 'Unknown sessionId'); break; }
        let raw = String(params?.modelId || params?.model || DEFAULT_MODEL);
        if (raw.startsWith('zhipu/') && raw.length > 'zhipu/'.length) raw = raw.slice('zhipu/'.length);
        const lower = raw.toLowerCase();
        const nativeHit = raw.includes('/') ? null : NATIVE_MODELS.find((m) => m.modelId.toLowerCase() === lower);
        const magpieHit = MAGPIE_MODELS.find((m) => m.modelId === raw);
        if (magpieHit) s.modelId = magpieHit.modelId;
        else if (isMagpieModel(raw)) s.modelId = raw; // 允许透传任意 magpie provider/model
        else if (nativeHit) s.modelId = nativeHit.modelId;
        else s.modelId = DEFAULT_MODEL;
        reply(id, {});
        break;
      }

      case 'session/set_mode':
      case 'session/setMode':
      case 'session/set_config_option':
        reply(id, {});
        break;

      case 'session/prompt': {
        const s = sessions.get(params?.sessionId);
        if (!s) { replyError(id, -32602, 'Unknown sessionId'); break; }
        const text = extractPromptText(params?.prompt);
        if (!text) { replyError(id, -32602, 'Empty prompt'); break; }
        if (s.busy) { replyError(id, -32600, 'Session is busy'); break; }
        s.busy = true;
        if (isMagpieModel(s.modelId)) {
          const stopReason = await (async () => {
            try {
              const r = await runMagpiePrompt(s, text);
              if (r.cancelled) return 'cancelled';
              if (!r.text) sendTextChunk(s.id, '\n[magpie 未返回文本内容]\n');
              return 'end_turn';
            } catch (e) {
              logErr('magpie prompt error:', e?.stack || e?.message || String(e));
              sendTextChunk(s.id, `\n[magpie 调用失败] ${e?.message || String(e)}\n`);
              return 'end_turn';
            } finally {
              s.busy = false;
            }
          })();
          reply(id, { stopReason });
          break;
        }
        const stopReason = await withUiQueue(async () => {
          if (!(await acquireFileLock())) {
            sendTextChunk(s.id, '\n[智谱清言 UI 忙：等待其他线程释放桌面端超时，请稍后重试]\n');
            return 'end_turn';
          }
          try {
            const r = await runPrompt(s, text);
            if (r.cancelled) return 'cancelled';
            if (r.timedOut) {
              sendTextChunk(s.id, `\n[智谱清言响应超时（${Math.round(PROMPT_TIMEOUT_MS / 1000)}s），已返回已收到的部分内容]\n`);
              return 'end_turn';
            }
            return 'end_turn';
          } catch (e) {
            logErr('prompt error:', e?.stack || e?.message || String(e));
            sendTextChunk(s.id, `\n[智谱清言执行失败] ${e?.message || String(e)}\n`);
            return 'end_turn';
          } finally {
            releaseFileLock();
            s.busy = false;
          }
        });
        reply(id, { stopReason });
        break;
      }

      case 'session/close':
      case 'session/delete': {
        const s = sessions.get(params?.sessionId);
        if (s) {
          s.aborted = true;
          sessions.delete(s.id);
        }
        reply(id, {});
        break;
      }

      default:
        replyError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    logErr('request error', method, err?.stack || err?.message || String(err));
    replyError(id, -32603, err?.message || String(err));
  }
}

// ---------------- stdin loop ----------------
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
      const sid = msg.params?.sessionId;
      const s = sid && sessions.get(sid);
      if (s) {
        s.aborted = true;
        try { if (s.magpieAbort) s.magpieAbort.abort(); } catch {}
        if (!isMagpieModel(s.modelId)) ev(JS.clickStop).catch(() => {});
      }
      continue;
    }
    if (msg.id !== undefined && msg.method) handleRequest(msg);
  }
});
process.stdin.on('end', () => {
  try { releaseFileLock(); } catch {}
  process.exit(0);
});
process.on('exit', () => { try { releaseFileLock(); } catch {} });
process.on('uncaughtException', (e) => logErr('uncaught', e?.stack || String(e)));
process.on('unhandledRejection', (e) => logErr('unhandled', e?.stack || String(e)));
