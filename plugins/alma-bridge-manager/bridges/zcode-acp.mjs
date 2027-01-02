// ZCode <-> ACP v1 stdio bridge for T3 Code
// Exposes the local ZCode Agent CLI as an ACP v1 agent so T3 Code can open threads,
// run parallel sessions (including git worktrees) and delegate tasks via delegate_task.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const NODE_EXE = process.env.ZCODE_BRIDGE_NODE_EXE || 'E:/T3Code/runtime/node.exe';
const ZCODE_CJS = process.env.ZCODE_BRIDGE_CLI_ENTRY || 'C:/Users/ZhuanZ1/AppData/Local/Programs/ZCode/resources/glm/zcode.cjs';
const BUILTIN_CONFIG = process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE || 'C:/Users/ZhuanZ1/AppData/Local/Programs/ZCode/resources/config/provider/zcode-builtin.json';
// T3 专用隔离用户目录：ZCode CLI 默认加载 ~/.agents/skills 下 1200+ 个共享 skill，
// 会把每次 --prompt 请求撑到 ~21 万 tokens（30~90 秒）。隔离后只带 ~/.zcode/skills（约 176 个），
// 实测 2.3 万 tokens / 14 秒。同时把 defaultModelSelection 的临时改写限制在隔离副本，不碰用户真实配置。
const ZCODE_T3_HOME = process.env.ZCODE_T3_HOME || 'E:/T3Code/home/zcode-t3';
const REAL_ZCODE_DIR = path.join(os.homedir(), '.zcode');
const T3_ZCODE_DIR = path.join(ZCODE_T3_HOME, '.zcode');
function copyIfExists(src, dst) {
  try {
    if (!fs.existsSync(src)) return;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  } catch (e) { process.stderr.write(`[zcode-bridge] 同步 ${path.basename(src)} 失败: ${e?.message || e}\n`); }
}
function copyIfNewer(src, dst) {
  try {
    if (!fs.existsSync(src)) return;
    if (fs.existsSync(dst) && fs.statSync(dst).mtimeMs >= fs.statSync(src).mtimeMs) return;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  } catch {}
}
(function syncT3Home() {
  try {
    const v2 = path.join(T3_ZCODE_DIR, 'v2');
    fs.mkdirSync(v2, { recursive: true });
    // provider_config.json / setting.json 以真实配置为准（用户改模型列表后桥自动跟随）
    for (const f of ['provider_config.json', 'setting.json', 'coding-plan-cache.json']) {
      copyIfExists(path.join(REAL_ZCODE_DIR, 'v2', f), path.join(v2, f));
    }
    // credentials 可能被 CLI 在隔离目录里刷新，只在真实文件更新时覆盖
    copyIfNewer(path.join(REAL_ZCODE_DIR, 'v2', 'credentials.json'), path.join(v2, 'credentials.json'));
    copyIfExists(path.join(REAL_ZCODE_DIR, 'AGENTS.md'), path.join(T3_ZCODE_DIR, 'AGENTS.md'));
    // 只带用户 ZCode 专属 skills；不复制 ~/.agents/skills（1200+ 共享技能）
    const realSkills = path.join(REAL_ZCODE_DIR, 'skills');
    const t3Skills = path.join(T3_ZCODE_DIR, 'skills');
    if (fs.existsSync(realSkills) && !fs.existsSync(t3Skills)) {
      fs.cpSync(realSkills, t3Skills, { recursive: true });
    }
  } catch (e) { process.stderr.write(`[zcode-bridge] 初始化隔离目录失败: ${e?.message || e}\n`); }
})();
// ZCode CLI 没有 --model 参数：每次无头调用默认取个人 provider_config.json 的 modelOrder 首个模型。
// 这里通过在调用期间临时写入隔离副本的 defaultModelSelection 来指定 magpie 模型，结束后恢复原值。
const PERSONAL_CONFIG = process.env.ZCODE_PERSONAL_PROVIDER_CONFIG || path.join(T3_ZCODE_DIR, 'v2', 'provider_config.json');
const MAGPIE_MODELS = [
  { modelId: 'autoclaw-cn/zai_glm-5.4', name: 'magpie · GLM-5.4 (autoclaw-cn)', description: '已验证可用 · magpie → autoclaw-cn' },
  { modelId: 'officeace/glm-5.3-flash', name: 'magpie · GLM-5.3-Flash (officeace)', description: '已验证可用 · magpie → officeace' },
  { modelId: 'group/free', name: 'magpie · 免费组 (group/free)', description: '已验证可用 · magpie → group/free' },
  { modelId: 'doubao/deepseek-v4-1-flash', name: 'magpie · DeepSeek-V4.1-Flash (doubao)', description: '已验证可用 · magpie → doubao' },
  { modelId: 'intern-inkstone/deepseek-v4.1-flash-1214', name: 'magpie · DeepSeek-V4.1-Flash-1214 (intern-inkstone)', description: '已验证可用 · magpie → intern-inkstone' },
  { modelId: 'sensenova-token-plan/deepseek-flash', name: 'magpie · DeepSeek-Flash (sensenova)', description: '已验证可用 · ZCode 桌面默认同款' },
  { modelId: 'minimax-code/MiniMax-M3.1-Flash', name: 'magpie · MiniMax-M3.1-Flash', description: '已验证可用 · L 档低耗' },
  { modelId: 'astudio/spark-x2.6', name: 'magpie · Spark-X2.6 (astudio)', description: '已验证可用' },
];
const STATIC_MODEL_LIST = [
  { modelId: 'zcode-default', name: 'ZCode 默认模型 (magpie 默认)', description: 'Use the model configured in ZCode desktop / magpie default' },
  ...MAGPIE_MODELS,
];
// 动态拉取 magpie 网关当前全部供应商模型（用户要求 zcode 下拉包含 magpie 所有模型）
// 加固：先用上次成功的本地缓存（避免 magpie 瞬时不可达/超时回退到 7 个静态模型），后台重试 3 次刷新并写回缓存
const MODEL_CACHE_FILE = process.env.ZCODE_MAGPIE_MODEL_CACHE || 'E:/T3Code/home/caches/zcode-magpie-models.json';
const ZCODE_DEFAULT_MODEL = { modelId: 'zcode-default', name: 'ZCode 默认模型 (magpie 默认)', description: 'Use the model configured in ZCode desktop / magpie default' };
let ZCODE_MODEL_LIST = STATIC_MODEL_LIST;
const PREFERRED_VENDORS = ['autoclaw-cn', 'autoclaw', 'officeace', 'doubao', 'group', 'intern-inkstone', 'astudio', 'loomy', 'dumate', 'opencode-zen-free', 'our-free-model', 'minimax-code', 'baizhi', 'kiro', 'sensenova-token-plan'];
const KNOWN_BAD_VENDORS = ['trae-cn', 'zcode', 'qoder', 'qoder-cn', 'cline', 'gemini-web', 'longcat', 'siliconflow', 'grok', 'qiniu'];
function vendorRank(modelId) {
  const v = String(modelId).split('/')[0];
  if (KNOWN_BAD_VENDORS.includes(v)) return 2;
  if (PREFERRED_VENDORS.includes(v)) return 0;
  return 1;
}
function sortByVendor(list) {
  return [...list].sort((a, b) => vendorRank(a.modelId) - vendorRank(b.modelId) || a.modelId.toLowerCase().localeCompare(b.modelId.toLowerCase()));
}
// zcode-default 的实际模型：优先跟随 ZCode 桌面个人配置的 defaultModelSelection（且不能是已知坏 vendor），
// 否则回退到已验证可用的 autoclaw-cn/zai_glm-5.4（ZCode 桌面端运行时会改写真实 provider_config.json，字段可能缺失）
const T3_FALLBACK_MODEL = process.env.ZCODE_T3_DEFAULT_MODEL || 'autoclaw-cn/zai_glm-5.4';
function resolveDefaultModel() {
  try {
    const real = JSON.parse(fs.readFileSync(path.join(REAL_ZCODE_DIR, 'v2', 'provider_config.json'), 'utf8'));
    const sel = real?.config?.defaultModelSelection;
    if (sel?.providerId === 'magpie' && typeof sel.modelId === 'string' && sel.modelId.includes('/') && !KNOWN_BAD_VENDORS.includes(sel.modelId.split('/')[0])) {
      return sel.modelId;
    }
  } catch {}
  return T3_FALLBACK_MODEL;
}
function normalizeMagpieModels(list) {
  return sortByVendor((Array.isArray(list) ? list : [])
    .map((m) => ({ modelId: String(m.id), name: m.display_name ? `magpie · ${m.display_name} (${m.owned_by || ''})` : String(m.id), description: `magpie · owned_by=${m.owned_by || ''}` }))
    .filter((m) => m.modelId));
}
try {
  const cached = JSON.parse(fs.readFileSync(MODEL_CACHE_FILE, 'utf8'));
  if (Array.isArray(cached) && cached.length > 0) {
    ZCODE_MODEL_LIST = [ZCODE_DEFAULT_MODEL, ...sortByVendor(cached)];
    process.stderr.write(`[zcode-bridge] 使用缓存 magpie 模型 ${cached.length} 个，后台刷新中\n`);
  }
} catch {}
const modelListReady = (async () => {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch('http://127.0.0.1:3425/v1/models', { headers: { 'x-api-key': 'magpie', authorization: 'Bearer magpie' }, signal: AbortSignal.timeout(4000) });
      const j = await res.json();
      const arr = normalizeMagpieModels(j.data || []);
      if (arr.length) {
        ZCODE_MODEL_LIST = [ZCODE_DEFAULT_MODEL, ...arr];
        try { fs.mkdirSync(path.dirname(MODEL_CACHE_FILE), { recursive: true }); fs.writeFileSync(MODEL_CACHE_FILE, JSON.stringify(arr, null, 1), 'utf8'); } catch {}
        process.stderr.write(`[zcode-bridge] 已加载 magpie 全部模型 ${arr.length} 个\n`);
        return;
      }
    } catch (e) {
      process.stderr.write(`[zcode-bridge] 拉取 magpie 模型列表失败(第 ${attempt} 次): ${e?.message || e}\n`);
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  process.stderr.write('[zcode-bridge] 拉取 magpie 模型列表失败，使用缓存/静态列表\n');
})();
const KNOWN_MODELS = new Set(STATIC_MODEL_LIST.map((m) => m.modelId));

// 串行化「临时切模型 → 跑 CLI → 恢复」过程，避免同一桥进程内并发会话互相覆盖 defaultModelSelection
let modelSwitchQueue = Promise.resolve();
function withModelSelection(modelId, fn) {
  const target = modelId && modelId !== 'zcode-default' ? modelId : resolveDefaultModel();
  if (!target) return fn();
  const run = async () => {
    let parsed = null;
    let had = false;
    let prev;
    try {
      parsed = JSON.parse(fs.readFileSync(PERSONAL_CONFIG, 'utf8'));
      if (parsed && parsed.config) {
        had = Object.prototype.hasOwnProperty.call(parsed.config, 'defaultModelSelection');
        prev = parsed.config.defaultModelSelection;
        parsed.config.defaultModelSelection = { providerId: 'magpie', modelId: target, options: { reasoningLevel: 'max' } };
        fs.writeFileSync(PERSONAL_CONFIG, JSON.stringify(parsed, null, 2), 'utf8');
      }
    } catch (e) {
      process.stderr.write(`[zcode-bridge] 写入 defaultModelSelection 失败(${target}): ${e?.message || e}\n`);
    }
    try {
      return await fn();
    } finally {
      if (parsed && parsed.config) {
        try {
          const cur = JSON.parse(fs.readFileSync(PERSONAL_CONFIG, 'utf8'));
          if (cur && cur.config) {
            if (had) cur.config.defaultModelSelection = prev;
            else delete cur.config.defaultModelSelection;
            fs.writeFileSync(PERSONAL_CONFIG, JSON.stringify(cur, null, 2), 'utf8');
          }
        } catch {}
      }
    }
  };
  const p = modelSwitchQueue.then(run, run);
  modelSwitchQueue = p.catch(() => {});
  return p;
}

const AVAILABLE_MODES = [
  { id: 'edit', name: 'Edit (自动改文件)', description: 'Auto-approve file edits; shell/risky commands stay guarded' },
  { id: 'plan', name: 'Plan (只读规划)', description: 'Read-only planning, no file edits' },
  { id: 'yolo', name: 'Full Auto (完全自动)', description: 'Auto-approve file edits and shell commands without prompts' },
];

function mapModeId(raw) {
  const m = String(raw || '').toLowerCase();
  if (m === 'plan' || m === 'readonly' || m === 'read-only') return 'plan';
  if (m === 'yolo' || m === 'full-access' || m === 'full_access' || m === 'bypasspermissions' || m === 'bypass_permissions' || m === 'auto' || m === 'acceptall') return 'yolo';
  // edit, build, default, guarded, acceptEdits, etc. -> edit so non-interactive runs can write files
  return 'edit';
}

/** @type {Map<string, {id: string, cwd: string, modeId: string, zcodeSessionId: string|null, child: import('node:child_process').ChildProcess|null}>} */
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
  if (!Array.isArray(prompt)) return String(prompt ?? '');
  const parts = [];
  for (const block of prompt) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (block?.type === 'resource' && block.resource?.text) parts.push(block.resource.text);
  }
  return parts.join('\n\n').trim();
}

// Windows CreateProcess 命令行上限 32767 字符：T3 的 fork/交接/长消息 prompt 很容易超过，
// 直接把整段 prompt 传给 --prompt 会 spawn ENAMETOOLONG（瞬间失败）。超长时改写成隔离目录里的
// 文本文件并用官方 --attach 传入，命令行只留一句短指令。
const PROMPT_INBOX_DIR = path.join(ZCODE_T3_HOME, 'prompt-inbox');
const PROMPT_INLINE_MAX_CHARS = 6000;
const LONG_PROMPT_INSTRUCTION = '用户本轮消息较长，已作为文本附件提供。请完整阅读附件内容，把它当作本轮用户消息原样执行（包括其中全部要求、路径与约束）。';

function buildPromptArgs(promptText) {
  if (promptText.length <= PROMPT_INLINE_MAX_CHARS) return { args: ['--prompt', promptText], cleanup: [] };
  try {
    fs.mkdirSync(PROMPT_INBOX_DIR, { recursive: true });
    const file = path.join(PROMPT_INBOX_DIR, `prompt-${randomUUID()}.txt`);
    fs.writeFileSync(file, promptText, 'utf8');
    return {
      args: ['--prompt', LONG_PROMPT_INSTRUCTION, '--attach', file],
      cleanup: [() => { try { fs.unlinkSync(file); } catch {} }],
    };
  } catch (e) {
    process.stderr.write(`[zcode-bridge] 长提示词附件写入失败，回退命令行直传: ${e?.message || e}\n`);
    return { args: ['--prompt', promptText], cleanup: [] };
  }
}

function summarizeToolCall(payload) {
  try {
    const input = payload?.input || {};
    const raw = input.description || input.command || input.file_path || input.path || input.pattern || input.query || '';
    const s = String(raw).replace(/\s+/g, ' ').trim();
    return s.length > 120 ? s.slice(0, 120) + '…' : s;
  } catch { return ''; }
}

function runTurn(session, promptText) {
  return withModelSelection(session.modelId, () => new Promise((resolve) => {
    const { args: promptArgs, cleanup } = buildPromptArgs(promptText);
    const args = [
      ZCODE_CJS,
      ...promptArgs,
      '--cwd', session.cwd,
      '--mode', session.modeId,
      '--output-format', 'stream-json',
      '--locale', 'zh-CN',
      '--no-color',
    ];
    if (session.zcodeSessionId) {
      args.push('--resume', session.zcodeSessionId);
    }

    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      for (const fn of cleanup) { try { fn(); } catch {} }
      resolve(result);
    };

    session.cancelRequested = false;
    const child = spawn(NODE_EXE, args, {
      cwd: session.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        USERPROFILE: ZCODE_T3_HOME,
        HOME: ZCODE_T3_HOME,
        ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: BUILTIN_CONFIG,
        ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: PERSONAL_CONFIG,
      },
    });
    session.child = child;

    let stderr = '';
    let lineBuf = '';
    let stdoutRaw = '';
    let sawJson = false;
    let streamedText = '';
    let streamedAnyText = false;
    let finalResponse = null;

    // 逐行解析 stream-json：文本增量实时回传（避免长任务"一直思考中不输出"），
    // 推理增量/工具调用作为 thought 进度回传。
    const handleLine = (line) => {
      const t = line.trim();
      if (!t) return;
      let evt;
      try { evt = JSON.parse(t); } catch { stdoutRaw += t + '\n'; return; }
      sawJson = true;
      if (typeof evt.sessionId === 'string' && evt.sessionId) session.zcodeSessionId = evt.sessionId;
      if (evt.type === 'model.streaming' && evt.payload) {
        const { kind, delta } = evt.payload;
        if (kind === 'text_delta' && delta) {
          streamedText += delta;
          streamedAnyText = true;
          sendTextChunk(session.id, delta);
        } else if (kind === 'reasoning_delta' && delta) {
          notifySessionUpdate(session.id, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: delta } });
        } else if (kind === 'tool_call' && evt.payload.toolName) {
          const summary = summarizeToolCall(evt.payload);
          notifySessionUpdate(session.id, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: `\n[工具] ${evt.payload.toolName}${summary ? ' · ' + summary : ''}\n` } });
        }
      } else if (evt.type === 'turn.completed' && evt.payload && typeof evt.payload.response === 'string') {
        finalResponse = evt.payload.response;
      } else if (evt.type === 'result' && typeof evt.response === 'string') {
        finalResponse = evt.response;
      }
    };

    child.stdout.on('data', (d) => {
      lineBuf += d.toString('utf8');
      let idx;
      while ((idx = lineBuf.indexOf('\n')) !== -1) {
        const line = lineBuf.slice(0, idx);
        lineBuf = lineBuf.slice(idx + 1);
        handleLine(line);
      }
    });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

    child.on('error', (err) => {
      session.child = null;
      finish({ ok: false, error: err.message });
    });

    child.on('exit', (code, signal) => {
      session.child = null;
      const cancelRequested = session.cancelRequested === true;
      session.cancelRequested = false;
      if (lineBuf.trim()) handleLine(lineBuf);
      lineBuf = '';

      if (cancelRequested || signal === 'SIGKILL' || signal === 'SIGTERM') {
        finish({ ok: false, cancelled: true, text: finalResponse !== null ? finalResponse : streamedText });
        return;
      }

      const text = finalResponse !== null ? finalResponse : streamedText;
      if (code !== 0 && !sawJson && !streamedAnyText && finalResponse === null) {
        finish({
          ok: false,
          cancelled: false,
          error: stderr.trim() || stdoutRaw.trim() || `ZCode exited with code ${code}`,
        });
        return;
      }
      if (!streamedAnyText && text) {
        sendTextChunk(session.id, text);
      } else if (streamedAnyText && finalResponse && finalResponse.length > streamedText.length && finalResponse.startsWith(streamedText)) {
        sendTextChunk(session.id, finalResponse.slice(streamedText.length));
      }
      finish({ ok: true, text, streamed: streamedAnyText, raw: { code, signal } });
    });
  }));
}

async function handleRequest(msg) {
  const { id, method, params } = msg;
  try {
    switch (method) {
      case 'initialize':
        reply(id, {
          protocolVersion: 1,
          agentInfo: { name: 'ZCode (via T3 bridge)', version: '4.2.1' },
          agentCapabilities: {
            loadSession: false,
            promptCapabilities: { text: true, image: false, audio: false, embeddedContext: true },
            mcpCapabilities: { http: false, sse: false },
          },
          authMethods: [],
        });
        break;

      case 'session/new': {
        if (ZCODE_MODEL_LIST.length <= STATIC_MODEL_LIST.length) await Promise.race([modelListReady, new Promise((r) => setTimeout(r, 4000))]);
        const sessionId = 'zcode-' + randomUUID();
        const modeId = mapModeId(params?.modes?.currentModeId ?? params?.modeId ?? 'edit');
        sessions.set(sessionId, {
          id: sessionId,
          cwd: params?.cwd || process.cwd(),
          modeId,
          modelId: 'zcode-default',
          zcodeSessionId: null,
          child: null,
        });
        reply(id, {
          sessionId,
          models: {
            currentModelId: 'zcode-default',
            availableModels: ZCODE_MODEL_LIST,
          },
          modes: { currentModeId: modeId, availableModes: AVAILABLE_MODES },
        });
        break;
      }

      case 'session/set_model':
      case 'session/setModel': {
        const s = sessions.get(params?.sessionId);
        if (s) {
          let raw = String(params?.modelId ?? params?.model ?? s.modelId ?? 'zcode-default');
          if (raw.startsWith('zcode/') && raw.length > 'zcode/'.length) raw = raw.slice('zcode/'.length);
          if (raw === 'zcode-default' || KNOWN_MODELS.has(raw)) s.modelId = raw;
          else if (raw.includes('/')) s.modelId = raw; // 允许透传任意 magpie provider/model
          else s.modelId = 'zcode-default';
        }
        reply(id, {});
        break;
      }

      case 'session/set_mode': {
        const s = sessions.get(params?.sessionId);
        if (!s) { replyError(id, -32602, 'Unknown sessionId'); break; }
        const modeId = mapModeId(params?.modeId);
        s.modeId = modeId;
        reply(id, {});
        notifySessionUpdate(s.id, { sessionUpdate: 'current_mode_update', currentModeId: modeId });
        break;
      }

      case 'session/prompt': {
        const s = sessions.get(params?.sessionId);
        if (!s) { replyError(id, -32602, 'Unknown sessionId'); break; }
        const text = extractPromptText(params?.prompt);
        if (!text) { replyError(id, -32602, 'Empty prompt'); break; }
        const result = await runTurn(s, text);
        if (result.cancelled) {
          reply(id, { stopReason: 'cancelled' });
        } else if (!result.ok) {
          sendTextChunk(s.id, `\n[ZCode 执行失败] ${result.error}\n`);
          reply(id, { stopReason: 'end_turn' });
        } else {
          // 文本增量已在 runTurn 中实时回传；仅在完全没有输出时给占位说明
          if (!result.streamed && !result.text) sendTextChunk(s.id, '(ZCode 已完成任务，未返回文本说明)');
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
      if (s?.child) { s.cancelRequested = true; try { s.child.kill('SIGKILL'); } catch {} }
      continue;
    }
    if (msg.id !== undefined && msg.method) {
      handleRequest(msg);
    }
  }
});
process.stdin.on('end', () => {
  for (const s of sessions.values()) {
    if (s.child) { try { s.child.kill('SIGKILL'); } catch {} }
  }
  process.exit(0);
});
