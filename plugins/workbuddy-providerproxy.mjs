#!/usr/bin/env node
/**
 * workbuddy-proxy — standalone OpenAI-compatible localhost bridge to WorkBuddy.
 *
 * - Signs in via WorkBuddy's own OAuth device flow (no DSH, no desktop app needed).
 * - Stores tokens + the derived device salt in its OWN data dir (never ~/.dsh).
 * - Uses the upstream transport bundled in ./transport.js (from the MIT-licensed
 *   dsh-connect-workbuddy project) for headers, chat, model catalog and refresh.
 *
 * Run: node proxy.mjs   (WORKBUDDY_DATA_DIR / WORKBUDDY_PROXY_PORT optional)
 * Prints "READY <port>" on stdout once listening.
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'

const HOST = '127.0.0.1'
const PORT = Number(process.env.WORKBUDDY_PROXY_PORT || 0)

// Keep any internal default lookups away from ~/.dsh.
const DATA_DIR = process.env.WORKBUDDY_DATA_DIR || path.join(os.homedir(), '.workbuddy-alma-provider')
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 })
if (!process.env.DSH_HOME) process.env.DSH_HOME = DATA_DIR

const CREDS_FILE = path.join(DATA_DIR, 'credentials.json')
const SALT_FILE = path.join(DATA_DIR, 'device-salt.json')

// Load the bundled transport AFTER DSH_HOME is pointed at our own data dir.
const {
  WorkBuddyUpstreamClient,
  prepareChatBody,
  forceSystemHead,
  perturbChannelFingerprints,
  forceNeutralHead,
} = await import('./transport.js')

// ---------------------------------------------------------------------------
// Small JSON persistence helpers
// ---------------------------------------------------------------------------

function readJsonFile(file, fallback) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'))
    return v && typeof v === 'object' ? v : fallback
  } catch {
    return fallback
  }
}

function writeJsonFileAtomic(file, value) {
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, file)
}

// ---------------------------------------------------------------------------
// Device salt (derived device identity headers) — owned by this plugin
// ---------------------------------------------------------------------------

let deviceSalt
try {
  const doc = readJsonFile(SALT_FILE, null)
  if (doc && typeof doc.salt === 'string' && /^[0-9a-f]{64}$/.test(doc.salt)) deviceSalt = doc.salt
} catch {}
if (!deviceSalt) {
  deviceSalt = randomBytes(32).toString('hex')
  try {
    writeJsonFileAtomic(SALT_FILE, { version: 1, salt: deviceSalt, createdAt: new Date().toISOString() })
  } catch (e) {
    process.stderr.write(`device salt persist failed: ${e?.message || e}\n`)
  }
}

const client = new WorkBuddyUpstreamClient(undefined, { deviceSalt }, {
  cnBase: () => (process.env.WORKBUDDY_CN_BASE || '').trim(),
})

// ---------------------------------------------------------------------------
// Accounts + OAuth sign-in
// ---------------------------------------------------------------------------

const REGIONS = ['global', 'cn']
const CN_BILLING_BASE = 'https://www.codebuddy.cn'
const GLOBAL_DEFAULT_BASE = 'https://www.workbuddy.ai'
const API_PREFIX = '/v2/plugin'
const REFRESH_MARGIN_MS = 120_000 // refresh if expiring within 2 minutes

function readStore() {
  const s = readJsonFile(CREDS_FILE, null)
  if (!s || typeof s !== 'object' || !s.accounts || typeof s.accounts !== 'object') {
    return { version: 2, activeRegion: 'global', accounts: {} }
  }
  return s
}

function saveStore(s) {
  try {
    writeJsonFileAtomic(CREDS_FILE, s)
  } catch (e) {
    process.stderr.write(`credential save failed: ${e?.message || e}\n`)
  }
}

function regionOfDomain(domain) {
  const d = String(domain || '').trim().toLowerCase()
  if (d === 'workbuddy.ai' || d.endsWith('.workbuddy.ai')) return 'global'
  if (d === 'codebuddy.ai' || d.endsWith('.codebuddy.ai')) return 'global'
  return 'cn'
}

/** Normalize a chat-model credential (the shape transport.js expects). */
function normalizeCred(c) {
  return {
    accessToken: c.accessToken,
    refreshToken: c.refreshToken || '',
    expiresAtMs: Number(c.expiresAtMs) || 0,
    ...(c.refreshExpiresAtMs ? { refreshExpiresAtMs: Number(c.refreshExpiresAtMs) } : {}),
    domain: c.domain || '',
    uid: c.uid || '',
    ...(c.enterpriseId ? { enterpriseId: c.enterpriseId } : {}),
    ...(c.nickname ? { nickname: c.nickname } : {}),
    ...(c.uin ? { uin: c.uin } : {}),
  }
}

/** Region of the account that will serve a given model. */
let modelRegionMap = new Map() // modelId -> region
let activeRegionHint = null

function regionFromRequest(req, url) {
  const raw = (req.headers?.['x-workbuddy-region'] || url.searchParams.get('region') || '').trim().toLowerCase()
  return raw === 'cn' || raw === 'global' ? raw : null
}

function pickRegionForModel(modelId) {
  if (modelId && modelRegionMap.has(modelId)) {
    const r = modelRegionMap.get(modelId)
    const s = readStore()
    if (s.accounts[r]) return r
  }
  return activeRegionHint || readStore().activeRegion || 'global'
}

/** Pick a region that actually has a stored account (active first). */
function preferredSignedInRegion(prefer) {
  const s = readStore()
  const order = []
  if (prefer) order.push(prefer)
  if (s.activeRegion) order.push(s.activeRegion)
  for (const r of REGIONS) order.push(r)
  for (const r of order) if (s.accounts && s.accounts[r]) return r
  return null
}

const refreshInflight = new Map()

/** Ensure the account's access token is fresh; persist refreshed tokens. */
async function ensureFreshCredential(region) {
  const s = readStore()
  const acct = s.accounts[region]
  if (!acct) throw new Error('no account stored for region ' + region)
  const cred = normalizeCred(acct)
  if (cred.expiresAtMs && cred.expiresAtMs - Date.now() > REFRESH_MARGIN_MS) return cred
  if (!cred.refreshToken) {
    if (cred.expiresAtMs > Date.now()) return cred
    throw new Error('sign-in expired and no refresh token stored')
  }

  if (refreshInflight.has(region)) return refreshInflight.get(region)
  const p = (async () => {
    const outcome = await client.refreshToken(cred)
    const now = Date.now()
    const updated = {
      ...cred,
      accessToken: outcome.accessToken,
      refreshToken: outcome.refreshToken || cred.refreshToken,
      ...(outcome.expiresInSec ? { expiresAtMs: now + outcome.expiresInSec * 1000 } : { expiresAtMs: cred.expiresAtMs }),
      ...(outcome.refreshExpiresInSec ? { refreshExpiresAtMs: now + outcome.refreshExpiresInSec * 1000 } : {}),
      ...(outcome.domain ? { domain: outcome.domain } : {}),
    }
    const cur = readStore()
    cur.accounts[region] = updated
    saveStore(cur)
    return updated
  })().finally(() => refreshInflight.delete(region))
  refreshInflight.set(region, p)
  try {
    return await p
  } catch (e) {
    // Fall back to an unexpired token if refresh hiccuped but token still valid.
    if (cred.expiresAtMs > Date.now() + 5000) return cred
    throw new Error('refresh token failed: ' + String(e?.message || e))
  }
}

// OAuth sessions (in-memory only, like the reference flow)
const oauthSessions = new Map()

function allowedOAuthBase(region, explicitBase) {
  if (region === 'cn') return CN_BILLING_BASE
  const raw = String(explicitBase || '').trim()
  if (!raw) return GLOBAL_DEFAULT_BASE
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:') return GLOBAL_DEFAULT_BASE
    if (!(u.hostname === 'workbuddy.ai' || u.hostname.endsWith('.workbuddy.ai') || u.hostname === 'codebuddy.ai' || u.hostname.endsWith('.codebuddy.ai'))) {
      return GLOBAL_DEFAULT_BASE
    }
    return u.origin
  } catch {
    return GLOBAL_DEFAULT_BASE
  }
}

function firstString(obj, keys) {
  for (const k of keys) {
    const v = obj?.[k]
    if (typeof v === 'string' && v.trim() !== '') return v.trim()
    if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  }
  return ''
}

function envelopeData(doc) {
  const d = doc?.data
  return d && typeof d === 'object' && !Array.isArray(d) ? d : {}
}

function expiryMs(source, absoluteKeys, ttlKeys) {
  for (const key of absoluteKeys) {
    const v = source?.[key]
    const n = typeof v === 'string' ? Number(v) : v
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) return n > 0xe8d4a51000 ? n : n * 1000
  }
  for (const key of ttlKeys) {
    const v = source?.[key]
    if (typeof v === 'number' && v > 0) return Date.now() + v * 1000
  }
  return undefined
}

function jwtClaims(token) {
  try {
    const parts = String(token).split('.')
    if (parts.length < 2) return {}
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) || {}
  } catch {
    return {}
  }
}

async function fetchJson(url, options) {
  try {
    const r = await fetch(url, { ...options, signal: AbortSignal.timeout(30000) })
    const text = await r.text()
    try { return { status: r.status, body: JSON.parse(text) } } catch { return { status: r.status, body: null } }
  } catch (e) {
    return { error: String(e?.message || e) }
  }
}

async function oauthStart(region, explicitBase) {
  const base = allowedOAuthBase(region, explicitBase)
  const res = await fetchJson(`${base}${API_PREFIX}/auth/state?platform=workbuddy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: '{}',
  })
  if (res.error) return { error: `could not reach ${base}: ${res.error}` }
  const doc = res.body
  if (!doc) return { error: `non-JSON response from sign-in service (http ${res.status})` }
  const data = envelopeData(doc)
  const state = firstString(data, ['state', 'State'])
  if (!state) return { error: `sign-in service issued no state (http ${res.status})` }
  const authUrl = firstString(data, ['authUrl', 'auth_url', 'url', 'Url']) || `${base}/login?state=${encodeURIComponent(state)}`
  const loginId = `wbo_${randomUUID().replaceAll('-', '')}`
  oauthSessions.set(loginId, {
    region,
    base,
    state,
    expiresAtMs: Date.now() + 600_000,
    done: false,
  })
  return { loginId, verificationUri: authUrl, expiresIn: 600 }
}

async function collectAccount(base, accessToken, tokenData) {
  const headers = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }
  const domain = firstString(tokenData, ['domain', 'Domain'])
  if (domain) headers['X-Domain'] = domain
  let profile = {}
  for (const p of [`${API_PREFIX}/account`, `${API_PREFIX}/login/account`]) {
    try {
      const r = await fetchJson(`${base}${p}`, { method: 'GET', headers })
      if (r.body) {
        const candidate = envelopeData(r.body)
        if (firstString(candidate, ['uid', 'Uid', 'userId', 'UserID'])) { profile = candidate; break }
      }
    } catch {}
  }
  const jwt = jwtClaims(accessToken)
  const uid = firstString(profile, ['uid', 'Uid', 'userId', 'UserID']) || firstString(jwt, ['sub'])
  if (!uid) throw new Error('could not identify the account (no uid in profile or token)')

  const nickname = firstString(profile, ['nickname', 'NickName', 'ScreenName']) || firstString(jwt, ['nickname']) || firstString(jwt, ['preferred_username']) || undefined
  const uin = firstString(profile, ['uin', 'Uin']) || firstString(jwt, ['uin']) || undefined
  const enterpriseId = firstString(profile, ['enterpriseId', 'EnterpriseId']) || undefined
  const expiresAtMs = expiryMs(tokenData, ['expiresAt', 'expires_at'], ['expiresIn', 'expires_in']) || (Date.now() + 3600_000)
  const refreshExpiresAtMs = expiryMs(tokenData, ['refreshExpiresAt', 'refresh_expires_at'], ['refreshExpiresIn', 'refresh_expires_in'])
  const resolvedDomain = domain || firstString(profile, ['domain', 'Domain']) || (regionOfDomain(base) === 'global' ? new URL(base).hostname : new URL(base).hostname)

  return {
    accessToken,
    refreshToken: firstString(tokenData, ['refreshToken', 'refresh_token', 'RefreshToken']),
    expiresAtMs,
    ...(refreshExpiresAtMs ? { refreshExpiresAtMs } : {}),
    domain: resolvedDomain,
    uid,
    ...(nickname ? { nickname } : {}),
    ...(uin ? { uin } : {}),
    ...(enterpriseId ? { enterpriseId } : {}),
  }
}

async function oauthPoll(loginId) {
  const s = oauthSessions.get(loginId)
  if (!s) return { done: true, error: 'sign-in session not found' }
  if (s.done) {
    if (s.error) return { done: true, error: s.error }
    return { done: true, account: s.accountSummary, region: s.region }
  }
  if (Date.now() > s.expiresAtMs) {
    s.done = true
    s.error = 'sign-in timed out'
    oauthSessions.delete(loginId)
    return { done: true, error: s.error }
  }
  const r = await fetchJson(`${s.base}${API_PREFIX}/auth/token?state=${encodeURIComponent(s.state)}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  })
  if (r.error || !r.body) return { done: false }
  const code = typeof r.body.code === 'number' ? r.body.code : -1
  if (code !== 0 && code !== 200) return { done: false }
  const data = envelopeData(r.body)
  const accessToken = firstString(data, ['accessToken', 'access_token', 'AccessToken'])
  if (!accessToken) return { done: false }

  s.done = true
  try {
    const account = await collectAccount(s.base, accessToken, data)
    const region = regionOfDomain(account.domain || s.base)
    const store = readStore()
    store.accounts[region] = account
    store.activeRegion = region
    saveStore(store)
    s.region = region
    s.accountSummary = { uid: account.uid, nickname: account.nickname, domain: account.domain }
    catalogCache.delete(region)
    modelRegionMap.clear()
    clearBillingCache(region)
    oauthSessions.delete(loginId)
    return { done: true, region, account: s.accountSummary }
  } catch (e) {
    s.error = String(e?.message || e)
    oauthSessions.delete(loginId)
    return { done: true, error: s.error }
  }
}

// ---------------------------------------------------------------------------
// Credits & daily check-in (read-only balance + user-triggered claim)
// ---------------------------------------------------------------------------

const creditsCache = new Map() // region -> { at, value }
const checkinCache = new Map() // region -> { at, value }
const CREDITS_TTL = 5 * 60 * 1000
const CHECKIN_TTL = 60 * 1000

async function getCredits(region, force = false) {
  const cached = creditsCache.get(region)
  if (!force && cached && Date.now() - cached.at < CREDITS_TTL) return cached.value
  const cred = await ensureFreshCredential(region)
  const value = await client.fetchCredits(cred)
  creditsCache.set(region, { at: Date.now(), value })
  return value
}

async function getCheckin(region, force = false) {
  const cached = checkinCache.get(region)
  if (!force && cached && Date.now() - cached.at < CHECKIN_TTL) return cached.value
  const cred = await ensureFreshCredential(region)
  const value = await client.fetchCheckinStatus(cred)
  checkinCache.set(region, { at: Date.now(), value })
  return value
}

async function claimCheckin(region) {
  const cred = await ensureFreshCredential(region)
  const claim = await client.claimDailyCheckin(cred)
  creditsCache.delete(region)
  checkinCache.delete(region)
  let balance = null
  try { balance = (await getCredits(region, true)).total } catch {}
  return { ...claim, balance }
}

function clearBillingCache(region) {
  if (region) { creditsCache.delete(region); checkinCache.delete(region) }
  else { creditsCache.clear(); checkinCache.clear() }
}

// ---------------------------------------------------------------------------
// Model catalog
// ---------------------------------------------------------------------------

const catalogCache = new Map() // region -> { at, models }
const CATALOG_TTL = 10 * 60 * 1000

async function getCatalogFor(region) {
  const cached = catalogCache.get(region)
  if (cached && Date.now() - cached.at < CATALOG_TTL) return cached.models
  const cred = await ensureFreshCredential(region)
  const cat = await client.fetchModels(cred)
  const models = cat?.models ?? []
  catalogCache.set(region, { at: Date.now(), models })
  for (const m of models) modelRegionMap.set(m.id, region)
  return models
}

function priceLabel(m) {
  const now = Date.now()
  const promos = Array.isArray(m.promos) ? m.promos : []
  const active = promos
    .filter((p) => p?.source === 'promotion' && p?.discount && typeof p.discount.multiplier === 'number')
    .filter((p) => {
      const s = p.schedule
      if (!s || s.validFrom === undefined) return true
      if (now < Number(s.validFrom)) return false
      if (s.validUntil !== undefined && now >= Number(s.validUntil)) return false
      return true
    })
    .sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0))
  const base = typeof m.creditMultiplier === 'number' ? m.creditMultiplier : null
  const mult = active.length ? active[0].discount.multiplier : base
  if (mult === null || mult === undefined) return ''
  if (mult === 0) return '免费'
  const discounted = active.length > 0 && active[0].discount.displayMode !== 'stack' && base !== null && mult !== base
  return `${discounted ? '折后 ' : ''}×${mult}`
}

function toAlmaModels(models) {
  return models.map((m) => {
    const effort = m.reasoning?.supportedEfforts
    const caps = {
      streaming: true,
      functionCalling: m.supportsToolCall === true,
      vision: m.supportsImages === true,
      reasoning: Array.isArray(effort) && effort.length > 0,
    }
    if (Array.isArray(effort) && effort.length) caps.reasoningLevels = [...effort]
    return {
      id: m.id,
      name: `${m.name || m.id}${priceLabel(m) ? `（${priceLabel(m)}）` : ''}`,
      ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
      ...(m.maxTokens ? { maxOutputTokens: m.maxTokens } : {}),
      capabilities: caps,
    }
  })
}

async function getMergedCatalog(onlyRegion) {
  const store = readStore()
  const regions = onlyRegion
    ? (store.accounts?.[onlyRegion] ? [onlyRegion] : [])
    : Object.keys(store.accounts || {})
  if (activeRegionHint) regions.sort((a, b) => (a === activeRegionHint ? -1 : b === activeRegionHint ? 1 : 0))
  else if (store.activeRegion) regions.sort((a, b) => (a === store.activeRegion ? -1 : b === store.activeRegion ? 1 : 0))

  const seen = new Set()
  const merged = []
  const errors = []
  for (const region of regions) {
    try {
      const models = await getCatalogFor(region)
      for (const m of models) {
        if (seen.has(m.id)) continue
        seen.add(m.id)
        merged.push(m)
        modelRegionMap.set(m.id, region)
      }
    } catch (e) {
      errors.push(`${region}: ${String(e?.message || e)}`)
    }
  }
  if (!merged.length) {
    const err = new Error(errors.length ? 'failed to load model catalog: ' + errors.join('; ') : 'not signed in to WorkBuddy')
    err.status = errors.length ? 502 : 401
    throw err
  }
  return merged
}

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------

function json(res, status, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) })
  res.end(body)
}

function openaiError(res, status, kind, message) {
  json(res, status, { error: { message, type: kind || 'upstream_error', code: kind || 'upstream_error' } })
}

function statusForKind(kind) {
  switch (kind) {
    case 'soft_rate': return 429
    case 'model_not_found': return 404
    case 'gateway_auth': return 401
    case 'client': return 400
    default: return 502
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => { size += c.length; if (size > 64 * 1024 * 1024) { reject(new Error('body too large')); req.destroy() } else chunks.push(c) })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

async function chatWithRescue(credential, prepared, signal) {
  const call = (c, body) => client.chatStream(c, body, signal)
  let r = await call(credential, prepared)
  if (!r.ok && r.kind === 'channel_reject') {
    try {
      const forced = forceSystemHead(prepared)
      if (forced !== undefined) { r = await call(credential, forced); if (r.ok) return r }
      const perturbed = perturbChannelFingerprints(forced ?? prepared)
      if (perturbed !== undefined) { r = await call(credential, perturbed); if (r.ok) return r }
      const blind = typeof forceNeutralHead === 'function' ? forceNeutralHead(prepared) : undefined
      if (blind !== undefined && blind !== forced) r = await call(credential, blind)
    } catch {}
  }
  return r
}

async function handleChat(req, res, requestedRegion) {
  let bodyText
  try {
    bodyText = await readBody(req)
  } catch (e) {
    return openaiError(res, 413, 'client', String(e.message || e))
  }
  let parsed
  try { parsed = JSON.parse(bodyText) } catch { return openaiError(res, 400, 'client', 'request body is not valid JSON') }

  const wantsStream = parsed.stream !== false
  // Alma addresses plugin models as `<providerId>:<modelId>` or with `plugin:...` prefixes.
  if (typeof parsed.model === 'string' && parsed.model.includes(':')) {
    const bare = parsed.model.split(':').pop()
    if (bare) { parsed.model = bare; bodyText = JSON.stringify(parsed) }
  }
  const modelId = parsed.model

  // Make sure catalogs for signed-in regions have been read at least once so model->region mapping exists.
  const store = readStore()
  if (!store.accounts || !Object.keys(store.accounts).length) {
    return openaiError(res, 401, 'not_signed_in', '尚未登录 WorkBuddy：请在 设置 → 提供商 → WorkBuddy 点击「登录」。')
  }
  if (!modelRegionMap.size) {
    try { await getMergedCatalog() } catch {}
  }

  let region = requestedRegion || pickRegionForModel(modelId)
  let cred
  try {
    cred = await ensureFreshCredential(region)
  } catch (e) {
    return openaiError(res, 401, 'not_signed_in', String(e.message || e))
  }

  let prepared
  try {
    prepared = prepareChatBody(bodyText, {})
  } catch (e) {
    return openaiError(res, 400, 'client', String(e.message || e))
  }

  const controller = new AbortController()
  res.on('close', () => { if (!res.writableEnded) controller.abort() })

  let result = await chatWithRescue(cred, prepared, controller.signal)
  // One refresh-and-retry if the edge rejected the token.
  if (!result.ok && result.kind === 'gateway_auth') {
    try {
      const cur = normalizeCred(readStore().accounts[region])
      cur.expiresAtMs = 0
      const forced = cur
      const outcome = await client.refreshToken(forced)
      const next = { ...cur, accessToken: outcome.accessToken, refreshToken: outcome.refreshToken || cur.refreshToken, ...(outcome.expiresInSec ? { expiresAtMs: Date.now() + outcome.expiresInSec * 1000 } : {}) }
      const st = readStore()
      st.accounts[region] = next
      saveStore(st)
      cred = next
      result = await chatWithRescue(cred, prepared, controller.signal)
    } catch {}
  }

  if (!result.ok) {
    const kind = result.kind || 'server'
    const status = statusForKind(kind)
    let detail = result.message || ''
    try {
      const j = JSON.parse(detail)
      detail = j?.msg || j?.message || j?.displayMsg || detail
    } catch {}
    return openaiError(res, status, kind, `WorkBuddy 上游失败 (${kind} http ${result.status}): ${String(detail).slice(0, 2000)}`)
  }

  const upstream = result.response
  if (wantsStream) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    try {
      for await (const chunk of upstream.body) {
        if (res.writableEnded) break
        res.write(chunk)
      }
    } catch {}
    res.end()
    return
  }

  const text = await upstream.text()
  const out = { id: '', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: modelId || '', choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: null }], usage: null }
  let content = ''
  let reasoning = ''
  let finish = 'stop'
  let toolCalls = []
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t.startsWith('data:')) continue
    const data = t.slice(5).trim()
    if (!data || data === '[DONE]') continue
    let j
    try { j = JSON.parse(data) } catch { continue }
    if (j.id) out.id = j.id
    if (j.model) out.model = j.model
    if (j.usage) out.usage = j.usage
    const ch = j.choices?.[0]
    if (!ch) continue
    const d = ch.delta || {}
    if (typeof d.content === 'string') content += d.content
    if (typeof d.reasoning_content === 'string') reasoning += d.reasoning_content
    if (Array.isArray(d.tool_calls)) {
      for (const tc of d.tool_calls) {
        const idx = tc.index ?? toolCalls.length
        if (!toolCalls[idx]) toolCalls[idx] = { id: tc.id || '', type: 'function', function: { name: '', arguments: '' } }
        if (tc.id) toolCalls[idx].id = tc.id
        if (tc.function?.name) toolCalls[idx].function.name += tc.function.name
        if (tc.function?.arguments) toolCalls[idx].function.arguments += tc.function.arguments
      }
    }
    if (ch.finish_reason) finish = ch.finish_reason
  }
  const msg = { role: 'assistant', content }
  if (reasoning) msg.reasoning_content = reasoning
  if (toolCalls.length) msg.tool_calls = toolCalls.filter(Boolean)
  out.choices[0].message = msg
  out.choices[0].finish_reason = finish
  if (!out.id) out.id = 'chatcmpl-workbuddy'
  json(res, 200, out)
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${HOST}`)
    const requestedRegion = regionFromRequest(req, url)

    if (req.method === 'GET' && (url.pathname === '/healthz' || url.pathname === '/')) {
      const s = readStore()
      const regions = Object.keys(s.accounts || {})
      return json(res, 200, {
        ok: true,
        service: 'workbuddy-proxy',
        version: 2,
        signedIn: regions.length > 0,
        regions,
        activeRegion: regions.includes(activeRegionHint) ? activeRegionHint : (s.activeRegion || regions[0] || null),
        catalogSize: catalogCache.size ? [...catalogCache.values()].reduce((n, c) => n + c.models.length, 0) : 0,
      })
    }

    if (req.method === 'POST' && url.pathname === '/oauth/start') {
      const body = JSON.parse((await readBody(req)) || '{}')
      const region = body.region === 'cn' ? 'cn' : 'global'
      const out = await oauthStart(region, body.base)
      if (out.error) return json(res, 502, out)
      return json(res, 200, { ok: true, region, ...out })
    }

    if (req.method === 'POST' && url.pathname === '/oauth/poll') {
      const body = JSON.parse((await readBody(req)) || '{}')
      const out = await oauthPoll(String(body.loginId || ''))
      return json(res, 200, out)
    }

    if (req.method === 'POST' && url.pathname === '/logout') {
      const body = JSON.parse((await readBody(req)) || '{}')
      const s = readStore()
      if (body.region && s.accounts[body.region]) {
        delete s.accounts[body.region]
      } else {
        s.accounts = {}
      }
      s.activeRegion = Object.keys(s.accounts)[0] || 'global'
      saveStore(s)
      catalogCache.clear()
      modelRegionMap.clear()
      clearBillingCache()
      return json(res, 200, { ok: true, remaining: Object.keys(s.accounts) })
    }

    if (req.method === 'GET' && url.pathname === '/accounts') {
      const s = readStore()
      const list = Object.entries(s.accounts || {}).map(([region, a]) => ({
        region,
        domain: a.domain,
        nickname: a.nickname || null,
        active: (regionsActive(s) === region),
      }))
      return json(res, 200, { accounts: list, activeRegion: regionsActive(s) })
    }

    if (req.method === 'POST' && url.pathname === '/accounts/select') {
      const body = JSON.parse((await readBody(req)) || '{}')
      const s = readStore()
      if (body.region && s.accounts[body.region]) {
        activeRegionHint = body.region
        s.activeRegion = body.region
        saveStore(s)
      }
      return json(res, 200, { ok: true, activeRegion: regionsActive(s) })
    }

    if (req.method === 'GET' && url.pathname === '/credits') {
      const region = requestedRegion || preferredSignedInRegion()
      if (!region) return openaiError(res, 401, 'not_signed_in', '尚未登录 WorkBuddy')
      try {
        const c = await getCredits(region, url.searchParams.get('force') === '1')
        return json(res, 200, { ok: true, region, total: c.total, packages: c.packages || [], expiringSoon: c.expiringSoon || 0 })
      } catch (e) {
        return openaiError(res, 502, 'upstream_error', String(e?.message || e))
      }
    }

    if (req.method === 'GET' && url.pathname === '/checkin') {
      const region = requestedRegion || preferredSignedInRegion()
      if (!region) return openaiError(res, 401, 'not_signed_in', '尚未登录 WorkBuddy')
      try {
        const st = await getCheckin(region, url.searchParams.get('force') === '1')
        return json(res, 200, { ok: true, region, ...st })
      } catch (e) {
        return openaiError(res, 502, 'upstream_error', String(e?.message || e))
      }
    }

    if (req.method === 'POST' && url.pathname === '/checkin/claim') {
      let body = {}
      try { body = JSON.parse((await readBody(req)) || '{}') } catch {}
      const region = requestedRegion || (body.region === 'cn' ? 'cn' : body.region === 'global' ? 'global' : null) || preferredSignedInRegion()
      if (!region) return openaiError(res, 401, 'not_signed_in', '尚未登录 WorkBuddy')
      try {
        const claim = await claimCheckin(region)
        return json(res, 200, { ok: true, region, ...claim })
      } catch (e) {
        return openaiError(res, 502, 'upstream_error', String(e?.message || e))
      }
    }

    if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/v1/models/')) {
      try {
        const models = await getMergedCatalog(requestedRegion)
        return json(res, 200, {
          object: 'list',
          data: models.map((m) => ({ id: m.id, object: 'model', created: 0, owned_by: 'workbuddy' })),
        })
      } catch (e) {
        return openaiError(res, e?.status === 401 ? 401 : 502, e?.status === 401 ? 'not_signed_in' : 'upstream_error', String(e.message || e))
      }
    }

    if (req.method === 'GET' && url.pathname === '/models-alma') {
      try {
        const models = await getMergedCatalog(requestedRegion)
        return json(res, 200, { models: toAlmaModels(models) })
      } catch (e) {
        return openaiError(res, e?.status === 401 ? 401 : 502, e?.status === 401 ? 'not_signed_in' : 'upstream_error', String(e.message || e))
      }
    }

    if (req.method === 'POST' && (url.pathname === '/v1/chat/completions' || url.pathname === '/v1/chat/completions/')) {
      return await handleChat(req, res, requestedRegion)
    }

    return openaiError(res, 404, 'not_found', `no such route: ${req.method} ${url.pathname}`)
  } catch (e) {
    if (!res.headersSent) return openaiError(res, 500, 'internal', String(e?.stack || e).slice(0, 500))
    try { res.end() } catch {}
  }
})

function regionsActive(s) {
  const regions = Object.keys(s.accounts || {})
  if (activeRegionHint && regions.includes(activeRegionHint)) return activeRegionHint
  if (s.activeRegion && regions.includes(s.activeRegion)) return s.activeRegion
  return regions[0] || null
}

server.listen(PORT, HOST, () => {
  const addr = server.address()
  const p = typeof addr === 'object' && addr ? addr.port : PORT
  process.stdout.write(`READY ${p}\n`)
})

server.on('error', (e) => {
  process.stderr.write(`proxy server error: ${e?.stack || e}\n`)
  process.exit(1)
})

const parentPid = process.ppid
if (parentPid && parentPid > 1) {
  setInterval(() => {
    try { process.kill(parentPid, 0) } catch { process.exit(0) }
  }, 30000).unref?.()
}
