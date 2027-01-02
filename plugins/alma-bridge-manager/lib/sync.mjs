// Builds the desired ACP provider list from a T3Code-style pack (settings.json) or the built-in catalog,
// then idempotently syncs it into Alma through its local REST API.
import fs from 'node:fs';
import path from 'node:path';
import { ADAPTERS, adapterFor, adapterName, DEFAULT_SKIP_IDS } from './catalog.mjs';
import { exists, joinPath, normalizePath, resolveNode, resolvePython } from './discover.mjs';
import { ensureDoubaoPatch } from './installer.mjs';

function normArg(a) {
  const s = String(a);
  if (/^[A-Za-z]:[\\/]/.test(s) || s.includes('\\')) return normalizePath(s);
  return s;
}

function envKey(env) {
  if (!env || typeof env !== 'object') return '';
  return Object.keys(env).sort().map((k) => `${k}=${env[k]}`).join('\n');
}

function sameProvider(cur, want) {
  if (!cur) return false;
  const sameCmd = normalizePath(String(cur.acpCommand || '')) === normalizePath(String(want.acpCommand || ''));
  const curArgs = (Array.isArray(cur.acpArgs) ? cur.acpArgs : []).map(normArg);
  const wantArgs = (want.acpArgs || []).map(normArg);
  const sameArgs = JSON.stringify(curArgs) === JSON.stringify(wantArgs);
  return cur.name === want.name
    && cur.type === 'acp'
    && sameCmd
    && sameArgs
    && envKey(cur.acpEnv || {}) === envKey(want.acpEnv || {})
    && Boolean(cur.enabled) === true
    && !cur.acpAuthMethodId;
}

export function buildDesiredFromT3({ packRoot, skipIds = DEFAULT_SKIP_IDS }) {
  const settingsPath = joinPath(packRoot, 'home', 'userdata', 'settings.json');
  if (!exists(settingsPath)) return { source: 'none', desired: [] };
  let settings;
  try { settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8')); } catch { return { source: 'none', desired: [] }; }
  const instances = settings && settings.providerInstances && typeof settings.providerInstances === 'object'
    ? settings.providerInstances
    : {};
  const skip = new Set((skipIds || []).map((s) => String(s).toLowerCase()));
  const desired = [];
  for (const [id, inst] of Object.entries(instances)) {
    if (skip.has(id.toLowerCase())) continue;
    if (!inst || typeof inst !== 'object' || !inst.enabled) continue;
    const cfg = inst.config || {};
    if (!cfg.commandPath) continue;
    const args = (Array.isArray(cfg.commandArgs) ? cfg.commandArgs : []).map(normArg);
    const adapter = adapterFor(id);
    desired.push({
      id,
      name: adapterName(id, inst.displayName || id),
      type: 'acp',
      acpCommand: normalizePath(String(cfg.commandPath)),
      acpArgs: args,
      acpEnv: {},
      acpAuthMethodId: null,
      acpApiProviderId: null,
      acpMcpServerIds: [],
      enabled: true,
      _dir: adapter ? path.dirname(joinPath(packRoot, adapter.dest)) : '',
    });
  }
  return { source: 't3-settings', settingsPath, desired };
}

export function buildDesiredFromCatalog({ packRoot, nodePath, pythonPath, skipIds = DEFAULT_SKIP_IDS }) {
  const skip = new Set((skipIds || []).map((s) => String(s).toLowerCase()));
  const node = nodePath || resolveNode({ packRoot });
  const python = pythonPath || resolvePython({ packRoot });
  const desired = [];
  for (const adapter of ADAPTERS) {
    if (skip.has(adapter.id.toLowerCase())) continue;
    const target = joinPath(packRoot, adapter.dest);
    if (!exists(target)) continue;
    desired.push({
      id: adapter.id,
      name: adapter.name,
      type: 'acp',
      acpCommand: adapter.driver === 'python' ? python : node,
      acpArgs: [target, ...(adapter.argsExtra || [])],
      acpEnv: {},
      acpAuthMethodId: null,
      acpApiProviderId: null,
      acpMcpServerIds: [],
      enabled: true,
    });
  }
  return { source: 'catalog', desired };
}

export async function syncProviders({
  api,
  packRoot,
  skipIds = DEFAULT_SKIP_IDS,
  dryRun = false,
  nodePath = '',
  pythonPath = '',
  log = () => {},
} = {}) {
  if (!packRoot) throw new Error('packRoot is required');
  let info = buildDesiredFromT3({ packRoot, skipIds });
  if (!info.desired.length) {
    info = buildDesiredFromCatalog({ packRoot, nodePath, pythonPath, skipIds });
  }
  const providers = await api.listProviders();
  const byId = new Map(providers.map((p) => [p.id, p]));
  const results = [];
  const patched = [];

  for (const want of info.desired) {
    const { _dir, ...body } = want;
    const cur = byId.get(want.id);
    if (cur) body.acpEnv = { ...(cur.acpEnv || {}), ...(body.acpEnv || {}) };
    else body.acpEnv = body.acpEnv || {};
    const action = cur ? (sameProvider(cur, want) ? 'keep' : 'update') : 'create';
    if (action === 'keep') {
      results.push({ id: want.id, action });
      log(`[sync] ${want.id} keep`);
      continue;
    }
    if (dryRun) {
      results.push({ id: want.id, action, dryRun: true });
      log(`[sync] ${want.id} ${action} (dry-run)`);
      continue;
    }
    const r = await api.upsertProvider(body, Boolean(cur));
    if (r.ok) {
      results.push({ id: want.id, action, status: r.status });
      log(`[sync] ${want.id} ${action} OK`);
    } else {
      results.push({ id: want.id, action, error: r.error || (r.json && r.json.error) || `HTTP ${r.status}` });
      log(`[sync] ${want.id} ${action} FAILED: ${r.error || r.status}`);
    }
  }

  // Patch older doubao proxies that reject Alma's initialize (missing clientInfo).
  const doubao = info.desired.find((d) => d.id === 'doubao');
  if (doubao && Array.isArray(doubao.acpArgs) && doubao.acpArgs[0]) {
    const state = dryRun ? 'skipped-dry-run' : ensureDoubaoPatch(doubao.acpArgs[0]);
    patched.push({ file: doubao.acpArgs[0], state });
  }

  return {
    source: info.source,
    packRoot: normalizePath(packRoot),
    desired: info.desired.length,
    created: results.filter((r) => r.action === 'create').length,
    updated: results.filter((r) => r.action === 'update').length,
    kept: results.filter((r) => r.action === 'keep').length,
    failed: results.filter((r) => r.error).length,
    results,
    patched,
  };
}
