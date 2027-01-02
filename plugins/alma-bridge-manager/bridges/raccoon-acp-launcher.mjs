// Launcher + thin ACP adapter for 商汤小浣熊 (Raccoon) box-agent-acp.exe -> T3 Code.
// - Runs the bundled official box-agent-acp.exe (native ACP stdio server) with a clean env
//   and its runtime (python/node) paths, sharing the desktop app's ~/.box-agent config + auth.json.
// - Injects `_meta.llmBinding` (camelCase ACP wire field; hosted profile from model-profiles.json) into initialize/session/new/prompt.
// - Exposes the hosted models as T3's model dropdown (box-agent has no native models/set_model),
//   and switches models per turn via `session/prompt._meta.llmBinding`.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const EXE = process.env.RACCOON_ACP_EXE || 'E:/@raccoonoffice-desktop/resources/box-agent-runtime/bin/box-agent-acp.exe';
const BOX_HOME = 'C:/Users/ZhuanZ1/.office-raccoon/agent';
const PROFILES_FILE = path.join(BOX_HOME, 'config', 'model-profiles.json');
const BINDING_FILE = 'C:/Users/ZhuanZ1/.office-raccoon/user-data/default-session-model-binding.json';

const MODEL_NAMES = {
  'sn-sensenova-6-9-flash': '日日新 6.9 Flash (sn-sensenova-6-9-flash)',
  'sn-sensenova-6-8-flash': '日日新 6.8 Flash (sn-sensenova-6-8-flash)',
  'sn-sensenova-6-8-flash-lite': '日日新 6.8 Flash Lite (sn-sensenova-6-8-flash-lite)',
  'sn-qwen4-max': 'Qwen4-Max (sn-qwen4-max)',
  'sn-minimax-m4': 'MiniMax-M4 (sn-minimax-m4)',
  'sn-glm-5-4': 'GLM-5.4 (sn-glm-5-4)',
  'sn-glm-5-3': 'GLM-5.3 (sn-glm-5-3)',
  'sn-glm-5-3-flash': 'GLM-5.3 Flash (sn-glm-5-3-flash)',
  'sn-kimi-k3-1-pro': 'Kimi K3.1 Pro (sn-kimi-k3-1-pro)',
  'sn-kimi-k3-2-flash': 'Kimi K3.2 Flash (sn-kimi-k3-2-flash)',
  'sn-deepseek-v4-1-flash-1017': 'DeepSeek-V4.1-Flash-1017 (sn-deepseek-v4-1-flash-1017)',
  'sn-deepseek-v4-1-flash-1214': 'DeepSeek-V4.1-Flash-1214 (sn-deepseek-v4-1-flash-1214)',
  'raccoon-090dd3': '小浣熊自研 raccoon-090dd3',
  'raccoon-19b265': '小浣熊自研 raccoon-19b265',
  'raccoon-405a1c': '小浣熊自研 raccoon-405a1c',
};
// Internal models marked visible:false in the hosted catalog; hidden from the T3 dropdown like desktop does.
const HIDDEN_MODELS = new Set(['raccoon-090dd3', 'raccoon-19b265', 'raccoon-405a1c']);
const DEFAULT_MODEL_PREFERENCE = ['sn-sensenova-6-9-flash', 'sn-sensenova-6-8-flash'];

function loadProfileInfo() {
  let profiles = {};
  try {
    profiles = JSON.parse(fs.readFileSync(PROFILES_FILE, 'utf8')).profiles || {};
  } catch (e) {
    throw new Error('无法读取小浣熊模型配置 ' + PROFILES_FILE + ': ' + e.message);
  }
  // Prefer the profile that carries raccoonThinkingModels (newest created), else any profile with defaultModel.
  let bestRev = null, best = null;
  for (const [rev, p] of Object.entries(profiles)) {
    if (!p || typeof p !== 'object') continue;
    const score = (p.raccoonThinkingModels && Object.keys(p.raccoonThinkingModels).length ? 1000 : 0)
      + (p.defaultModel ? 10 : 0)
      + (Date.parse(p.createdAt || 0) || 0) / 1e15;
    if (!best || score > best._score) {
      best = { ...p, _score: score };
      bestRev = rev;
    }
  }
  if (!best) throw new Error('未找到可用的小浣熊模型 profile');
  const allModelIds = best.raccoonThinkingModels && Object.keys(best.raccoonThinkingModels).length
    ? Object.keys(best.raccoonThinkingModels)
    : [best.defaultModel].filter(Boolean);
  const visibleModelIds = allModelIds.filter((id) => !HIDDEN_MODELS.has(id));
  const modelIds = visibleModelIds.length ? visibleModelIds : allModelIds;

  // Default model: newest SenseNova flash when present, else desktop binding if visible, else first visible model.
  let defaultModel = DEFAULT_MODEL_PREFERENCE.find((id) => modelIds.includes(id));
  if (!defaultModel) {
    try {
      const mb = JSON.parse(fs.readFileSync(BINDING_FILE, 'utf8')).modelBinding;
      if (mb && mb.model && modelIds.includes(mb.model)) defaultModel = mb.model;
    } catch {}
  }
  if (!defaultModel) defaultModel = modelIds.includes(best.defaultModel) ? best.defaultModel : modelIds[0];

  return {
    profileRevision: bestRev,
    profileId: best.profileId || 'hosted:af7c7e00e649e03b',
    contextWindow: best.contextWindow || 1000000,
    maxTokens: best.maxTokens || 100000,
    modelIds,
    defaultModel,
  };
}

const profileInfo = loadProfileInfo();
const AVAILABLE_MODELS = profileInfo.modelIds.map((id) => ({
  modelId: id,
  name: MODEL_NAMES[id] || id,
  description: '商汤小浣熊托管模型',
}));
const MODEL_SET = new Set(profileInfo.modelIds);

function normalizeModelId(raw) {
  if (!raw) return profileInfo.defaultModel;
  let m = String(raw).trim();
  if (m.includes('/')) m = m.split('/').pop();
  if (MODEL_SET.has(m)) return m;
  // T3 might pass provider prefix like "raccoon:sn-qwen4-max"
  const stripped = m.replace(/^raccoon[:/]/i, '');
  if (MODEL_SET.has(stripped)) return stripped;
  return profileInfo.defaultModel;
}

function makeBinding(model) {
  return {
    source: 'profile',
    version: 2,
    bindingId: '51383abc-da2c-49b2-9c32-4b45beabdda8',
    profileId: profileInfo.profileId,
    profileRevision: profileInfo.profileRevision,
    routingMode: 'manual',
    model,
    contextWindow: profileInfo.contextWindow,
    maxTokens: profileInfo.maxTokens,
  };
}

const sysRoot = process.env.SystemRoot || 'C:/Windows';
const userProfile = process.env.USERPROFILE || 'C:/Users/ZhuanZ1';
const pythonExe = path.join(BOX_HOME, 'box-agent-runtime', 'runtime', 'python', 'python.exe');
const pythonScripts = path.join(BOX_HOME, 'box-agent-runtime', 'runtime', 'python', 'Scripts');
const nodeDir = path.join(BOX_HOME, 'box-agent-runtime', 'runtimes', 'node', 'versions', 'node-v24.15.0-win-x64');
const nodeExe = path.join(nodeDir, 'node.exe');
const browsersDir = path.join(BOX_HOME, 'browsers');
const playwrightMod = 'E:/@raccoonoffice-desktop/resources/browser-tools/node_modules/playwright/index.js';

const pathDirs = [];
if (fs.existsSync(pythonExe)) { pathDirs.push(path.dirname(pythonExe)); pathDirs.push(pythonScripts); }
if (fs.existsSync(nodeExe)) pathDirs.push(nodeDir);
pathDirs.push('C:/Program Files/nodejs', 'C:/Program Files/Git/cmd', path.join(sysRoot, 'System32'), sysRoot, path.join(sysRoot, 'System32', 'Wbem'), path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0'));

const childEnv = {
  SystemRoot: sysRoot,
  windir: sysRoot,
  ComSpec: path.join(sysRoot, 'System32', 'cmd.exe'),
  PATHEXT: '.COM;.EXE;.BAT;.CMD;.PS1;.VBS;.VBE',
  OS: 'Windows_NT',
  USERPROFILE: userProfile,
  HOME: userProfile,
  USERNAME: process.env.USERNAME || userProfile.split(/[\\/]/).filter(Boolean).pop() || '',
  USERDOMAIN: process.env.USERDOMAIN || userProfile.split(/[\\/]/).filter(Boolean)[2] || '',
  COMPUTERNAME: process.env.COMPUTERNAME || '',
  APPDATA: process.env.APPDATA || path.join(userProfile, 'AppData', 'Roaming'),
  LOCALAPPDATA: process.env.LOCALAPPDATA || path.join(userProfile, 'AppData', 'Local'),
  TEMP: process.env.TEMP || path.join(userProfile, 'AppData', 'Local', 'Temp'),
  TMP: process.env.TMP || path.join(userProfile, 'AppData', 'Local', 'Temp'),
  ProgramData: process.env.ProgramData || 'C:/ProgramData',
  ProgramFiles: process.env.ProgramFiles || 'C:/Program Files',
  'ProgramFiles(x86)': process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)',
  PATH: pathDirs.join(';'),
  Path: pathDirs.join(';'),
  PYTHONIOENCODING: 'utf-8',
  PYTHONUTF8: '1',
  NO_PROXY: '127.0.0.1,localhost',
  no_proxy: '127.0.0.1,localhost',
};
// New desktop layout (v1.3.x+): agent home lives under ~/.office-raccoon/agent
childEnv.BOX_AGENT_HOME = BOX_HOME;
childEnv.BOX_AGENT_CONFIG_DIR = path.join(BOX_HOME, 'config');
childEnv.BOX_AGENT_LOG_FILE = path.join(BOX_HOME, 'logs', 'box-agent.log');
childEnv.ELECTRON_USER_DATA_PATH = 'C:/Users/ZhuanZ1/.office-raccoon/user-data';
childEnv.BOX_AGENT_CLIENT_CHANNEL = 'official';
if (fs.existsSync(pythonExe)) {
  childEnv.BOX_AGENT_PYTHON = pythonExe;
  childEnv.BOX_AGENT_PYTHON3 = pythonExe;
  childEnv.BOX_AGENT_SANDBOX_PYTHON = pythonExe;
  childEnv.BOX_AGENT_BUNDLED_PYTHON = pythonExe;
}
if (fs.existsSync(nodeExe)) {
  childEnv.BOX_AGENT_NODE = nodeExe;
  childEnv.BOX_AGENT_NPM = path.join(nodeDir, 'npm.cmd');
  childEnv.BOX_AGENT_NPX = path.join(nodeDir, 'npx.cmd');
}
if (fs.existsSync(browsersDir)) childEnv.PLAYWRIGHT_BROWSERS_PATH = browsersDir;
if (fs.existsSync(playwrightMod)) childEnv.BOX_AGENT_PLAYWRIGHT_MODULE_PATH = playwrightMod;
childEnv.NODE_PATH = 'E:/@raccoonoffice-desktop/resources/browser-tools/node_modules;C:/Users/ZhuanZ1/.office-raccoon/user-data/node_modules';

const child = spawn(EXE, [], {
  cwd: process.cwd(),
  env: childEnv,
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
});
child.stderr.pipe(process.stderr);
child.on('exit', (code) => process.exit(code ?? 0));

const sessionModels = new Map(); // acp sessionId -> modelId
const pendingNewIds = new Map(); // t3 jsonrpc id -> { modelId }
const heldSetModelReplies = new Map(); // t3 id -> modelId for intercepted set_model/set_config_option

function writeChild(obj) { child.stdin.write(JSON.stringify(obj) + '\n'); }
function writeClient(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }

let t3Buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  t3Buf += chunk;
  let idx;
  while ((idx = t3Buf.indexOf('\n')) !== -1) {
    const line = t3Buf.slice(0, idx).trim();
    t3Buf = t3Buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { child.stdin.write(line + '\n'); continue; }

    if (msg.method === 'initialize' && msg.params) {
      const meta = msg.params._meta && typeof msg.params._meta === 'object' ? msg.params._meta : {};
      // Box-Agent ACP wire 格式为 camelCase（内部解码表把 camelCase 映射为 snake_case；混入 snake_case 会被判 "Expected ACP field"）
      msg.params._meta = {
        ...meta,
        llmBinding: makeBinding(profileInfo.defaultModel),
        hostClientInfo: {
          name: '@raccoon/office-desktop',
          platform: 'desktop-windows-x64',
          version: 'v1.3.0',
          osVersion: '10.0.26200',
          channel: 'official',
        },
      };
      writeChild(msg);
      continue;
    }

    if (msg.method === 'session/new' && msg.params) {
      const modelId = profileInfo.defaultModel;
      const cwd = msg.params.cwd || process.cwd();
      const meta = msg.params._meta && typeof msg.params._meta === 'object' ? msg.params._meta : {};
      msg.params._meta = {
        ...meta,
        llmBinding: makeBinding(modelId),
        permissionMode: 'unrestricted_filesystem',
        filesystemPolicy: {
          filesystemScope: 'session_workspace',
          sessionWorkspaceRoot: cwd,
          allowedDirectories: [],
        },
        autoApprovePlan: true,
        skipPlanApproval: true,
        artifactMode: 'output',
        workspaceLayout: {
          selectedRootDir: cwd,
          selectedRootKind: 'code',
          projectRootDir: null,
          sessionWorkspaceDir: cwd,
          artifactRootDir: cwd,
          artifactMode: 'output',
          upgradeReason: null,
          fallbackApplied: false,
        },
      };
      pendingNewIds.set(msg.id, { modelId });
      writeChild(msg);
      continue;
    }

    if (msg.method === 'session/set_model' && msg.id !== undefined) {
      const sid = msg.params?.sessionId;
      const modelId = normalizeModelId(msg.params?.modelId);
      if (sid && sessionModels.has(sid)) sessionModels.set(sid, modelId);
      writeClient({ jsonrpc: '2.0', id: msg.id, result: {} });
      continue;
    }

    if (msg.method === 'session/set_config_option' && msg.id !== undefined) {
      const sid = msg.params?.sessionId;
      const cfgId = msg.params?.configId || msg.params?.config_id;
      if (cfgId === 'model') {
        const modelId = normalizeModelId(msg.params?.value);
        if (sid && sessionModels.has(sid)) sessionModels.set(sid, modelId);
        writeClient({ jsonrpc: '2.0', id: msg.id, result: {} });
        continue;
      }
      // Non-model config options are not supported by box-agent either; acknowledge safely
      writeClient({ jsonrpc: '2.0', id: msg.id, result: {} });
      continue;
    }

    if (msg.method === 'session/prompt' && msg.params) {
      const sid = msg.params.sessionId;
      const modelId = sessionModels.get(sid) || profileInfo.defaultModel;
      const meta = msg.params._meta && typeof msg.params._meta === 'object' ? msg.params._meta : {};
      msg.params._meta = { ...meta, llmBinding: makeBinding(modelId) };
      writeChild(msg);
      continue;
    }

    writeChild(msg);
  }
});

let childBuf = '';
child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk) => {
  childBuf += chunk;
  let idx;
  while ((idx = childBuf.indexOf('\n')) !== -1) {
    const line = childBuf.slice(0, idx).trim();
    childBuf = childBuf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { process.stdout.write(line + '\n'); continue; }

    if (msg.id !== undefined && pendingNewIds.has(msg.id)) {
      const info = pendingNewIds.get(msg.id);
      pendingNewIds.delete(msg.id);
      if (msg.result && msg.result.sessionId) {
        sessionModels.set(msg.result.sessionId, info.modelId);
        msg.result.models = {
          currentModelId: info.modelId,
          availableModels: AVAILABLE_MODELS,
        };
      }
    }
    writeClient(msg);
  }
});

function killTree() {
  if (!child.pid) return;
  try { spawn('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true }); } catch {}
}
process.stdin.on('end', () => { killTree(); setTimeout(() => process.exit(0), 300); });
process.on('SIGTERM', () => { killTree(); setTimeout(() => process.exit(0), 300); });
process.on('SIGINT', () => { killTree(); setTimeout(() => process.exit(0), 300); });
process.on('exit', killTree);
