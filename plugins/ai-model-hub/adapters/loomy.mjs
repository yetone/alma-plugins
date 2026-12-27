// Loomy (科大讯飞) adapter for ai-model-hub.
// Login: phone + SMS verification code (HMAC-SHA1 signed account API).
// Credits: permanent + daily gift points; daily first-login reward (user-triggered).
import crypto from 'node:crypto'

export function createLoomyAdapter({ deps }) {
  const { store } = deps
  const KEY = 'loomy'
  const ACCOUNT_BASE = 'https://account.xfinfr.com'
  const INTEGRATION_BASE = 'https://loomyad.xunfei.cn'
  const MODEL_BASE = 'https://loomyad.xunfei.cn/api/v1'
  const AK = '2thryby66wxi53sk'
  const SK = 'zsak6eadrbawz683wf5r3m2snrwj868r'
  const CLIENT_VERSION = '0.9.39'

  const getRec = () => store.getPlatformData(KEY)
  const saveRec = (v) => { store.setPlatformData(KEY, v); clearCaches() }
  let catCache = { at: 0, models: [] }
  let balCache = { at: 0, value: null }
  function clearCaches() { catCache.at = 0; balCache.at = 0 }

  const smsFlows = new Map() // flowId -> { phone, msgid, retryAt, expiresAt }

  function baseObj() {
    return { appid: 'GM3LOOMY', modelid: 'Web', version: '1.0.0', devid: 'web', ua: 'Loomy|Desktop|Electron|macOS', traceid: crypto.randomBytes(16).toString('hex') }
  }
  function uuid() { return crypto.randomUUID() }

  function escapePath(p) {
    return '/' + String(p).replace(/^\/+|\/+$/g, '').split('/').map((seg) =>
      encodeURIComponent(seg).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    ).join('/')
  }

  async function signedPost(apiPath, bodyObj) {
    const body = JSON.stringify(bodyObj)
    const buf = Buffer.from(body, 'utf8')
    const date = new Date().toUTCString()
    const nonce = uuid()
    const md5 = crypto.createHash('md5').update(buf).digest('base64')
    const canonical = ['POST', escapePath(apiPath), '', md5, 'application/json', date, nonce, '', ''].join('\n')
    const sig = crypto.createHmac('sha1', SK).update(canonical, 'utf8').digest('base64')
    const r = await fetch(`${ACCOUNT_BASE}${apiPath}`, {
      method: 'POST',
      headers: {
        Authorization: `account ${AK}:${sig}`, Date: date, Nonce: nonce, 'Content-MD5': md5,
        'Content-Type': 'application/json', Accept: 'application/json',
      },
      body: buf,
      signal: AbortSignal.timeout(30000),
    })
    const j = await r.json().catch(() => null)
    if (!r.ok || !j) throw new Error(`${j?.message || j?.msg || `HTTP ${r.status}`}`)
    checkSuccess(j, apiPath)
    return j
  }

  function bizCode(p) {
    for (const v of [p?.code, p?.error?.code, p?.upstream_code]) {
      if (typeof v === 'string' && v.trim()) return v.trim()
      if (typeof v === 'number') return v === 0 ? '000000' : String(v)
    }
    return ''
  }
  function checkSuccess(p, op) {
    const code = bizCode(p)
    if (code === '000000') return
    const msg = p?.error?.message || p?.message || p?.msg || p?.errorMsg || code || '未知错误'
    throw new Error(`${op}失败：${msg}`)
  }
  function payloadData(p) {
    if (p && p.data && typeof p.data.data === 'object' && p.data.data !== null) return p.data.data
    return p?.data || {}
  }

  async function tokenReq(method, fullPath, bodyObj) {
    const rec = getRec()
    const session = rec?.session || rec?.accessToken || rec?.token
    if (!session) throw new Error('缺少 Loomy 会话令牌')
    const url = `${INTEGRATION_BASE}${fullPath}`
    const r = await fetch(url, {
      method,
      headers: {
        token: session, Authorization: `Bearer ${session}`,
        'Content-Type': 'application/json', Accept: 'application/json',
      },
      ...(bodyObj !== undefined ? { body: JSON.stringify(bodyObj) } : {}),
      signal: AbortSignal.timeout(30000),
    })
    const j = await r.json().catch(() => null)
    if (!j) throw new Error(`HTTP ${r.status}`)
    if (r.status === 401 || bizCode(j) === '020002' || bizCode(j) === '100002') throw new Error('Loomy 登录态已失效，请重新短信登录')
    if (bizCode(j)) checkSuccess(j, '积分/任务接口')
    return j
  }

  function todayKey() {
    // Beijing time date key (UTC+8)
    const d = new Date(Date.now() + 8 * 3600 * 1000)
    return d.toISOString().slice(0, 10)
  }

  async function fetchModels(force = false) {
    if (!force && catCache.models.length && Date.now() - catCache.at < 10 * 60 * 1000) return catCache.models
    const j = await tokenReq('GET', '/api/v1/models')
    const rows = Array.isArray(j.data) ? j.data : (Array.isArray(j) ? j : [])
    const seen = new Set()
    const models = []
    for (const r of rows) {
      if (!r || typeof r.id !== 'string' || !r.id) continue
      const type = String(r.type || '').toLowerCase()
      const lower = r.id.toLowerCase()
      if (type === 'image' || lower.includes('seedance')) continue // skip pure image/video generation models
      if (seen.has(r.id)) continue
      seen.add(r.id)
      models.push(r)
    }
    catCache = { at: Date.now(), models }
    return models
  }

  function modelProtocol(m) {
    const p = String(m?.protocol || '').toLowerCase()
    return p.includes('message') || p.includes('anthropic') ? 'messages' : 'chat'
  }

  return {
    key: 'loomy',
    providerId: 'loomy',
    name: 'Loomy',
    unit: '积分',

    isSignedIn() { return !!getRec()?.session },
    async credits(force) {
      if (!getRec()?.session) return null
      if (!force && balCache.value !== null && Date.now() - balCache.at < 60 * 1000) return balCache.value
      const j = await tokenReq('GET', '/api/v2/points/records?pageNo=1&pageSize=1&direction=debit&granularity=chat')
      const d = payloadData(j)
      const num = (v) => { const n = typeof v === 'string' ? parseFloat(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : undefined }
      const perm = num(d.balance)
      const daily = num(d.dailyRemainingPoints) ?? num(d.dailyBalance)
      const avail = num(d.availableBalance) ?? ((perm ?? 0) + (daily ?? 0))
      balCache = { at: Date.now(), value: avail }
      return avail
    },
    async checkin(force) {
      if (!getRec()?.session) return { claimable: false, label: '领取每日首次登录积分' }
      const lastDay = getRec()?.lastClaimDay || ''
      const claimable = lastDay !== todayKey()
      return { claimable, label: '领取每日首次登录积分（Loomy）' }
    },
    async claim() {
      if (getRec()?.lastClaimDay === todayKey()) {
        const bal = await this.credits(true)
        return { message: `Loomy：今日已刷新过首次登录积分，当前余额 ${fmt(bal)} 积分` }
      }
      await tokenReq('POST', '/api/v1/points/first-login', {})
      const rec = getRec()
      store.setPlatformData(KEY, { ...rec, lastClaimDay: todayKey() })
      clearCaches()
      const bal = await this.credits(true)
      return { message: `Loomy：每日积分已刷新，当前余额 ${fmt(bal)} 积分` }
    },

    loginChoices() {
      return [{ value: 'loomy-sms', label: '手机号短信验证码登录', description: '输入手机号获取 6 位验证码（无需密码/Cookie）' }]
    },
    async loginStart() { throw new Error('Loomy 使用短信验证码两步登录') },
    async loginPoll() { return { done: true, error: 'Loomy 使用短信验证码登录' } },

    async smsSend(phoneRaw) {
      const phone = String(phoneRaw || '').replace(/[\s-]/g, '').replace(/^(\+86|0086|86)(?=\d{11}$)/, '')
      if (!/^1\d{10}$/.test(phone)) return { ok: false, error: '请输入 11 位中国大陆手机号' }
      try {
        const body = { base: baseObj(), param: { ccode: '86', phone, expire: 300 } }
        const j = await signedPost('/login/phone/sendMsgCode', body)
        let msgid = ''
        for (const path of [['data', 'msgid'], ['data', 'msgId'], ['data', 'data', 'msgid'], ['data', 'data', 'msgId']]) {
          let cur = j
          for (const k of path) cur = cur?.[k]
          if (typeof cur === 'string' && cur.trim()) { msgid = cur.trim(); break }
        }
        if (!msgid) return { ok: false, error: '验证码已发出但上游未返回 msgid，请稍后重试' }
        const flowId = crypto.randomBytes(12).toString('hex')
        smsFlows.set(flowId, { phone, msgid, expiresAt: Date.now() + 5 * 60 * 1000 })
        return { ok: true, flowId }
      } catch (e) {
        return { ok: false, error: String(e?.message || e) }
      }
    },
    async smsVerify(flowId, phoneRaw, codeRaw) {
      const s = smsFlows.get(String(flowId || ''))
      if (!s || s.expiresAt < Date.now()) return { ok: false, error: '短信会话已过期，请重新获取验证码' }
      const code = String(codeRaw || '').trim()
      if (!/^\d{4,8}$/.test(code)) return { ok: false, error: '请输入短信验证码数字' }
      try {
        const body = {
          base: baseObj(),
          param: { ccode: '86', phone: s.phone, mcode: code, msgid: s.msgid, expire: 14 * 24 * 3600 },
        }
        const j = await signedPost('/login/phone/checkCode', body)
        const d = payloadData(j)
        const session = d.session || d.accessToken || d.token || ''
        if (!session) return { ok: false, error: '登录返回未包含会话令牌' }
        const uid = String(d.userId || d.userid || d.user_id || '')
        smsFlows.delete(flowId)
        saveRec({ session, uid, phone: s.phone, savedAt: Date.now() })
        return { ok: true, message: `Loomy 登录成功${uid ? `（账号 ${uid}）` : ''}` }
      } catch (e) {
        return { ok: false, error: String(e?.message || e) }
      }
    },

    async logout() { store.removePlatformData(KEY); clearCaches(); smsFlows.clear() },

    async models() {
      const ms = await fetchModels()
      return ms.map((m) => {
        let rawName = m.name || m.id
        let rate = null
        const mm = /\s*[（(]\s*[xX]([0-9]+(?:\.[0-9]+)?)\s*[)）]\s*$/.exec(rawName)
        if (mm) { rate = mm[1]; rawName = rawName.slice(0, mm.index).trim() }
        const label = rate !== null ? (Number(rate) === 0 ? '免费' : `×${rate}`) : ''
        const caps = m.capabilities || {}
        const inModal = Array.isArray(caps.input_modalities) ? caps.input_modalities : []
        const effort = Array.isArray(m.reasoning_efforts) ? m.reasoning_efforts.filter((x) => ['low', 'medium', 'high'].includes(x)) : []
        const contextWindow = m.context_length || m.context_window || m.input_token_limit || m.max_input_tokens || m.maxInputTokens
        const maxOutputTokens = m.max_output_tokens || m.max_completion_tokens || m.max_tokens || m.maxOutputTokens
        const c = {
          streaming: true,
          functionCalling: m.type === 'image' ? false : (typeof caps.function_calling === 'boolean' ? caps.function_calling : true),
          vision: !!caps.vision || inModal.some((x) => String(x).toLowerCase() === 'image'),
          reasoning: !!caps.reasoning || effort.length > 0,
        }
        if (effort.length) c.reasoningLevels = effort
        return {
          id: m.id, name: `${rawName}${label ? `（${label}）` : ''}`,
          ...(contextWindow ? { contextWindow } : {}),
          ...(maxOutputTokens ? { maxOutputTokens } : {}),
          capabilities: c,
        }
      })
    },

    async *chatSSE(bodyObj, signal) {
      const session = getRec()?.session
      if (!session) throw new Error('尚未登录 Loomy')
      const chatId = 'chat-' + crypto.createHash('sha256').update(String(bodyObj.messages?.[0]?.content || '') + session).digest('hex').slice(0, 32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
      const msgId = 'msg-' + uuid()
      const traceparent = '00-' + crypto.randomBytes(16).toString('hex') + '-' + crypto.randomBytes(8).toString('hex') + '-01'

      const headers = {
        'Content-Type': 'application/json;charset=utf-8',
        token: session, Authorization: `Bearer ${session}`,
        traceparent, ChatId: chatId, MsgId: msgId, TurnId: msgId,
        'x-session-affinity': `ses_${crypto.createHash('sha256').update(chatId).digest('hex').slice(0, 24)}`,
        InvokeOrigin: 'user', 'X-Loomy-Request-Purpose': 'chat.message',
        'loomy-version': CLIENT_VERSION, Accept: 'text/event-stream',
      }

      // OpenAI chat/completions compatible body
      const body = { ...bodyObj, stream: true }
      body.messages = (bodyObj.messages || []).map((m) => {
        const c = m.content
        const flat = typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => typeof p === 'string' ? p : p?.text || '').join('\n') : ''
        return { ...m, role: m.role === 'developer' ? 'system' : m.role, content: flat }
      })
      delete body.max_completion_tokens
      const maxTok = bodyObj.max_tokens || bodyObj.max_completion_tokens
      if (maxTok) body.max_tokens = maxTok

      const res = await fetch(`${MODEL_BASE}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal })
      if (!res.ok) {
        const t = await res.text()
        throw new Error(`Loomy 上游失败 HTTP ${res.status}: ${t.slice(0, 200)}`)
      }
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

  function fmt(n) { return typeof n === 'number' ? (Number.isInteger(n) ? String(n) : n.toFixed(2)) : '—' }
}
