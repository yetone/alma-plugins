// WorkBuddy adapter (CN / Global) for ai-model-hub.
// Uses the bundled transport.js for upstream headers / body prep / refresh / model catalog.
import crypto from 'node:crypto'

export function createWorkBuddyAdapter({ region, providerId, name, deps }) {
  const { transport, store } = deps
  const { WorkBuddyUpstreamClient, prepareChatBody, forceSystemHead, perturbChannelFingerprints, forceNeutralHead } = transport

  const client = new WorkBuddyUpstreamClient(undefined, { deviceSalt: store.getDeviceSalt() }, {
    cnBase: () => (process.env.WORKBUDDY_CN_BASE || '').trim(),
  })

  const oauthSessions = new Map()
  let catalogCache = { at: 0, models: [] }
  let creditsCache = { at: 0, value: null }
  let checkinCache = { at: 0, value: null }

  const CN_BASE = 'https://www.codebuddy.cn'
  const GLOBAL_BASE = 'https://www.workbuddy.ai'

  function readAccount() { return store.getAccount(region) }
  function saveAccount(acct) { store.setAccount(region, acct); clearCaches() }
  function clearCaches() { creditsCache.at = 0; checkinCache.at = 0; catalogCache.at = 0 }

  const refreshInflight = { p: null }
  async function ensureCred() {
    const acct = readAccount()
    if (!acct) throw new Error('尚未登录')
    const cred = { ...acct }
    const now = Date.now()
    if (cred.expiresAtMs && cred.expiresAtMs - now > 120000) return cred
    if (!cred.refreshToken) { if (cred.expiresAtMs > now) return cred; throw new Error('登录已过期且无刷新令牌') }
    if (refreshInflight.p) return refreshInflight.p
    refreshInflight.p = (async () => {
      try {
        const out = await client.refreshToken(cred)
        const updated = {
          ...cred,
          accessToken: out.accessToken,
          refreshToken: out.refreshToken || cred.refreshToken,
          expiresAtMs: out.expiresInSec ? Date.now() + out.expiresInSec * 1000 : cred.expiresAtMs,
          ...(out.refreshExpiresInSec ? { refreshExpiresAtMs: Date.now() + out.refreshExpiresInSec * 1000 } : {}),
          ...(out.domain ? { domain: out.domain } : {}),
        }
        store.setAccount(region, updated)
        return updated
      } finally { refreshInflight.p = null }
    })()
    try { return await refreshInflight.p } catch (e) {
      if (cred.expiresAtMs > Date.now() + 5000) return cred
      throw e
    }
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

  return {
    key: `wb-${region}`,
    providerId,
    name,
    unit: '积分',

    isSignedIn() { return !!readAccount() },

    async credits(force = false) {
      if (!readAccount()) return null
      if (!force && creditsCache.value !== null && Date.now() - creditsCache.at < 5 * 60 * 1000) return creditsCache.value
      const cred = await ensureCred()
      const c = await client.fetchCredits(cred)
      creditsCache.value = c.total
      creditsCache.at = Date.now()
      return c.total
    },

    async checkin(force = false) {
      if (!readAccount()) return { claimable: false, label: '领取今日积分' }
      if (!force && checkinCache.value && Date.now() - checkinCache.at < 60 * 1000) return checkinCache.value
      const cred = await ensureCred()
      const st = await client.fetchCheckinStatus(cred)
      const out = st.active && !st.todayCheckedIn
        ? { claimable: true, label: `领取今日积分（+${st.dailyCredit} 积分）` }
        : { claimable: false, label: '领取今日积分' }
      checkinCache.value = out
      checkinCache.at = Date.now()
      return out
    },

    async claim() {
      const cred = await ensureCred()
      const st = await client.fetchCheckinStatus(cred)
      if (!st.active) return { message: `${name}：当前无签到活动` }
      if (st.todayCheckedIn) return { message: `${name}：今天已经签到过了` }
      const claim = await client.claimDailyCheckin(cred)
      clearCaches()
      let bal = null
      try { bal = await this.credits(true) } catch {}
      return { message: `${name}：签到成功 +${claim.credit} 积分${bal !== null ? `，余额 ${bal} 积分` : ''}` }
    },

    loginChoices() {
      const opts = []
      if (region === 'global') {
        opts.push({ value: 'wb-workbuddy', label: '国际版（workbuddy.ai）', description: '浏览器授权链接登录' })
        opts.push({ value: 'wb-codebuddy', label: '国际版（codebuddy.ai）', description: '浏览器授权链接登录' })
      } else {
        opts.push({ value: 'wb-cn', label: '国内版（codebuddy.cn）', description: '浏览器授权链接登录' })
      }
      return opts
    },

    async loginStart(method) {
      const base = method === 'wb-codebuddy' ? 'https://www.codebuddy.ai' : region === 'cn' ? CN_BASE : GLOBAL_BASE
      const r = await fetch(`${base}/v2/plugin/auth/state?platform=workbuddy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(30000),
      })
      const doc = await r.json().catch(() => null)
      const d = doc?.data || {}
      const state = d.state || d.State
      if (!state) throw new Error(`申请登录链接失败 (HTTP ${r.status})`)
      const authUrl = d.authUrl || d.auth_url || `${base}/login?state=${encodeURIComponent(state)}`
      const loginId = 'wbo_' + crypto.randomUUID().replaceAll('-', '')
      oauthSessions.set(loginId, { base, state, expiresAt: Date.now() + 10 * 60 * 1000 })
      return { loginId, verificationUri: authUrl, message: '已打开 WorkBuddy 授权页，请在浏览器中登录确认。' }
    },

    async loginPoll(loginId) {
      const s = oauthSessions.get(loginId)
      if (!s) return { done: true, error: '登录会话不存在' }
      if (Date.now() > s.expiresAt) { oauthSessions.delete(loginId); return { done: true, error: '登录超时' } }
      try {
        const r = await fetch(`${s.base}/v2/plugin/auth/token?state=${encodeURIComponent(s.state)}`, { signal: AbortSignal.timeout(30000) })
        const doc = await r.json().catch(() => null)
        if (!doc || (doc.code !== 0 && doc.code !== 200)) return { done: false }
        const d = doc.data || {}
        const accessToken = d.accessToken || d.access_token
        if (!accessToken) return { done: false }
        const refreshToken = d.refreshToken || d.refresh_token || ''
        const expiresAtMs = d.expiresIn ? Date.now() + Number(d.expiresIn) * 1000 : (d.expiresAt ? Number(d.expiresAt) : Date.now() + 3600_000)
        let domain = d.domain || ''
        let uid = ''
        let nickname = ''
        // Fetch profile
        try {
          const pr = await fetch(`${s.base}/v2/plugin/account`, {
            headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', ...(domain ? { 'X-Domain': domain } : {}) },
            signal: AbortSignal.timeout(30000),
          })
          const pj = await pr.json().catch(() => null)
          const p = pj?.data || {}
          uid = p.uid || p.userId || ''
          nickname = p.nickname || ''
          if (!domain) domain = p.domain || ''
        } catch {}
        if (!domain) domain = region === 'cn' ? 'www.codebuddy.cn' : 'www.workbuddy.ai'
        if (!uid) { try { uid = JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString()).sub || '' } catch {} }
        saveAccount({ accessToken, refreshToken, expiresAtMs, domain, uid, nickname })
        oauthSessions.delete(loginId)
        return { done: true, message: `登录成功${nickname ? '：' + nickname : ''}` }
      } catch (e) {
        return { done: false }
      }
    },

    async logout() { store.removeAccount(region); clearCaches() },

    async models() {
      if (!catalogCache.models.length || Date.now() - catalogCache.at > 10 * 60 * 1000) {
        const cred = await ensureCred()
        const cat = await client.fetchModels(cred)
        catalogCache.models = cat?.models ?? []
        catalogCache.at = Date.now()
      }
      return catalogCache.models.map((m) => {
        const effort = Array.isArray(m.reasoning?.supportedEfforts) ? m.reasoning.supportedEfforts : []
        const label = priceLabel(m)
        const caps = {
          streaming: true,
          functionCalling: m.supportsToolCall === true,
          vision: m.supportsImages === true,
          reasoning: effort.length > 0,
        }
        if (effort.length) caps.reasoningLevels = effort
        return {
          id: m.id,
          name: `${m.name || m.id}${label ? `（${label}）` : ''}`,
          ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
          ...(m.maxTokens ? { maxOutputTokens: m.maxTokens } : {}),
          capabilities: caps,
        }
      })
    },

    async *chatSSE(bodyObj, signal) {
      const raw = JSON.stringify(bodyObj)
      const prepared = prepareChatBody(raw, {})
      let cred = await ensureCred()
      const call = (c, b) => client.chatStream(c, b, signal)
      let result = await call(cred, prepared)
      if (!result.ok && result.kind === 'channel_reject') {
        try {
          const forced = forceSystemHead(prepared)
          if (forced !== undefined) { result = await call(cred, forced); if (!result.ok) {} }
          if (!result.ok) {
            const p2 = perturbChannelFingerprints(forced ?? prepared)
            if (p2 !== undefined) result = await call(cred, p2)
          }
          if (!result.ok) {
            const p3 = typeof forceNeutralHead === 'function' ? forceNeutralHead(prepared) : undefined
            if (p3 !== undefined) result = await call(cred, p3)
          }
        } catch {}
      }
      if (!result.ok && result.kind === 'gateway_auth') {
        // Force refresh and retry once
        const acct = readAccount()
        if (acct?.refreshToken) {
          store.setAccount(region, { ...acct, expiresAtMs: 0 })
          cred = await ensureCred()
          result = await call(cred, prepared)
        }
      }
      if (!result.ok) {
        let detail = String(result.message || '').slice(0, 500)
        try { const j = JSON.parse(detail); detail = j?.msg || j?.message || j?.displayMsg || detail } catch {}
        throw new Error(`上游失败 (${result.kind} HTTP ${result.status}): ${detail}`)
      }
      const dec = new TextDecoder()
      let buf = ''
      let sawDone = false
      for await (const chunk of result.response.body) {
        buf += dec.decode(chunk, { stream: true })
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''
        for (const line of lines) {
          if (line.includes('[DONE]')) sawDone = true
          yield (line + '\n')
        }
        // Keep SSE blank lines intact by re-emitting newline at chunk boundary only if lines ended cleanly
      }
      if (buf) yield buf
      if (!sawDone) yield 'data: [DONE]\n\n'
    },
  }
}
