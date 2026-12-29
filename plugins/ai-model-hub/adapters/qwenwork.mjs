// 千问办公 (QwenWork) adapter for ai-model-hub.
// Login: PKCE device flow (gateway /device/selectAccounts -> poll).
// Chat: MaaS session broker (T1 -> desktop-sessions -> T2 + base_url), then OpenAI chat/completions (or anthropic/messages).
// Credits: GET /api/v1/adapter/user/wallets (daily/monthly/longterm total_balance). No daily check-in.
import crypto from 'node:crypto'

const PRODUCTS = {
  cn: {
    site: 'cn', displayName: '千问办公', origin: 'https://qwenwork.cn', gateway: 'https://gateway.qwenwork.cn',
    clientId: 'e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb', redirectUri: 'qwenwork-cn://', clientVersion: '2.9.1',
    userAgent: 'QwenWork/2.9.1 (Windows; x64)',
  },
  intl: {
    site: 'intl', displayName: '千问办公 (国际版)', origin: 'https://qwenwork.ai', gateway: 'https://gateway.qwenwork.ai',
    clientId: 'cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a', redirectUri: 'qwenwork://', clientVersion: '2.9.1',
    userAgent: 'QwenWork/2.9.1 (Windows; x64)',
  },
}

const FALLBACK_MODELS = [
  { id: 'flash', name: '标准', protocol: 'openai/chat-completions', rateMultiplier: 0, supportsImage: true, supportsReasoning: true, contextWindow: 1000000 },
  { id: 'pro', name: '高级', protocol: 'openai/chat-completions', rateMultiplier: 1, supportsImage: false, supportsReasoning: true, contextWindow: 1000000 },
  { id: 'qwen4-max', name: 'Qwen4-Max', protocol: 'anthropic/messages', rateMultiplier: 1.6, supportsImage: true, supportsReasoning: true, contextWindow: 1000000 },
  { id: 'qwen3.8-flash', name: 'Qwen3.8-Flash', protocol: 'openai/chat-completions', rateMultiplier: 0.1, supportsImage: true, supportsReasoning: true, contextWindow: 1000000 },
  { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', protocol: 'openai/chat-completions', rateMultiplier: 0.1, supportsImage: true, supportsReasoning: true, contextWindow: 1000000 },
  { id: 'glm-5.4', name: 'GLM-5.4', protocol: 'openai/chat-completions', rateMultiplier: 1.2, supportsImage: false, supportsReasoning: true, contextWindow: 1000000 },
  { id: 'kimi-k3.1-pro', name: 'Kimi-K3.1-Pro', protocol: 'openai/chat-completions', rateMultiplier: 2.4, supportsImage: true, supportsReasoning: true, contextWindow: 1000000 },
]

export function createQwenworkAdapter({ deps, site = 'cn', providerId = 'qwenwork', name = '千问办公' }) {
  const { store } = deps
  const P = PRODUCTS[site]
  const KEY = site === 'intl' ? 'qwenwork-intl' : 'qwenwork'
  const getRec = () => store.getPlatformData(KEY)
  const saveRec = (v) => { store.setPlatformData(KEY, v); clearCaches() }
  let catalogCache = { at: 0, models: [] }
  let balCache = { at: 0, value: null }
  let maasCache = null // { accessToken, baseUrl, sessionId, expiresAtMs, ttlMs, mintedAtMs }
  const loginFlows = new Map()

  function clearCaches() { catalogCache.at = 0; balCache.at = 0; maasCache = null }

  function jwtPayload(token) {
    try { return JSON.parse(Buffer.from(String(token).split('.')[1] || '', 'base64url').toString('utf8')) } catch { return {} }
  }
  const gwHeaders = (rec, extra = {}) => ({
    Authorization: 'Bearer ' + rec.access_token, 'User-Agent': P.userAgent,
    'x-client-source': 'desktop', 'x-mule-language': 'zh-CN', 'Content-Type': 'application/json', ...extra,
  })

  // ---------------- login: PKCE device flow ----------------
  async function loginStart() {
    const verifier = crypto.randomBytes(48).toString('base64url')
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
    const nonce = crypto.randomUUID()
    const machineId = getRec()?.login_device_id || crypto.randomUUID()
    const qs = new URLSearchParams({
      challenge, challenge_method: 'S256', nonce, machine_id: machineId, client_id: P.clientId, redirect_uri: P.redirectUri,
    })
    const url = `${P.gateway}/device/selectAccounts?${qs.toString()}`
    const flowId = 'qw' + crypto.randomBytes(8).toString('hex')
    loginFlows.set(flowId, { nonce, verifier, challenge, machineId, expiresAt: Date.now() + 5 * 60 * 1000 })
    setTimeout(() => loginFlows.delete(flowId), 6 * 60 * 1000).unref?.()
    return {
      ok: true, loginId: flowId, verificationUri: url,
      message: '已打开千问办公授权页，请在浏览器完成登录授权。', pollIntervalMs: 2000,
    }
  }
  async function loginPoll(loginId) {
    const flow = loginFlows.get(String(loginId || ''))
    if (!flow) return { done: true, error: '千问办公登录会话已过期，请重新发起登录' }
    if (Date.now() > flow.expiresAt) { loginFlows.delete(loginId); return { done: true, error: '千问办公授权已超时，请重新登录' } }
    const qs = new URLSearchParams({ nonce: flow.nonce, verifier: flow.verifier, challenge_method: 'S256' })
    let r
    try {
      r = await fetch(`${P.gateway}/api/v1/deviceToken/poll?${qs.toString()}`, {
        method: 'GET', headers: { Accept: 'application/json', 'User-Agent': P.userAgent }, signal: AbortSignal.timeout(15000),
      })
    } catch { return { done: false } }
    if (r.status === 404) return { done: false }
    if (r.status === 405) {
      // fallback POST
      try {
        r = await fetch(`${P.gateway}/api/v1/deviceToken/poll`, {
          method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': P.userAgent },
          body: JSON.stringify({ nonce: flow.nonce, verifier: flow.verifier, challenge_method: 'S256' }), signal: AbortSignal.timeout(15000),
        })
      } catch { return { done: false } }
      if (r.status === 404) return { done: false }
    }
    if (r.status >= 500 || r.status === 429) return { done: false }
    if (r.status !== 200) { loginFlows.delete(loginId); return { done: true, error: `千问办公授权轮询失败（HTTP ${r.status}）` } }
    let body = null
    try { body = await r.json() } catch { return { done: false } }
    if (!body) return { done: false }
    const inner = body.data && typeof body.data === 'object' ? body.data : undefined
    const src = inner ? [inner, body] : [body]
    const pick = (...keys) => { for (const s of src) for (const k of keys) if (typeof s[k] === 'string' && s[k].trim()) return s[k].trim(); return undefined }
    const token = pick('token', 'device_token', 'access_token')
    if (!token) {
      const err = String(pick('error', 'code', 'status') || '').toLowerCase()
      if (['access_denied', 'expired_token', 'expired', 'denied', 'rejected', 'authorization_failed'].some((k) => err.includes(k))) {
        loginFlows.delete(loginId)
        return { done: true, error: '千问办公授权被拒绝或已过期' }
      }
      return { done: false }
    }
    const claims = jwtPayload(token)
    const refreshToken = pick('refresh_token', 'refreshToken') || ''
    const expIn = Number(pick('expires_in') || 0)
    const expiresAt = Number(pick('expires_at') || 0) || (expIn ? Date.now() + expIn * 1000 : (claims.exp ? claims.exp * 1000 : Date.now() + 3600000))
    const userId = pick('user_id', 'userId') || claims.user_id || claims.sub || ''
    const nickname = pick('user_name', 'username', 'nickname', 'name') || claims.username || claims.name || ''
    const orgId = pick('biz_org_id', 'org_id') || claims.biz_org_id || claims.org_id || ''
    const teamId = pick('team_id') || claims.team_id || ''
    const target = (pick('target', 'accountTarget') === 'biz' || orgId || teamId) ? 'biz' : 'c'
    const rec = {
      access_token: token, refresh_token: refreshToken, expires_at: expiresAt, client_id: P.clientId, redirect_uri: P.redirectUri,
      site: P.site, login_device_id: flow.machineId, user_id: String(userId), nickname: String(nickname), target,
      ...(teamId ? { team_id: String(teamId) } : {}), savedAt: Date.now(),
    }
    loginFlows.delete(loginId)
    saveRec(rec)
    return { done: true, message: `千问办公登录成功${rec.nickname ? `（${rec.nickname}）` : ''}` }
  }

  async function refreshIfNeeded() {
    let rec = getRec()
    if (!rec?.access_token) return null
    if (rec.expires_at && Date.now() < rec.expires_at - 60000) return rec
    if (!rec.refresh_token) return rec
    try {
      const base = rec.target === 'biz'
        ? (rec.team_id ? { refresh_token: rec.refresh_token, target: 'biz', team_id: rec.team_id } : { refresh_token: rec.refresh_token })
        : { refresh_token: rec.refresh_token, target: 'c' }
      const body = { ...base, client_id: P.clientId, redirect_uri: P.redirectUri }
      const r = await fetch(`${P.gateway}/api/v1/deviceToken/refresh`, {
        method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': P.userAgent },
        body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
      })
      if (!r.ok) return rec
      const j = await r.json().catch(() => null)
      const inner = j?.data && typeof j.data === 'object' ? j.data : undefined
      const src = inner ? [inner, j] : [j]
      const pick = (...keys) => { for (const s of src) for (const k of keys) if (typeof s?.[k] === 'string' && s[k].trim()) return s[k].trim(); return undefined }
      const nt = pick('device_token', 'token', 'access_token')
      if (!nt) return rec
      const claims = jwtPayload(nt)
      const expIn = Number(pick('expires_in') || 0)
      const next = { ...rec, access_token: nt, refresh_token: pick('refresh_token', 'refreshToken') || rec.refresh_token, expires_at: expIn ? Date.now() + expIn * 1000 : (claims.exp ? claims.exp * 1000 : Date.now() + 3600000) }
      saveRec(next)
      return next
    } catch { return rec }
  }

  // ---------------- MaaS session broker ----------------
  async function resolveMaas(rec) {
    if (maasCache && Date.now() < maasCache.mintedAtMs + maasCache.ttlMs / 2) return maasCache
    const sessionId = maasCache?.sessionId || crypto.randomUUID()
    const r = await fetch(`${P.gateway}/api/desktop-sessions`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + rec.access_token, 'Content-Type': 'application/json', Accept: 'application/json', 'x-mm-client-request-source': 'qwenwork_desktop', 'User-Agent': P.userAgent },
      body: JSON.stringify({ session_id: sessionId, client_type: 'desktop', client_version: P.clientVersion }),
      signal: AbortSignal.timeout(30000),
    })
    if (!r.ok) { const t = await r.text().catch(() => ''); throw new Error(`千问办公 MaaS 会话创建失败（HTTP ${r.status}）：${t.slice(0, 200)}`) }
    const j = await r.json().catch(() => null)
    const f = (k) => (j && j[k] !== undefined && j[k] !== null) ? j[k] : j?.data?.[k]
    const accessToken = f('access_token'), baseUrlRaw = f('base_url')
    if (!accessToken || !baseUrlRaw) throw new Error('千问办公 MaaS 会话响应缺少 access_token / base_url')
    const baseUrl = String(baseUrlRaw).replace(/\/+$/, '').replace(/\/v1$/, '')
    const ttlMs = Number(f('ttl_ms')) || 3600000
    const expiresAtMs = Number(f('expires_at_ms')) || (Date.now() + ttlMs)
    maasCache = { accessToken, baseUrl, sessionId: f('session_id') || sessionId, ttlMs, expiresAtMs, mintedAtMs: Date.now() }
    return maasCache
  }

  function maasHeaders(session, extra = {}) {
    return {
      Authorization: 'Bearer ' + session.accessToken, 'Content-Type': 'application/json', Accept: 'text/event-stream',
      'x-session-id': session.sessionId, 'x-mm-client-request-id': crypto.randomUUID(),
      'x-mm-client-trace-id': crypto.randomUUID().replaceAll('-', ''),
      'x-mm-client-request-source': 'qwenwork_desktop', 'x-mm-device-type': 'windows', 'User-Agent': P.userAgent, ...extra,
    }
  }

  // ---------------- catalog / credits ----------------
  async function fetchCatalog(rec) {
    const r = await fetch(`${P.gateway}/api/desktop/chat-modes`, { headers: gwHeaders(rec), signal: AbortSignal.timeout(20000) })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const j = await r.json().catch(() => null)
    const data = j?.data && typeof j.data === 'object' ? j.data : undefined
    const catalog = j?.catalog ?? data?.catalog
    const entries = []
    const pushEntry = (e) => { if (e && typeof e === 'object') entries.push(e) }
    if (Array.isArray(catalog)) catalog.forEach(pushEntry)
    else if (catalog && typeof catalog === 'object') { for (const v of Object.values(catalog)) { if (Array.isArray(v)) v.forEach(pushEntry); else pushEntry(v) } }
    const out = []
    const seen = new Set()
    for (const e of entries) {
      if (e.enable === false || e.enabled === false || e.source === 'user') continue
      const id = typeof e.key === 'string' && e.key ? e.key : ''
      if (!id || seen.has(id)) continue
      seen.add(id)
      const dn = e.i18n?.display_name
      const displayName = (dn ? (dn.zh || dn.en) : undefined) || e.display_name || id
      const proto = (e.protocol === 'gemini' || e.default_protocol === 'gemini') ? 'gemini'
        : (e.format === 'anthropic/messages' ? 'anthropic/messages' : e.format === 'openai/responses' ? 'openai/responses' : e.format === 'gemini' ? 'gemini' : 'openai/chat-completions')
      const pf = (typeof e.price_factor === 'number' && e.price_factor >= 0) ? e.price_factor : (typeof e.priceFactor === 'number' ? e.priceFactor : undefined)
      const ctxWin = Number(e.max_input_tokens || e.context_window || e.contextWindow || e.context_config?.['1M']?.token_count) || undefined
      out.push({
        id, name: `${displayName}${pf !== undefined ? `（×${pf}）` : ''}`, protocol: proto,
        contextWindow: ctxWin,
        capabilities: { streaming: true, functionCalling: true, vision: (e.is_vl ?? e.isVl) === true, reasoning: (e.is_reasoning ?? e.isReasoning) === true },
      })
    }
    return out
  }
  async function fetchWallets(rec) {
    const r = await fetch(`${P.gateway}/api/v1/adapter/user/wallets`, { headers: gwHeaders(rec), signal: AbortSignal.timeout(20000) })
    const j = await r.json().catch(() => null)
    if (!r.ok || !j) return null
    const data = j.data && typeof j.data === 'object' ? j.data : j
    const num = (v) => (typeof v === 'number' && Number.isFinite(v)) ? v : 0
    const daily = num(data.daily_credits?.total_balance)
    const monthly = num(data.monthly_credits?.total_balance)
    const longterm = num(data.longterm_credits?.total_balance)
    if (data.daily_credits === undefined && data.monthly_credits === undefined && data.longterm_credits === undefined) return null
    return Math.round((daily + monthly + longterm) * 100) / 100
  }

  // ---------------- task center (the only way to earn credits) ----------------
  // Only task_type === 'REWARD_CLAIM' can be claimed directly. EXECUTION tasks need a real
  // chat in the official client — we never report progress or touch them.
  const TASK_LIST_PATH = '/api/marketing/v1/campaigns/task-center/tasks?include=task-center-presentation&defer_repeat_rewards=true&include_reward_claims=true'
  function taskPoints(t) {
    if (Array.isArray(t?.benefits)) {
      let sum = 0, found = false
      for (const b of t.benefits) { if (b?.benefit_type !== 'POINTS') continue; found = true; if (typeof b.quantity === 'number') sum += b.quantity }
      if (found) return sum
    }
    return typeof t?.points === 'number' ? t.points : 0
  }
  function normTask(t) {
    if (!t || t.task_type !== 'REWARD_CLAIM') return null
    const id = typeof t.task_id === 'string' && t.task_id ? t.task_id : ''
    if (!id) return null
    const title = String(t.task_name || t.name || t.title || id).trim().slice(0, 40)
    const completed = t.status === 'COMPLETED' || t.task_status === 'COMPLETED'
    const enabled = t.task_status === undefined || t.task_status === 'ENABLED'
    const claimable = !completed && enabled && t.can_execute === true && t.sold_out !== true
    return { taskId: id, title, points: taskPoints(t), completed, claimable }
  }
  async function fetchTaskCenter(rec) {
    const r = await fetch(`${P.origin}${TASK_LIST_PATH}`, {
      headers: { Authorization: 'Bearer ' + rec.access_token, 'User-Agent': P.userAgent, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    })
    if (r.status === 401) throw new Error('千问办公任务中心鉴权失效（HTTP 401）')
    if (!r.ok) throw new Error(`任务中心列表请求失败（HTTP ${r.status}）`)
    const j = await r.json().catch(() => null)
    const list = Array.isArray(j?.tasks) ? j.tasks : (Array.isArray(j?.data?.tasks) ? j.data.tasks : [])
    return list.map(normTask).filter(Boolean)
  }

  return {
    key: KEY, providerId, name, unit: '积分',
    isSignedIn: () => !!getRec()?.access_token,

    async credits(force) {
      let rec = await refreshIfNeeded()
      if (!rec) return null
      if (!force && balCache.value !== null && Date.now() - balCache.at < 60 * 1000) return balCache.value
      try {
        const v = await fetchWallets(rec)
        if (v !== null) balCache = { at: Date.now(), value: v }
        return v
      } catch { return null }
    },

    async checkin() {
      const rec = getRec()
      if (!rec?.access_token) return { claimable: false, label: '领取任务中心奖励' }
      try {
        const tasks = await fetchTaskCenter(rec)
        const claimable = tasks.filter((t) => t.claimable)
        if (claimable.length) {
          const pts = claimable.reduce((s, t) => s + t.points, 0)
          return { claimable: true, label: `领取任务中心奖励（${claimable.length} 个可领，+${pts} 积分）` }
        }
        return { claimable: false, label: '任务中心暂无可领奖励（做任务需在官方客户端完成）' }
      } catch (e) {
        return { claimable: false, label: `任务中心（${e?.message || '查询失败'}）` }
      }
    },

    async claim() {
      const rec = getRec()
      if (!rec?.access_token) return { message: '尚未登录千问办公' }
      try {
        const tasks = await fetchTaskCenter(rec)
        const claimable = tasks.filter((t) => t.claimable)
        if (!claimable.length) {
          const execCount = 0 // only REWARD_CLAIM tasks are normalized; nothing claimable
          return { message: '千问办公：任务中心暂无可直接领取的奖励（做任务类需在官方客户端完成对话）' }
        }
        let claimed = 0, earned = 0
        const errs = []
        for (const t of claimable) {
          try {
            const r = await fetch(`${P.origin}/api/marketing/v1/tasks/${encodeURIComponent(t.taskId)}/claim-reward`, {
              method: 'POST',
              headers: { Authorization: 'Bearer ' + rec.access_token, 'User-Agent': P.userAgent, 'X-Marketing-CSRF': '1', 'Content-Type': 'application/json', Accept: 'application/json' },
              body: '{}', signal: AbortSignal.timeout(20000),
            })
            if (r.status === 401) return { message: '千问办公：登录已失效，请重新登录' }
            const body = await r.json().catch(() => null)
            if (!r.ok) { errs.push(`${t.title} HTTP ${r.status}`); continue }
            if (body && typeof body.status === 'string' && body.status !== 'COMPLETED') { errs.push(`${t.title} status=${body.status}`); continue }
            claimed++; earned += t.points
          } catch (e) { errs.push(`${t.title} ${e?.message || e}`) }
        }
        clearCaches()
        const bal = await this.credits(true)
        const base = claimed ? `千问办公：已领取 ${claimed} 个任务奖励 +${earned} 积分，当前余额 ${bal ?? '—'} 积分` : '千问办公：领取未成功'
        return { message: errs.length ? `${base}（${errs.length} 个失败）` : base }
      } catch (e) { return { message: `千问办公：任务中心领取异常（${e?.message || e}）` } }
    },

    loginChoices() {
      return [{ value: 'qwenwork-pkce', label: '浏览器授权登录（千问办公）', description: '打开授权页完成登录（PKCE 设备流程）' }]
    },
    async loginStart() { return loginStart() },
    async loginPoll(loginId) { return loginPoll(loginId) },
    async logout() { store.removePlatformData(KEY); clearCaches(); loginFlows.clear() },

    async models() {
      const rec = getRec()
      if (!rec?.access_token) return []
      if (catalogCache.models.length && Date.now() - catalogCache.at < 5 * 60 * 1000) return catalogCache.models
      try {
        const ms = await fetchCatalog(rec)
        if (ms.length) { catalogCache = { at: Date.now(), models: ms }; return ms }
      } catch {}
      return FALLBACK_MODELS.map((m) => ({ id: m.id, name: `${m.name}${m.rateMultiplier !== undefined ? `（×${m.rateMultiplier}）` : ''}`, contextWindow: m.contextWindow, capabilities: { streaming: true, functionCalling: true, vision: !!m.supportsImage, reasoning: !!m.supportsReasoning }, protocol: m.protocol }))
    },

    async *chatSSE(bodyObj, signal) {
      let rec = await refreshIfNeeded()
      if (!rec?.access_token) throw new Error('尚未登录千问办公')
      const model = String(bodyObj.model || 'flash')
      // find protocol for model
      let proto = 'openai/chat-completions'
      try { const ms = await this.models(); const hit = ms.find((m) => m.id === model); if (hit?.protocol) proto = hit.protocol } catch {}
      const session = await resolveMaas(rec)
      const isAnthropic = proto === 'anthropic/messages'
      const urlPath = isAnthropic ? '/v1/messages' : '/v1/chat/completions'
      const h = maasHeaders(session, isAnthropic ? { 'anthropic-version': '2023-06-01' } : {})

      let payload
      if (isAnthropic) {
        const sysParts = []
        const msgs = []
        for (const m of (bodyObj.messages || [])) {
          if (m.role === 'system' || m.role === 'developer') { sysParts.push(typeof m.content === 'string' ? m.content : (m.content || []).map((p) => p?.text || '').join('\n')); continue }
          msgs.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content })
        }
        payload = { model, max_tokens: Number(bodyObj.max_tokens || bodyObj.max_completion_tokens || 8192), messages: msgs, stream: true }
        if (sysParts.length) payload.system = sysParts.join('\n\n')
        if (Array.isArray(bodyObj.tools) && bodyObj.tools.length) {
          payload.tools = bodyObj.tools.map((t) => { const fn = t.function || t; return { name: fn.name, description: fn.description || '', input_schema: fn.parameters || { type: 'object', properties: {} } } })
        }
      } else {
        payload = { ...bodyObj, model, stream: true, max_tokens: Number(bodyObj.max_tokens || bodyObj.max_completion_tokens || 16384) }
        if (Array.isArray(payload.tools)) payload.tools = payload.tools.map((t) => (t?.type === 'function' ? t : { type: 'function', function: t }))
      }

      const res = await fetch(`${session.baseUrl}${urlPath}`, { method: 'POST', headers: h, body: JSON.stringify(payload), signal })
      if (!res.ok) { const t = await res.text().catch(() => ''); throw new Error(`千问办公上游失败 HTTP ${res.status}：${t.slice(0, 250)}`) }

      const decoder = new TextDecoder()
      let buf = ''
      const id = 'qw-' + crypto.randomUUID()
      const send = (delta, fr) => `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, finish_reason: fr ?? null }] })}\n\n`
      const flushLines = function* (lines) {
        for (const line of lines) {
          const l = line.trim()
          if (!l.startsWith('data:')) continue
          const data = l.slice(5).trim()
          if (!data || data === '[DONE]') continue
          let ev
          try { ev = JSON.parse(data) } catch { continue }
          if (isAnthropic) {
            if (ev.type === 'content_block_delta') {
              const d = ev.delta || {}
              if (typeof d.text === 'string' && d.text) yield send({ content: d.text })
              if (typeof d.thinking === 'string' && d.thinking) yield send({ reasoning_content: d.thinking })
            } else if (ev.type === 'message_stop') yield send({}, 'stop')
            else if (ev.type === 'error') yield `data: ${JSON.stringify({ error: { message: ev.error?.message || '千问办公上游错误', type: 'upstream_error' } })}\n\n`
          } else {
            if (ev.error) { yield `data: ${JSON.stringify({ error: { message: ev.error.message || '千问办公上游错误', type: 'upstream_error' } })}\n\n`; continue }
            const ch = (ev.choices || [])[0]
            if (ch) {
              const d = ch.delta || {}
              if (d.content || d.reasoning_content || d.tool_calls) yield send(d, ch.finish_reason ?? null)
              else if (ch.finish_reason) yield send({}, ch.finish_reason)
            }
          }
        }
      }
      for await (const part of res.body) {
        buf += decoder.decode(part, { stream: true })
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''
        yield* flushLines(lines)
      }
      if (buf.trim()) yield* flushLines([buf])
      yield 'data: [DONE]\n\n'
    },
  }
}
