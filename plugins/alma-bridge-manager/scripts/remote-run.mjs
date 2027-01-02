// Remote deployment runner: installs the bundled bridge pack on THIS machine and
// syncs it as Alma providers via the local REST API. Designed to be pushed to a
// target machine (zip + herdr put) and executed there with any Node >= 18.
//
// Env switches:
//   ABM_DRY=1      dry-run the provider sync (no API writes; pack files ARE installed)
//   ABM_SKIP=a,b   extra adapter ids to skip for this machine (comma separated)
//   ABM_FETCH=1    after a real sync, re-fetch model lists for created/updated providers
//   ABM_HOME=path  override the home dir used for the pack (testing only)
//   ABM_PACK=path  override the pack root (testing only)
//   ABM_OUT=path   where to write the JSON result (default: <staging>/abm-result.json)
//   ABM_NO_RUNTIME=1  do not copy the current node.exe into pack/runtime
//
// Usage: node scripts/remote-run.mjs   (run from the extracted plugin root)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePath, joinPath, detectPack, resolveNode, resolvePython, detectApps, getHome } from '../lib/discover.mjs';
import { installBundled } from '../lib/installer.mjs';
import { syncProviders } from '../lib/sync.mjs';
import { AlmaApi } from '../lib/alma-api.mjs';
import { DEFAULT_SKIP_IDS } from '../lib/catalog.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(here, '..');
const dry = process.env.ABM_DRY === '1';
const outPath = process.env.ABM_OUT || path.join(os.tmpdir(), 'abm-result.json');
const logs = [];
const out = {
  host: os.hostname(),
  user: process.env.USERNAME || os.userInfo().username,
  node: process.version,
  dry,
  at: new Date().toISOString(),
  logs,
};

function finish() {
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log('WROTE ' + outPath);
}

try {
  const home = process.env.ABM_HOME ? normalizePath(process.env.ABM_HOME) : getHome();
  const pack = detectPack({ home });
  const packRoot = process.env.ABM_PACK ? normalizePath(process.env.ABM_PACK) : pack.root;
  out.packRoot = packRoot;
  out.packSource = pack.source;

  // Self-contained runtime: keep a copy of the node.exe running this script inside the
  // pack so providers keep working after the original install location is deleted.
  out.runtimeCopy = 'skipped';
  if (process.platform === 'win32' && process.env.ABM_NO_RUNTIME !== '1') {
    try {
      const exe = process.execPath;
      if (path.basename(exe).toLowerCase().startsWith('node')) {
        fs.mkdirSync(joinPath(packRoot, 'runtime'), { recursive: true });
        const dest = joinPath(packRoot, 'runtime', 'node.exe');
        if (!fs.existsSync(dest)) fs.copyFileSync(exe, dest);
        out.runtimeCopy = 'ok';
      }
    } catch (e) { out.runtimeCopy = 'error: ' + e.message; }
  }

  const apps = detectApps({ home });
  out.apps = apps;
  const inst = installBundled({ pluginRoot, packRoot, home, apps, overwrite: process.env.ABM_OVERWRITE === '1' });
  out.install = {
    copied: inst.copied,
    skipped: inst.skipped,
    errors: inst.errors,
    files: inst.files.map((f) => `${f.dest}:${f.status}${f.status === 'copied' || f.status === 'updated' ? `(${f.replacements} rewrites)` : ''}`),
  };

  const extraSkip = String(process.env.ABM_SKIP || '').split(',').map((s) => s.trim()).filter(Boolean);
  out.extraSkip = extraSkip;
  const nodePath = resolveNode({ packRoot, home });
  const pythonPath = resolvePython({ packRoot, home });
  out.nodePath = nodePath;
  out.pythonPath = pythonPath;

  const api = new AlmaApi('http://127.0.0.1:23001');
  const before = await api.listProviders();
  out.providersBefore = before.map((p) => p.id);

  const res = await syncProviders({
    api,
    packRoot,
    skipIds: [...DEFAULT_SKIP_IDS, ...extraSkip],
    dryRun: dry,
    nodePath,
    pythonPath,
    log: (m) => logs.push(m),
  });
  out.sync = {
    source: res.source,
    desired: res.desired,
    created: res.created,
    updated: res.updated,
    kept: res.kept,
    failed: res.failed,
    results: res.results,
    patched: res.patched,
  };

  if (!dry && process.env.ABM_FETCH === '1') {
    out.fetch = [];
    for (const r of res.results) {
      if (r.error || r.action === 'keep') continue;
      const f = await api.fetchModels(r.id, 90000);
      out.fetch.push({ id: r.id, ok: f.ok, count: f.count, error: f.error.slice(0, 160) });
    }
  }
  if (!dry && process.env.ABM_FETCH === '2') {
    // Fetch model lists for every desired provider (post-fix full validation).
    out.fetch = [];
    for (const d of res.results) {
      if (d.error) continue;
      const f = await api.fetchModels(d.id, 90000);
      out.fetch.push({ id: d.id, ok: f.ok, count: f.count, error: f.error.slice(0, 160) });
    }
  }
  out.ok = true;
} catch (e) {
  out.ok = false;
  out.error = String((e && e.stack) || e);
}
finish();
