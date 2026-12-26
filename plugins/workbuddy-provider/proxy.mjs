#!/usr/bin/env node
/**
 * workbuddy-proxy — a tiny localhost OpenAI-compatible endpoint backed by the
 * WorkBuddy sign-in that the DSH plugin `dsh-connect-workbuddy` already stores.
 *
 * It reuses that plugin's own transport/protocol code (host-heartbeat chunk)
 * so the request shape, headers and gate-rescue ladder stay the same as DSH's.
 *
 * Usage: node proxy.mjs   (PORT env optional; 0/default = ephemeral)
 * Prints a single line "READY <port>" on stdout once listening.
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const DSH_HOME = process.env.WORKBUDDY_DSH_HOME || path.join(os.homedir(), '.dsh')
const PORT = Number(process.env.WORKBUDDY_PROXY_PORT || 0)
const HOST = '127.0.0.1'

function findHostChunk() {
  // Preferred: explicit profile
  const profilesDir = path.join(DSH_HOME, 'profiles')
  const profiles = []
  if (process.env.WORKBUDDY_DSH_PROFILE) profiles.push(process.env.WORKBUDDY_DSH_PROFILE)
  try {
    for (const d of fs.readdirSync(profilesDir)) if (!profiles.includes(d)) profiles.push(d)
  } catch {}
  for (const p of profiles) {
    const libDir = path.join(profilesDir, p, 'node_modules', 'dsh-connect-workbuddy', 'lib')
    try {
      const f = fs.readdirSync(libDir).find((n) => /^host-heartbeat-.*\.js$/.test(n))
      if (f) return path.join(libDir, f)
    } catch {}
  }
  throw new Error('dsh-connect-workbuddy not found under ' + profilesDir)
}

const hbPath = findHostChunk()
const hb = await import(pathToFileURL(hbPath).href)
const {
  Z: WorkBuddyCredentialStore,
  Tt: WorkBuddyUpstreamClient,
  nn: prepareChatBody,
  Lt: forceSystemHead,
  tn: perturbChannelFingerprints,
} = hb

const client = new WorkBuddyUpstreamClient(undefined, {}, {
  cnBase: () => '',
})

const REGIONS = ['global', 'cn']
const stores = {}
for (const region of REGIONS) {
  stores[region] = new WorkBuddyCredentialStore({
    region,
    refresh: (credential) => client.refreshToken(credential),
    earlyRefreshEnabled: () => false,
  })
}

/** Resolve a usable credential, trying the region that last worked first. */
let lastRegion
async function getCredential() {
  const order = lastRegion ? [lastRegion, ...REGIONS.filter((r) => r !== lastRegion)] : REGIONS
  let lastErr
  for (const region of order) {
    try {
      const cred = await stores[region].resolve()
      lastRegion = region
      return cred
    } catch (e) {
      lastErr = e
    }
  }
  throw new Error('no WorkBuddy sign-in available: ' + (lastErr ? String(lastErr.message || lastErr) : 'unknown'))
}

let catalogCache = { at: 0, region: '', models: [] }
const CATALOG_TTL = 10 * 60 * 1000

async function getCatalog() {
  const cred = await getCredential()
  const region = lastRegion
  if (catalogCache.models.length && catalogCache.region === region && Date.now() - catalogCache.at < CATALOG_TTL) {
    return catalogCache.models
  }
  const cat = await client.fetchModels(cred)
  const models = (cat?.models ?? []).map((m) => m)
  catalogCache = { at: Date.now(), region, models }
  return models
}

function effectiveMultiplier(m) {
  const now = Date.now()
  const promos = Array.isArray(m.promos) ? m.promos : []
  // Active promotions with a discount replace the base multiplier.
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
  return { mult, discounted: active.length > 0 && active[0].discount.displayMode !== 'stack' && base !== null && mult !== base }
}

function priceLabel(m) {
  const { mult, discounted } = effectiveMultiplier(m)
  if (mult === null || mult === undefined) return ''
  if (mult === 0) return '免费'
  return `${discounted ? '折后 ' : ''}×${mult}`
}

function toAlmaModels(models) {
  // Alma reads capabilities.* directly from a plugin provider's getModels(),
  // so report them here (they come from the WorkBuddy catalog fields).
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

async function sendChat(cred, body, signal) {
  return client.chatStream(cred, body, signal)
}

async function chatWithRescue(cred, prepared, signal) {
  let r = await sendChat(cred, prepared, signal)
  if (r.ok) return r
  if (r.kind !== 'channel_reject') return r
  // Rescue ladder, same idea as the DSH shim: neutral head on system opening first,
  // then invisible perturbation, then the all-role neutral head.
  try {
    const forced = forceSystemHead(prepared)
    if (forced !== undefined) {
      r = await sendChat(cred, forced, signal)
      if (r.ok) return r
    }
    const perturbed = perturbChannelFingerprints(forced ?? prepared)
    if (perturbed !== undefined) {
      r = await sendChat(cred, perturbed, signal)
      if (r.ok) return r
    }
    const blind = hb.It?.(prepared)
    if (blind !== undefined && blind !== forced) {
      r = await sendChat(cred, blind, signal)
      if (r.ok) return r
    }
  } catch {}
  return r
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

async function handleChat(req, res) {
  let bodyText
  try {
    bodyText = await readBody(req)
  } catch (e) {
    return openaiError(res, 413, 'client', String(e.message || e))
  }
  let parsed
  try {
    parsed = JSON.parse(bodyText)
  } catch {
    return openaiError(res, 400, 'client', 'request body is not valid JSON')
  }
  const wantsStream = parsed.stream !== false
  // Alma addresses this provider as `plugin:<pluginId>:<providerId>:<model>`
  // (or `<providerId>:<model>`); the upstream only knows the bare model id.
  if (typeof parsed.model === 'string' && parsed.model.includes(':')) {
    const bare = parsed.model.split(':').pop()
    if (bare) {
      parsed.model = bare
      bodyText = JSON.stringify(parsed)
    }
  }
  let prepared
  try {
    prepared = prepareChatBody(bodyText, {})
  } catch (e) {
    return openaiError(res, 400, 'client', String(e.message || e))
  }

  let cred
  try {
    cred = await getCredential()
  } catch (e) {
    return openaiError(res, 401, 'not_signed_in', String(e.message || e))
  }

  const controller = new AbortController()
  res.on('close', () => { if (!res.writableEnded) controller.abort() })

  const result = await chatWithRescue(cred, prepared, controller.signal)
  if (!result.ok) {
    const status = result.status && result.status >= 400 && result.status < 600 ? result.status : statusForKind(result.kind)
    let detail = result.message || ''
    try {
      const j = JSON.parse(detail)
      detail = j?.msg || j?.message || j?.displayMsg || detail
    } catch {}
    return openaiError(res, statusForKind(result.kind) === 502 ? status : statusForKind(result.kind), result.kind, `WorkBuddy 上游失败 (${result.kind} http ${result.status}): ${String(detail).slice(0, 2000)}`)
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
    } catch (e) {
      // client went away or upstream broke mid-stream
    }
    res.end()
    return
  }

  // Non-stream client: collect the SSE stream into one chat.completion body.
  const text = await upstream.text()
  const out = { id: '', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: parsed.model || '', choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: null }], usage: null }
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

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${HOST}`)
    if (req.method === 'GET' && (url.pathname === '/healthz' || url.pathname === '/')) {
      return json(res, 200, { ok: true, service: 'workbuddy-proxy', region: lastRegion || null, models: catalogCache.models.length })
    }
    if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/v1/models/')) {
      try {
        const models = await getCatalog()
        return json(res, 200, {
          object: 'list',
          data: models.map((m) => ({ id: m.id, object: 'model', created: 0, owned_by: 'workbuddy', name: m.name || m.id })),
        })
      } catch (e) {
        return openaiError(res, 401, 'not_signed_in', String(e.message || e))
      }
    }
    if (req.method === 'GET' && url.pathname === '/models-alma') {
      try {
        const models = await getCatalog()
        return json(res, 200, { models: toAlmaModels(models) })
      } catch (e) {
        return openaiError(res, 401, 'not_signed_in', String(e.message || e))
      }
    }
    if (req.method === 'POST' && (url.pathname === '/v1/chat/completions' || url.pathname === '/v1/chat/completions/')) {
      return await handleChat(req, res)
    }
    return openaiError(res, 404, 'not_found', `no such route: ${req.method} ${url.pathname}`)
  } catch (e) {
    if (!res.headersSent) return openaiError(res, 500, 'internal', String(e?.stack || e))
    try { res.end() } catch {}
  }
})

server.listen(PORT, HOST, () => {
  const addr = server.address()
  const p = typeof addr === 'object' && addr ? addr.port : PORT
  process.stdout.write(`READY ${p}\n`)
})

server.on('error', (e) => {
  process.stderr.write(`proxy server error: ${e?.stack || e}\n`)
  process.exit(1)
})

// If the parent (Alma) dies without disposing us, exit so we don't linger.
const parentPid = process.ppid
if (parentPid && parentPid > 1) {
  setInterval(() => {
    try { process.kill(parentPid, 0) } catch { process.exit(0) }
  }, 30000).unref?.()
}
