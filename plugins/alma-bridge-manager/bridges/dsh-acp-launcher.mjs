// Thin launcher around native `dsh acp` for T3 Code.
// - Provides a clean Windows env (no sandbox proxy/NODE_OPTIONS/CODEBUDDY leaks)
//   pointing at the user's existing DSH_HOME so login/MCP/config are shared.
// - Automatically switches every new session from the stale default
//   (deepseek-official API-key model, whose local key is invalid) to a verified
//   working model (default: DeepSeek official account OAuth). All models from
//   configOptions remain selectable in T3 and pass straight through.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const NODE_EXE = process.execPath || 'E:/T3Code/runtime/node.exe';
const DSH_BIN = process.env.DSH_CLI_ENTRY || 'C:/Users/ZhuanZ1/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/bin.js';
const DSH_HOME = process.env.DSH_HOME_OVERRIDE || 'C:/Users/ZhuanZ1/.dsh';
const DEFAULT_MODEL_VALUE = process.env.DSH_DEFAULT_MODEL_VALUE || JSON.stringify(['deepseek-account', 'deepseek-flash']);

const sysRoot = process.env.SystemRoot || 'C:/Windows';
const userProfile = process.env.USERPROFILE || 'C:/Users/ZhuanZ1';
const pathDirs = [
  'E:/T3Code/runtime',
  'C:/Program Files/nodejs',
  'C:/Program Files/Git/cmd',
  pathJoin(userProfile, '.local', 'bin'),
  pathJoin(sysRoot, 'System32'),
  sysRoot,
  pathJoin(sysRoot, 'System32', 'Wbem'),
  pathJoin(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0'),
];

function pathJoin(...parts) { return parts.join('\\'); }

const childEnv = {
  SystemRoot: sysRoot,
  windir: sysRoot,
  ComSpec: pathJoin(sysRoot, 'System32', 'cmd.exe'),
  PATHEXT: '.COM;.EXE;.BAT;.CMD;.PS1;.VBS;.VBE',
  OS: 'Windows_NT',
  USERPROFILE: userProfile,
  HOME: userProfile,
  HOMEDRIVE: userProfile.slice(0, 2) || 'C:',
  HOMEPATH: userProfile.slice(2),
  USERNAME: process.env.USERNAME || userProfile.split(/[\\/]/).filter(Boolean).pop() || '',
  USERDOMAIN: process.env.USERDOMAIN || userProfile.split('\\')[2] || '',
  COMPUTERNAME: process.env.COMPUTERNAME || '',
  APPDATA: process.env.APPDATA || pathJoin(userProfile, 'AppData', 'Roaming'),
  LOCALAPPDATA: process.env.LOCALAPPDATA || pathJoin(userProfile, 'AppData', 'Local'),
  TEMP: process.env.TEMP || pathJoin(userProfile, 'AppData', 'Local', 'Temp'),
  TMP: process.env.TMP || pathJoin(userProfile, 'AppData', 'Local', 'Temp'),
  PATH: pathDirs.join(';'),
  Path: pathDirs.join(';'),
  ProgramData: process.env.ProgramData || 'C:/ProgramData',
  'ProgramFiles(x86)': process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)',
  ProgramFiles: process.env.ProgramFiles || 'C:/Program Files',
  DSH_HOME,
  MAGPIE_GATEWAY_KEY: process.env.MAGPIE_GATEWAY_KEY || 'magpie',
  NO_PROXY: '127.0.0.1,localhost',
  no_proxy: '127.0.0.1,localhost',
};

const child = spawn(NODE_EXE, [DSH_BIN, 'acp'], {
  cwd: process.cwd(),
  env: childEnv,
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
});

child.stderr.pipe(process.stderr);
child.on('exit', (code) => { process.exit(code ?? 0); });

let internalSeq = 1;
const internalCalls = new Map(); // internalId -> { sessionNewMsg, targetModel }
const defaultModelCache = new Map(); // sessionId -> selected value

function sendToChild(obj) {
  child.stdin.write(JSON.stringify(obj) + '\n');
}
function sendToClient(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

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

    // Track explicit model changes from T3 so later auto-default logic never overrides them
    if (msg.method === 'session/set_config_option' && msg.params?.sessionId) {
      const v = msg.params.value;
      if (msg.params.configId === 'model') defaultModelCache.set(msg.params.sessionId, v);
    }
    if (msg.method === 'session/new') {
      const modelValue = msg.params?.defaultModelValue || DEFAULT_MODEL_VALUE;
      // Forward session/new immediately, intercept response to auto-select model
      pendingNewRequests.set(msg.id, modelValue);
    }
    child.stdin.write(JSON.stringify(msg) + '\n');
  }
});

const pendingNewRequests = new Map(); // original t3 id -> modelValue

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

    // Response to our internal set_config_option for a just-created session
    if (msg.id !== undefined && internalCalls.has(msg.id)) {
      const call = internalCalls.get(msg.id);
      internalCalls.delete(msg.id);
      const orig = call.origMsg;
      if (msg.result?.configOptions && orig.result) {
        orig.result.configOptions = msg.result.configOptions;
      }
      sendToClient(orig);
      continue;
    }

    // session/new response from agent -> override initial model to a working default
    if (msg.id !== undefined && pendingNewRequests.has(msg.id) && msg.result?.sessionId) {
      const modelValue = pendingNewRequests.get(msg.id);
      pendingNewRequests.delete(msg.id);
      const sid = msg.result.sessionId;
      defaultModelCache.set(sid, modelValue);

      const opt = Array.isArray(msg.result.configOptions)
        ? msg.result.configOptions.find((o) => o.category === 'model' && o.type === 'select')
        : null;
      // Only override if session's current default model isn't already the desired one
      if (opt && opt.currentValue !== modelValue) {
        const internalId = `dsh-launch-internal-${internalSeq++}`;
        internalCalls.set(internalId, { origMsg: msg, targetModel: modelValue });
        sendToChild({
          jsonrpc: '2.0',
          id: internalId,
          method: 'session/set_config_option',
          params: { sessionId: sid, configId: opt.id || 'model', value: modelValue },
        });
        // Safety timeout: never hold T3's session/new response for more than 10s
        setTimeout(() => {
          if (internalCalls.has(internalId)) {
            internalCalls.delete(internalId);
            sendToClient(msg);
          }
        }, 10000).unref();
        continue;
      }
    }

    // Everything else (agent requests like session/request_permission, notifications, responses) -> T3
    process.stdout.write(line + '\n');
  }
});

function killTree() {
  if (!child.pid) return;
  try {
    spawn('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
  } catch {}
}
process.stdin.on('end', () => { killTree(); setTimeout(() => process.exit(0), 300); });
process.on('SIGTERM', () => { killTree(); setTimeout(() => process.exit(0), 300); });
process.on('SIGINT', () => { killTree(); setTimeout(() => process.exit(0), 300); });
process.on('exit', killTree);
