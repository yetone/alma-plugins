// Local runtime / desktop-app discovery helpers (no T3Code auto-scan; bridges ship with the plugin).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function normalizePath(p) {
  if (!p) return '';
  let s = String(p).replace(/\\/g, '/');
  while (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

export function getHome() {
  return normalizePath(process.env.USERPROFILE || process.env.HOME || os.homedir());
}

export function joinPath(...parts) {
  return normalizePath(path.posix.join(...parts.map((p) => normalizePath(p))));
}

export function exists(p) {
  try { return fs.existsSync(p); } catch { return false; }
}

export function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

export function listDrives() {
  if (process.platform !== 'win32') return ['/'];
  const out = [];
  for (let c = 67; c <= 90; c++) {
    const d = String.fromCharCode(c) + ':/';
    try { if (fs.existsSync(d)) out.push(d.slice(0, 2)); } catch { /* ignore */ }
  }
  return out;
}

function whichSync(name) {
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, [name], { encoding: 'utf8', timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const first = String(out).split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    return first ? normalizePath(first) : '';
  } catch {
    return '';
  }
}

function firstExisting(candidates) {
  for (const c of candidates) {
    if (c && exists(c)) return normalizePath(c);
  }
  return '';
}

export const PACK_DIR_NAME = '.alma-bridge-manager';

// Self-contained default bridge pack owned by this plugin (no disk scanning).
export function defaultPackRoot({ home = getHome() } = {}) {
  return joinPath(home, PACK_DIR_NAME, 'pack');
}

// Resolve the bridge pack directory. The universal default is the plugin-managed pack under
// the user's home (~/.alma-bridge-manager/pack). A T3Code-style directory is used ONLY when
// the user explicitly sets packDir (e.g. E:/T3Code); nothing is auto-discovered on disk.
export function detectPack({ override = '', home = getHome() } = {}) {
  const raw = String(override || '').trim();
  if (raw) {
    const root = normalizePath(raw);
    const settingsPath = joinPath(root, 'home', 'userdata', 'settings.json');
    const hasSettings = exists(settingsPath);
    return {
      root,
      exists: exists(root),
      source: 'configured',
      settingsPath: hasSettings ? settingsPath : '',
      hasT3Settings: hasSettings,
    };
  }
  const root = defaultPackRoot({ home });
  return {
    root,
    exists: exists(root),
    source: 'bundled',
    settingsPath: '',
    hasT3Settings: false,
  };
}

export function resolveNode({ packRoot = '', configured = '', home = getHome() } = {}) {
  const cands = [
    configured ? normalizePath(configured) : '',
    process.env.NODE_EXE || '',
    process.env.BRIDGE_NODE || '',
    packRoot ? joinPath(packRoot, 'runtime', 'node.exe') : '',
    'C:/Program Files/nodejs/node.exe',
    whichSync('node'),
  ];
  return firstExisting(cands) || 'node';
}

export function resolvePython({ packRoot = '', configured = '', home = getHome() } = {}) {
  const cands = [
    configured ? normalizePath(configured) : '',
    process.env.PYTHON_EXE || '',
    packRoot ? joinPath(packRoot, 'runtime', 'python.exe') : '',
    whichSync('python'),
    whichSync('python3'),
  ];
  return firstExisting(cands) || 'python';
}

function scanTopDirs(regex, drives, extra = []) {
  const found = [];
  for (const dr of drives) {
    let entries = [];
    try { entries = fs.readdirSync(dr, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (regex.test(ent.name)) found.push(joinPath(dr, ent.name));
    }
    for (const rel of extra) {
      const p = joinPath(dr, rel);
      if (isDir(p)) found.push(p);
    }
  }
  return found;
}

// Locate optional desktop apps so bundled bridges can be re-pointed at the local install.
export function detectApps({ home = getHome(), drives = listDrives() } = {}) {
  const apps = {};

  // SCnet: dir containing 计算服务.exe (either direct or under app/)
  {
    const cands = [];
    for (const d of scanTopDirs(/^scnet/i, drives, ['SCNet/app', 'scnet-client'])) cands.push(d);
    for (const dr of drives) {
      cands.push(joinPath(dr, 'SCNet', 'app'));
    }
    let dir = '';
    for (const c of cands) {
      if (exists(joinPath(c, '计算服务.exe')) || /\/app$/i.test(c)) { dir = c; break; }
    }
    apps.scnet = dir ? joinPath(dir, '计算服务.exe') : '';
  }

  // Raccoon desktop
  {
    const cands = scanTopDirs(/raccoon/i, drives);
    apps.raccoon = cands.find((c) => isDir(joinPath(c, 'resources'))) || firstExisting(cands) || '';
  }

  // QwenWork
  {
    const cands = scanTopDirs(/^qwenwork/i, drives);
    apps.qwenwork = firstExisting(cands) || '';
  }

  // Trae CN
  {
    const cands = scanTopDirs(/^trae\s*cn$/i, drives);
    apps.traecn = firstExisting(cands) || '';
  }

  // Zhipu / ChatGLM desktop
  {
    const cands = [];
    for (const dr of drives) {
      const zp = joinPath(dr, 'ZP', 'chatglm');
      if (isDir(zp)) cands.push(zp);
    }
    cands.push(...scanTopDirs(/chatglm|zhipu|智谱/i, drives));
    apps.zhipu = firstExisting(cands) || '';
  }

  // PhanthyWork
  {
    const cands = [];
    for (const dr of drives) {
      for (const rel of ['PhanthyWork', 'PhanthyWork/PhanthyWork']) cands.push(joinPath(dr, rel));
    }
    cands.push(...scanTopDirs(/phanthy/i, drives));
    apps.phanthy = firstExisting(cands) || '';
  }

  // ZCode
  {
    const cands = [
      joinPath(home, 'AppData', 'Local', 'Programs', 'ZCode'),
      ...scanTopDirs(/^zcode$/i, drives),
    ];
    apps.zcode = firstExisting(cands) || '';
  }

  // TeleAgent kernel exe
  {
    const cands = [];
    for (const dr of drives) {
      cands.push(joinPath(dr, 'TeleAgent', 'TeleAgent.exe'));
    }
    apps.teleagentExe = firstExisting(cands) || '';
  }

  return apps;
}
