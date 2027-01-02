// Launches standalone WorkBuddy Code CLI (codebuddy.exe --acp) pinned to either
// the domestic WorkBuddy edition (workbuddy.cn, WeChat auth) or international
// WorkBuddy AI edition (workbuddy.ai, overseas OAuth), each with its own isolated
// E:/T3Code/providers/profiles config directory so tokens never collide.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const variant = process.argv[2] === 'ai' ? 'ai' : 'cn';
const CODEBUDDY_EXE = 'E:/T3Code/providers/codebuddy/codebuddy.exe';

const env = { ...process.env };
for (const k of Object.keys(env)) {
  if (/^(NODE_OPTIONS|BASH_ENV|PYTHONPATH|ELECTRON_RUN_AS_NODE)$/i.test(k)) delete env[k];
  if (/^(HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|http_proxy|https_proxy|all_proxy)$/i.test(k)) delete env[k];
  if (/^(CODEBUDDY_|WORKBUDDY_|ACC_PRODUCT_CONFIG|SANDBOX_)/.test(k)) delete env[k];
}

const tag = variant === 'ai' ? 'workbuddy-ai' : 'workbuddy-cn';
env.CODEBUDDY_CONFIG_DIR = `E:/T3Code/providers/profiles/${tag}`;
env.WORKBUDDY_CONFIG_DIR = env.CODEBUDDY_CONFIG_DIR;
// Isolate os.homedir() so FileAuthenticationStorage (sharedDataPath/auth/*.info)
// resolves under our own E: drive profile instead of the shared Windows profile.
const fakeHome = `E:/T3Code/providers/profiles/${tag}-home`;
fs.mkdirSync(fakeHome, { recursive: true });
env.USERPROFILE = fakeHome;
env.ACC_PRODUCT_CONFIG_PATH = variant === 'ai'
  ? 'E:/T3Code/providers/profiles/workbuddy-ai-product.json'
  : 'E:/T3Code/providers/profiles/workbuddy-cn-product.json';
env.CODEBUDDY_DISABLE_PROXY_CONFIG_FILE = '1';
env.CODEBUDDY_DISABLE_IDE = '1';
env.CODEBUDDY_DISABLE_PRODUCT_CACHE = '1';
env.CODEBUDDY_API_KEY_HELPER_DISABLED = '1';
env.CODEBUDDY_DISABLE_AUTO_MEMORY = '1';
env.PATH = [
  'C:/Program Files/Git/cmd',
  'C:/Program Files/nodejs',
  'C:/Windows/System32',
  'C:/Windows',
  'C:/Windows/System32/Wbem',
].join(';');

fs.mkdirSync(env.CODEBUDDY_CONFIG_DIR, { recursive: true });

// Workaround: codebuddy's startup OAuth refresh (AuthRefresh trigger=immediate)
// leaves the following /v2/chat/completions requests hanging with no SSE bytes
// (verified 2026-12-30 on workbuddy.ai). Bumping lastRefreshTime keeps the
// startup refresh in its success-cooldown and reuses the still-valid token.
try {
  const authFile = `${fakeHome}/AppData/Local/CodeBuddyExtension/Data/Public/auth/${variant === 'ai' ? 'workbuddy-desktop-ai.info' : 'workbuddy-desktop.info'}`;
  if (fs.existsSync(authFile)) {
    const info = JSON.parse(fs.readFileSync(authFile, 'utf8'));
    const a = info && info.auth;
    if (a && a.accessToken && a.expiresAt && a.expiresAt - Date.now() > 24 * 3600 * 1000) {
      a.lastRefreshTime = Date.now();
      fs.writeFileSync(authFile, JSON.stringify(info));
    }
  }
} catch {}

const args = ['--acp', ...process.argv.slice(3)];
const child = spawn(CODEBUDDY_EXE, args, {
  cwd: process.cwd(),
  env,
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
});

process.stdin.pipe(child.stdin, { end: true });
child.stdout.pipe(process.stdout, { end: false });
child.stderr.pipe(process.stderr, { end: false });

child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
child.on('error', (err) => { process.stderr.write(err.message + '\n'); process.exit(1); });
process.on('SIGTERM', () => { try { child.kill('SIGKILL'); } catch {} process.exit(0); });
process.on('SIGINT', () => { try { child.kill('SIGINT'); } catch {} });
