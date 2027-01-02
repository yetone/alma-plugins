// Launcher for Google's official Antigravity ACP server (agy.exe acp --process-per-session).
// - Binary: official agy.exe 1.6.2 from Google antigravity-public bucket (SHA256 verified).
// - Clean env without sandbox proxy vars; optional AGY_PROXY_URL env if Google endpoints
//   require an HTTP proxy on this machine.
import { spawn } from 'node:child_process';
import path from 'node:path';

const EXE = process.env.ANTIGRAVITY_ACP_EXE || 'E:/T3Code/providers/antigravity/agy.exe';
const sysRoot = process.env.SystemRoot || 'C:\\Windows';
const userProfile = process.env.USERPROFILE || 'C:/Users/ZhuanZ1';
const pathDirs = [
  'C:\\Program Files\\nodejs',
  'C:\\Program Files\\Git\\cmd',
  path.join(userProfile, '.local', 'bin'),
  path.join(sysRoot, 'System32'),
  sysRoot,
  path.join(sysRoot, 'System32', 'Wbem'),
  path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0'),
];

const childEnv = {
  SystemRoot: sysRoot,
  windir: sysRoot,
  ComSpec: path.join(sysRoot, 'System32', 'cmd.exe'),
  PATHEXT: '.COM;.EXE;.BAT;.CMD;.PS1;.VBS;.VBE',
  OS: 'Windows_NT',
  USERPROFILE: userProfile,
  HOME: userProfile,
  HOMEDRIVE: userProfile.slice(0, 2) || 'C:',
  HOMEPATH: userProfile.slice(2) || '\\Users\\' + (process.env.USERNAME || 'user'),
  USERNAME: process.env.USERNAME || 'cuddl',
  APPDATA: process.env.APPDATA || path.join(userProfile, 'AppData', 'Roaming'),
  LOCALAPPDATA: process.env.LOCALAPPDATA || path.join(userProfile, 'AppData', 'Local'),
  TEMP: process.env.TEMP || path.join(userProfile, 'AppData', 'Local', 'Temp'),
  TMP: process.env.TMP || path.join(userProfile, 'AppData', 'Local', 'Temp'),
  ProgramData: process.env.ProgramData || 'C:\\ProgramData',
  PATH: pathDirs.join(';'),
  Path: pathDirs.join(';'),
  NO_PROXY: '127.0.0.1,localhost',
  no_proxy: '127.0.0.1,localhost',
};

if (process.env.AGY_PROXY_URL) {
  childEnv.HTTP_PROXY = process.env.AGY_PROXY_URL;
  childEnv.HTTPS_PROXY = process.env.AGY_PROXY_URL;
}

const child = spawn(EXE, ['acp', '--process-per-session'], {
  cwd: process.cwd(),
  env: childEnv,
  stdio: ['inherit', 'inherit', 'inherit'],
  windowsHide: true,
});

child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (err) => { process.stderr.write('antigravity launcher error: ' + err.message + '\n'); process.exit(1); });
process.stdin.on('end', () => { try { child.kill('SIGTERM'); } catch {} });
process.on('SIGTERM', () => { try { child.kill('SIGTERM'); } catch {} process.exit(0); });
process.on('SIGINT', () => { try { child.kill('SIGTERM'); } catch {} process.exit(0); });
