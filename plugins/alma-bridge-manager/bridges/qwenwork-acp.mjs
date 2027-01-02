// ACP bridge for QwenWork (千问 Work / QwenWork 2.x desktop) -> Alma / T3 Code.
// 原理：复用 QwenWork 桌面端登录态（%APPDATA%\QwenWork\auth-v2.dat，Chromium os_crypt 加密），
//       向 gateway POST /api/desktop-sessions 铸造 MaaS access key，再用 QwenWork 自带的
//       Qwen Code 引擎（resources/agent-sdk/components/qwencode/*/runtime/qwen-code/cli.js --acp）
//       以 OpenAI 兼容协议对话。本桥只做「读登录态 -> 铸 key -> 启动引擎 -> 透传 stdio」。
// 前置：QwenWork 桌面端已登录（未登录时 auth-v2.dat 不存在或 token 过期，需先打开客户端登录）。
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const APP_DATA = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');
const QW_DATA = process.env.QWENWORK_DATA_DIR || path.join(APP_DATA, 'QwenWork');
const LOG_FILE = process.env.QWENWORK_ACP_LOG || 'E:/T3Code/home/userdata/logs/qwenwork-acp-launcher.log';
const DEFAULT_MODEL = process.env.QWENWORK_MODEL || 'qwen3.8-flash';
const FALLBACK_CATALOG = [
  { key: 'qwen3.8-flash', name: 'Qwen3.8-Flash' },
  { key: 'qwen3.8-max', name: 'Qwen3.8-Max' },
  { key: 'qwen4-max', name: 'Qwen4-Max' },
  { key: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash' },
  { key: 'glm-5.3', name: 'GLM-5.3' },
  { key: 'glm-5.3-flash', name: 'GLM-5.3-Flash' },
  { key: 'kimi-k3.1-pro', name: 'Kimi-K3.1-Pro' },
  { key: 'minimax-m4', name: 'MiniMax-M4' },
  { key: 'minimax-m3.1-flash', name: 'MiniMax-M3.1-Flash' },
  { key: 'gpt-6.1-sol', name: 'GPT-6.1-Sol' },
];

function log(line) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 2 * 1024 * 1024) fs.writeFileSync(LOG_FILE, '');
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${line}\n`);
  } catch {}
}

function fail(msg) {
  log(`FATAL ${msg}`);
  process.stderr.write(`qwenwork-acp-bridge: ${msg}\n`);
  process.exit(1);
}

function findQwenWork() {
  const roots = [process.env.QWENWORK_DIR, 'D:/QwenWork', 'E:/QwenWork', 'C:/QwenWork', path.join(HOME, 'QwenWork')].filter(Boolean);
  const candidates = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const direct = path.join(root, 'resources', 'agent-sdk', 'components', 'qwencode');
    const bases = fs.existsSync(direct) ? [[root, path.basename(root)]] :
      fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => [path.join(root, d.name), d.name]);
    for (const [base, name] of bases) {
      const engRoot = path.join(base, 'resources', 'agent-sdk', 'components', 'qwencode');
      if (!fs.existsSync(engRoot)) continue;
      for (const ver of fs.readdirSync(engRoot, { withFileTypes: true }).filter(d => d.isDirectory())) {
        const cli = path.join(engRoot, ver.name, 'runtime', 'qwen-code', 'cli.js');
        if (fs.existsSync(cli)) candidates.push({ base, version: name, cli });
      }
    }
  }
  if (!candidates.length) fail('找不到 QwenWork 安装目录（含 qwencode 引擎的 cli.js）。可用环境变量 QWENWORK_DIR 指定。');
  // 版本号形如 2.1.0-26120204：按 版本-构建号 字符串排序取最新
  candidates.sort((a, b) => String(b.version).localeCompare(String(a.version)));
  return candidates[0];
}

function dpapiUnprotectB64(b64) {
  const ps = `Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String('${b64}'),$null,'CurrentUser'))`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, encoding: 'utf8', timeout: 20000 });
  return Buffer.from(out.trim(), 'base64');
}

function loadOsCryptKey() {
  const lsPath = path.join(QW_DATA, 'Local State');
  if (!fs.existsSync(lsPath)) fail(`找不到 QwenWork Local State: ${lsPath}`);
  const ls = JSON.parse(fs.readFileSync(lsPath, 'utf8'));
  const ek = ls?.os_crypt?.encrypted_key;
  if (!ek) fail('Local State 缺少 os_crypt.encrypted_key');
  const raw = Buffer.from(ek, 'base64');
  if (raw.subarray(0, 5).toString('latin1') !== 'DPAPI') fail('os_crypt.encrypted_key 不是 DPAPI 封装');
  return dpapiUnprotectB64(raw.subarray(5).toString('base64'));
}

function decryptChromiumBlob(blob, key) {
  if (blob.subarray(0, 3).toString('latin1') !== 'v10') throw new Error('凭据文件不是 v10 os_crypt 格式');
  const nonce = blob.subarray(3, 15);
  const tag = blob.subarray(blob.length - 16);
  const ct = blob.subarray(15, blob.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}

function loadAuth(key) {
  const p = path.join(QW_DATA, 'auth-v2.dat');
  if (!fs.existsSync(p)) fail(`未找到 QwenWork 登录态（${p}）。请先打开 QwenWork 桌面端完成登录。`);
  const auth = JSON.parse(decryptChromiumBlob(fs.readFileSync(p), key));
  if (!auth?.token) fail('QwenWork 登录态缺少 token，请在桌面端重新登录。');
  const exp = Date.parse(auth.expiresAt || 0);
  if (exp && exp - Date.now() < 5 * 60 * 1000) fail(`QwenWork 登录 token 已过期（${auth.expiresAt}），请打开 QwenWork 重新登录后再试。`);
  return auth;
}

function clientHeaders() {
  return {
    'X-QwenWork-Version': '2.1.0',
    'X-QwenWork-Release-Version': '2.1.0-26120204',
    'X-QwenWork-Build': '26120204',
    'X-QwenWork-Platform': 'win32',
    'X-QwenWork-Arch': 'x64',
    'X-QwenWork-Channel': 'stable',
    'X-QwenWork-App-Mode': 'qwork',
    'User-Agent': 'QwenWork/2.1.0 (Windows NT 10.0; Win64; x64)',
  };
}

async function mintAccessKey(auth, origin) {
  const res = await fetch(`${origin.replace(/\/+$/, '')}/api/desktop-sessions`, {
    method: 'POST',
    headers: { ...clientHeaders(), Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: '{}',
  });
  const text = await res.text();
  if (!res.ok) fail(`MaaS 签发失败 HTTP ${res.status}: ${text.slice(0, 300)}`);
  let j;
  try { j = JSON.parse(text); } catch { fail(`MaaS 签发返回非 JSON: ${text.slice(0, 200)}`); }
  if (!j.access_token) fail('MaaS 签发返回空 access_token');
  log(`MaaS key minted ttl=${j.ttl_ms}ms base=${j.base_url || '(default)'} session=${String(j.session_id || '').slice(-8)}`);
  return j;
}

async function fetchCatalog(origin, token) {
  try {
    const res = await fetch(`${origin.replace(/\/+$/, '')}/api/desktop/chat-modes`, {
      headers: { ...clientHeaders(), Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    const seen = new Set();
    const out = [];
    for (const c of j.catalog || []) {
      if (!c?.key || seen.has(c.key)) continue;
      seen.add(c.key);
      const dn = c.i18n?.display_name || {};
      out.push({ key: c.key, name: dn.zh || dn.en || c.key });
    }
    if (out.length) return out;
  } catch (e) {
    log(`catalog fetch failed (${e.message}), fallback to static list`);
  }
  return FALLBACK_CATALOG;
}

async function main() {
  const qw = findQwenWork();
  const key = loadOsCryptKey();
  const auth = loadAuth(key);
  const origin = auth?.endpoints?.apiOrigin || 'https://gateway.qwenwork.ai';
  const mint = await mintAccessKey(auth, origin);
  const base = String(mint.base_url || 'https://api1.qwenwork.ai').replace(/\/+$/, '');
  const baseUrl = base.endsWith('/v1') ? base : `${base}/v1`;

  const catalog = await fetchCatalog(origin, auth.token);
  const models = catalog.map(m => ({ id: m.key, name: m.name, baseUrl, envKey: 'OPENAI_API_KEY' }));
  const modelIds = new Set(catalog.map(m => m.key));
  const model = modelIds.has(DEFAULT_MODEL) ? DEFAULT_MODEL : catalog[0].key;

  const storage = path.join(os.tmpdir(), 'qwenwork-acp-bridge', String(process.pid));
  const homeDir = path.join(storage, 'home');
  const runtimeDir = path.join(storage, 'runtime');
  const settingsDir = path.join(storage, 'system-settings');
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(settingsDir, { recursive: true });
  const settingsPath = path.join(settingsDir, 'main.json');
  const defaultsPath = path.join(settingsDir, 'system-defaults.json');
  fs.writeFileSync(settingsPath, JSON.stringify({
    $version: 4,
    security: { auth: { selectedType: 'openai' } },
    modelProviders: { openai: models },
    model: { name: model },
  }, null, 2), 'utf8');
  fs.writeFileSync(defaultsPath, JSON.stringify({ $version: 4 }, null, 2), 'utf8');

  const env = {
    ...process.env,
    OPENAI_BASE_URL: baseUrl,
    OPENAI_API_KEY: mint.access_token,
    OPENAI_MODEL: model,
    QWEN_HOME: homeDir,
    QWEN_RUNTIME_DIR: runtimeDir,
    QWEN_CODE_SYSTEM_SETTINGS_PATH: settingsPath,
    QWEN_CODE_SYSTEM_DEFAULTS_PATH: defaultsPath,
    QWEN_CODE_SAFE_MODE: '0',
    QWEN_CODE_SIMPLE: '0',
  };
  // 避免宿主环境里残留的第三方中转变量影响 Qwen Code 的子进程
  for (const k of ['ELECTRON_RUN_AS_NODE']) delete env[k];

  log(`spawn qwen-code acp cli=${qw.cli} version=${qw.version} models=${models.length} default=${model}`);
  const child = spawn(process.execPath, [qw.cli, '--acp', '--auth-type=openai'], {
    cwd: process.cwd(),
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  process.stdin.pipe(child.stdin);
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  process.stdin.on('end', () => { try { child.stdin.end(); } catch {} });
  child.on('error', (err) => { log(`spawn error: ${err.message}`); process.stderr.write(`qwenwork-acp-bridge: ${err.message}\n`); process.exit(1); });
  child.on('exit', (code, signal) => {
    log(`qwen-code exited code=${code} signal=${signal}`);
    process.exit(code ?? 0);
  });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
    try { process.on(sig, () => { try { child.kill(sig); } catch {} }); } catch {}
  }
}

main().catch((e) => fail(e?.stack || String(e)));
