#!/usr/bin/env node
// Trae CN 桌面端 <-> ACP v1 stdio bridge for T3 Code (CDP / Chromium DevTools Protocol)
// 原理：Trae CN 桌面端是 VSCode 系 Electron 壳（SOLO 模式），没有 CLI/ACP/对外 API；
// 上游 magpie 通道的 trae-cn/* 自 2026-12-26 起被 4011 access_rejected 拒绝，
// 只有官方 app 自己发出的请求仍可用。故以 --remote-debugging-port 启动/附着官方桌面端，
// 通过 CDP 驱动 SOLO 界面：新建任务 → 选模型 → 填输入框点发送 → 轮询最后一条助手回复增量回传。
// 属于 R 类（桌面 UI 桥）：只经界面输入框派任务、读回复；不改配置/不调内部接口；单账号、不并发、人工在场。
// 同一时间只允许一个任务（跨进程文件锁 + 进程内队列），因为桌面端同一窗口只有一个任务视图。
// 模型/供应商：模型列表在 session/new 时从 SOLO 模型下拉刷新（含“通过服务商添加”的自定义模型）；
// 下拉用合成 Pointer 事件打开/点选（不依赖窗口焦点、不会误点下层界面）；Trae CN 停留在
// 「模型管理/添加模型（服务商）」页面或弹窗时一律不操作，避免干扰用户的供应商/自定义模型配置。
//
// ACP methods: initialize, session/new, session/set_model, session/set_config_option,
//              session/prompt, session/cancel, session/close, session/delete.
// Stdout 只写 ACP JSON-RPC；诊断信息一律写 stderr。

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { PAGE_PLUGIN_SOURCE, formatSuggestionsMarkdown } from './plugins/traecn-md-reader.mjs';

const TRAECN_APP_EXE = process.env.TRAECN_APP_EXE || 'D:/Trae CN/Trae CN.exe';
const TRAECN_USER_DATA = process.env.TRAECN_USER_DATA || 'C:/Users/ZhuanZ1/AppData/Roaming/Trae CN';
const CDP_PORT = Number(process.env.TRAECN_CDP_PORT || 9334);
const CDP_HOST = '127.0.0.1';
const PROMPT_TIMEOUT_MS = Number(process.env.TRAECN_STAGE_TIMEOUT_MS || 30 * 60 * 1000);
const APP_WAIT_MS = Number(process.env.TRAECN_APP_WAIT_MS || 40000);
// 正文生成结束后，“下一步建议”（Smart Follow-ups）由 Trae 异步拉取（chatSuggest.query），
// 往往比正文晚 0.5~2s 才渲染出来。收尾前最多再等这么久，避免建议在回执里缺失。
const SUGGEST_WAIT_MS = Number(process.env.TRAECN_SUGGEST_WAIT_MS || 2500);
const LOCK_PATH = path.join(TRAECN_USER_DATA || process.cwd(), '.t3-traecn-ui-bridge.lock');
const LOCK_STALE_MS = 10 * 60 * 1000;
const LOCK_WAIT_MS = Number(process.env.TRAECN_LOCK_WAIT_MS || 15 * 60 * 1000);

// SOLO 界面模型菜单（2026-12-30 本机账号实测；模型名必须与下拉项首行完全一致）
// restricted: 当前免费/基础账号下拉里 aria-disabled（"仅限 Lite, Pro, Pro+, Ultra, Express 用户使用"），
// 实际可用列表在 session/new 时会从界面动态刷新覆盖。
const STATIC_MODELS = [
  { modelId: 'DeepSeek-V4.1-Flash-1214', name: 'DeepSeek-V4.1-Flash-1214 (闲时折扣 0.12x)', description: 'Trae CN 桌面端 SOLO 界面模型（默认）' },
  { modelId: 'Seed-2.2-Turbo', name: 'Seed-2.2-Turbo (0.11x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'Seed-2.1-Turbo', name: 'Seed-2.1-Turbo (0.20x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'Seed-Code', name: 'Seed-Code (0.06x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'Coze-2.2-Turbo', name: 'Coze-2.2-Turbo (0.22x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'Kimi-K3.2-Flash', name: 'Kimi-K3.2-Flash (0.13x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'GLM-5.4', name: 'GLM-5.4 (0.78x)', description: 'Trae CN 桌面端 SOLO 界面模型', restricted: true },
  { modelId: 'GLM-5.3-Flash', name: 'GLM-5.3-Flash (0.08x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'GLM-5.3-FlashX', name: 'GLM-5.3-FlashX (0.31x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'GLM-5.3', name: 'GLM-5.3 (0.78x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'MiniMax-M4-Highspeed', name: 'MiniMax-M4-Highspeed (0.75x)', description: 'Trae CN 桌面端 SOLO 界面模型', restricted: true },
  { modelId: 'MiniMax-M4', name: 'MiniMax-M4 (0.37x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'DeepSeek-V4.1-Flash', name: 'DeepSeek-V4.1-Flash (闲时折扣 0.12x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'DeepSeek-V4-Pro', name: 'DeepSeek-V4-Pro (闲时折扣 0.72x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'Kimi-K3.1-Pro-Highspeed', name: 'Kimi-K3.1-Pro-Highspeed (1.91x)', description: 'Trae CN 桌面端 SOLO 界面模型', restricted: true },
  { modelId: 'Kimi-K3.1-Pro', name: 'Kimi-K3.1-Pro (1.20x)', description: 'Trae CN 桌面端 SOLO 界面模型', restricted: true },
  { modelId: 'Kimi-K3', name: 'Kimi-K3 (1.83x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'MiMo-V2.6-Flash', name: 'MiMo-V2.6-Flash (0.06x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'MiMo-V2.6-Pro', name: 'MiMo-V2.6-Pro (0.15x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'MiniMax-M3.1-Flash', name: 'MiniMax-M3.1-Flash (0.09x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'MiniMax-M3', name: 'MiniMax-M3 (0.26x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'Step-5', name: 'Step-5 (0.61x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'Qwen4-Max', name: 'Qwen4-Max (0.69x)', description: 'Trae CN 桌面端 SOLO 界面模型', restricted: true },
  { modelId: 'Qwen3.8-Flash', name: 'Qwen3.8-Flash (0.08x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
  { modelId: 'Qwen3.8-Max', name: 'Qwen3.8-Max (1.50x)', description: 'Trae CN 桌面端 SOLO 界面模型' },
];
let MODELS = STATIC_MODELS.filter((m) => !m.restricted);
const DEFAULT_MODEL = 'DeepSeek-V4.1-Flash-1214';
const currentModels = () => (MODELS.length ? MODELS : STATIC_MODELS.filter((m) => !m.restricted));

function logErr(...args) {
  try { process.stderr.write('[traecn-ui-acp] ' + args.map(String).join(' ') + '\n'); } catch {}
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- ACP plumbing ----------------
function writeMsg(obj) {
  try { process.stdout.write(JSON.stringify(obj) + '\n'); } catch {}
}
function reply(id, result) { writeMsg({ jsonrpc: '2.0', id, result }); }
function replyError(id, code, message) { writeMsg({ jsonrpc: '2.0', id, error: { code, message } }); }
function sendTextChunk(sessionId, text) {
  if (!text) return;
  writeMsg({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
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

// 确保桌面端以调试端口运行
async function ensureApp() {
  if (await cdpAlive()) return;
  if (!isExeFile(TRAECN_APP_EXE)) {
    throw new Error(`未找到 Trae CN 桌面端：${TRAECN_APP_EXE || '(未配置 TRAECN_APP_EXE)'}。请先安装/重新部署（deploy.mjs 会自动检测），或用环境变量 TRAECN_APP_EXE 指定 Trae CN.exe`);
  }
  logErr(`launching Trae CN with --remote-debugging-port=${CDP_PORT} ...`);
  let exited = false;
  try {
    const child = spawn(TRAECN_APP_EXE, [`--remote-debugging-port=${CDP_PORT}`], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env: cleanLaunchEnv(),
    });
    child.on('exit', () => { exited = true; });
    child.unref();
  } catch (e) {
    logErr('spawn failed:', e?.message || String(e));
  }
  const started = Date.now();
  const deadline = started + APP_WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(1200);
    if (await cdpAlive()) return;
    if (exited && Date.now() - started > 6000) break;
  }
  throw new Error(
    `无法连接 Trae CN 调试端口（${CDP_HOST}:${CDP_PORT}）。` +
    `若 Trae CN 已在运行（普通方式启动），请先完全退出它（含托盘/后台进程），然后重试——桥接器会自动以调试端口重新启动桌面端。`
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

let cdpClient = null;

// 在多个 Trae CN 工作台窗口里挑一个：优先当前聚焦的窗口，其次第一个带输入框的窗口
async function pickWorkbenchClient() {
  const list = await httpGetJson(`http://${CDP_HOST}:${CDP_PORT}/json/list`, 3000);
  if (!Array.isArray(list)) return null;
  const pages = list.filter((t) => t && t.type === 'page' && typeof t.url === 'string' && /workbench|solo/i.test(t.url) && t.webSocketDebuggerUrl);
  if (!pages.length) return null;
  let fallback = null;
  for (const t of pages) {
    let c = null;
    try {
      c = new CdpClient(t.webSocketDebuggerUrl);
      await c.connect();
      const info = await c.evalJs(`(() => ({ focus: document.hasFocus(), hasInput: !!document.querySelector('.chat-input-v2-input-box-editable') }))()`, 4000);
      if (info && info.hasInput) {
        if (info.focus) return c;
        if (!fallback) fallback = c;
        else c.close();
      } else {
        c.close();
      }
    } catch {
      try { if (c) c.close(); } catch {}
    }
  }
  return fallback;
}

async function ensureConnected() {
  if (cdpClient && !cdpClient.closed && cdpClient.ws && cdpClient.ws.readyState === 1) return cdpClient;
  await ensureApp();
  let c = null;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    c = await pickWorkbenchClient();
    if (c) break;
    await sleep(800);
  }
  if (!c) throw new Error('Trae CN 页面未就绪（未找到 SOLO/工作台窗口），请确认桌面端已打开并完成登录。');
  cdpClient = c;
  const readyDeadline = Date.now() + 25000;
  let ready = false;
  while (Date.now() < readyDeadline) {
    try {
      ready = await c.evalJs(`document.readyState === 'complete' && !!document.querySelector('.chat-input-v2-input-box-editable')`);
      if (ready) break;
    } catch {}
    await sleep(600);
  }
  if (!ready) {
    c.close();
    cdpClient = null;
    throw new Error('Trae CN 未登录或页面异常：请先打开 Trae CN 桌面端并完成登录，然后重试。');
  }
  // 登录态校验（icube-user-profile[islogin="true"]）
  try {
    const logged = await c.evalJs(`(() => { const p = document.querySelector('icube-user-profile'); if (!p) return null; return p.getAttribute('islogin'); })()`);
    if (logged !== null && String(logged) !== 'true') {
      c.close();
      cdpClient = null;
      throw new Error('Trae CN 桌面端未登录：请先在 Trae CN 窗口里登录账号（右上角头像），然后重试。');
    }
  } catch (e) {
    if (/未登录/.test(String(e?.message || e))) throw e;
  }
  // 安装 Markdown 回执插件（DOM → Markdown 序列化器；页面重载后会自动重装）
  try {
    await c.evalJs(PAGE_PLUGIN_SOURCE, 8000);
  } catch (e) {
    logErr('md reader plugin install failed:', e?.message || String(e));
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

// 用 CDP 键盘事件（打开 Radix 下拉/清空输入框等需要真实输入事件的场景）
async function keyPress(key, code, vk, modifiers = 0) {
  const c = await ensureConnected();
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
}
async function clickAt(x, y) {
  const c = await ensureConnected();
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}
// 读取 SOLO 对话界面状态（是否被设置页/弹窗遮挡、模型下拉是否已打开）
async function getUiState() {
  try { return await ev(JS.uiState); } catch { return null; }
}
// 等待模型下拉 portal 出现；返回 modelMenuState（或 null）
async function waitMenuOpen(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(200);
    const m = await ev(JS.modelMenuState).catch(() => null);
    if (m && m.open) return m;
  }
  return null;
}
// 关闭模型下拉（合成 Esc 优先，不依赖窗口焦点；不行再用 CDP 键盘 Esc）
async function closeModelMenu() {
  try {
    const m = await ev(JS.modelMenuState).catch(() => null);
    if (!m || !m.open) return;
    await ev(JS.closeMenu).catch(() => {});
    await sleep(220);
    const still = await ev(JS.modelMenuState).catch(() => null);
    if (still && still.open) await keyPress('Escape', 'Escape', 27).catch(() => {});
  } catch {}
}
// 打开 SOLO 模型下拉：
// 1) 先合成 Pointer 事件（不依赖窗口焦点/鼠标坐标，窗口最小化或被遮挡时也能用，且不会误点下层界面）；
// 2) 旧版界面若合成事件打不开，再退回真实鼠标点击（仅当触发按钮确实未被遮挡时）。
// 注意：Trae CN 停留在「设置/模型管理/添加模型（服务商、自定义模型）」页面或弹窗时直接拒绝操作，
// 绝不向设置页发送鼠标点击，避免破坏用户配置服务商/自定义模型的流程。
async function openModelMenu() {
  const ui = await getUiState();
  if (!ui || !ui.hasTrigger) return 'no-model-button';
  if (ui.settings || ui.modal) return 'ui-blocked';
  if (ui.portal) return 'already-open';
  await ev(JS.openMenuSynthetic).catch(() => {});
  if (await waitMenuOpen(1800)) return 'opened';
  if (ui.chatVisible) {
    const rect = await ev(`(() => { const b = document.querySelector('button.icd-model-select-trigger, button.core-model-select-trigger'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (rect) {
      await clickAt(rect.x, rect.y);
      if (await waitMenuOpen(1800)) return 'opened';
    }
  }
  return 'menu-did-not-open';
}
async function insertText(text) {
  const c = await ensureConnected();
  await c.send('Input.insertText', { text });
}

// ---------------- Page scripts (evaluated inside the renderer) ----------------
const JS = {
  state: `(() => {
    const ed = document.querySelector('.chat-input-v2-input-box-editable');
    const sendBtn = document.querySelector('button.chat-input-v2-send-button');
    const modelBtn = document.querySelector('button.icd-model-select-trigger, button.core-model-select-trigger');
    const turns = [...document.querySelectorAll('.turn')];
    const lastTurn = turns[turns.length - 1] || null;
    const agentMsg = lastTurn ? lastTurn.querySelector('.turn__agent-message') : null;
    const generating = !!(sendBtn && /Stop|stop-icon/i.test(String(sendBtn.innerHTML)));
    let answer = '';
    let answerStable = '';
    if (agentMsg) {
      const reader = window.__traecnMdReader;
      if (reader && typeof reader.extractStableFromAgentMessage === 'function') {
        // Markdown 回执插件：DOM → 规范 Markdown（标题/加粗/列表/代码块/表格/引用）
        const r = reader.extractStableFromAgentMessage(agentMsg, generating);
        answer = r.full || '';
        answerStable = r.stable || '';
      } else {
        const mds = [...agentMsg.querySelectorAll('.markdown-renderer')].filter((m) => !m.closest('.core-expandable-section'));
        answer = mds.map((e) => e.innerText || '').join('\\n').trim();
        answerStable = generating ? '' : answer;
      }
    }
    const profile = document.querySelector('icube-user-profile');
    // 下一步建议（Smart Follow-ups / Chat Suggest）：位于消息尾部 core-agent-response-tail 的
    // .container-rryINc > .item-SF8npo 中，不在 .markdown-renderer 内，需单独抓取。
    let suggestions = [];
    try {
      const reader = window.__traecnMdReader;
      if (reader && typeof reader.extractSuggestions === 'function') {
        suggestions = reader.extractSuggestions(document) || [];
      } else {
        suggestions = [...document.querySelectorAll('.container-rryINc .item-SF8npo')].map((it) => {
          const t = it.querySelector('.text-ehkE1o, [class*="text-"]');
          return { text: String((t && t.textContent) || '').replace(/\\s+/g, ' ').trim(), refs: 0 };
        }).filter((s) => s.text);
      }
    } catch {}
    return {
      url: location.href,
      ready: document.readyState,
      hasInput: !!ed,
      inputText: ed ? String(ed.innerText || '') : '',
      turns: turns.length,
      answer,
      answerStable,
      suggestions,
      mdPlugin: !!window.__traecnMdReader,
      generating,
      sendExists: !!sendBtn,
      sendDisabled: !!(sendBtn && (sendBtn.disabled || String(sendBtn.className).includes('disabled'))),
      modelText: modelBtn ? (() => {
        // 新版 SOLO：button.core-model-select-trigger > .core-model-select-trigger-value（只含模型名）
        const v = modelBtn.querySelector('.core-model-select-trigger-value');
        return String((v ? v.innerText : modelBtn.innerText) || '').replace(/\\n/g, ' ').trim();
      })() : '',
      // 是否停留在「设置 / 模型管理 / 添加模型（服务商、自定义模型）」页面或弹窗：
      // 桥接不会在设置页上做任何点击/输入，避免干扰用户配置服务商与自定义模型。
      settingsOpen: !!document.querySelector('.icu-settings-title-content, .back-to-app-container, .icd-modal-overlay, .icd-modal-content'),
      loggedIn: profile ? String(profile.getAttribute('islogin')) : null,
      bodyTail: (document.body.innerText || '').slice(-1200),
    };
  })()`,

  closePopups: `(() => {
    let n = 0;
    try {
      for (const sel of ['.icube-update-state-button', '[class*="modal"] [aria-label="Close"]', '[class*="dialog"] [aria-label="Close"]']) {
        for (const b of document.querySelectorAll(sel)) {
          if (b && (b.offsetWidth || b.offsetHeight) && !String(b.className).includes('update-state')) { b.click(); n++; }
        }
      }
    } catch {}
    return n;
  })()`,

  newTask: `(() => {
    const els = [...document.querySelectorAll('a.codicon-icube-NewChat, a[aria-label*="新建任务"], button[aria-label*="新建任务"], .task-list-new-task-item')]
      .filter((e) => (e.offsetWidth || e.offsetHeight) && /新建任务/.test((e.getAttribute('aria-label') || '') + ' ' + (e.innerText || '')));
    if (!els.length) return 'not-found';
    const r = els[0].getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`,

  focusInput: `(() => {
    const ed = document.querySelector('.chat-input-v2-input-box-editable');
    if (!ed) return 'no-input';
    ed.focus();
    return document.activeElement === ed ? 'focused' : 'not-focused';
  })()`,

  clickSend: `(() => {
    const b = document.querySelector('button.chat-input-v2-send-button');
    if (!b) return 'no-send-button';
    if (b.disabled || String(b.className).includes('disabled')) return 'disabled';
    b.click();
    return 'clicked';
  })()`,

  clickStop: `(() => {
    const b = document.querySelector('button.chat-input-v2-send-button');
    if (b && /Stop|stop-icon/i.test(String(b.innerHTML))) { b.click(); return 'clicked'; }
    return 'no-stop';
  })()`,

  openModelMenu: `(() => {
    const b = document.querySelector('button.icd-model-select-trigger, button.core-model-select-trigger');
    if (!b) return 'no-model-button';
    b.focus();
    return document.activeElement === b ? 'focused' : 'not-focused';
  })()`,

  // 判断 SOLO 对话界面是否真的在前台可见（没有被「模型管理」设置页 / 添加模型弹窗遮挡）。
  // 桥接只允许在对话界面上操作模型下拉；用户正在配置服务商/自定义模型时绝不点击任何东西。
  uiState: `(() => {
    const b = document.querySelector('button.icd-model-select-trigger, button.core-model-select-trigger');
    const settings = !!document.querySelector('.icu-settings-title-content, .back-to-app-container');
    const modal = !!document.querySelector('.icd-modal-overlay, .icd-modal-content');
    const portal = !!document.querySelector('.icube-model-select-portal-content, .core-model-select-portal-content');
    if (!b) return { hasTrigger: false, chatVisible: false, settings, modal, portal };
    if (portal) return { hasTrigger: true, chatVisible: !settings && !modal, settings, modal, portal };
    const r = b.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return { hasTrigger: true, chatVisible: false, settings, modal, portal };
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    const top = (cx >= 0 && cy >= 0 && cx <= innerWidth && cy <= innerHeight) ? document.elementFromPoint(cx, cy) : null;
    const hit = !!(top && (top === b || b.contains(top) || (top.closest && top.closest('button.icd-model-select-trigger, button.core-model-select-trigger'))));
    return { hasTrigger: true, chatVisible: hit && !settings && !modal, settings, modal, portal };
  })()`,

  // 合成 Pointer 事件打开 Radix 模型下拉：不依赖窗口焦点/鼠标坐标（窗口最小化或被遮挡时也可用），
  // 事件只发给触发按钮本身，不会像真实鼠标点击那样误点到下层界面（例如模型管理页上的按钮）。
  openMenuSynthetic: `(() => {
    const b = document.querySelector('button.icd-model-select-trigger, button.core-model-select-trigger');
    if (!b) return 'no-model-button';
    const r = b.getBoundingClientRect();
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    const fire = (el, type) => {
      const Ctor = /^pointer/.test(type) ? PointerEvent : MouseEvent;
      el.dispatchEvent(new Ctor(type, {
        bubbles: true, cancelable: true, composed: true, view: window, button: 0,
        buttons: /down|move/.test(type) ? 1 : 0, clientX: cx, clientY: cy,
        pointerId: 1, pointerType: 'mouse', isPrimary: true,
      }));
    };
    fire(b, 'pointerover'); fire(b, 'pointermove');
    fire(b, 'pointerdown'); fire(b, 'mousedown');
    fire(b, 'pointerup'); fire(b, 'mouseup'); fire(b, 'click');
    return 'dispatched';
  })()`,

  closeMenu: `(() => {
    const portal = document.querySelector('.icube-model-select-portal-content, .core-model-select-portal-content');
    if (!portal) return 'not-open';
    portal.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true }));
    return 'esc-dispatched';
  })()`,

  modelMenuState: `(() => {
    const portal = document.querySelector('.icube-model-select-portal-content, .core-model-select-portal-content');
    if (!portal) return { open: false };
    const sw = portal.querySelector('.core-auto-mode-switch input[role="switch"]');
    const nameOf = (e) => {
      const n = e.querySelector('.core-model-select-model-item-name, .icube-model-select-portal-model-item-name');
      return String((n && (n.getAttribute('title') || n.textContent)) || String(e.innerText || '').split('\\n')[0] || '').trim();
    };
    const groupOf = (e) => {
      const g = e.closest('.core-model-select-model-group, [role="group"]');
      const l = g && g.querySelector('.core-model-select-model-group-label');
      return l ? String(l.textContent || '').trim() : '';
    };
    const seen = new Set();
    const items = [];
    for (const e of portal.querySelectorAll('.icube-model-select-portal-model-item, .core-model-select-model-item, [role="option"]')) {
      const name = nameOf(e);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      items.push({
        name,
        group: groupOf(e),
        disabled: e.getAttribute('aria-disabled') === 'true'
          || String(e.className || '').includes('restricted')
          || String(e.className || '').includes('disabled')
          || !!e.querySelector('.core-model-select-model-item-lock'),
      });
    }
    return { open: true, autoOn: !!(sw && sw.getAttribute('aria-checked') === 'true'), items };
  })()`,

  autoOff: `(() => {
    const sw = document.querySelector('.icube-model-select-portal-content .core-auto-mode-switch input[role="switch"], .core-model-select-portal-content .core-auto-mode-switch input[role="switch"]');
    if (sw && sw.getAttribute('aria-checked') === 'true') { sw.click(); return 'clicked'; }
    return 'already-off';
  })()`,

  // 选中模型：Radix SelectItem 只响应 pointer 事件序列（纯 .click() 不生效），这里用合成 Pointer 事件点选；
  // 返回坐标供兜底的真实鼠标点击使用。模型名优先取 .core-model-select-model-item-name 的 title，
  // 兼容内置模型与「通过服务商添加」的自定义模型（其菜单项文本里可能带服务商/倍率徽标）。
  pickModel: (name) => `(() => {
    const portal = document.querySelector('.icube-model-select-portal-content, .core-model-select-portal-content');
    if (!portal) return { ok: false, reason: 'no-portal' };
    const nameOf = (e) => {
      const n = e.querySelector('.core-model-select-model-item-name, .icube-model-select-portal-model-item-name');
      return String((n && (n.getAttribute('title') || n.textContent)) || String(e.innerText || '').split('\\n')[0] || '').trim();
    };
    const items = [...portal.querySelectorAll('.icube-model-select-portal-model-item, .core-model-select-model-item, [role="option"]')];
    const hit = items.find((e) => nameOf(e) === ${JSON.stringify(name)});
    if (!hit) return { ok: false, reason: 'not-found', found: items.map(nameOf) };
    try { hit.scrollIntoView({ block: 'nearest' }); } catch {}
    const r = hit.getBoundingClientRect();
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    const fire = (el, type) => {
      const Ctor = /^pointer/.test(type) ? PointerEvent : MouseEvent;
      el.dispatchEvent(new Ctor(type, {
        bubbles: true, cancelable: true, composed: true, view: window, button: 0,
        buttons: /down|move/.test(type) ? 1 : 0, clientX: cx, clientY: cy,
        pointerId: 1, pointerType: 'mouse', isPrimary: true,
      }));
    };
    fire(hit, 'pointerover'); fire(hit, 'pointermove');
    fire(hit, 'pointerdown'); fire(hit, 'mousedown');
    fire(hit, 'pointerup'); fire(hit, 'mouseup'); fire(hit, 'click');
    return { ok: true, x: cx, y: cy, synthetic: true };
  })()`,
};

async function getState() {
  const st = await ev(JS.state);
  if (st && st.mdPlugin !== true) {
    // 页面刷新/重连后插件丢失时惰性重装，下一轮轮询生效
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

async function ensureNewTask() {
  const st0 = await getState();
  if (st0.turns === 0 && st0.hasInput) return true;
  const r = await ev(JS.newTask);
  if (r && typeof r === 'object' && r.x) await clickAt(r.x, r.y);
  else logErr('newTask:', r);
  let st = await waitFor((s) => s.hasInput && s.turns === 0, 12000);
  if (st) return true;
  // 兜底：键盘 Ctrl+Alt+N
  try { await keyPress('n', 'KeyN', 78, 3); } catch {}
  st = await waitFor((s) => s.hasInput && s.turns === 0, 10000);
  return Boolean(st);
}

async function refreshModelsFromUI() {
  try {
    const st = await getState();
    if (!st.hasInput) return;
    const ui = await getUiState();
    if (!ui || !ui.hasTrigger) return;
    if (ui.settings || ui.modal) {
      // 用户正在「模型管理 / 添加模型（通过服务商添加）」页面或弹窗：静默跳过，不打开模型菜单、不点击任何东西
      logErr('refreshModels: Trae CN 处于设置/模型管理页面，跳过模型列表刷新（不干扰服务商/自定义模型配置）');
      return;
    }
    const openRes = await openModelMenu();
    if (openRes !== 'opened' && openRes !== 'already-open') { logErr('refreshModels: menu open failed:', openRes); return; }
    const menu = await waitMenuOpen(1200);
    if (!menu || !menu.open) { logErr('refreshModels: menu did not open'); return; }
    const enabled = (menu.items || []).filter((x) => x && x.name && !x.disabled);
    if (enabled.length) {
      const byName = new Map(STATIC_MODELS.map((m) => [m.modelId, m]));
      MODELS = enabled.map((x) => {
        const base = byName.get(x.name);
        if (base) return base;
        // 通过服务商（供应商）添加的自定义模型：菜单里属于「自定义模型/高级模型/超级模型」等分组，
        // 同样纳入 T3 可选模型列表（description 标注分组，便于在 T3 里区分）。
        const grp = x.group && !/内置/.test(x.group) ? ` · ${x.group}` : '';
        return { modelId: x.name, name: x.name, description: `Trae CN 桌面端 SOLO 界面模型${grp}` };
      });
      const customCount = MODELS.filter((m) => !byName.has(m.modelId)).length;
      logErr(`模型列表已从界面刷新：${MODELS.length} 个可用` + (customCount ? `（含自定义/服务商模型 ${customCount} 个）` : ''));
    }
    await closeModelMenu();
  } catch (e) {
    logErr('refreshModels:', e?.message || String(e));
    await closeModelMenu();
  }
}

async function ensureModel(want) {
  const target = currentModels().find((m) => m.modelId.toLowerCase() === String(want || '').toLowerCase());
  if (!target) return { ok: false, reason: 'unavailable' };
  const st0 = await getState();
  const cur = String(st0.modelText || '').trim();
  if (cur === target.modelId) return { ok: true, current: cur };
  try {
    const ui = await getUiState();
    if (!ui || !ui.hasTrigger) { logErr('model switch: no model trigger'); return { ok: false, reason: 'no-trigger' }; }
    if (ui.settings || ui.modal) { logErr('model switch: Trae CN 处于设置/模型管理页面'); return { ok: false, reason: 'settings' }; }
    const openRes = await openModelMenu();
    if (openRes !== 'opened' && openRes !== 'already-open') { logErr('model switch: menu open failed:', openRes); return { ok: false, reason: 'menu' }; }
    const menu = await waitMenuOpen(1500);
    if (!menu || !menu.open) { logErr('model switch: menu did not open'); return { ok: false, reason: 'menu' }; }
    if (menu.autoOn) {
      await ev(JS.autoOff);
      await sleep(600);
    }
    const pick = await ev(JS.pickModel(target.modelId));
    if (!pick || !pick.ok) {
      logErr('model switch: option not found', JSON.stringify(pick && pick.found));
      return { ok: false, reason: 'not-found' };
    }
    await sleep(800);
    let st = await getState();
    let now = String(st.modelText || '').trim();
    if (now !== target.modelId && pick.x && pick.y) {
      // 兜底：合成事件未生效时再用真实鼠标点选（仅当对话界面确实可见、未被遮挡）
      const ui2 = await getUiState();
      if (ui2 && ui2.chatVisible) {
        await clickAt(pick.x, pick.y);
        await sleep(800);
        st = await getState();
        now = String(st.modelText || '').trim();
      }
    }
    if (now !== target.modelId) {
      logErr('model switch: verify failed, current =', now);
      return { ok: false, reason: 'verify', current: now };
    }
    return { ok: true, current: now };
  } catch (e) {
    logErr('model switch error:', e?.message || String(e));
    return { ok: false, reason: 'error' };
  } finally {
    await closeModelMenu();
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
// 当前 UI 窗口里承载的任务属于哪个 ACP 会话（切换会话时先点“新任务”开新任务）
let uiTaskOwner = null;

async function runPrompt(session, text) {
  session.aborted = false;

  // 0) 登录校验 / 设置页保护（先判断，避免 closePopups 误关用户的「添加模型」弹窗）
  const st0 = await getState();
  if (st0.loggedIn !== null && String(st0.loggedIn) !== 'true') {
    throw new Error('Trae CN 桌面端未登录：请先在 Trae CN 窗口登录账号，然后重试。');
  }
  if (!st0.hasInput) throw new Error('Trae CN 页面未就绪（找不到输入框），请确认桌面端已登录并处于 SOLO 模式。');
  if (st0.settingsOpen) {
    // 用户正在 Trae CN 里配置模型（模型管理 / 添加模型 / 通过服务商添加 / 自定义模型）：绝不操作设置页
    throw new Error('Trae CN 桌面端当前停留在「设置/模型管理/添加模型」页面（或弹窗）。桥接不会在设置页上操作，请先在 Trae CN 里返回对话界面，再重试。');
  }
  await ev(JS.closePopups).catch(() => {});

  // 1) 会话与 UI 任务绑定：同一会话续聊同一任务；新会话先点“新任务”
  if (uiTaskOwner !== session.id) {
    const ok = await ensureNewTask();
    if (!ok) {
      const st = await getState();
      if (st.turns > 0) throw new Error('无法新建 Trae CN 任务（请确认桌面端窗口未被弹窗遮挡）。');
    }
    uiTaskOwner = session.id;
    session.bound = true;
  }

  // 2) 模型
  if (session.modelId) {
    const mr = await ensureModel(session.modelId);
    if (!mr.ok) {
      const st = await getState();
      const cur = String(st.modelText || '').trim() || '未知';
      const why = mr.reason === 'unavailable'
        ? '该模型在当前 Trae CN 账号下不可用（受限模型需 Lite/Pro/Pro+/Ultra/Express 会员解锁）'
        : mr.reason === 'settings'
          ? 'Trae CN 当前停留在「设置/模型管理/添加模型」页面，请先返回对话界面'
          : `界面切换失败（当前界面模型：${cur}）`;
      throw new Error(`无法切换到模型 ${session.modelId}：${why}。请在 T3 里改选可用模型后重试。`);
    }
  }

  // 3) 清空输入框并写入提示词
  const focusRes = await ev(JS.focusInput);
  if (focusRes !== 'focused') throw new Error('无法聚焦 Trae CN 输入框（' + focusRes + '）');
  await sleep(120);
  const curText = await ev(`(() => { const ed = document.querySelector('.chat-input-v2-input-box-editable'); return ed ? String(ed.innerText || '').trim() : ''; })()`);
  if (curText) {
    await keyPress('a', 'KeyA', 65, 2); // Ctrl+A
    await keyPress('Backspace', 'Backspace', 8);
    await sleep(150);
  }
  await insertText(text);
  await sleep(400);
  let typed = await ev(`(() => { const ed = document.querySelector('.chat-input-v2-input-box-editable'); return ed ? String(ed.innerText || '').trim().length : 0; })()`);
  if (!typed) {
    // 兜底：execCommand 写入
    await ev(`(() => { const ed = document.querySelector('.chat-input-v2-input-box-editable'); ed.focus(); document.execCommand('insertText', false, ${JSON.stringify(text)}); return true; })()`);
    await sleep(300);
    typed = await ev(`(() => { const ed = document.querySelector('.chat-input-v2-input-box-editable'); return ed ? String(ed.innerText || '').trim().length : 0; })()`);
  }
  if (!typed) throw new Error('填写 Trae CN 输入框失败。');

  const before = await getState();
  let clickRes = await ev(JS.clickSend);
  if (clickRes === 'disabled') {
    await sleep(500);
    clickRes = await ev(JS.clickSend);
  }
  if (clickRes !== 'clicked') throw new Error('发送按钮不可点击（' + clickRes + '），可能未登录或页面状态异常。');
  logErr('prompt sent, waiting for reply ...');

  // 4) 等待任务开始（turns 增加或进入生成态）
  const sentDeadline = Date.now() + 15000;
  let started = false;
  while (Date.now() < sentDeadline) {
    await sleep(300);
    const st = await getState().catch(() => null);
    if (st && (st.turns > before.turns || st.generating)) { started = true; break; }
  }
  if (!started) throw new Error('Trae CN 未开始响应（发送后界面无变化），请查看桌面端窗口。');

  // 5) 流式读取最后一条助手消息
  let lastText = '';
  let stable = 0;
  let gotReply = false;
  let genEndAt = 0;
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
    if (st.turns > before.turns) {
      gotReply = true;
      const full = st.answer || '';
      // 流式阶段只发送已完成的 Markdown 顶层块（answerStable），保证追加到 T3 的文本
      // 始终是最终结果的严格前缀；生成结束后再一次性补齐剩余部分。
      const emit = st.generating ? (st.answerStable || '') : full;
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
      if (!st.generating && full.trim()) {
        if (!genEndAt) genEndAt = Date.now();
        stable++;
        const sugg = Array.isArray(st.suggestions) ? st.suggestions : [];
        // 生成结束后“下一步建议”是异步拉取的：已有建议就立即收尾；还没有则最多再等
        // SUGGEST_WAIT_MS，等 Trae 把建议渲染出来再收尾，避免建议偶尔缺失。
        const waited = Date.now() - genEndAt;
        const suggReady = sugg.length > 0 || waited >= SUGGEST_WAIT_MS;
        if (stable >= 2 && suggReady) {
          const suggMd = formatSuggestionsMarkdown(sugg);
          const finalText = suggMd ? (full + '\n\n' + suggMd) : full;
          if (finalText.startsWith(lastText)) {
            if (finalText.length > lastText.length) {
              sendTextChunk(session.id, finalText.slice(lastText.length));
              lastText = finalText;
            }
          } else if (!lastText) {
            sendTextChunk(session.id, finalText);
            lastText = finalText;
          } else {
            logErr('final markdown is not a prefix of streamed text; keeping streamed blocks');
          }
          break;
        }
      } else {
        stable = 0;
        genEndAt = 0;
      }
    } else if (Date.now() - start > 15000 && !st.generating && st.sendDisabled) {
      const hint = String(st.bodyTail || '');
      if (/额度|积分不足|登录|验证|频繁|上限/.test(hint)) {
        throw new Error('Trae CN 未返回内容：可能积分不足/未登录/触发验证，请查看桌面端窗口提示。');
      }
    }
  }
  if (!gotReply) throw new Error('未捕获到 Trae CN 的回复（可能发送失败或页面异常）。');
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
          agentInfo: { name: 'Trae CN (via T3 UI bridge)', version: '1.1.0' },
          agentCapabilities: {
            loadSession: false,
            promptCapabilities: { text: true, image: false, audio: false, embeddedContext: true },
            mcpCapabilities: { http: false, sse: false },
          },
          authMethods: [],
        });
        break;

      case 'session/new': {
        if (await cdpAlive()) await Promise.race([refreshModelsFromUI(), sleep(4000)]);
        const sessionId = 'traecnui-' + randomUUID();
        sessions.set(sessionId, {
          id: sessionId,
          cwd: params?.cwd || process.cwd(),
          modelId: DEFAULT_MODEL,
          bound: false,
          aborted: false,
          busy: false,
        });
        reply(id, {
          sessionId,
          models: { currentModelId: DEFAULT_MODEL, availableModels: currentModels() },
          modes: { currentModeId: 'ui', availableModes: [{ id: 'ui', name: 'Trae CN 桌面 SOLO UI 桥 (R 类)' }] },
        });
        break;
      }

      case 'session/set_model':
      case 'session/setModel': {
        const s = sessions.get(params?.sessionId);
        if (!s) { replyError(id, -32602, 'Unknown sessionId'); break; }
        let raw = String(params?.modelId || params?.model || DEFAULT_MODEL).trim();
        for (const p of ['traecnui/', 'traecn/', 'trae-cn/']) {
          if (raw.toLowerCase().startsWith(p) && raw.length > p.length) { raw = raw.slice(p.length); break; }
        }
        const lower = raw.toLowerCase();
        const hit = currentModels().find((m) => m.modelId.toLowerCase() === lower);
        s.modelId = hit ? hit.modelId : DEFAULT_MODEL;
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
        const stopReason = await withUiQueue(async () => {
          if (!(await acquireFileLock())) {
            sendTextChunk(s.id, '\n[Trae CN 桌面 UI 忙：等待其他线程释放桌面端超时，请稍后重试]\n');
            return 'end_turn';
          }
          try {
            const r = await runPrompt(s, text);
            if (r.cancelled) return 'cancelled';
            if (r.timedOut) {
              sendTextChunk(s.id, `\n[Trae CN 响应超时（${Math.round(PROMPT_TIMEOUT_MS / 1000)}s），已返回已收到的部分内容]\n`);
              return 'end_turn';
            }
            return 'end_turn';
          } catch (e) {
            logErr('prompt error:', e?.stack || e?.message || String(e));
            sendTextChunk(s.id, `\n[Trae CN 执行失败] ${e?.message || String(e)}\n`);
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
          if (uiTaskOwner === s.id) uiTaskOwner = null;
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
        ev(JS.clickStop).catch(() => {});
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
