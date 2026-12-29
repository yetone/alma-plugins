// ModelScope (魔搭) adapter for ai-model-hub.
// Login: paste an API key (ms-...). Chat: OpenAI-compatible /v1/chat/completions.
// Credits: magicube balance. Daily check-in: hitting /api/v1/users/login/info grants daily_active magicubes.
const DEFAULT_CN = 'https://www.modelscope.cn'
const DEFAULT_CN_API = 'https://api-inference.modelscope.cn/v1'
const DEFAULT_AI = 'https://www.modelscope.ai'
const DEFAULT_AI_API = 'https://api-inference.modelscope.ai/v1'

export function createModelscopeAdapter({ deps, region = 'cn', providerId = 'modelscope', name = 'ModelScope (魔搭)' }) {
  const { store } = deps
  const KEY = region === 'global' ? 'modelscope-intl' : 'modelscope'
  const SITE = region === 'global' ? DEFAULT_AI : DEFAULT_CN
  const API = region === 'global' ? DEFAULT_AI_API : DEFAULT_CN_API

  const getRec = () => store.getPlatformData(KEY)
  const saveRec = (v) => { store.setPlatformData(KEY, v); clearCaches() }
  let catalogCache = { at: 0, models: [] }
  let balCache = { at: 0, value: null }

  function clearCaches() { catalogCache.at = 0; balCache.at = 0 }

  function apiKey() {
    const rec = getRec()
    return String(rec?.apiKey || rec?.accessToken || rec?.token || '').trim()
  }
  function headers(extra = {}) {
    const k = apiKey()
    return { Authorization: `Bearer ${k}`, Accept: 'application/json', ...extra }
  }

  function utc8Date(ms = Date.now()) {
    const d = new Date(ms + 8 * 3600 * 1000)
    return d.toISOString().slice(0, 10)
  }
  function parseTime(v) {
    if (typeof v === 'number') return v < 1e12 ? v * 1000 : v
    if (typeof v !== 'string' || !v.trim()) return NaN
    const s = /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() + 'T00:00:00+08:00' : v.trim().replace(' ', 'T') + '+08:00'
    return Date.parse(s)
  }
  const DAILY_RULES = new Set(['daily_active', 'aliyun_bindlogin'])
  async function readGrants(sinceDay, untilDay) {
    const out = []
    let readCount = 0
    const seen = new Set()
    for (let page = 1; page <= 20; page++) {
      const r = await fetch(`${SITE}/openapi/v1/magicubes/transactions?page=${page}&page_size=50`, {
        headers: { ...headers(), cookie: 'm_session_id=' + apiKey(), referer: SITE + '/' },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      })
      const j = await r.json().catch(() => null)
      const data = j?.data ?? j?.Data
      const rows = Array.isArray(data?.records) ? data.records : null
      if (!rows) break
      const key = JSON.stringify(rows)
      if (seen.has(key)) break
      seen.add(key)
      for (const row of rows) {
        const t = parseTime(row?.gmt_created)
        if (!Number.isFinite(t)) continue
        const day = utc8Date(t)
        if (day >= sinceDay && day <= untilDay && row?.type === 'EARN') out.push(row)
      }
      readCount += rows.length
      const total = Number(data?.total)
      if (Number.isSafeInteger(total) && total >= 0 && readCount >= total) break
      if (rows.length === 0) break
    }
    return out
  }
  function dailyAmount(grants) {
    let sum = 0
    for (const g of grants) {
      if (typeof g?.rule_key !== 'string' || !DAILY_RULES.has(g.rule_key)) continue
      const n = Number(g.total_amount)
      if (Number.isFinite(n) && n >= 0) sum += n
    }
    return Math.round(sum * 100) / 100
  }
  async function fetchBalance() {
    const k = apiKey()
    if (!k) return null
    const r = await fetch(`${SITE}/openapi/v1/magicubes/balance`, { headers: headers(), signal: AbortSignal.timeout(15000) })
    const j = await r.json().catch(() => null)
    if (!r.ok || !j || j.success === false) return null
    const d = j.data || {}
    const n = typeof d.total_balance === 'number' ? d.total_balance : typeof d.available_balance === 'number' ? d.available_balance : null
    return n === null ? null : Math.round(n * 100) / 100
  }

  function fallbackModels() {
    return [
      { id: 'deepseek-ai/DeepSeek-V4.1-Flash', name: 'DeepSeek-V4.1-Flash', contextWindow: 1000000, capabilities: { streaming: true, functionCalling: true, vision: true, reasoning: true } },
      { id: 'Qwen/Qwen3-Coder-480B-A35B-Instruct', name: 'Qwen3-Coder-480B', contextWindow: 262144, capabilities: { streaming: true, functionCalling: true, vision: false, reasoning: false } },
    ]
  }

  return {
    key: KEY,
    providerId,
    name,
    unit: '魔粒',

    isSignedIn: () => /^ms-[A-Za-z0-9_-]{16,}$/.test(apiKey()) || apiKey().length > 8,

    async credits(force) {
      if (!apiKey()) return null
      if (!force && balCache.value !== null && Date.now() - balCache.at < 60 * 1000) return balCache.value
      try {
        const v = await fetchBalance()
        if (v !== null) balCache = { at: Date.now(), value: v }
        return v
      } catch { return null }
    },

    async checkin(force) {
      if (!apiKey()) return { claimable: false, label: '领取今日登录魔粒' }
      try {
        const day = utc8Date()
        const grants = await readGrants(day, day)
        const hasDaily = grants.some((g) => g.rule_key === 'daily_active')
        const amt = dailyAmount(grants)
        if (hasDaily && amt > 0) return { claimable: false, label: '今日登录魔粒已到账' }
        return { claimable: true, label: '领取今日登录魔粒' }
      } catch (e) {
        return { claimable: false, label: `领取今日登录魔粒（${e?.message || '查询失败'}）` }
      }
    },

    async claim() {
      const k = apiKey()
      if (!k) return { message: '尚未登录 ModelScope' }
      try {
        const day = utc8Date()
        const before = await readGrants(day, day)
        const beforeAmt = dailyAmount(before)
        if (before.some((g) => g.rule_key === 'daily_active') && beforeAmt > 0) {
          return { message: 'ModelScope：今日登录赠送的魔粒已到账' }
        }
        // hitting this endpoint triggers the daily grant
        const r = await fetch(`${SITE}/api/v1/users/login/info`, { headers: { ...headers(), cookie: 'm_session_id=' + k, referer: SITE + '/' }, signal: AbortSignal.timeout(15000) })
        await r.text().catch(() => '')
        const after = await readGrants(day, day)
        const credit = Math.round((dailyAmount(after) - beforeAmt) * 100) / 100
        clearCaches()
        if (credit > 0) {
          const bal = await this.credits(true)
          return { message: `ModelScope：领取成功 +${credit} 魔粒，当前余额 ${bal ?? '—'} 魔粒` }
        }
        return { message: 'ModelScope：今日登录魔粒未新增（可能已到账或活动未开放）' }
      } catch (e) {
        return { message: `ModelScope：领取异常（${e?.message || e}）` }
      }
    },

    loginChoices() {
      const tokenUrl = `${SITE}/my/myaccesstoken`
      return [
        { value: 'modelscope-open', label: '🌐 打开魔搭访问令牌页面（去生成 / 复制 Key）', description: `浏览器打开 ${tokenUrl}，复制 ms-… 后回来粘贴`, url: tokenUrl, then: 'modelscope-key' },
        { value: 'modelscope-key', label: '粘贴 API Key（魔搭控制台生成，形如 ms-…）', description: '在控制台 → 访问令牌 生成后粘贴' },
      ]
    },
    async loginPaste(input) {
      const k = String(input || '').trim()
      if (!k) return { ok: false, error: '请输入 API Key' }
      if (!/^ms-[A-Za-z0-9_-]{8,}$/.test(k) && k.length < 16) return { ok: false, error: 'API Key 格式看起来不对（应以 ms- 开头）' }
      saveRec({ apiKey: k, savedAt: Date.now() })
      // verify by reading balance
      try {
        const b = await fetchBalance()
        if (b === null) return { ok: false, error: '该 API Key 无法读取余额（可能无效）' }
        return { ok: true, message: `ModelScope 登录成功，当前余额 ${b} 魔粒` }
      } catch {
        return { ok: true, message: 'ModelScope API Key 已保存（余额暂未读到）' }
      }
    },
    async logout() { store.removePlatformData(KEY); clearCaches() },

    async models() {
      if (!apiKey()) return []
      if (catalogCache.models.length && Date.now() - catalogCache.at < 10 * 60 * 1000) return catalogCache.models
      try {
        const r = await fetch(`${API}/models`, { headers: headers(), signal: AbortSignal.timeout(15000) })
        const j = await r.json().catch(() => null)
        const arr = Array.isArray(j?.data) ? j.data : (Array.isArray(j) ? j : [])
        const models = []
        for (const m of arr) {
          const id = m?.id
          if (typeof id !== 'string' || !id) continue
          const low = id.toLowerCase()
          const vision = /(vl|vision|-v\b|omni)/.test(low)
          const reasoning = /(thinking|reason|r1\b|qwq)/.test(low)
          models.push({ id, name: id.split('/').pop() || id, capabilities: { streaming: true, functionCalling: true, vision, reasoning } })
        }
        if (!models.length) return fallbackModels()
        catalogCache = { at: Date.now(), models }
        return models
      } catch {
        return fallbackModels()
      }
    },

    async *chatSSE(bodyObj, signal) {
      const k = apiKey()
      if (!k) throw new Error('尚未登录 ModelScope')
      const payload = { ...bodyObj, stream: true }
      // ensure tools are OpenAI-wrapped {type:'function',function:{...}}
      if (Array.isArray(payload.tools)) {
        payload.tools = payload.tools.map((t) => (t?.type === 'function' ? t : { type: 'function', function: t }))
      }
      const r = await fetch(`${API}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${k}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify(payload),
        signal,
      })
      if (!r.ok) {
        const t = await r.text().catch(() => '')
        throw new Error(`ModelScope 上游失败 HTTP ${r.status}：${t.slice(0, 200)}`)
      }
      const decoder = new TextDecoder()
      let buf = ''
      for await (const part of r.body) {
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
