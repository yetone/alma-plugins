#!/usr/bin/env node
// Trae CN <-> ACP v1 stdio bridge for T3 Code
// 通过本机 magpie 网关（http://127.0.0.1:3425）调用 trae-cn/* 模型：
//   - 模型列表动态拉 /v1/models 并只保留 trae-cn/*，缓存到 <T3_HOME>/caches/trae-cn-magpie-models.json
//   - 对话走 anthropic 兼容 /v1/messages（SSE 流式），不经过 ZCode CLI（避免其 ~200K tokens 上下文注入）
//   - 按 ACP 会话保留历史，支持 session/cancel
// Stdout 只写 ACP JSON-RPC；诊断信息一律写 stderr。

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const MAGPIE_BASE = process.env.TRAE_CN_MAGPIE_BASE || 'http://127.0.0.1:3425';
const MAGPIE_API_KEY = process.env.TRAE_CN_MAGPIE_KEY || 'magpie';
const MODEL_CACHE_FILE = process.env.TRAE_CN_MODEL_CACHE || 'E:/T3Code/home/caches/trae-cn-magpie-models.json';
const DEFAULT_MODEL = 'trae-cn/deepseek-v4.1-flash-1214';
const REQUEST_TIMEOUT_MS = Number(process.env.TRAE_CN_TIMEOUT_MS || 120000);

function logErr(...args) {
  try { process.stderr.write('[trae-cn-acp] ' + args.map(String).join(' ') + '\n'); } catch {}
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function normalizeModels(list) {
  return (Array.isArray(list) ? list : [])
    .filter((m) => typeof m?.id === 'string' && m.id.startsWith('trae-cn/'))
    .map((m) => ({
      modelId: m.id,
      name: m.display_name ? `Trae CN · ${m.display_name}` : m.id.slice('trae-cn/'.length),
      description: `magpie trae-cn · ${m.owned_by || 'trae-cn'}${m.display_name ? ' · ' + m.display_name : ''}`,
    }))
    .sort((a, b) => a.modelId.toLowerCase().localeCompare(b.modelId.toLowerCase()));
}

let MODELS = [];
const STATIC_FALLBACK = [
  { modelId: 'trae-cn/kimi-k3.1-pro', name: 'Trae CN · Kimi K3.1 Pro', description: 'magpie trae-cn' },
  { modelId: 'trae-cn/minimax-m4-max', name: 'Trae CN · MiniMax-M4 (Max)', description: 'magpie trae-cn' },
  { modelId: 'trae-cn/deepseek-v4.1-flash-1214', name: 'Trae CN · DeepSeek V4.1 Flash 1214', description: 'magpie trae-cn' },
];
try {
  const cached = JSON.parse(fs.readFileSync(MODEL_CACHE_FILE, 'utf8'));
  const arr = normalizeModels(cached);
  if (arr.length) {
    MODELS = arr;
    logErr(`使用缓存 Trae CN 模型 ${arr.length} 个，后台刷新中`);
  }
} catch {}
if (!MODELS.length) MODELS = STATIC_FALLBACK;

const modelsReady = (async () => {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`${MAGPIE_BASE}/v1/models`, {
        headers: { 'x-api-key': MAGPIE_API_KEY, authorization: `Bearer ${MAGPIE_API_KEY}` },
        signal: AbortSignal.timeout(4000),
      });
      const j = await res.json();
      const arr = normalizeModels(j.data || []);
      if (arr.length) {
        MODELS = arr;
        try { fs.mkdirSync(path.dirname(MODEL_CACHE_FILE), { recursive: true }); fs.writeFileSync(MODEL_CACHE_FILE, JSON.stringify(j.data.filter((m) => m.id && m.id.startsWith('trae-cn/')), null, 1), 'utf8'); } catch {}
        logErr(`已加载 Trae CN 全部模型 ${arr.length} 个`);
        return;
      }
    } catch (e) {
      logErr(`拉取 magpie 模型列表失败(第 ${attempt} 次): ${e?.message || e}`);
    }
    await sleep(800);
  }
  logErr('拉取 magpie 模型列表失败，使用缓存/静态列表');
})();
const currentModels = () => (MODELS.length ? MODELS : STATIC_FALLBACK);
const modelIds = () => new Set(currentModels().map((m) => m.modelId));
const defaultModel = () => (modelIds().has(DEFAULT_MODEL) ? DEFAULT_MODEL : currentModels()[0]?.modelId || DEFAULT_MODEL);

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
  return prompt.map((b) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : b?.type === 'resource' && b.resource?.text ? b.resource.text : '')).join('\n\n').trim();
}

const sessions = new Map();

async function runMagpiePrompt(session, text) {
  const modelId = session.modelId;
  if (!Array.isArray(session.history)) session.history = [];
  session.history.push({ role: 'user', content: text });
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS);
  session.abort = ac;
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
      body: JSON.stringify({ model: modelId, max_tokens: 16384, stream: true, messages: session.history }),
      signal: ac.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      let msg = body;
      try { const j = JSON.parse(body); msg = j?.error?.message || body; } catch {}
      throw new Error(`magpie ${res.status}: ${String(msg).slice(0, 800)}`);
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
            throw new Error(`magpie stream error: ${evt.error?.message || JSON.stringify(evt.error || evt).slice(0, 400)}`);
          }
        }
      }
    } else {
      const j = await res.json();
      const t = (Array.isArray(j.content) ? j.content : []).filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('');
      if (t) { full += t; sendTextChunk(session.id, t); }
      else if (j.error) throw new Error(`magpie error: ${j.error.message || JSON.stringify(j.error)}`);
    }
    if (full) session.history.push({ role: 'assistant', content: full });
    return { text: full };
  } catch (e) {
    session.history.pop();
    if (session.aborted || ac.signal.aborted) return { cancelled: true };
    throw e;
  } finally {
    clearTimeout(timer);
    session.abort = null;
  }
}

async function handleRequest(msg) {
  const { id, method, params } = msg;
  try {
    switch (method) {
      case 'initialize':
        reply(id, {
          protocolVersion: 1,
          agentInfo: { name: 'Trae CN (via magpie ACP bridge)', version: '1.0.0' },
          agentCapabilities: {
            loadSession: false,
            promptCapabilities: { text: true, image: false, audio: false, embeddedContext: true },
            mcpCapabilities: { http: false, sse: false },
          },
          authMethods: [],
        });
        break;

      case 'session/new': {
        if (MODELS.length <= STATIC_FALLBACK.length) await Promise.race([modelsReady, sleep(4000)]);
        const sessionId = 'traecn-' + randomUUID();
        const def = defaultModel();
        sessions.set(sessionId, { id: sessionId, cwd: params?.cwd || process.cwd(), modelId: def, history: [], abort: null, aborted: false, busy: false });
        reply(id, {
          sessionId,
          models: { currentModelId: def, availableModels: currentModels() },
          modes: { currentModeId: 'agent', availableModes: [{ id: 'agent', name: 'Trae CN (magpie HTTP)' }] },
        });
        break;
      }

      case 'session/set_model':
      case 'session/setModel': {
        const s = sessions.get(params?.sessionId);
        if (!s) { replyError(id, -32602, 'Unknown sessionId'); break; }
        let raw = String(params?.modelId || params?.model || defaultModel());
        if (raw.startsWith('traecn/')) raw = raw.slice('traecn/'.length);
        if (raw.startsWith('zcode/')) raw = raw.slice('zcode/'.length);
        s.modelId = modelIds().has(raw) ? raw : defaultModel();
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
        s.aborted = false;
        let stopReason = 'end_turn';
        try {
          const r = await runMagpiePrompt(s, text);
          if (r.cancelled) stopReason = 'cancelled';
          else if (!r.text) sendTextChunk(s.id, '\n[Trae CN 未返回文本内容]\n');
        } catch (e) {
          logErr('prompt error:', e?.message || String(e));
          sendTextChunk(s.id, `\n[Trae CN 调用失败] ${e?.message || String(e)}\n`);
        } finally {
          s.busy = false;
        }
        reply(id, { stopReason });
        break;
      }

      case 'session/close':
      case 'session/delete': {
        const s = sessions.get(params?.sessionId);
        if (s) {
          s.aborted = true;
          try { if (s.abort) s.abort.abort(); } catch {}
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

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  while (buffer.includes('\n')) {
    const nl = buffer.indexOf('\n');
    const cur = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!cur) continue;
    let msg;
    try { msg = JSON.parse(cur); } catch { continue; }
    if (msg.method === 'session/cancel' || msg.method === '$/cancel_request') {
      const s = msg.params?.sessionId && sessions.get(msg.params.sessionId);
      if (s) { s.aborted = true; try { if (s.abort) s.abort.abort(); } catch {} }
      continue;
    }
    if (msg.id !== undefined && msg.method) handleRequest(msg);
  }
});
process.stdin.on('end', () => process.exit(0));
process.on('uncaughtException', (e) => logErr('uncaught', e?.stack || String(e)));
process.on('unhandledRejection', (e) => logErr('unhandled', e?.stack || String(e)));
