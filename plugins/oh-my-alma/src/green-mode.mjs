// OhMyAlma — 节能模式复用 @green 配置与 Alma 本地 API（零新权限、零外部进程依赖）
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

export function normalizeEffort(v) {
  return typeof v === 'string' && VALID_EFFORTS.has(v) ? v : null;
}

export function getDefaultGreenConfigPath() {
  return join(homedir(), '.config', 'alma', 'skills', 'green', 'config.json');
}

function emptyConfig() {
  return {
    version: 1,
    green: { bots: {}, defaultModel: null, fallbackModels: null },
    restore: { bots: {} }
  };
}

function asObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

function parseJsonResponse(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

function makeDefaultFetch() {
  const base = `http://127.0.0.1:${process.env.ALMA_PORT || '23001'}`;
  return async (path, init) => {
    const res = await fetch(`${base}${path}`, init);
    const data = parseJsonResponse(await res.text());
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${typeof data === 'string' ? data : JSON.stringify(data)}`);
    return data;
  };
}

export function readGreenConfig(configPath = getDefaultGreenConfigPath()) {
  try {
    if (!existsSync(configPath)) return { exists: false, config: emptyConfig(), error: null };
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, config: null, error: 'config_invalid' };
    }
    return { exists: true, config: parsed, error: null };
  } catch (err) {
    return { exists: true, config: null, error: err?.message || String(err) };
  }
}

export function writeGreenConfigAtomic(configPath, config) {
  const tmp = `${configPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    renameSync(tmp, configPath);
    return { ok: true };
  } catch (err) {
    try { if (existsSync(tmp)) unlinkSync(tmp); } catch {}
    return { ok: false, error: err?.message || String(err) };
  }
}

export function buildCatalogFromProvidersAndModels(providers, modelsResp) {
  const provList = Array.isArray(providers) ? providers : [];
  const modelList = Array.isArray(modelsResp) ? modelsResp : Array.isArray(modelsResp?.data) ? modelsResp.data : [];
  const enabled = new Map();
  const byId = new Map();

  for (const p of provList) {
    if (!p?.id) continue;
    enabled.set(String(p.id), p.enabled !== false);
    for (const m of Array.isArray(p.availableModels) ? p.availableModels : []) {
      if (!m?.id) continue;
      const id = `${p.id}:${m.id}`;
      const caps = asObject(m.capabilities);
      const levels = caps.reasoningLevels || caps.acpEffortLevels;
      byId.set(id, {
        id,
        providerId: String(p.id),
        providerName: String(p.name || p.id),
        modelId: String(m.id),
        label: String(m.name || m.id),
        reasoningLevels: Array.isArray(levels) ? levels.filter(x => VALID_EFFORTS.has(x)) : []
      });
    }
  }

  for (const m of modelList) {
    if (!m?.id || !m?.providerId) continue;
    const pid = String(m.providerId);
    if (enabled.has(pid) && !enabled.get(pid)) continue;
    const id = `${pid}:${m.id}`;
    if (byId.has(id) && byId.get(id).reasoningLevels.length) continue;
    const caps = asObject(m.capabilities);
    const levels = caps.reasoningLevels || caps.acpEffortLevels;
    byId.set(id, {
      id,
      providerId: pid,
      providerName: String(m.providerName || byId.get(id)?.providerName || pid),
      modelId: String(m.id),
      label: String(m.name || m.id),
      reasoningLevels: Array.isArray(levels) ? levels.filter(x => VALID_EFFORTS.has(x)) : []
    });
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function matchPair(actual, target) {
  return Boolean(actual?.model) && actual.model === target?.model &&
    normalizeEffort(actual.effort) === normalizeEffort(target?.effort);
}

export function computeGreenState({ bots = [], toolModel = {}, config = {} } = {}) {
  const tmModel = String(toolModel?.model || '');
  const tmTarget = { model: tmModel, effort: normalizeEffort(toolModel?.thinking) };
  const greenBots = asObject(asObject(config).green).bots || {};
  const restoreBots = asObject(asObject(config).restore).bots || {};
  const botRows = [];

  for (const bot of Array.isArray(bots) ? bots : []) {
    const slug = String(bot?.slug || bot?.id || '');
    if (!slug) continue;
    const entry = asObject(greenBots[slug]);
    const restoreEntry = asObject(restoreBots[slug]);
    const greenTarget = entry.model ? { model: String(entry.model), effort: normalizeEffort(entry.reasoningEffort) } : tmTarget;
    const restoreTarget = restoreEntry.model ? { model: String(restoreEntry.model), effort: normalizeEffort(restoreEntry.reasoningEffort) } : tmTarget;
    const actual = { model: String(bot?.model || ''), effort: normalizeEffort(bot?.reasoningEffort) };
    botRows.push({
      slug,
      id: String(bot?.id || slug),
      name: String(bot?.name || slug),
      actual,
      greenTarget,
      restoreTarget,
      matched: matchPair(actual, greenTarget),
      matchRestore: matchPair(actual, restoreTarget),
      switchable: !restoreEntry.model || !matchPair(greenTarget, restoreTarget)
    });
  }

  const total = botRows.length;
  const matched = botRows.filter(r => r.matched).length;
  const candidates = botRows.filter(r => r.switchable);
  const switchableBots = candidates.length ? candidates : botRows;
  const switchableMatched = switchableBots.filter(r => r.matched).length;
  const hasRestore = Object.keys(restoreBots).length > 0;
  let mode;
  if (total > 0 && matched === total) mode = 'on';
  else if (switchableMatched === 0 || (hasRestore && botRows.every(r => r.matchRestore))) mode = 'off';
  else mode = 'partial';

  return { mode, matched, total, switchableMatched, switchableTotal: switchableBots.length, botRows };
}

export async function getGreenStatus(deps = {}) {
  const configPath = deps.configPath || getDefaultGreenConfigPath();
  const apiFetch = deps.apiFetch || makeDefaultFetch();
  const cfg = readGreenConfig(configPath);
  const [settings, botsResp, providers, modelsResp] = await Promise.all([
    apiFetch('/api/settings').catch(() => null),
    apiFetch('/api/bots').catch(() => null),
    deps.skipCatalog ? Promise.resolve(null) : apiFetch('/api/providers').catch(() => null),
    deps.skipCatalog ? Promise.resolve(null) : apiFetch('/api/models').catch(() => null)
  ]);
  const bots = Array.isArray(botsResp?.bots) ? botsResp.bots : [];
  const toolModel = {
    model: String(asObject(settings?.toolModel).model || ''),
    thinking: normalizeEffort(asObject(settings?.toolModel).thinking)
  };
  const config = cfg.config || emptyConfig();
  const state = computeGreenState({ bots, toolModel, config });
  const catalog = deps.skipCatalog ? (deps.catalog || []) : buildCatalogFromProvidersAndModels(providers, modelsResp);
  return {
    ...state,
    configExists: cfg.exists,
    configError: cfg.error || null,
    config,
    toolModel,
    chat: asObject(settings?.chat),
    catalog,
    errors: botsResp?.bots ? [] : [{ step: 'GET /api/bots', error: 'empty_bots_response' }]
  };
}

function resolveEffort(target, catalog) {
  if (!catalog.length || !target?.model) return { model: target?.model || '', effort: normalizeEffort(target?.effort) };
  const hit = catalog.find(c => c.id === target.model);
  if (!hit) return { model: target.model, effort: normalizeEffort(target.effort) };
  const levels = hit.reasoningLevels || [];
  const effort = normalizeEffort(target.effort);
  if (levels.length === 0) return { model: target.model, effort: null };
  if (effort && !levels.includes(effort)) return { model: target.model, effort: null };
  return { model: target.model, effort };
}

async function applyGreenBots(rows, mode, deps, cfg, chat) {
  const apiFetch = deps.apiFetch || makeDefaultFetch();
  const errors = [];
  for (const row of rows) {
    const target = resolveEffort(mode === 'on' ? row.greenTarget : row.restoreTarget, deps.catalog || []);
    try {
      await apiFetch(`/api/bots/${encodeURIComponent(row.slug)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: target.model, reasoningEffort: target.effort })
      });
    } catch (err) {
      errors.push({ slug: row.slug, error: err?.message || String(err) });
    }
  }
  const section = mode === 'on' ? asObject(asObject(cfg).green) : asObject(asObject(cfg).restore);
  const defaultModel = mode === 'on'
    ? (section.defaultModel || String(asObject(deps.toolModel).model || ''))
    : section.defaultModel;
  if (defaultModel) {
    const patch = { chat: { ...chat, defaultModel } };
    if (mode === 'on' && Array.isArray(asObject(asObject(cfg).green).fallbackModels)) {
      patch.chat.fallbackModels = asObject(asObject(cfg).green).fallbackModels;
    }
    try {
      await apiFetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      });
    } catch (err) {
      errors.push({ step: 'PUT /api/settings', error: err?.message || String(err) });
    }
  }
  return errors;
}

export async function toggleGreenMode({ enabled } = {}, deps = {}) {
  const configPath = deps.configPath || getDefaultGreenConfigPath();
  const cfg = readGreenConfig(configPath);
  if (cfg.error) return { ok: false, error: 'config_corrupted', detail: cfg.error };
  const status = await getGreenStatus({ ...deps, configPath });
  const config = cfg.config || emptyConfig();
  const on = Boolean(enabled);

  if (on && status.mode === 'off') {
    config.restore = asObject(config.restore);
    config.restore.bots = asObject(config.restore.bots);
    let changed = false;
    for (const row of status.botRows) {
      if (!config.restore.bots[row.slug] && row.actual.model) {
        config.restore.bots[row.slug] = { model: row.actual.model, reasoningEffort: row.actual.effort };
        changed = true;
      }
    }
    if (!config.restore.defaultModel && status.chat?.defaultModel) {
      config.restore.defaultModel = status.chat.defaultModel;
      changed = true;
    }
    if (changed) {
      const w = writeGreenConfigAtomic(configPath, config);
      if (!w.ok) return { ok: false, error: 'config_write_failed', detail: w.error };
    }
  }

  const apiFetch = deps.apiFetch || makeDefaultFetch();
  const freshChat = (await apiFetch('/api/settings').catch(() => null))?.chat || status.chat || {};
  const errors = await applyGreenBots(status.botRows, on ? 'on' : 'off', {
    ...deps,
    catalog: status.catalog,
    toolModel: status.toolModel
  }, config, freshChat);
  const next = await getGreenStatus({ ...deps, configPath });
  return { ok: errors.length === 0, mode: next.mode, errors, status: next };
}

export async function saveGreenConfig({ bots, applyIfActive } = {}, deps = {}) {
  const configPath = deps.configPath || getDefaultGreenConfigPath();
  const cfg = readGreenConfig(configPath);
  if (cfg.error) return { ok: false, error: 'config_corrupted', detail: cfg.error };
  const before = await getGreenStatus({ ...deps, configPath });
  const config = cfg.config || emptyConfig();
  config.green = asObject(config.green);
  config.green.bots = asObject(config.green.bots);

  for (const [slug, entry] of Object.entries(asObject(bots))) {
    if (!slug) continue;
    const model = String(asObject(entry).model || '').trim();
    if (!model) {
      delete config.green.bots[slug];
    } else {
      config.green.bots[slug] = { model, reasoningEffort: normalizeEffort(asObject(entry).reasoningEffort) };
    }
  }
  const w = writeGreenConfigAtomic(configPath, config);
  if (!w.ok) return { ok: false, error: 'config_write_failed', detail: w.error };

  let applied = false;
  let errors = [];
  if (before.mode === 'on' && applyIfActive) {
    const apiFetch = deps.apiFetch || makeDefaultFetch();
    const freshChat = (await apiFetch('/api/settings').catch(() => null))?.chat || before.chat || {};
    const rows = computeGreenState({
      bots: before.botRows.map(r => ({ slug: r.slug, id: r.id, name: r.name, model: r.actual.model, reasoningEffort: r.actual.effort })),
      toolModel: before.toolModel,
      config
    }).botRows;
    errors = await applyGreenBots(rows, 'on', { ...deps, catalog: before.catalog, toolModel: before.toolModel }, config, freshChat);
    applied = true;
  }
  const status = await getGreenStatus({ ...deps, configPath });
  return { ok: errors.length === 0, applied, errors, status };
}

/**
 * 保存「正常态（非节能）」模型快照 restore.bots：
 * - 始终写入 green 配置文件（原子写盘，坏 JSON 直接拒绝，不覆写）；
 * - 当前节能态为 off 时，同时 PUT /api/bots/:slug 让 Alma 实际设置与快照一致；
 * - 当前为 on / partial 时只更新快照（关闭节能后生效），不触碰 Alma 机器人。
 * syncFromAlma=true 时先把所有 bot 的 restore 快照刷新为 GET /api/bots 当前值。
 */
export async function saveGreenRestore({ bots, syncFromAlma } = {}, deps = {}) {
  const configPath = deps.configPath || getDefaultGreenConfigPath();
  const cfg = readGreenConfig(configPath);
  if (cfg.error) return { ok: false, error: 'config_corrupted', detail: cfg.error };
  const before = await getGreenStatus({ ...deps, configPath });
  const config = cfg.config || emptyConfig();
  config.restore = asObject(config.restore);
  config.restore.bots = asObject(config.restore.bots);

  const entries = {};
  if (syncFromAlma) {
    for (const row of before.botRows) {
      if (row.actual?.model) {
        entries[row.slug] = { model: String(row.actual.model), reasoningEffort: normalizeEffort(row.actual.effort) };
      }
    }
  }
  for (const [slug, entry] of Object.entries(asObject(bots))) {
    if (!slug) continue;
    const model = String(asObject(entry).model || '').trim();
    entries[slug] = model ? { model, reasoningEffort: normalizeEffort(asObject(entry).reasoningEffort) } : null;
  }
  for (const [slug, entry] of Object.entries(entries)) {
    if (entry === null) delete config.restore.bots[slug];
    else config.restore.bots[slug] = entry;
  }

  const w = writeGreenConfigAtomic(configPath, config);
  if (!w.ok) return { ok: false, error: 'config_write_failed', detail: w.error };

  const applied = before.mode === 'off';
  const errors = [];
  if (applied) {
    const apiFetch = deps.apiFetch || makeDefaultFetch();
    for (const [slug, entry] of Object.entries(entries)) {
      if (!entry) continue;
      const target = resolveEffort({ model: entry.model, effort: entry.reasoningEffort }, before.catalog || []);
      try {
        await apiFetch(`/api/bots/${encodeURIComponent(slug)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: target.model, reasoningEffort: target.effort })
        });
      } catch (err) {
        errors.push({ slug, error: err?.message || String(err) });
      }
    }
  }
  const status = await getGreenStatus({ ...deps, configPath });
  return { ok: errors.length === 0, applied, mode: before.mode, errors, status };
}
