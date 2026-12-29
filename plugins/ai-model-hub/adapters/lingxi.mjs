// WPS 灵犀 adapter for ai-model-hub (pure HTTP + optional CDP browser cookie capture).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'

const BASES = ['https://lingxi.kdocs.cn', 'https://lingxi.wps.cn']
const APP_NAME = 'win-lingxi-desktop'
const CLIENT_TYPE = 'lingxi_claw'
const APP_VERSION = '1.3.36'
const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Lingxi Claw/${APP_VERSION} Chrome/144.0.7559.236 Electron/40.8.2 Safari/537.36`

export function createLingxiAdapter({ deps }) {
  const { store, dataDir } = deps
  const pluginId = 'lingxi'
  const getCred = () => store.getPlatformData(pluginId)
  const setCred = (v) => { store.setPlatformData(pluginId, v); clearCaches() }
  const clearCacheFn = clearCaches

  let catalogCache = { at: 0, models: [] }
  let balCache = { at: 0, value: null }
  let taskCache = { at: 0, value: null }
  let sessionCache = { id: '', at: 0 }
  const browserLogins = new Map()

  function clearCaches() { catalogCache.at = 0; balCache.at = 0; taskCache.at = 0; sessionCache.at = 0 }
  function deviceId() {
    const d = readJsonFile(path.join(dataDir, 'lingxi-device.json'), {})
    if (d.deviceId) return d.deviceId
    const id = crypto.randomUUID()
    writeJsonFile(path.join(dataDir, 'lingxi-device.json'), { deviceId: id })
    return id
  }

  function buildHeaders(cred, extra = {}) {
    const did = deviceId()
    const parts = [`wps_sid=${cred.sid}`]
    if (cred.csrf) parts.push(`csrf=${cred.csrf}`)
    if (cred.uid) parts.push(`uid=${cred.uid}`)
    if (cred.wpsua) parts.push(`wpsua=${cred.wpsua}`)
    parts.push(`x-kso-app-name=${APP_NAME}`, `x-kso-app-version=${APP_VERSION}`, `x-kso-device-id=${did}`)
    const h = {
      Cookie: parts.join('; '),
      'Content-Type': 'application/json',
      'X-Client-Type': CLIENT_TYPE,
      'X-Client-Lang': 'zh-CN',
      'X-Cc-Agent-Type': CLIENT_TYPE,
      'X-Request-Id': crypto.randomUUID(),
      Referer: `${BASES[0]}/`,
      'User-Agent': UA,
      'x-kso-app-name': APP_NAME,
      'x-kso-app-version': APP_VERSION,
      'x-kso-device-id': did,
    }
    for (const [k, v] of Object.entries(extra)) if (v) h[k] = v
    return h
  }

  async function doReq(method, apiPath, bodyObj, extraHeaders = {}) {
    let lastErr
    for (let i = 0; i < BASES.length; i++) {
      const base = BASES[i]
      const ctrl = new AbortController()
      const t = setTimeout(() => ctrl.abort(), 30000)
      try {
        const res = await fetch(base + apiPath, {
          method,
          headers: buildHeaders(getCred() || {}, extraHeaders),
          ...(bodyObj !== undefined && bodyObj !== null ? { body: JSON.stringify(bodyObj) } : {}),
          signal: ctrl.signal,
        })
        clearTimeout(t)
        const raw = await res.text()
        const env = safeParse(raw)
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          lastErr = new Error(`登录态或接口拒绝 (HTTP ${res.status})`)
          if (i < BASES.length - 1) continue
          throw lastErr
        }
        if (!res.ok || !envOk(env)) {
          const msg = env?.hint || env?.msg || env?.message || snippet(raw) || `HTTP ${res.status}`
          throw new Error(String(msg))
        }
        return { data: env && env.data !== undefined ? env.data : (env || {}), base }
      } catch (e) {
        clearTimeout(t)
        lastErr = e
        if ((e.status === 401 || e.status === 403 || e.status === 404) && i < BASES.length - 1) continue
        throw e
      }
    }
    throw lastErr || new Error('无可用网关')
  }

  function readJsonFile(f, fb) { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return fb } }
  function writeJsonFile(f, v) { fs.writeFileSync(f, JSON.stringify(v, null, 2), { mode: 0o600 }) }
  function safeParse(s) { try { return JSON.parse(s) } catch { return null } }
  function snippet(s) { return String(s || '').replace(/\s+/g, ' ').slice(0, 200) }
  function envOk(env) {
    if (!env || typeof env !== 'object') return false
    if (env.result && String(env.result).toLowerCase() !== 'ok') return false
    if (env.code !== undefined && env.code !== null && env.code !== '' && !['success', 'ok', '0'].includes(String(env.code).toLowerCase())) return false
    return true
  }

  function balTotal(b) {
    const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
    if (n(b.total_balance) > 0) return n(b.total_balance)
    const s = n(b.total_bonus) + n(b.total_purchased)
    if (s > 0) return s
    let sum = 0
    for (const arr of [b.bonus_credits, b.purchased_credits]) if (Array.isArray(arr)) for (const x of arr) sum += Math.max(0, n(x?.balance))
    return sum
  }

  function priceLabel(m) {
    const raw = String(m.multiplier || '')
    const match = /([0-9]+(?:\.[0-9]+)?)/.exec(raw)
    const val = match ? Number(match[1]) : null
    if (val === 0 || /免费|free/i.test(raw)) return '免费'
    if (val !== null) return `×${val}`
    return raw
  }

  async function fetchCatalog() {
    if (catalogCache.models.length && Date.now() - catalogCache.at < 10 * 60 * 1000) return catalogCache.models
    const { data } = await doReq('GET', '/api/aioffice/v1/sessions/plans')
    const ms = (Array.isArray(data.models) ? data.models : []).filter((m) => m && m.key && m.key !== 'auto')
    catalogCache = { at: Date.now(), models: ms }
    return ms
  }

  async function getBalance(force) {
    if (!force && balCache.value !== null && Date.now() - balCache.at < 60 * 1000) return balCache.value
    const { data } = await doReq('GET', '/api/public/v1/credits/balance')
    const val = balTotal(data || {})
    balCache = { at: Date.now(), value: val }
    return val
  }
  async function getTasks(force) {
    if (!force && taskCache.value !== null && Date.now() - taskCache.at < 60 * 1000) return taskCache.value
    const { data } = await doReq('GET', '/api/public/v1/tasks')
    const tasks = Array.isArray(data?.tasks) ? data.tasks : []
    taskCache = { at: Date.now(), value: tasks }
    return tasks
  }
  // Upstream uses `incomplete` / `claimed`, not `claimable`. For daily_check_in,
  // the actual claimable signal is the `available` entry in extra.check_in_days
  // for today. One-time `incomplete` tasks require performing an action first.
  function isTaskClaimable(t) {
    if (!t || t.status === 'claimed') return false
    if (t.status === 'claimable') return true
    if (t.task_key !== 'daily_check_in' || t.status !== 'incomplete') return false
    const days = t.extra?.check_in_days
    if (!Array.isArray(days)) return false
    const d = new Date()
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    return days.some((x) => x && x.status === 'available' && (!x.date || x.date === today))
  }

  // CDP browser login helpers
  function findBrowser() {
    const list = [
      process.env.LINGXI_BROWSER,
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ].filter(Boolean)
    return list.find((p) => { try { return fs.existsSync(p) } catch { return false } }) || null
  }
  function httpJson(u) {
    return new Promise((resolve) => {
      http.get(u, { timeout: 2000 }, (res) => {
        let b = ''
        res.on('data', (c) => b += c)
        res.on('end', () => { try { resolve(JSON.parse(b)) } catch { resolve(null) } })
      }).on('error', () => resolve(null))
    })
  }
  function cdpCall(wsUrl, method) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl)
      const t = setTimeout(() => { try { ws.close() } catch {}; reject(new Error('cdp timeout')) }, 10000)
      ws.addEventListener('open', () => ws.send(JSON.stringify({ id: 1, method, params: {} })))
      ws.addEventListener('message', (ev) => {
        const msg = safeParse(typeof ev.data === 'string' ? ev.data : String(ev.data))
        if (msg && msg.id === 1) {
          clearTimeout(t)
          try { ws.close() } catch {}
          if (msg.error) reject(new Error(msg.error.message || 'cdp error'))
          else resolve(msg.result)
        }
      })
      ws.addEventListener('error', () => { clearTimeout(t); reject(new Error('cdp error')) })
    })
  }

  function flattenContent(c) {
    if (typeof c === 'string') return c
    if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : (p?.type === 'text' || !p?.type) ? (p?.text || '') : '')).join('\n')
    return ''
  }
  function lastUserText(msgs) {
    for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') { const t = flattenContent(msgs[i].content); if (t) return t.slice(0, 2000) }
    return ''
  }
  function mapEffort(e) {
    const s = String(e || '').toLowerCase().trim()
    if (s === 'low' || s === 'minimal' || s === '0') return 'low'
    if (s === 'max' || s === 'xhigh' || s === 'ultra') return 'max'
    if (s === 'high' || s === 'medium' || s === '1') return 'high'
    return undefined
  }

  function outboundBody(bodyObj) {
    const model = bodyObj.model || 'deepseek-v4.1-flash'
    const out = {
      model,
      messages: (bodyObj.messages || []).map((m) => {
        const it = { role: m.role === 'developer' ? 'system' : m.role, content: flattenContent(m.content) }
        if (Array.isArray(m.tool_calls)) it.tool_calls = m.tool_calls
        if (m.tool_call_id) it.tool_call_id = m.tool_call_id
        if (m.name) it.name = m.name
        return it
      }),
      stream: true,
    }
    const maxTok = bodyObj.max_tokens ?? bodyObj.max_completion_tokens
    if (typeof maxTok === 'number' && maxTok > 0) out.max_tokens = Math.max(16, Math.floor(maxTok))
    for (const k of ['temperature', 'top_p']) if (typeof bodyObj[k] === 'number') out[k] = bodyObj[k]
    const eff = mapEffort(bodyObj.reasoning_effort)
    if (eff) out.reasoning_effort = eff
    if (Array.isArray(bodyObj.tools)) {
      const tools = bodyObj.tools.filter((t) => t?.function?.name).map((t) => ({ type: 'function', function: t.function }))
      if (tools.length) out.tools = tools
    }
    if (bodyObj.tool_choice !== undefined && out.tools) out.tool_choice = typeof bodyObj.tool_choice === 'object' ? 'required' : bodyObj.tool_choice
    return out
  }

  async function openUpstreamChat(bodyObj, signal) {
    const out = outboundBody(bodyObj)
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0 || !sessionCache.id || Date.now() - sessionCache.at > 30 * 60 * 1000) {
        const { data } = await doReq('POST', '/api/aioffice/v1/cowork/sessions', {
          session_type: 'cowork_client', agent_version: 2,
          env: { device_id: deviceId(), device_name: os.hostname() || 'alma', work_space_dir: '/tmp' },
          client_type: CLIENT_TYPE,
        })
        if (!data.session_id) throw new Error('建会话失败')
        sessionCache = { id: data.session_id, at: Date.now() }
      }
      const sid = sessionCache.id
      const { data: runData } = await doReq('POST', '/api/public/v1/credits/runs', {
        client_request_id: String(Date.now()), session_id: sid,
        model_provider: 'lingxi', model_id: out.model,
        agent_input: { text: lastUserText(out.messages) || '你好', files: [], file_ids: [], expect_model: out.model, refs: [], permission_mode: 'default', current_mode: 'agent', browser_plugin_enabled: false },
        client_type: CLIENT_TYPE,
      })
      if (!runData.run_id) throw new Error('领 run 失败')
      const res = await fetch(`${BASES[0]}/api/public/v1/agent-runtime/chat/completions`, {
        method: 'POST',
        headers: buildHeaders(getCred(), { 'x-cc-session-id': sid, 'x-cc-run-id': runData.run_id, Accept: 'text/event-stream' }),
        body: JSON.stringify(out),
        signal,
      })
      if (!res.ok) {
        const t = await res.text()
        if (attempt === 0 && (res.status === 404 || /session|会话/i.test(t))) { sessionCache.id = ''; continue }
        throw new Error(`上游失败 HTTP ${res.status}: ${snippet(t)}`)
      }
      return { res, model: out.model }
    }
    throw new Error('会话初始化失败')
  }

  return {
    key: 'lingxi',
    providerId: 'lingxi',
    name: 'WPS 灵犀',
    unit: '智点',

    isSignedIn() { return !!getCred()?.sid },
    async credits(force) { return getCred() ? await getBalance(force) : null },
    async checkin(force) {
      if (!getCred()) return { claimable: false, label: '领取今日智点' }
      const tasks = await getTasks(force)
      const daily = tasks.find((t) => t.task_key === 'daily_check_in')
      const dailyReady = daily && isTaskClaimable(daily)
      // "incomplete" one-time tasks still need the user to perform the action
      // (group chat / expert mode / client download); never surface or claim them.
      const extra = tasks.filter((t) => t.status === 'claimable' && t.task_key !== 'daily_check_in')
      const claimableCount = (dailyReady ? 1 : 0) + extra.length
      if (claimableCount > 0) {
        const parts = []
        if (dailyReady) parts.push(`每日签到 +${daily.extra?.today_reward || daily.reward_amount || ''} 智点`)
        if (extra.length) parts.push(`${extra.length} 项任务奖励`)
        return { claimable: true, label: `领取${parts.join(' + ')}` }
      }
      return { claimable: false, label: '今日已领' }
    },

    async claim() {
      const before = await getBalance(true)
      const tasks = await getTasks(true)
      const targets = tasks.filter((t) => isTaskClaimable(t))
      if (!targets.length) return { message: `WPS 灵犀: 当前没有可领取的智点奖励` }
      const names = []
      for (const t of targets) {
        try {
          const d = new Date()
          const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
          const q = t.task_key === 'daily_check_in' ? `?date=${date}` : ''
          await doReq('POST', `/api/public/v1/tasks/${encodeURIComponent(t.task_key)}/claim${q}`, {})
          names.push(t.title || (t.task_key === 'daily_check_in' ? '每日签到' : t.task_key))
        } catch {}
      }
      clearCacheFn()
      const after = await getBalance(true)
      const delta = Math.max(0, Math.round((after - before) * 100) / 100)
      return { message: `WPS 灵犀: ${names.length ? '已领取 ' + names.join('、') : '无可领项'}，余额 ${after} 智点${delta > 0 ? `（+${delta}）` : ''}` }
    },

    loginChoices() {
      return [
        { value: 'lingxi-browser', label: '浏览器窗口登录（推荐）', description: '弹出独立浏览器窗口，扫码登录后自动抓取登录态' },
        { value: 'lingxi-paste', label: '手动粘贴 wps_sid', description: '从 lingxi.kdocs.cn 页面 Cookie 复制 wps_sid' },
      ]
    },
    async loginStart() {
      const browser = findBrowser()
      if (!browser) throw new Error('未找到 Edge 或 Chrome 浏览器')
      const port = 21000 + Math.floor(Math.random() * 20000)
      const profileDir = path.join(dataDir, 'lingxi-browser-profile')
      fs.mkdirSync(profileDir, { recursive: true })
      const child = spawn(browser, [`--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', 'https://lingxi.kdocs.cn/'], { detached: true, stdio: 'ignore', windowsHide: false })
      child.unref()
      const loginId = 'lxl_' + crypto.randomBytes(10).toString('hex')
      browserLogins.set(loginId, { port, child, done: false, error: null, expiresAt: Date.now() + 10 * 60 * 1000 })
      return { loginId, message: '已弹出浏览器窗口，请扫码或账号登录灵犀，成功后窗口自动关闭。' }
    },
    async loginPoll(loginId) {
      const s = browserLogins.get(loginId)
      if (!s) return { done: true, error: '登录会话不存在' }
      if (Date.now() > s.expiresAt) {
        loginSessionsClean(loginId)
        return { done: true, error: '登录超时' }
      }
      try {
        const targets = await httpJson(`http://127.0.0.1:${s.port}/json`)
        const page = Array.isArray(targets) ? targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) : null
        if (!page) return { done: false }
        const res = await cdpCall(page.webSocketDebuggerUrl, 'Network.getAllCookies')
        const cks = res?.cookies || []
        const find = (n) => cks.find((c) => c.name === n && c.value)?.value
        const sid = find('wps_sid')
        if (!sid) return { done: false }
        const prev = getCred()
        const cred = { sid, ...(find('csrf') ? { csrf: find('csrf') } : {}), ...(find('uid') ? { uid: find('uid') } : {}), ...(find('wpsua') ? { wpsua: find('wpsua') } : {}) }
        setCred(cred)
        try {
          const bal = await getBalance(true)
          await fetchCatalog()
          loginSessionsClean(loginId, true)
          return { done: true, message: `登录成功，当前智点余额 ${bal}` }
        } catch (e) {
          if (prev) setCred(prev); else store.removePlatformData(pluginId)
          loginSessionsClean(loginId, true)
          return { done: true, error: `登录态验证失败：${e?.message || e}` }
        }
      } catch { return { done: false } }
    },
    async loginPaste(input) {
      const raw = String(input || '').trim()
      let sid = ''
      const extra = {}
      if (/wps_sid\s*=/.test(raw)) {
        const m = /(?:^|[;\s"'])wps_sid=([^;\s"']+)/.exec(raw)
        if (m) sid = m[1]
        for (const k of ['csrf', 'uid', 'wpsua']) {
          const mm = new RegExp(`(?:^|[;\\s"'])${k}=([^;\\s"']+)`).exec(raw)
          if (mm) extra[k] = mm[1]
        }
      } else sid = raw.replace(/^"|"$/g, '')
      if (!sid) return { ok: false, error: '未解析到 wps_sid' }
      const prev = getCred()
      setCred({ sid, ...extra })
      try {
        const bal = await getBalance(true)
        return { ok: true, message: `登录成功，当前智点余额 ${bal}` }
      } catch (e) {
        if (prev) setCred(prev); else store.removePlatformData(pluginId)
        return { ok: false, error: `验证失败：${e?.message || e}` }
      }
    },
    async logout() {
      store.removePlatformData(pluginId)
      for (const [id, s] of browserLogins) { try { s.child?.kill() } catch {}; browserLogins.delete(id) }
      clearCaches()
    },

    async models() {
      const ms = await fetchCatalog()
      return ms.map((m) => {
        const effort = Array.isArray(m.reasoning_efforts) ? m.reasoning_efforts : []
        const label = priceLabel(m)
        const caps = { streaming: true, functionCalling: true, vision: m.support_multimodal === true, reasoning: effort.length > 0 }
        if (effort.length) caps.reasoningLevels = effort.filter((x) => typeof x === 'string')
        return {
          id: m.key, name: `${m.name || m.key}${label ? `（${label}）` : ''}`,
          ...(m.max_context_tokens ? { contextWindow: m.max_context_tokens } : {}),
          ...(m.max_new_tokens ? { maxOutputTokens: m.max_new_tokens } : {}),
          capabilities: caps,
        }
      })
    },

    async *chatSSE(bodyObj, signal) {
      const { res } = await openUpstreamChat(bodyObj, signal)
      const decoder = new TextDecoder()
      let buf = ''
      let finishReason = ''
      const id = 'chatcmpl-' + crypto.randomBytes(8).toString('hex')
      const created = Math.floor(Date.now() / 1000)

      const chunk = (delta, finish) => `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: bodyObj.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`

      for await (const part of res.body) {
        if (signal?.aborted) break
        buf += decoder.decode(part, { stream: true })
        const lines = buf.split(/\r?\n/)
        buf = lines.pop() ?? ''
        for (const raw of lines) {
          const line = raw.trim()
          if (!line.startsWith('data:')) continue
          const p = line.slice(5).trim()
          if (!p || p === '[DONE]') continue
          const f = safeParse(p)
          if (!f) continue
          if (f.code && !String(f.code).toLowerCase().startsWith('success')) throw new Error(`上游流内错误 (${f.code}): ${f.message || 'AI服务异常'}`)
          const ch = Array.isArray(f.choices) ? f.choices[0] : null
          if (!ch) continue
          const delta = {}
          if (ch.text) delta.content = ch.text
          else if (ch.delta?.content) delta.content = ch.delta.content
          if (ch.reasoning_content) delta.reasoning_content = ch.reasoning_content
          else if (ch.delta?.reasoning_content) delta.reasoning_content = ch.delta.reasoning_content
          const tcs = ch.tool_calls || ch.delta?.tool_calls
          if (Array.isArray(tcs) && tcs.length) {
            delta.tool_calls = tcs.map((tc, i) => {
              const item = { index: tc.index ?? i }
              if (tc.id) item.id = tc.id
              if (tc.type) item.type = tc.type
              if (tc.function) item.function = tc.function
              return item
            })
          }
          if (ch.finish_reason) { finishReason = ch.finish_reason; yield chunk(delta, ch.finish_reason); continue }
          if (Object.keys(delta).length) yield chunk(delta, null)
        }
      }
      if (!finishReason) yield chunk({}, 'stop')
      yield 'data: [DONE]\n\n'
    },
  }

  function loginSessionsClean(loginId, kill = true) {
    const s = browserLogins.get(loginId)
    if (s) {
      if (kill) { try { s.child?.kill() } catch {} }
      browserLogins.delete(loginId)
    }
  }
}
