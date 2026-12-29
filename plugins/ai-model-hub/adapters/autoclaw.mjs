// AutoClaw (智谱清言桌面端) adapter for ai-model-hub.
// Login: SMS code (agent-send-code -> agent-login), sign = MD5(appId&ts&appKey).
// Chat: OpenAI-compatible at /autoclaw-proxy/proxy/autoclaw/chat/completions with X-Authorization header
//       and a leading system message equal to the whitelist prompt.
// Credits: /agent-assetmgr/api/v2/wallets; check-in: refresh token first, then /userapi/v1/user-info.
import crypto from 'node:crypto'

const APPS = {
  cn: { apiBase: 'https://autoglm-acceleration-api.zhipuai.cn', key: 'autoclaw', name: 'AutoClaw (智谱)' },
  intl: { apiBase: 'https://autoglm-api.autoglm.ai', key: 'autoclaw-intl', name: 'AutoClaw 国际版' },
}
const APP_ID = '100003'
const APP_KEY = '38d2391985e2369a5fb8227d8e6cd5e5'
const SOURCE_ID = 'autoclaw'
const CLIENT_VERSION = '2.1.1'
const WHITELIST_SYSTEM = 'You are AutoClaw. Answer the user directly and concisely'
const CHAT_PATH = '/autoclaw-proxy/proxy/autoclaw/chat/completions'
const MODEL_CONFIG_PATH = '/autoclaw-proxy/proxy/autoclaw-model-config'
const WALLETS_PATH = '/agent-assetmgr/api/v2/wallets'
const CLAIM_PATH = '/userapi/v1/user-info'

const FALLBACK_MODELS = [
  { id: 'zai_glm-5.3-flash', name: 'GLM-5.3 Flash (AutoClaw)', contextWindow: 1048576, maxOutputTokens: 131072, vision: true },
  { id: 'zaicoding_glm-5.3', name: 'GLM-5.3 (AutoClaw)', contextWindow: 1048576, maxOutputTokens: 307200, vision: true },
  { id: 'zai_auto', name: 'Auto (AutoClaw)', contextWindow: 1048576, maxOutputTokens: 393216, vision: true },
]

export function createAutoclawAdapter({ deps, region = 'cn', providerId = 'autoclaw', name = 'AutoClaw (智谱)' }) {
  const { store } = deps
  const app = APPS[region === 'global' || region === 'intl' ? 'intl' : 'cn']
  const KEY = app.key
  const getRec = () => store.getPlatformData(KEY)
  const saveRec = (v) => { store.setPlatformData(KEY, v); clearCaches() }
  let catalogCache = { at: 0, models: [] }
  let balCache = { at: 0, value: null }
  const deviceIds = new Map()
  const smsFlows = new Map()

  function clearCaches() { catalogCache.at = 0; balCache.at = 0 }

  function deviceId() {
    const rec = getRec()
    if (rec?.device_id) return rec.device_id
    let d = deviceIds.get(KEY)
    if (!d) { d = crypto.randomUUID(); deviceIds.set(KEY, d) }
    return d
  }
  function jwtExpMs(token) {
    try {
      const p = JSON.parse(Buffer.from(String(token).split('.')[1] || '', 'base64url').toString('utf8'))
      return p?.exp ? p.exp * 1000 : 0
    } catch { return 0 }
  }
  function jwtUserId(token) {
    try {
      const p = JSON.parse(Buffer.from(String(token).split('.')[1] || '', 'base64url').toString('utf8'))
      return p?.user_id != null ? String(p.user_id) : ''
    } catch { return '' }
  }
  const cleanToken = (t) => String(t || '').trim().replace(/^Bearer\s+/i, '').trim()

  function sign(ts) {
    return crypto.createHash('md5').update(`${APP_ID}&${ts}&${APP_KEY}`).digest('hex')
  }
  function authHeaders(accessToken) {
    const ts = Math.floor(Date.now() / 1000).toString()
    const h = {
      'Content-Type': 'application/json', 'X-Auth-Appid': APP_ID, 'X-Auth-TimeStamp': ts, 'X-Auth-Sign': sign(ts),
      'X-Lang': 'zh-CN', 'X-Channel': 'official', 'User-Agent': 'AutoClaw/2.1.0 (win)',
    }
    const clean = cleanToken(accessToken)
    if (clean) { h['X-Authorization'] = `Bearer ${clean}`; h.Authorization = `Bearer ${clean}` }
    return h
  }

  // ---------------- SMS login ----------------
  async function smsSend(phoneRaw) {
    const phone = String(phoneRaw || '').replace(/[\s-]/g, '').replace(/^(\+86|0086|86)(?=\d{11}$)/, '')
    if (!/^1\d{10}$/.test(phone)) return { ok: false, error: '请输入 11 位中国大陆手机号' }
    try {
      const r = await fetch(`${app.apiBase}/userapi/v1/agent-send-code`, {
        method: 'POST', headers: authHeaders(''),
        body: JSON.stringify({ phone, source_id: SOURCE_ID, device_id: deviceId() }),
        signal: AbortSignal.timeout(20000),
      })
      const j = await r.json().catch(() => null)
      if (!r.ok || !j || j.code !== 0) return { ok: false, error: j?.msg || `验证码发送失败（HTTP ${r.status}）` }
      const flowId = crypto.randomBytes(10).toString('hex')
      smsFlows.set(flowId, { phone, createdAt: Date.now() })
      return { ok: true, flowId, phone }
    } catch (e) { return { ok: false, error: String(e?.message || e) } }
  }
  async function smsVerify(flowId, phoneRaw, codeRaw) {
    const flow = smsFlows.get(String(flowId || ''))
    const rawPhone = flow?.phone || phoneRaw || ''
    const phone = String(rawPhone).replace(/[\s-]/g, '').replace(/^(\+86|0086|86)(?=\d{11}$)/, '')
    if (!flow) return { ok: false, error: '短信会话已过期，请重新获取验证码' }
    const code = String(codeRaw || '').trim()
    if (!/^\d{4,8}$/.test(code)) return { ok: false, error: '请输入数字验证码' }
    try {
      const r = await fetch(`${app.apiBase}/userapi/v1/agent-login`, {
        method: 'POST', headers: authHeaders(''),
        body: JSON.stringify({ phone, code: Number(code), source_id: SOURCE_ID, device_id: deviceId() }),
        signal: AbortSignal.timeout(20000),
      })
      const j = await r.json().catch(() => null)
      if (!r.ok || !j || j.code !== 0 || !j.data) return { ok: false, error: j?.msg || `登录失败（HTTP ${r.status}）` }
      const data = j.data
      const access = cleanToken(data.access_token)
      if (!access) return { ok: false, error: '登录响应缺少 access_token' }
      const refresh = cleanToken(data.refresh_token || '')
      const expiresAt = jwtExpMs(access) || (data.expires_at ? data.expires_at * (data.expires_at > 1e12 ? 1 : 1000) : (data.expires_in ? Date.now() + data.expires_in * 1000 : Date.now() + 86400000))
      saveRec({
        access_token: access, refresh_token: refresh, expires_at: expiresAt,
        user_id: String(data.user_id || jwtUserId(access) || ''), user_name: data.user_name || phone,
        phone, device_id: deviceId(), savedAt: Date.now(),
      })
      smsFlows.delete(String(flowId || ''))
      return { ok: true, message: `AutoClaw 登录成功（${data.user_name || phone}）` }
    } catch (e) { return { ok: false, error: String(e?.message || e) } }
  }

  async function refreshTokenNow() {
    const rec = getRec()
    if (!rec?.refresh_token) return rec
    for (const ep of ['/userapi/v1/refresh', '/userapi/v1/agent-refresh']) {
      try {
        const r = await fetch(`${app.apiBase}${ep}`, {
          method: 'POST', headers: authHeaders(''),
          body: JSON.stringify({ refresh_token: cleanToken(rec.refresh_token), source_id: SOURCE_ID, device_id: deviceId() }),
          signal: AbortSignal.timeout(8000),
        })
        if (!r.ok) continue
        const j = await r.json().catch(() => null)
        const data = j?.data
        const nt = cleanToken(data?.access_token || '')
        if (j && j.code === 0 && nt) {
          const next = {
            ...rec, access_token: nt, refresh_token: cleanToken(data.refresh_token || rec.refresh_token),
            expires_at: jwtExpMs(nt) || (data.expires_at ? data.expires_at * (data.expires_at > 1e12 ? 1 : 1000) : (data.expires_in ? Date.now() + data.expires_in * 1000 : Date.now() + 86400000)),
          }
          saveRec(next)
          return next
        }
      } catch {}
    }
    return rec
  }

  async function validRec(forceRefresh = false) {
    let rec = getRec()
    if (!rec) return null
    if (forceRefresh || !rec.expires_at || Date.now() > rec.expires_at - 120000) {
      rec = (await refreshTokenNow()) || rec
    }
    return rec
  }

  // ---------------- credits / checkin ----------------
  async function fetchBalance(rec) {
    const r = await fetch(`${app.apiBase}${WALLETS_PATH}?biz_app_id=autoclaw`, { headers: authHeaders(rec.access_token), signal: AbortSignal.timeout(15000) })
    if (!r.ok) return null
    const j = await r.json().catch(() => null)
    if (!j || j.code !== 0) return null
    const data = j.data || {}
    const v = data.total_balance
    return typeof v === 'number' && Number.isFinite(v) ? v : null
  }

  // ---------------- chat messages prefix ----------------
  function prepareMessages(messages) {
    const list = Array.isArray(messages) ? messages.map((m) => ({ ...m })) : []
    if (!list.length) return [{ role: 'system', content: WHITELIST_SYSTEM }]
    const first = list[0]
    if (first.role === 'system' && first.content === WHITELIST_SYSTEM) return list
    if (first.role === 'system') {
      let rawText = typeof first.content === 'string' ? first.content.trim() : (Array.isArray(first.content) ? first.content.map((p) => p?.text || '').join('\n').trim() : String(first.content || '').trim())
      if (rawText.startsWith(WHITELIST_SYSTEM)) {
        rawText = rawText.slice(WHITELIST_SYSTEM.length).trim()
        if (rawText.startsWith('.')) rawText = rawText.slice(1).trim()
      }
      const out = [{ role: 'system', content: WHITELIST_SYSTEM }]
      if (rawText) out.push({ ...first, content: rawText })
      return out.concat(list.slice(1))
    }
    return [{ role: 'system', content: WHITELIST_SYSTEM }].concat(list)
  }

  return {
    key: KEY, providerId, name, unit: '积分',
    isSignedIn: () => !!getRec()?.access_token,

    async credits(force) {
      if (!getRec()?.access_token) return null
      if (!force && balCache.value !== null && Date.now() - balCache.at < 60 * 1000) return balCache.value
      try {
        const rec = await validRec(false)
        const v = await fetchBalance(rec)
        if (v !== null) balCache = { at: Date.now(), value: v }
        return v
      } catch { return null }
    },

    async checkin(force) {
      if (!getRec()?.access_token) return { claimable: false, label: '每日签到领额度' }
      const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
      const claimedToday = getRec()?.lastClaimDay === today
      return { claimable: !claimedToday, label: claimedToday ? '今日已完成签到' : '每日签到领额度' }
    },

    async claim() {
      const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
      if (getRec()?.lastClaimDay === today) {
        return { message: 'AutoClaw：今日已完成签到' }
      }
      let rec = await refreshTokenNow() // login event first (required for the activity reward)
      if (!rec?.access_token) return { message: '尚未登录 AutoClaw' }
      try {
        const r = await fetch(`${app.apiBase}${CLAIM_PATH}`, {
          method: 'POST', headers: authHeaders(rec.access_token),
          body: JSON.stringify({ source_id: SOURCE_ID, device_id: deviceId() }),
          signal: AbortSignal.timeout(15000),
        })
        const j = await r.json().catch(() => null)
        if (!r.ok || !j) return { message: `AutoClaw：签到请求失败（HTTP ${r.status}）` }
        if (j.code !== 0) return { message: `AutoClaw：签到失败（${j.msg || j.code}）` }
        const done = j.data?.daily_check_in_completed_on_request === true
        const cur = getRec() || {}
        saveRec({ ...cur, lastClaimDay: today })
        clearCaches()
        const bal = await this.credits(true)
        return {
          message: done
            ? `AutoClaw：签到成功，当前积分余额 ${bal ?? '—'}（上游不返回单次积分数量）`
            : `AutoClaw：今日已完成签到，当前积分余额 ${bal ?? '—'}`,
        }
      } catch (e) { return { message: `AutoClaw：签到异常（${e?.message || e}）` } }
    },

    loginChoices() {
      return [{ value: `${KEY}-sms`, label: '手机号短信验证码登录', description: '输入手机号获取验证码（无需客户端）' }]
    },
    async smsSend(phone) { return smsSend(phone) },
    async smsVerify(flowId, phone, code) { return smsVerify(flowId, phone, code) },
    async logout() { store.removePlatformData(KEY); clearCaches() },

    async models() {
      const rec = getRec()
      if (!rec?.access_token) return []
      if (catalogCache.models.length && Date.now() - catalogCache.at < 10 * 60 * 1000) return catalogCache.models
      const models = []
      try {
        const ts = Math.floor(Date.now() / 1000).toString()
        const r = await fetch(`${app.apiBase}${MODEL_CONFIG_PATH}`, {
          headers: {
            'Content-Type': 'application/json', 'X-Auth-Appid': APP_ID, 'X-Auth-TimeStamp': ts, 'X-Auth-Sign': sign(ts),
            // model-config requires standard Authorization (chat uses X-Authorization!)
            Authorization: `Bearer ${cleanToken(rec.access_token)}`, 'X-Client-Type': 'pc',
          },
          signal: AbortSignal.timeout(10000),
        })
        if (r.ok) {
          const payload = await r.json().catch(() => null)
          const lists = []
          if (Array.isArray(payload)) lists.push(payload)
          else if (payload && typeof payload === 'object') {
            for (const k of ['data', 'models', 'model_list', 'modelList', 'list', 'result']) {
              const v = payload[k]
              if (Array.isArray(v)) { lists.push(v); break }
              if (v && typeof v === 'object') {
                for (const ik of ['models', 'model_list', 'list']) {
                  if (Array.isArray(v[ik])) { lists.push(v[ik]); break }
                }
              }
            }
          }
          for (const list of lists) {
            for (const item of list) {
              if (!item || typeof item !== 'object') continue
              const id = String(item.id || item.model_id || item.modelId || item.model || item.name || '').trim()
              if (!id) continue
              const ctx = Number(item.contextWindow || item.context_window || item.max_input_tokens) || 1048576
              const maxOut = Number(item.maxTokens || item.max_tokens || item.maxOutputTokens) || 131072
              const input = Array.isArray(item.input) ? item.input : ['text']
              models.push({
                id, name: `${item.name || id} (AutoClaw)`, contextWindow: ctx,
                maxTokens: maxOut < ctx ? maxOut : undefined,
                capabilities: { streaming: true, functionCalling: true, vision: input.includes('image'), reasoning: true },
              })
            }
          }
        }
      } catch {}
      // Always make sure the always-usable flash model is present
      if (!models.some((m) => m.id === 'zai_glm-5.3-flash')) {
        models.unshift(FALLBACK_MODELS[0] && { id: FALLBACK_MODELS[0].id, name: FALLBACK_MODELS[0].name, contextWindow: FALLBACK_MODELS[0].contextWindow, maxTokens: FALLBACK_MODELS[0].maxOutputTokens, capabilities: { streaming: true, functionCalling: true, vision: true, reasoning: true } })
      }
      if (models.length === 1 && models[0].id !== 'zai_glm-5.3-flash') {
        for (const fb of FALLBACK_MODELS) if (!models.some((m) => m.id === fb.id)) models.push({ id: fb.id, name: fb.name, contextWindow: fb.contextWindow, maxTokens: fb.maxOutputTokens, capabilities: { streaming: true, functionCalling: true, vision: fb.vision, reasoning: true } })
      }
      catalogCache = { at: Date.now(), models }
      return models
    },

    async *chatSSE(bodyObj, signal) {
      let rec = await validRec(false)
      if (!rec?.access_token) throw new Error('尚未登录 AutoClaw')
      const model = String(bodyObj.model || 'zai_glm-5.3-flash')
      const ts = Math.floor(Date.now() / 1000).toString()
      const headers = {
        'Content-Type': 'application/json', Accept: 'text/event-stream', 'X-Version': CLIENT_VERSION,
        'X-Auth-Appid': APP_ID, 'X-Auth-TimeStamp': ts, 'X-Auth-Sign': sign(ts),
        'X-Authorization': `Bearer ${cleanToken(rec.access_token)}`,
        'X-Request-Model': model, 'X-Product': SOURCE_ID,
      }
      const payload = { ...bodyObj, model, stream: true }
      payload.messages = prepareMessages(bodyObj.messages)
      // Gateway requires max_tokens >= 10000 or omitted
      const mt = Number(bodyObj.max_tokens || bodyObj.max_completion_tokens || 0)
      if (mt >= 10000) payload.max_tokens = mt
      else delete payload.max_tokens

      const res = await fetch(`${app.apiBase}${CHAT_PATH}`, { method: 'POST', headers, body: JSON.stringify(payload), signal })
      if (!res.ok) { const t = await res.text().catch(() => ''); throw new Error(`AutoClaw 上游失败 HTTP ${res.status}：${t.slice(0, 250)}`) }
      const decoder = new TextDecoder()
      let buf = ''
      for await (const part of res.body) {
        buf += decoder.decode(part, { stream: true })
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''
        for (const l of lines) yield l + '\n'
      }
      if (buf) yield buf
      yield 'data: [DONE]\n\n'
    },
  }
}
