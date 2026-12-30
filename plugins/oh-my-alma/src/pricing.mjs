import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUNDLED_PRICES } from './pricing-data.mjs';

const LITELLM_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const MODELS_DEV_URL = 'https://models.dev/api.json';

const OFFICIAL_VENDORS = {
  anthropic: 'anthropic',
  openai: 'openai',
  google: 'google',
  'google-vertex': 'google',
  deepseek: 'deepseek',
  zhipuai: 'zhipuai',
  xai: 'xai',
  mistral: 'mistral',
  moonshotai: 'moonshotai',
  alibaba: 'alibaba',
  minimax: 'minimax'
};

// Normalize proxy prefixes, reasoning-effort suffixes (:high/:thinking), dates, and version separators (4-6 -> 4.6)
export function normalizeModelName(raw) {
  if (!raw || typeof raw !== 'string') return 'unknown';
  let s = raw.trim().toLowerCase();
  if (s.startsWith('opencode/') || s.startsWith('opencode-go/')) {
    return s.replace(/:(high|medium|low|max|thinking|free|exacto|fast|auto)$/i, '');
  }
  // Strip provider/router prefixes (e.g. anthropic/, openrouter/, auto/, auto-, proxy-)
  s = s.replace(/^(anthropic|openai|google|google-vertex|models|openrouter|litellm|bedrock|vertex|azure|auto|proxy|router|custom)\//, '');
  s = s.replace(/^(auto|proxy|router|custom)-/, '');
  // Strip bracketed context window tags (e.g. [1m], [200k]) before colon effort suffixes
  s = s.replace(/\[[^\]]+\]$/g, '');
  // Strip reasoning effort / mode colon suffixes (e.g. :high, :medium, :xhigh, :low, :thinking)
  s = s.replace(/:[a-z0-9._-]+$/i, '');
  // Strip trailing date stamps & ephemeral tags (-20260501, -latest, -preview, -exp, -thinking, -high)
  s = s.replace(/-(20\d{6}|\d{4}-\d{2}-\d{2})$/, '');
  s = s.replace(/-(thinking|high|medium|low|max|preview|latest|exp|beta)$/, '');
  // Normalize digit-hyphen-digit version numbers (e.g. v4-1 -> v4.1, 4-6 -> 4.6)
  s = s.replace(/(\d)-(\d)/g, '$1.$2');
  return s;
}

export function inferVendor(norm) {
  if (/^claude/.test(norm)) return 'anthropic';
  if (/^(gpt|o1|o3|o4|codex|chatgpt)/.test(norm)) return 'openai';
  if (/^gemini/.test(norm)) return 'google';
  if (/^deepseek/.test(norm)) return 'deepseek';
  if (/^minimax/.test(norm)) return 'minimax';
  if (/^glm/.test(norm)) return 'zhipuai';
  if (/^qwen/.test(norm)) return 'alibaba';
  if (/^(kimi|moonshot)/.test(norm)) return 'moonshotai';
  return null;
}

function tokenize(modelName) {
  return modelName.split(/[-_./:\s]+/).filter(Boolean);
}

// Fuzzy match when exact & normalized keys miss (e.g. gemini-4-neon, gemini-helium, deepseek-v4.2-flash)
export function fuzzyMatchCatalog(normKey, catalogKeys) {
  const vendor = inferVendor(normKey);
  const qTokens = tokenize(normKey);
  let bestKey = null;
  let bestScore = 0;

  for (const cand of catalogKeys) {
    const cVendor = inferVendor(cand);
    if (vendor && cVendor && vendor !== cVendor) continue;

    // Prefix / substring containment bonus
    let score = 0;
    if (normKey.startsWith(cand) || cand.startsWith(normKey)) score += 3.0;

    const cTokens = tokenize(cand);
    const cSet = new Set(cTokens);
    let overlap = 0;
    for (const tok of qTokens) {
      if (cSet.has(tok)) overlap += 1;
      else if (cTokens.some(ct => ct.startsWith(tok) || tok.startsWith(ct))) overlap += 0.5;
    }
    score += overlap / Math.max(qTokens.length, cTokens.length);

    // Prefer same tier keyword (flash/pro/opus/sonnet/mini/coder/reasoner)
    for (const tier of ['flash', 'pro', 'opus', 'sonnet', 'haiku', 'mini', 'coder', 'reasoner', 'codex']) {
      if (qTokens.includes(tier) && cTokens.includes(tier)) score += 1.5;
    }

    if (score > bestScore) {
      bestScore = score;
      bestKey = cand;
    }
  }

  // Require at least vendor match or strong token overlap
  if (bestKey && (bestScore >= 0.45 || (vendor && inferVendor(bestKey) === vendor && bestScore >= 0.25))) {
    return bestKey;
  }
  return null;
}

export function parseModelsDev(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const rankMap = new Map();
  for (const [provId, provVal] of Object.entries(raw)) {
    const models = provVal?.models;
    if (!models || typeof models !== 'object') continue;
    const isOfficial = Boolean(OFFICIAL_VENDORS[provId]);
    for (const [mid, mval] of Object.entries(models)) {
      const c = mval?.cost;
      if (!c) continue;
      const input = Number(c.input || 0);
      const output = Number(c.output || 0);
      if (!(input > 0 || output > 0)) continue;
      const key = provId.startsWith('opencode') ? `${provId}/${mid.toLowerCase()}` : normalizeModelName(mid);
      const rank = isOfficial ? 0 : 10;
      if ((rankMap.get(key) ?? 99) <= rank) continue;
      rankMap.set(key, rank);
      out[key] = {
        provider: OFFICIAL_VENDORS[provId] || provId,
        input, output,
        cacheRead: Math.max(0, Number(c.cache_read || 0)),
        cacheWrite: Math.max(0, Number(c.cache_write || input)),
        source: 'models.dev'
      };
    }
  }
  return out;
}

export function parseLiteLLM(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [mid, v] of Object.entries(raw)) {
    if (!v || typeof v !== 'object') continue;
    const input = Number(v.input_cost_per_token || 0) * 1e6;
    const output = Number(v.output_cost_per_token || 0) * 1e6;
    if (!(input > 0 || output > 0)) continue;
    const key = normalizeModelName(mid);
    if (out[key]) continue;
    const cr = Number(v.cache_read_input_token_cost || 0) * 1e6;
    const cw = Number(v.cache_creation_input_token_cost || 0) * 1e6;
    out[key] = {
      provider: v.litellm_provider || inferVendor(key) || 'openai',
      input: +input.toFixed(4), output: +output.toFixed(4),
      cacheRead: +Math.max(0, cr).toFixed(4),
      cacheWrite: +Math.max(0, cw || input).toFixed(4),
      source: 'litellm'
    };
  }
  return out;
}

export function createPriceBook(cacheDir) {
  const overridesPath = join(cacheDir, 'price-overrides.json');
  const syncedPath = join(cacheDir, 'synced-prices.json');
  const backupPath = join(cacheDir, 'synced-prices.prev.json');
  let hostPrices = {};
  let lastHostRef = null;
  let synced = {};
  let custom = { models: {}, aliases: {} };
  const resolveCache = new Map();
  let fuzzyKeysCache = null;

  function invalidateCache() {
    resolveCache.clear();
    fuzzyKeysCache = null;
  }

  function setHostPrices(map = {}) {
    if (map && map === lastHostRef) return Object.keys(hostPrices).length;
    lastHostRef = map || null;
    const next = {};
    for (const [k, v] of Object.entries(map || {})) {
      if (!v || typeof v !== 'object') continue;
      const input = Number(v.input);
      const output = Number(v.output ?? 0);
      if (!Number.isFinite(input) || input < 0 || !Number.isFinite(output) || output < 0) continue;
      if (input === 0 && output === 0) continue;
      const clean = {
        provider: v.provider || inferVendor(k) || 'alma',
        input,
        output,
        cacheRead: Number.isFinite(Number(v.cacheRead)) && Number(v.cacheRead) >= 0 ? Number(v.cacheRead) : 0,
        ...(v.cacheWrite !== undefined && Number.isFinite(Number(v.cacheWrite)) && Number(v.cacheWrite) >= 0
          ? { cacheWrite: Number(v.cacheWrite) }
          : {}),
      };
      const rawKey = String(k).trim().toLowerCase();
      if (rawKey) next[rawKey] = clean;
      const normKey = normalizeModelName(rawKey);
      if (normKey && !next[normKey]) next[normKey] = clean;
    }
    hostPrices = next;
    invalidateCache();
    return Object.keys(hostPrices).length;
  }

  function getFuzzyKeys() {
    if (fuzzyKeysCache) return fuzzyKeysCache;
    // 模糊匹配候选仅纳入精简的核心表（custom + synced + bundled）与少量无前缀 host 键（≤ 600），
    // 避免 Alma model_capabilities_cache 含上万模型时每次未命中 O(N) 阻塞主线程。
    const base = new Set([...Object.keys(custom.models), ...Object.keys(synced), ...Object.keys(BUNDLED_PRICES)]);
    let hostAdded = 0;
    for (const hk of Object.keys(hostPrices)) {
      if (hostAdded >= 500) break;
      if (hk.includes(':') || hk.includes('/')) continue;
      base.add(hk);
      hostAdded++;
    }
    fuzzyKeysCache = [...base];
    return fuzzyKeysCache;
  }

  function loadFiles() {
    try { if (existsSync(syncedPath)) synced = JSON.parse(readFileSync(syncedPath, 'utf8')) || {}; } catch { synced = {}; }
    try {
      if (existsSync(overridesPath)) {
        const parsed = JSON.parse(readFileSync(overridesPath, 'utf8'));
        custom = { models: parsed?.models || {}, aliases: parsed?.aliases || {} };
      }
    } catch { custom = { models: {}, aliases: {} }; }
  }
  loadFiles();

  function findCustomMatch(key) {
    if (custom.models[key]) return { hit: custom.models[key], matchedKey: key };
    const normKey = normalizeModelName(key);
    if (normKey && custom.models[normKey]) return { hit: custom.models[normKey], matchedKey: normKey };
    for (const [ck, cv] of Object.entries(custom.models)) {
      if (normalizeModelName(ck) === normKey) return { hit: cv, matchedKey: ck };
    }
    return { hit: null, matchedKey: key };
  }

  function lookupExactOrNorm(key) {
    const { hit: cHit, matchedKey: cMatchedKey } = findCustomMatch(key);
    const hHit = hostPrices[key] || null;
    const sHit = synced[key] || null;
    const bHit = BUNDLED_PRICES[key] || null;
    if (!cHit && !hHit && !sHit && !bHit) return null;
    if (cHit) {
      // Custom override replaces base rates cleanly without accidentally inheriting old over200k tier
      return {
        provider: cHit.provider || hHit?.provider || sHit?.provider || bHit?.provider || inferVendor(key) || 'custom',
        ...cHit,
        layer: 'custom',
        matchKind: cMatchedKey === key ? 'exact' : 'normalized',
        matchedTo: cMatchedKey
      };
    }
    if (hHit) {
      return {
        provider: hHit.provider || inferVendor(key) || 'alma',
        ...hHit,
        layer: 'host',
        matchKind: 'exact',
        matchedTo: key
      };
    }
    return {
      ...(bHit || {}),
      ...(sHit || {}),
      layer: sHit ? 'synced' : 'bundled',
      matchKind: 'exact',
      matchedTo: key
    };
  }

  function resolve(rawModel) {
    const rawKey = String(rawModel || '').trim().toLowerCase();
    if (resolveCache.has(rawKey)) return resolveCache.get(rawKey);
    const result = resolveUncached(rawKey);
    if (resolveCache.size > 4096) resolveCache.clear();
    resolveCache.set(rawKey, result);
    return result;
  }

  function resolveUncached(rawKey) {
    // 1. Direct alias or exact raw match
    if (custom.aliases[rawKey]) {
      const target = normalizeModelName(custom.aliases[rawKey]);
      const aliased = lookupExactOrNorm(target);
      if (aliased) return { ...aliased, matchKind: 'alias' };
    }
    const direct = lookupExactOrNorm(rawKey);
    if (direct) return direct;

    // 2. Normalized match (auto- prefix, :high suffix, 4-1 -> 4.1, date strip)
    const norm = normalizeModelName(rawKey);
    if (custom.aliases[norm]) {
      const target = normalizeModelName(custom.aliases[norm]);
      const aliased = lookupExactOrNorm(target);
      if (aliased) return { ...aliased, matchKind: 'alias' };
    }
    const normHit = lookupExactOrNorm(norm);
    if (normHit) return { ...normHit, matchKind: norm === rawKey ? 'exact' : 'normalized' };

    // 3. Fuzzy family/token fallback across compact candidate pool (精确匹配仍覆盖全量 hostPrices)
    const allKeys = getFuzzyKeys();
    const fuzzyKey = fuzzyMatchCatalog(norm, allKeys);
    if (fuzzyKey) {
      const hit = lookupExactOrNorm(fuzzyKey);
      if (hit) return { ...hit, matchKind: 'fuzzy', matchedTo: fuzzyKey };
    }
    return null;
  }

  function estimateTurnCost(turn) {
    const p = resolve(turn.model);
    const isErr = Boolean(turn.isError || (turn.status && turn.status !== 'ok') || turn.error);
    if (isErr) {
      return {
        usd: 0,
        savedUsd: 0,
        unpriced: !p,
        over200k: false,
        matchKind: p ? p.matchKind : 'none',
        matchedTo: p ? p.matchedTo : null
      };
    }
    if (!p) return { usd: 0, savedUsd: 0, unpriced: true, over200k: false, matchKind: 'none', matchedTo: null };
    // 阶梯计价按单次上下文判定；Alma 多步累计 input 不可误套 over200k 高价
    const ctx = Number(turn.contextTokens) > 0
      ? Number(turn.contextTokens)
      : (turn.inputTokens || 0) + (turn.cacheReadTokens || 0) + (turn.cacheWriteTokens || 0);
    const over200k = Boolean(p.over200k && ctx > 200_000);
    const tier = over200k ? p.over200k : p;
    const cwRate = typeof tier.cacheWrite === 'object'
      ? (turn.cacheTtl === '1h' ? (tier.cacheWrite['1h'] ?? tier.cacheWrite['5m']) : tier.cacheWrite['5m'])
      : (tier.cacheWrite ?? tier.input);

    const inCost = ((turn.inputTokens || 0) / 1e6) * (tier.input || 0);
    const outCost = ((turn.outputTokens || 0) / 1e6) * (tier.output || 0);
    const crCost = ((turn.cacheReadTokens || 0) / 1e6) * (tier.cacheRead || 0);
    const cwCost = ((turn.cacheWriteTokens || 0) / 1e6) * (cwRate || 0);
    const savedUsd = Math.max(0, ((turn.cacheReadTokens || 0) / 1e6) * ((tier.input || 0) - (tier.cacheRead || 0)));

    return {
      usd: +(inCost + outCost + crCost + cwCost).toFixed(6),
      savedUsd: +savedUsd.toFixed(6),
      unpriced: false,
      over200k,
      matchKind: p.matchKind,
      matchedTo: p.matchedTo
    };
  }

  function saveAlias(rawModel, targetModel) {
    if (!rawModel || !targetModel) return custom.aliases;
    mkdirSync(cacheDir, { recursive: true });
    custom.aliases[String(rawModel).trim().toLowerCase()] = normalizeModelName(targetModel);
    writeFileSync(overridesPath, JSON.stringify({ v: 1, ...custom }, null, 2));
    invalidateCache();
    return custom.aliases;
  }

  function saveCustomModels(modelsMap) {
    mkdirSync(cacheDir, { recursive: true });
    for (const [k, v] of Object.entries(modelsMap || {})) {
      custom.models[normalizeModelName(k)] = v;
    }
    writeFileSync(overridesPath, JSON.stringify({ v: 1, ...custom }, null, 2));
    invalidateCache();
    return custom.models;
  }

  async function previewSync(fetchImpl = fetch) {
    const [liteRes, devRes] = await Promise.allSettled([
      fetchImpl(LITELLM_URL).then(r => r.json()),
      fetchImpl(MODELS_DEV_URL).then(r => r.json())
    ]);
    const lite = liteRes.status === 'fulfilled' ? parseLiteLLM(liteRes.value) : {};
    const dev = devRes.status === 'fulfilled' ? parseModelsDev(devRes.value) : {};
    const keys = new Set([...Object.keys(lite), ...Object.keys(dev)]);
    const diffs = [];
    for (const k of keys) {
      const l = lite[k], d = dev[k], next = d || l;
      if (!next) continue;
      const cur = lookupExactOrNorm(k);
      const agreed = Boolean(l && d && Math.abs(l.input - d.input) < 0.05 && Math.abs(l.output - d.output) < 0.05);
      const jumpRatio = cur?.input ? Math.abs(next.input - cur.input) / cur.input : 0;
      const changed = !cur || Math.abs((cur.input || 0) - next.input) > 0.001 || Math.abs((cur.output || 0) - next.output) > 0.001;
      if (!changed) continue;
      diffs.push({ model: k, next, agreed, preChecked: agreed && jumpRatio < 0.35, jumpPct: Math.round(jumpRatio * 100) });
    }
    return diffs.slice(0, 60);
  }

  function applySync(selectedEntries) {
    mkdirSync(cacheDir, { recursive: true });
    if (existsSync(syncedPath)) writeFileSync(backupPath, readFileSync(syncedPath, 'utf8'));
    for (const entry of selectedEntries) {
      if (entry?.model && entry?.next) synced[normalizeModelName(entry.model)] = entry.next;
    }
    writeFileSync(syncedPath, JSON.stringify(synced, null, 2));
    invalidateCache();
    return Object.keys(synced).length;
  }

  function undoSync() {
    if (existsSync(backupPath)) {
      writeFileSync(syncedPath, readFileSync(backupPath, 'utf8'));
      loadFiles();
      invalidateCache();
      return true;
    }
    return false;
  }

  function resetSync() {
    synced = {};
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(syncedPath, '{}');
    invalidateCache();
    return true;
  }

  return {
    reload: loadFiles, setHostPrices, resolve, estimateTurnCost, saveCustomModels, saveAlias,
    previewSync, applySync, undoSync, resetSync,
    getCustom: () => custom.models,
    getAliases: () => custom.aliases,
    status: () => ({
      bundledCount: Object.keys(BUNDLED_PRICES).length,
      hostCount: Object.keys(hostPrices).length,
      syncedCount: Object.keys(synced).length,
      customCount: Object.keys(custom.models).length,
      overridesPath
    })
  };
}
