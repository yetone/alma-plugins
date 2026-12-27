// MiniMax Code adapter for ai-model-hub.
// OAuth 2.0 Device Authorization Grant (RFC 8628 + S256 PKCE) + Anthropic Messages API.
import crypto from 'node:crypto'

const md5Hex = (t) => crypto.createHash('md5').update(t).digest('hex')
const SIGN_SALT = 'I*7Cf%WZ#S&%1RlZJ&C2'
const SIGN_VER = '0.8.8'

export function createMinimaxAdapter({ region, providerId, name, deps }) {
  const { store } = deps
  const platKey = `mm-${region}`
  const getCred = () => store.getPlatformData(platKey)
  const setCred = (v) => { store.setPlatformData(platKey, v); clearCaches() }

  const accountOrigin = region === 'global' ? 'https://account.minimax.io' : 'https://account.minimax.cn'
  const agentBase = region === 'global' ? 'https://agent.minimax.io/mavis/api/v1' : 'https://agent.minimax.cn/mavis/api/v1'
  const cloudBase = `${accountOrigin.includes('minimax.io') ? 'https://agent.minimax.io' : 'https://agent.minimax.cn'}/minimax-cloud/api/v1`
  const CLIENT_ID = 'mcode-public'
  const SCOPE = 'agent.default'
  const AUDIENCE = 'agent-backend'

  let catalogCache = { at: 0, models: [] }
  let balCache = { at: 0, value: null }
  let signinCache = { at: 0, value: null }
  const oauthSessions = new Map()
  const inflightRefresh = { p: null }

  function clearCaches() { catalogCache.at = 0; balCache.at = 0; signinCache.at = 0 }
  const fmt = (n) => Number(n.toFixed(2)).toString()

  function b64url(buf) { return Buffer.from(buf).toString('base64url') }
  function pkce() {
    const verifier = b64url(crypto.randomBytes(48))
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest())
    return { verifier, challenge }
  }

  async function postForm(url, params) {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(30000),
    })
    const txt = await r.text()
    let j = null
    try { j = JSON.parse(txt) } catch {}
    return { status: r.status, json: j, raw: txt.slice(0, 200) }
  }

  async function ensureCred() {
    const c = getCred()
    if (!c?.accessToken) throw new Error('尚未登录')
    const expiresAt = Number(c.expiresAtMs) || 0
    if (expiresAt && expiresAt - Date.now() > 120000) return c
    if (!c.refreshToken) { if (expiresAt > Date.now()) return c; throw new Error('登录过期') }
    if (inflightRefresh.p) return inflightRefresh.p
    inflightRefresh.p = (async () => {
      try {
        const r = await postForm(`${accountOrigin}/oauth2/token`, {
          grant_type: 'refresh_token', refresh_token: c.refreshToken,
          client_id: CLIENT_ID, scope: SCOPE, audience: AUDIENCE,
        })
        if (r.status !== 200 || !r.json?.access_token) throw new Error(`刷新令牌失败: ${r.json?.error_description || r.json?.error || r.raw}`)
        const next = {
          ...c,
          accessToken: r.json.access_token,
          refreshToken: r.json.refresh_token || c.refreshToken,
          expiresAtMs: Date.now() + (Number(r.json.expires_in) || 3600) * 1000,
        }
        store.setPlatformData(platKey, next)
        return next
      } finally { inflightRefresh.p = null }
    })()
    return inflightRefresh.p
  }

  const inflightInfo = { p: null }
  async function ensureUserInfo(force = false) {
    const c = getCred()
    if (c?.realUserId && !force) return c
    if (inflightInfo.p && !force) return inflightInfo.p
    inflightInfo.p = (async () => {
      try {
        const cur = await ensureCred()
        const r = await fetch(`${agentBaseOrigin()}/v1/api/user/info?device_platform=web&biz_id=3`, {
          headers: { Authorization: `Bearer ${cur.accessToken}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(12000),
        })
        const j = await r.json().catch(() => null)
        const ui = j?.data?.userInfo || j?.userInfo || {}
        const uid = String(ui.userID || '').trim()
        const realUid = String(ui.realUserID || '').trim()
        const upd = { ...cur, ...(uid ? { userId: uid } : {}), ...(realUid && realUid !== '0' ? { realUserId: realUid } : {}), ...(ui.name ? { nickname: ui.name } : {}) }
        if (upd.realUserId || upd.userId) store.setPlatformData(platKey, upd)
        return upd
      } finally { inflightInfo.p = null }
    })()
    return inflightInfo.p
  }

  function agentBaseOrigin() {
    return region === 'global' ? 'https://agent.minimax.io' : 'https://agent.minimax.cn'
  }

  // Signed official-client request for signin endpoints (unsigned requests return a fake success without crediting points!)
  async function signedSigninReq(method, apiPath) {
    const c = await ensureCred()
    const info = (c.realUserId || c.userId) ? c : await ensureUserInfo(true)
    const userId = String(info.realUserId || info.userId || '').trim()
    if (!userId) throw new Error('缺少 user_id（官方签到签名必需），请重新登录 MiniMax')

    const nowMs = Date.now()
    const tzoff = -new Date(nowMs).getTimezoneOffset() * 60
    const lang = region === 'global' ? 'en' : 'zh'
    const tzName = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
    const url = new URL(`${agentBaseOrigin()}${apiPath}`)
    url.search = new URLSearchParams({
      device_platform: 'web', biz_id: '3', app_id: '3001', version_code: '22201', is_desktop: '1',
      desktop_version: SIGN_VER, unix: String(nowMs), timezone_offset: String(tzoff),
      sys_language: lang, lang, device_id: '0', os_name: process.platform, browser_name: 'mcode',
      user_id: userId, client: 'mcode', timezone_id: tzName,
    }).toString()

    const rawBody = method === 'POST' ? '{}' : ''
    const yyBody = '{}'
    const sec = Math.floor(nowMs / 1000)
    const pathWithSearch = `${url.pathname}${url.search}`
    const yy = md5Hex(`${encodeURIComponent(pathWithSearch)}_${yyBody}${md5Hex(String(nowMs))}ooui`)
    const sig = md5Hex(`${sec}${SIGN_SALT}${rawBody}`)

    const r = await fetch(url.toString(), {
      method,
      headers: {
        Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'MiniMaxCode',
        Authorization: `Bearer ${c.accessToken}`, yy, 'x-timestamp': String(sec), 'x-signature': sig,
      },
      ...(method === 'POST' ? { body: rawBody } : {}),
      signal: AbortSignal.timeout(30000),
    })
    const j = await r.json().catch(() => null)
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    if (j?.base_resp && j.base_resp.status_code !== 0) throw new Error(j.base_resp.status_msg || `上游错误 ${j.base_resp.status_code}`)
    return j
  }

  async function cloudReq(method, apiPath) {
    // credit/details works with plain Bearer; signin endpoints must use signedSigninReq
    const cred = await ensureCred()
    const sep = apiPath.includes('?') ? '&' : '?'
    const url = `${cloudBase}${apiPath}${sep}timezone_id=Asia%2FShanghai`
    const r = await fetch(url, {
      method,
      headers: { Accept: 'application/json', ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${cred.accessToken}` },
      ...(method === 'POST' ? { body: '{}' } : {}),
      signal: AbortSignal.timeout(30000),
    })
    const j = await r.json().catch(() => null)
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    if (j?.base_resp && j.base_resp.status_code !== 0) throw new Error(j.base_resp.status_msg || `上游错误 ${j.base_resp.status_code}`)
    return j
  }

  // OpenAI chat -> Anthropic Messages body
  function textOf(c) {
    if (typeof c === 'string') return c
    if (Array.isArray(c)) return c.map((p) => typeof p === 'string' ? p : (p?.type === 'text' || !p?.type ? p?.text || '' : '')).join('')
    return ''
  }
  function buildAnthropicBody(bodyObj) {
    const model = bodyObj.model
    const maxTokens = Math.max(16, Math.floor(bodyObj.max_tokens || bodyObj.max_completion_tokens || 4096))
    const sysParts = []
    const out = []
    const append = (role, blocks) => {
      if (!blocks.length) return
      if (out.length && out[out.length - 1].role === role) { out[out.length - 1].content.push(...blocks); return }
      out.push({ role, content: blocks })
    }
    for (const m of bodyObj.messages || []) {
      if (m.role === 'system' || m.role === 'developer') { sysParts.push(textOf(m.content)); continue }
      if (m.role === 'user') { const t = textOf(m.content); if (t) append('user', [{ type: 'text', text: t }]); continue }
      if (m.role === 'assistant') {
        const blocks = []
        const t = textOf(m.content)
        if (t) blocks.push({ type: 'text', text: t })
        if (Array.isArray(m.tool_calls)) for (const tc of m.tool_calls) {
          let args = {}
          try { args = JSON.parse(tc.function?.arguments || '{}') } catch {}
          blocks.push({ type: 'tool_use', id: tc.id || '', name: tc.function?.name || '', input: args })
        }
        append('assistant', blocks)
        continue
      }
      if (m.role === 'tool') append('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id || '', content: textOf(m.content) }])
    }
    const req = { model, max_tokens: maxTokens, messages: out, stream: true }
    if (sysParts.length) req.system = sysParts.join('\n\n')
    if (typeof bodyObj.temperature === 'number') req.temperature = bodyObj.temperature
    if (typeof bodyObj.top_p === 'number') req.top_p = bodyObj.top_p
    if (Array.isArray(bodyObj.tools) && bodyObj.tools.length) {
      req.tools = bodyObj.tools.filter((t) => t?.function?.name).map((t) => ({
        name: t.function.name, description: t.function.description || '', input_schema: t.function.parameters || { type: 'object', properties: {} },
      }))
      if (req.tools.length && bodyObj.tool_choice !== undefined) {
        const tc = bodyObj.tool_choice
        if (tc === 'auto' || tc === 'none') req.tool_choice = { type: tc }
        else if (tc === 'required') req.tool_choice = { type: 'any' }
        else if (typeof tc === 'object' && tc.function?.name) req.tool_choice = { type: 'tool', name: tc.function.name }
      }
    }
    return req
  }

  function mapStopReason(r, sawTool) {
    if (r === 'max_tokens') return 'length'
    if (r === 'tool_use' || sawTool) return 'tool_calls'
    return 'stop'
  }

  return {
    key: platKey,
    providerId,
    name,
    unit: '积分',

    isSignedIn() { return !!getCred()?.accessToken },
    async credits(force) {
      if (!getCred()) return null
      if (!force && balCache.value !== null && Date.now() - balCache.at < 5 * 60 * 1000) return balCache.value
      const j = await cloudReq('GET', '/credit/details')
      const details = j?.data?.details || j?.details || []
      let rem = 0
      for (const d of details) rem += parseFloat(String(d.remaining_amount ?? 0)) || 0
      balCache = { at: Date.now(), value: rem }
      return rem
    },
    async checkin(force) {
      if (!getCred()) return { claimable: false, label: '领取今日积分' }
      if (!force && signinCache.value && Date.now() - signinCache.at < 60 * 1000) return signinCache.value
      const j = await signedSigninReq('GET', '/minimax-cloud/api/v1/signin/status')
      const days = j?.data?.days || []
      const today = days.find((d) => d.is_today)
      // Official enum: Upcoming=1, Claimable=2, Claimed=3, Disabled=4; claimable if any day is status===2
      const claimable = days.some((d) => d.status === 2)
      const pts = today?.points || 400
      const out = { claimable, label: claimable ? `领取今日签到积分（+${pts} 积分）` : '领取今日积分' }
      signinCache = { at: Date.now(), value: out }
      return out
    },
    async claim() {
      clearCaches()
      // Pre-check status to avoid pointless calls
      const beforeJ = await signedSigninReq('GET', '/minimax-cloud/api/v1/signin/status')
      const beforeDays = beforeJ?.data?.days || []
      const claimableBefore = beforeDays.some((d) => d.status === 2)
      if (!claimableBefore) {
        const bal = await this.credits(true)
        return { message: `${name}：今日已领取过，余额 ${fmt(bal || 0)}` }
      }
      const todayPts = beforeDays.find((d) => d.is_today)?.points || 400
      await signedSigninReq('POST', '/minimax-cloud/api/v1/signin/claim')
      clearCaches()
      // Verify it actually landed on the account (guards against upstream fake-success)
      const afterJ = await signedSigninReq('GET', '/minimax-cloud/api/v1/signin/status')
      const afterDays = afterJ?.data?.days || []
      const stillClaimable = afterDays.some((d) => d.status === 2)
      if (stillClaimable) throw new Error('上游未确认签到到账，请稍后重试（或手动到 MiniMax Code 内签到）')
      const bal = await this.credits(true)
      return { message: `${name}：签到成功 +${fmt(todayPts)} 积分，余额 ${fmt(bal || 0)}` }
    },

    loginChoices() {
      return [{ value: 'mm-oauth', label: `${region === 'cn' ? '国内版' : '国际版'}（浏览器授权）`, description: '标准 OAuth 设备码授权，打开链接确认即可' }]
    },
    async loginStart() {
      const { verifier, challenge } = pkce()
      const r = await postForm(`${accountOrigin}/oauth2/device/code`, {
        client_id: CLIENT_ID, scope: SCOPE, audience: AUDIENCE,
        code_challenge: challenge, code_challenge_method: 'S256',
      })
      if (r.status !== 200 || !r.json?.device_code) throw new Error(`申请授权码失败: ${r.json?.error_description || r.raw}`)
      const d = r.json
      const loginId = 'mmd_' + crypto.randomBytes(10).toString('hex')
      oauthSessions.set(loginId, {
        deviceCode: d.device_code, verifier, interval: Number(d.interval) || 3,
        expiresAt: Date.now() + (Number(d.expires_in) || 300) * 1000, nextPollAt: 0,
      })
      return { loginId, verificationUri: d.verification_uri_complete || d.verification_uri, message: `已打开 MiniMax 授权页，请在浏览器确认授权（${d.user_code ? '验证码 ' + d.user_code + '，已尽量带入' : '有效期约 5 分钟'}）。` }
    },
    async loginPoll(loginId) {
      const s = oauthSessions.get(loginId)
      if (!s) return { done: true, error: '登录会话不存在' }
      if (Date.now() > s.expiresAt) { oauthSessions.delete(loginId); return { done: true, error: '授权超时（5 分钟），请重新登录' } }
      if (Date.now() < s.nextPollAt) return { done: false }
      s.nextPollAt = Date.now() + s.interval * 1000
      try {
        const r = await postForm(`${accountOrigin}/oauth2/token`, {
          client_id: CLIENT_ID, device_code: s.deviceCode,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code', code_verifier: s.verifier,
        })
        if (r.status === 200 && r.json?.access_token) {
          setCred({
            accessToken: r.json.access_token, refreshToken: r.json.refresh_token || '',
            expiresAtMs: Date.now() + (Number(r.json.expires_in) || 3600) * 1000,
          })
          oauthSessions.delete(loginId)
          try { await ensureUserInfo(true) } catch {}
          return { done: true, message: 'MiniMax 授权登录成功' }
        }
        const err = r.json?.error || ''
        if (err === 'slow_down') { s.interval += 5; s.nextPollAt = Date.now() + s.interval * 1000; return { done: false } }
        if (err === 'expired_token' || err === 'access_denied') {
          oauthSessions.delete(loginId)
          return { done: true, error: err === 'expired_token' ? '授权码已过期' : '授权被拒绝' }
        }
        return { done: false }
      } catch { return { done: false } }
    },
    async logout() { store.removePlatformData(platKey); clearCaches() },

    async models() {
      if (catalogCache.models.length && Date.now() - catalogCache.at < 30 * 60 * 1000) return catalogCache.models
      const cred = await ensureCred()
      const r = await fetch(`${agentBase}/models`, { headers: { Authorization: `Bearer ${cred.accessToken}` }, signal: AbortSignal.timeout(20000) })
      if (!r.ok) throw new Error(`MiniMax 模型目录 HTTP ${r.status}`)
      const j = await r.json()
      const out = []
      const seen = new Set()
      for (const p of j.providers || []) {
        const cfgModels = p.config?.models || {}
        for (const id of Object.keys(cfgModels).sort()) {
          if (!id || seen.has(id)) continue
          seen.add(id)
          const m = cfgModels[id] || {}
          out.push({
            id, name: m.name || id,
            ...(m.limit?.context ? { contextWindow: m.limit.context } : {}),
            ...(m.limit?.output ? { maxOutputTokens: m.limit.output } : {}),
            capabilities: { streaming: true, functionCalling: m.tool_call !== false, vision: false, reasoning: !!m.reasoning },
          })
        }
      }
      for (const m of j.models || []) {
        if (m.id && !seen.has(m.id)) { seen.add(m.id); out.push({ id: m.id, name: m.name || m.id, capabilities: { streaming: true, functionCalling: true, vision: false, reasoning: false } }) }
      }
      catalogCache = { at: Date.now(), models: out }
      return out
    },

    async *chatSSE(bodyObj, signal) {
      const reqBody = buildAnthropicBody(bodyObj)
      const model = reqBody.model
      let res = await fetch(`${agentBase}/llm/v1/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${(await ensureCred()).accessToken}`, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify(reqBody), signal,
      })
      if (res.status === 401) {
        store.setPlatformData(platKey, { ...getCred(), expiresAtMs: 0 })
        res = await fetch(`${agentBase}/llm/v1/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${(await ensureCred()).accessToken}`, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify(reqBody), signal,
        })
      }
      if (!res.ok) throw new Error(`MiniMax 上游失败 HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)

      const id = 'chatcmpl-mm-' + crypto.randomBytes(8).toString('hex')
      const created = Math.floor(Date.now() / 1000)
      const mk = (delta, finish, usage) => {
        const obj = { id, object: 'chat.completion.chunk', created, model, choices: usage ? [] : [{ index: 0, delta, finish_reason: finish }] }
        if (usage) obj.usage = usage
        return `data: ${JSON.stringify(obj)}\n\n`
      }
      yield mk({ role: 'assistant', content: '' }, null)

      const decoder = new TextDecoder()
      let buf = ''
      const toolIdx = new Map()
      let nextTool = 0
      let stopReason = ''
      let sawTool = false
      let inputTokens = 0, outputTokens = 0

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
          let ev
          try { ev = JSON.parse(p) } catch { continue }
          if (ev.type === 'message_start' && ev.message?.usage) inputTokens = ev.message.usage.input_tokens || inputTokens
          else if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
            toolIdx.set(ev.index, nextTool)
            sawTool = true
            yield mk({ tool_calls: [{ index: nextTool, id: ev.content_block.id || '', type: 'function', function: { name: ev.content_block.name || '', arguments: '' } }] }, null)
            nextTool++
          } else if (ev.type === 'content_block_delta') {
            if (ev.delta?.type === 'text_delta' && ev.delta.text) yield mk({ content: ev.delta.text }, null)
            else if (ev.delta?.type === 'input_json_delta') {
              const idx = toolIdx.has(ev.index) ? toolIdx.get(ev.index) : 0
              yield mk({ tool_calls: [{ index: idx, function: { arguments: ev.delta.partial_json || '' } }] }, null)
            } else if (ev.delta?.type === 'thinking_delta' && ev.delta.thinking) {
              yield mk({ reasoning_content: ev.delta.thinking }, null)
            }
          } else if (ev.type === 'message_delta') {
            if (ev.delta?.stop_reason) stopReason = ev.delta.stop_reason
            if (ev.usage?.output_tokens) outputTokens = ev.usage.output_tokens
          } else if (ev.type === 'error') {
            throw new Error(`MiniMax 流内错误: ${ev.error?.message || '未知错误'}`)
          }
        }
      }
      yield mk({}, mapStopReason(stopReason, sawTool))
      yield `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [], usage: { prompt_tokens: inputTokens, completion_tokens: outputTokens, total_tokens: inputTokens + outputTokens } })}\n\n`
      yield 'data: [DONE]\n\n'
    },
  }
}
