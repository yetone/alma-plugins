// ACP launcher for DevEco Code (deveco.exe acp) -> T3 Code.
// Why: 本机用户环境变量里残留了指向第三方中转站的 DEEPSEEK_API_KEY/DEEPSEEK_BASE_URL/OPENAI_API_KEY/OPENAI_BASE_URL
// (spanagent.xyz)。deveco 会据此把 deepseek/*、openai/* 一大堆第三方模型挂进模型列表并把默认模型设成
// openai/gpt-5.6-terra-pro；但该中转站对这些模型名已无可用渠道（No available channel / Response Reset by EdgeOne），
// 导致 T3 的 deveco 线程选到这些模型时静默失败（run 完成但无任何回复）。
// Fix: 启动 deveco 前剥掉这组 relay 环境变量，deveco 只保留华为 ID 官方模型 deveco/DeepSeek-V4.1-Flash-1214
// 并默认选中它（官方免费额度，实测可正常执行任务）。其余 ACP 流量全部透明转发。
// 如需恢复第三方模型（例如中转站恢复后），设 DEVECO_KEEP_RELAY_ENV=1 即可保留原环境变量。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Resolve the deveco binary shipped by WorkBuddy-AI: pick the highest installed
// version dir instead of hard-coding one (machines differ).
function resolveDevecoExe() {
  if (process.env.DEVECO_ACP_EXE) return process.env.DEVECO_ACP_EXE;
  const names = process.platform === 'win32' ? ['deveco.exe', 'deveco'] : ['deveco'];
  const candidates = [];
  // ~/.local/bin/deveco.exe (standalone installer)
  for (const n of names) candidates.push(path.join(os.homedir(), '.local', 'bin', n));
  // shipped inside WorkBuddy-AI's node runtime dirs
  const versionsDir = path.join(os.homedir(), '.workbuddy-ai', 'binaries', 'node', 'versions');
  try {
    for (const d of fs.readdirSync(versionsDir)) {
      for (const n of names) candidates.push(path.join(versionsDir, d, n));
    }
  } catch { /* fall through */ }
  for (const p of candidates) {
    try { if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
  }
  return '';
}

const DEVECO_EXE = resolveDevecoExe() || 'C:/Users/ZhuanZ1/.workbuddy-ai/binaries/node/versions/22.23.4-6/deveco';
const LOG_FILE = process.env.DEVECO_ACP_LAUNCHER_LOG || 'E:/T3Code/home/userdata/logs/deveco-acp-launcher.log';
const RELAY_ENV_KEYS = ['DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL', 'OPENAI_API_KEY', 'OPENAI_BASE_URL'];

function log(line) {
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 2 * 1024 * 1024) fs.writeFileSync(LOG_FILE, '');
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${line}\n`);
  } catch {}
}

const env = { ...process.env };
const stripped = [];
if (process.env.DEVECO_KEEP_RELAY_ENV !== '1') {
  for (const key of RELAY_ENV_KEYS) {
    if (key in env) {
      delete env[key];
      stripped.push(key);
    }
  }
}

const child = spawn(DEVECO_EXE, ['acp'], {
  cwd: process.cwd(),
  env,
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
});
log(`spawned deveco acp pid=${child.pid} stripped=[${stripped.join(',')}]`);

process.stdin.pipe(child.stdin);
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);

process.stdin.on('end', () => {
  try { child.stdin.end(); } catch {}
});

child.on('exit', (code, signal) => {
  log(`deveco exited code=${code} signal=${signal}`);
  process.exit(code ?? 0);
});

child.on('error', (err) => {
  log(`spawn error: ${err.message}`);
  process.stderr.write(`deveco-acp-launcher: ${err.message}\n`);
  process.exit(1);
});

for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
  try {
    process.on(sig, () => {
      try { child.kill(sig); } catch {}
    });
  } catch {}
}
