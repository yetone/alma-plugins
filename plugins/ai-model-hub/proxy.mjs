#!/usr/bin/env node
/**
 * ai-hub-proxy — unified localhost OpenAI-compatible bridge for ai-model-hub.
 * Hosts pluggable adapters (WorkBuddy, 灵犀, MiniMax, Loomy, ZCode, ModelScope, 千问办公, AutoClaw, 豆包).
 * All adapters emit standard OpenAI SSE strings; non-streaming aggregation is shared here.
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createWorkBuddyAdapter } from './adapters/workbuddy.mjs'
import { createLingxiAdapter } from './adapters/lingxi.mjs'
import { createMinimaxAdapter } from './adapters/minimax.mjs'
import { createLoomyAdapter } from './adapters/loomy.mjs'
import { createZcodeAdapter } from './adapters/zcode.mjs'
import { createModelscopeAdapter } from './adapters/modelscope.mjs'
import { createQwenworkAdapter } from './adapters/qwenwork.mjs'
import { createAutoclawAdapter } from './adapters/autoclaw.mjs'
import { createDoubaoAdapter } from './adapters/doubao.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const HOST = '127.0.0.1'
const PORT = Number(process.env.AIHUB_PROXY_PORT || 0)
const DATA_DIR = process.env.AIHUB_DATA_DIR || path.join(os.homedir(), '.ai-model-hub-provider')
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 })
if (!process.env.DSH_HOME) process.env.DSH_HOME = DATA_DIR

const STORE_FILE = path.join(DATA_DIR, 'store.json')

function readStoreFile() {
  try {
    const d = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'))
    return { deviceSalt: d.deviceSalt || '', accounts: d.accounts || {}, platformData: d.platformData || {} }
  } catch { return { deviceSalt: '', accounts: {}, platformData: {} } }
}
function writeStoreFile(d) {
  const tmp = `${STORE_FILE}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(d, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, STORE_FILE)
}

// One-time migration from legacy standalone WorkBuddy plugin storage (if present)
if (process.env.AIHUB_LEGACY_WB_DIR) {
  try {
    const legacyCredFile = path.join(process.env.AIHUB_LEGACY_WB_DIR, 'credentials.json')
    const legacySaltFile = path.join(process.env.AIHUB_LEGACY_WB_DIR, 'device-salt.json')
    const cur = readStoreFile()
    if (!Object.keys(cur.accounts).length && fs.existsSync(legacyCredFile)) {
      const legacy = JSON.parse(fs.readFileSync(legacyCredFile, 'utf8'))
      if (legacy?.accounts && typeof legacy.accounts === 'object' && Object.keys(legacy.accounts).length) {
        cur.accounts = legacy.accounts
        writeStoreFile(cur)
        process.stderr.write('migrated legacy workbuddy accounts into hub\n')
      }
    }
    if (fs.existsSync(legacySaltFile)) {
      const cur2 = readStoreFile()
      const saltDoc = JSON.parse(fs.readFileSync(legacySaltFile, 'utf8'))
      if (saltDoc?.salt) { cur2.deviceSalt = saltDoc.salt; writeStoreFile(cur2) }
    }
  } catch (e) { process.stderr.write(`legacy migration skipped: ${e?.message || e}\n`) }
}

if (!readStoreFile().deviceSalt) {
  const s = readStoreFile()
  s.deviceSalt = crypto.randomBytes(32).toString('hex')
  writeStoreFile(s)
}

const store = {
  getAccount(region) { return readStoreFile().accounts[region] || null },
  setAccount(region, acct) { const s = readStoreFile(); s.accounts[region] = acct; writeStoreFile(s) },
  removeAccount(region) { const s = readStoreFile(); delete s.accounts[region]; writeStoreFile(s) },
  getDeviceSalt() { return readStoreFile().deviceSalt },
  getPlatformData(key) { return readStoreFile().platformData[key] || null },
  setPlatformData(key, v) { const s = readStoreFile(); s.platformData[key] = v; writeStoreFile(s) },
  removePlatformData(key) { const s = readStoreFile(); delete s.platformData[key]; writeStoreFile(s) },
}

const transport = await import(pathToFileURL(path.join(HERE, 'transport.js')).href)

const adapters = {}
const registerAdapter = (a) => { adapters[a.key] = a }
registerAdapter(createWorkBuddyAdapter({ region: 'cn', providerId: 'workbuddy', name: 'WorkBuddy', deps: { transport, store } }))
registerAdapter(createWorkBuddyAdapter({ region: 'global', providerId: 'workbuddy-global', name: 'WorkBuddy 国际版', deps: { transport, store } }))
registerAdapter(createLingxiAdapter({ deps: { store, dataDir: DATA_DIR } }))
registerAdapter(createMinimaxAdapter({ region: 'cn', providerId: 'minimax', name: 'MiniMax', deps: { store } }))
registerAdapter(createMinimaxAdapter({ region: 'global', providerId: 'minimax-global', name: 'MiniMax 国际版', deps: { store } }))
registerAdapter(createLoomyAdapter({ deps: { store } }))
registerAdapter(createZcodeAdapter({ deps: { store, cwd: process.cwd() }, region: 'cn', providerId: 'zcode', name: 'ZCode（智谱）' }))
registerAdapter(createZcodeAdapter({ deps: { store, cwd: process.cwd() }, region: 'global', providerId: 'zcode-intl', name: 'ZCode 国际版' }))
registerAdapter(createModelscopeAdapter({ deps: { store }, region: 'cn', providerId: 'modelscope', name: 'ModelScope (魔搭)' }))
registerAdapter(createModelscopeAdapter({ deps: { store }, region: 'global', providerId: 'modelscope-intl', name: 'ModelScope 国际版' }))
registerAdapter(createQwenworkAdapter({ deps: { store }, site: 'cn', providerId: 'qwenwork', name: '千问办公' }))
registerAdapter(createQwenworkAdapter({ deps: { store }, site: 'intl', providerId: 'qwenwork-intl', name: '千问办公 (国际版)' }))
registerAdapter(createAutoclawAdapter({ deps: { store }, region: 'cn', providerId: 'autoclaw', name: 'AutoClaw (智谱)' }))
registerAdapter(createAutoclawAdapter({ deps: { store }, region: 'global', providerId: 'autoclaw-intl', name: 'AutoClaw 国际版' }))
registerAdapter(createDoubaoAdapter({ deps: { store }, providerId: 'doubao', name: '豆包' }))

function json(res, status, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) })
  res.end(body)
}
function openaiError(res, status, kind, message) {
  json(res, status, { error: { message, type: kind || 'upstream_error', code: kind || 'upstream_error' } })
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
function safeParse(s) { try { return JSON.parse(s) } catch { return null } }

/** Collect an OpenAI SSE string stream into a single chat.completion JSON object. */
async function collectOpenAIStream(sseIter) {
  const out = { id: 'chatcmpl-' + crypto.randomBytes(8).toString('hex'), object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: '', choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'stop' }], usage: null }
  let content = ''
  let reasoning = ''
  let finish = 'stop'
  let usage = null
  const tools = new Map()

  for await (const chunkText of sseIter) {
    for (const line of String(chunkText).split('\n')) {
      const t = line.trim()
      if (!t.startsWith('data:')) continue
      const p = t.slice(5).trim()
      if (!p || p === '[DONE]') continue
      const j = safeParse(p)
      if (!j) continue
      if (j.error) throw new Error(j.error.message || 'upstream stream error')
      if (j.id) out.id = j.id
      if (j.model) out.model = j.model
      if (j.usage) usage = j.usage
      const ch = j.choices?.[0]
      if (!ch) continue
      const d = ch.delta || {}
      if (typeof d.content === 'string') content += d.content
      if (typeof d.reasoning_content === 'string') reasoning += d.reasoning_content
      if (Array.isArray(d.tool_calls)) {
        for (const tc of d.tool_calls) {
          const idx = tc.index ?? 0
          const cur = tools.get(idx) || { id: '', type: 'function', function: { name: '', arguments: '' } }
          if (tc.id) cur.id = tc.id
          if (tc.type) cur.type = tc.type
          if (tc.function?.name) cur.function.name += tc.function.name
          if (tc.function?.arguments) cur.function.arguments += tc.function.arguments
          tools.set(idx, cur)
        }
      }
      if (ch.finish_reason) finish = ch.finish_reason
    }
  }
  const msg = { role: 'assistant', content }
  if (reasoning) msg.reasoning_content = reasoning
  if (tools.size) msg.tool_calls = [...tools.keys()].sort((a, b) => a - b).map((k) => tools.get(k))
  out.choices[0].message = msg
  out.choices[0].finish_reason = finish
  out.usage = usage
  return out
}

/** Estimate token count from text when upstream doesn't report usage. */
function estimateTokens(s) {
  const str = String(s || '')
  let cjk = 0, other = 0
  for (const ch of str) {
    if (/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/.test(ch)) cjk++
    else other++
  }
  return Math.round(cjk * 1.1 + other / 4)
}

/** Run one measured streaming chat on a platform and return timing/throughput metrics. */
async function runBench(platKey, opts) {
  const adapter = adapters[platKey]
  if (!adapter) return { platform: platKey, ok: false, error: `未知平台 ${platKey}` }
  if (!adapter.isSignedIn()) return { platform: platKey, ok: false, error: '未登录' }
  const model = String(opts.model || '')
  const prompt = String(opts.prompt || '请写一段约 200 字的中文介绍，主题是秋天，不要使用列表。')
  const maxTokens = Math.max(32, Math.min(4096, Number(opts.max_tokens) || 512))
  const body = { model, stream: true, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(20, Math.min(180, Number(opts.timeoutSec) || 90)) * 1000)
  const t0 = performance.now()
  let ttfbMs = null, content = '', reasoning = '', usage = null, finish = ''
  try {
    for await (const chunkStr of adapter.chatSSE(body, controller.signal)) {
      for (const line of String(chunkStr).split('\n')) {
        const t = line.trim()
        if (!t.startsWith('data:')) continue
        const p = t.slice(5).trim()
        if (!p || p === '[DONE]') continue
        const j = safeParse(p)
        if (!j) continue
        if (j.error) throw new Error(j.error.message || 'upstream stream error')
        if (j.usage) usage = j.usage
        const ch = j.choices?.[0]
        if (!ch) continue
        const d = ch.delta || {}
        if (typeof d.content === 'string' && d.content) {
          if (ttfbMs === null) ttfbMs = Math.round(performance.now() - t0)
          content += d.content
        }
        if (typeof d.reasoning_content === 'string' && d.reasoning_content) {
          if (ttfbMs === null) ttfbMs = Math.round(performance.now() - t0)
          reasoning += d.reasoning_content
        }
        if (ch.finish_reason) finish = ch.finish_reason
      }
    }
    const totalMs = Math.round(performance.now() - t0)
    if (!content && !reasoning) {
      return { platform: platKey, name: adapter.name, model, ok: false, ttfbMs: null, totalMs, outputChars: 0, error: '空响应（可能余额不足或该渠道未接通）' }
    }
    const outputTokens = Number(usage?.completion_tokens ?? usage?.output_tokens) || estimateTokens(content)
    const genMs = Math.max(1, totalMs - (ttfbMs ?? 0))
    const tokensPerSec = Math.round((outputTokens / (totalMs / 1000)) * 10) / 10
    const tokensPerSecAfterFirst = Math.round((outputTokens / (genMs / 1000)) * 10) / 10
    return {
      platform: platKey, name: adapter.name, model, ok: true,
      ttfbMs: ttfbMs ?? totalMs, totalMs,
      outputChars: content.length, reasoningChars: reasoning.length,
      outputTokens, tokensEstimated: !(Number(usage?.completion_tokens ?? usage?.output_tokens) > 0),
      tokensPerSec, tokensPerSecAfterFirst,
      finish, preview: content.slice(0, 120),
    }
  } catch (e) {
    return {
      platform: platKey, name: adapter.name, model, ok: false,
      ttfbMs: ttfbMs === null ? null : ttfbMs,
      totalMs: Math.round(performance.now() - t0),
      error: String(e?.message || e).slice(0, 300),
    }
  } finally { clearTimeout(timer) }
}

async function handleChat(req, res, platKey) {
  const adapter = adapters[platKey]
  if (!adapter) return openaiError(res, 404, 'not_found', `未知平台: ${platKey}`)
  let bodyText
  try { bodyText = await readBody(req) } catch (e) { return openaiError(res, 413, 'client', String(e.message || e)) }
  const bodyObj = safeParse(bodyText)
  if (!bodyObj || typeof bodyObj !== 'object') return openaiError(res, 400, 'client', '请求体不是有效 JSON')
  if (typeof bodyObj.model === 'string' && bodyObj.model.includes(':')) bodyObj.model = bodyObj.model.split(':').pop()

  const wantsStream = bodyObj.stream !== false
  const controller = new AbortController()
  res.on('close', () => { if (!res.writableEnded) controller.abort() })

  let iter
  try {
    iter = adapter.chatSSE(bodyObj, controller.signal)
    // For non-stream we don't write headers until success; for stream write on first chunk
  } catch (e) {
    return openaiError(res, 502, 'upstream_error', String(e?.message || e))
  }

  if (wantsStream) {
    let headersSent = false
    try {
      for await (const chunkStr of iter) {
        if (!headersSent) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' })
          headersSent = true
        }
        if (res.writableEnded) break
        res.write(chunkStr)
      }
      if (!res.writableEnded) res.end()
    } catch (e) {
      if (!headersSent) return openaiError(res, 502, 'upstream_error', String(e?.message || e))
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify({ error: { message: String(e?.message || e), type: 'upstream_error' } })}\n\n`)
        res.end()
      }
    }
    return
  }

  try {
    const result = await collectOpenAIStream(iter)
    json(res, 200, result)
  } catch (e) {
    openaiError(res, 502, 'upstream_error', String(e?.message || e))
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${HOST}`)
    const pathname = url.pathname

    // Cross-platform benchmark: measure the same model on all signed-in channels that offer it
    if (req.method === 'POST' && (pathname === '/benchmark' || pathname === '/benchmark/')) {
      const body = safeParse(await readBody(req)) || {}
      const model = String(body.model || '').trim()
      if (!model) return json(res, 400, { ok: false, error: '缺少 model' })
      const h = { platforms: {} }
      for (const [k, a] of Object.entries(adapters)) h.platforms[k] = { signedIn: !!a.isSignedIn() }
      const wanted = Array.isArray(body.platforms) && body.platforms.length
        ? body.platforms.filter((k) => h.platforms[k]?.signedIn)
        : Object.keys(h.platforms).filter((k) => h.platforms[k].signedIn)
      // Use per-platform exact ids when provided (caller already normalised suffixes),
      // otherwise fall back to case-insensitive catalog matching.
      const modelIds = body.modelIds && typeof body.modelIds === 'object' ? body.modelIds : {}
      const pairs = (await Promise.all(wanted.map(async (k) => {
        if (modelIds[k]) return { k, id: String(modelIds[k]) }
        try {
          const hit = (await adapters[k].models()).find((m) => String(m.id).toLowerCase() === model.toLowerCase())
          return hit ? { k, id: String(hit.id) } : null
        } catch { return null }
      }))).filter(Boolean)
      if (!pairs.length) return json(res, 200, { ok: true, model, results: [], error: '没有已登录且提供该模型的渠道' })
      const results = await Promise.all(pairs.map(({ k, id }) => runBench(k, { ...body, model: id }).catch((e) => ({ platform: k, name: adapters[k].name, ok: false, error: String(e?.message || e) }))))
      results.sort((a, b) => Number(b.ok) - Number(a.ok) || (b.tokensPerSec || 0) - (a.tokensPerSec || 0))
      return json(res, 200, { ok: true, model, prompt: body.prompt || '', results })
    }

    if (req.method === 'GET' && (pathname === '/healthz' || pathname === '/')) {
      const platforms = {}
      for (const [k, a] of Object.entries(adapters)) platforms[k] = { signedIn: !!a.isSignedIn() }
      return json(res, 200, { ok: true, service: 'ai-hub-proxy', version: 1, platforms })
    }

    const m = /^\/p\/([^/]+)\/(.+)$/.exec(pathname)
    if (m) {
      const platKey = decodeURIComponent(m[1])
      const action = m[2]
      const adapter = adapters[platKey]
      if (!adapter) return json(res, 404, { ok: false, error: '未知平台 ' + platKey })
      const force = url.searchParams.get('force') === '1'

      try {
        switch (action) {
          case 'info':
            return json(res, 200, { ok: true, key: adapter.key, name: adapter.name, unit: adapter.unit, signedIn: !!adapter.isSignedIn() })
          case 'credits':
            return json(res, 200, { ok: true, total: await adapter.credits(force), unit: adapter.unit })
          case 'checkin':
            return json(res, 200, { ok: true, ...(await adapter.checkin(force)) })
          case 'claim':
            if (req.method !== 'POST') return openaiError(res, 405, 'method', 'POST required')
            return json(res, 200, { ok: true, ...(await adapter.claim()) })
          case 'login-choices':
            return json(res, 200, { ok: true, choices: adapter.loginChoices ? adapter.loginChoices() : [] })
          case 'login/start': {
            if (req.method !== 'POST') return openaiError(res, 405, 'method', 'POST required')
            const body = safeParse(await readBody(req)) || {}
            const out = await adapter.loginStart(body.method || '')
            return json(res, 200, { ok: true, ...out })
          }
          case 'login/poll': {
            if (req.method !== 'POST') return openaiError(res, 405, 'method', 'POST required')
            const body = safeParse(await readBody(req)) || {}
            return json(res, 200, await adapter.loginPoll(String(body.loginId || '')))
          }
          case 'sms/send': {
            if (req.method !== 'POST' || typeof adapter.smsSend !== 'function') return json(res, 400, { ok: false, error: '该平台不支持短信登录' })
            const body = safeParse(await readBody(req)) || {}
            return json(res, 200, await adapter.smsSend(body.phone || ''))
          }
          case 'sms/verify': {
            if (req.method !== 'POST' || typeof adapter.smsVerify !== 'function') return json(res, 400, { ok: false, error: '该平台不支持短信登录' })
            const body = safeParse(await readBody(req)) || {}
            return json(res, 200, await adapter.smsVerify(body.flowId, body.phone, body.code))
          }
          case 'login/paste': {
            if (req.method !== 'POST' || typeof adapter.loginPaste !== 'function') return json(res, 400, { ok: false, error: '该平台不支持粘贴登录' })
            const body = safeParse(await readBody(req)) || {}
            return json(res, 200, await adapter.loginPaste(body.input || ''))
          }
          case 'logout':
            if (req.method !== 'POST') return openaiError(res, 405, 'method', 'POST required')
            await adapter.logout()
            return json(res, 200, { ok: true })
          case 'models':
            return json(res, 200, { ok: true, models: await adapter.models() })
          case 'chat':
            if (req.method !== 'POST') return openaiError(res, 405, 'method', 'POST required')
            return await handleChat(req, res, platKey)
          case 'bench': {
            if (req.method !== 'POST') return openaiError(res, 405, 'method', 'POST required')
            const body = safeParse(await readBody(req)) || {}
            return json(res, 200, { ok: true, result: await runBench(platKey, body) })
          }
        }
      } catch (e) {
        const status = e?.status && e.status >= 400 && e.status < 600 ? e.status : 502
        return openaiError(res, status, 'upstream_error', String(e?.message || e).slice(0, 600))
      }
      return openaiError(res, 404, 'not_found', `no action: ${action}`)
    }

    if (req.method === 'GET' && (pathname === '/v1/models' || pathname === '/v1/models/')) {
      const plat = url.searchParams.get('platform') || req.headers['x-aihub-platform']
      const adapter = adapters[String(plat || '')]
      if (!adapter) return openaiError(res, 400, 'client', 'missing platform')
      try {
        const models = await adapter.models()
        return json(res, 200, { object: 'list', data: models.map((m) => ({ id: m.id, object: 'model', created: 0, owned_by: plat })) })
      } catch (e) { return openaiError(res, 502, 'upstream_error', String(e?.message || e)) }
    }
    if (req.method === 'POST' && (pathname === '/v1/chat/completions' || pathname === '/v1/chat/completions/')) {
      const plat = String(req.headers['x-aihub-platform'] || url.searchParams.get('platform') || '')
      return await handleChat(req, res, plat)
    }
    return openaiError(res, 404, 'not_found', `no such route: ${req.method} ${pathname}`)
  } catch (e) {
    if (!res.headersSent) return openaiError(res, 500, 'internal', String(e?.stack || e).slice(0, 500))
    try { res.end() } catch {}
  }
})

server.listen(PORT, HOST, () => {
  const addr = server.address()
  const p = typeof addr === 'object' && addr ? addr.port : PORT
  process.stdout.write(`READY ${p}\n`)
})
server.on('error', (e) => {
  process.stderr.write(`ai-hub proxy error: ${e?.stack || e}\n`)
  process.exit(1)
})

const parentPid = process.ppid
if (parentPid && parentPid > 1) {
  setInterval(() => { try { process.kill(parentPid, 0) } catch { process.exit(0) } }, 30000).unref?.()
}
