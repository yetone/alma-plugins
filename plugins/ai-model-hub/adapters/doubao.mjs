// Doubao (豆包, ByteDance) adapter for ai-model-hub.
// Login: paste cookie (sessionid etc.). Chat/models/quota: plain cookie + client headers, NO signature.
// Daily check-in: needs a_bogus query signature produced in a node:vm sandbox running the bundled bdms SDK.
import crypto from 'node:crypto'
import { signDoubaoBogus, DOUBAO_WEB_USER_AGENT } from './doubao-bdms.mjs'

const BASE = 'https://www.doubao.com'
const BOT_ID = '7338286299411103781'
const CLIENT_VERSION = '2.31.4'
const RUNTIME_VERSION = '3.39.0'
const CHROMIUM_VERSION = '147.0.7727.149'
const SCENE = 'pc_incentive_task_mvp_v3'

const CHECKIN_PATH = '/alice/ug/campaign/landing/checkin'
const CHECKIN_STATUS_PATH = '/alice/ug/campaign/landing/get'
const OVERVIEW_PATH = '/alice/commerce/sale/subscription/overview/'
const BRIEF_LIST_PATH = '/alice/slot/action_bar_v3/brief_list'
const CHAT_PATH = '/chat/completion'

export function createDoubaoAdapter({ deps, providerId = 'doubao', name = '豆包' }) {
  const { store } = deps
  const KEY = 'doubao'
  const getRec = () => store.getPlatformData(KEY)
  const saveRec = (v) => { store.setPlatformData(KEY, v); clearCaches() }
  let catalogCache = { at: 0, models: [] }
  let balCache = { at: 0, value: null }
  let checkinCache = { at: 0, claimable: false, label: '' }

  function clearCaches() { catalogCache.at = 0; balCache.at = 0; checkinCache.at = 0 }

  // ---------- cookie ----------
  function normalizeCookie(raw) {
    if (typeof raw !== 'string') return ''
    let text = raw.trim()
    if (!text) return ''
    if (/curl|wget/i.test(text.slice(0, 40)) && /-H|--cookie|-b\s/.test(text)) {
      const h = text.match(/-H\s*(['"])cookie:\s*([^'"]+)\1/i)
      const b = text.match(/(?:-b|--cookie)\s*(['"])([^'"]+)\1/i)
      const bare = text.match(/-H\s*cookie:\s*([^'"]+?)(?:\s+-H|\s*$)/i)
      text = (h && h[2]) || (b && b[2]) || (bare && bare[1]) || text
    }
    text = text.replace(/^\s*cookie\s*:\s*/i, '').replace(/\r?\n/g, ' ')
    const pairs = text.split(';').map((p) => p.trim()).filter((p) => p.length > 0 && p.indexOf('=') > 0 && !/^(curl|wget)$/i.test(p))
    const joined = pairs.join('; ')
    if (joined.length > 8192) return ''
    return joined
  }
  function sessionIdOf(cookie) {
    if (!cookie) return ''
    for (const pair of cookie.split(';')) {
      const eq = pair.indexOf('=')
      if (eq <= 0) continue
      if (pair.slice(0, eq).trim() !== 'sessionid') continue
      return pair.slice(eq + 1).trim()
    }
    return ''
  }

  // ---------- device identity (deterministic per account) ----------
  function seededStream(seed, salt, nbytes) {
    const prefix = `${salt}:${seed}`
    const out = []; let counter = 0
    while (out.length < nbytes) {
      const c = Buffer.alloc(4); c.writeUInt32BE(counter >>> 0, 0)
      const h = crypto.createHash('sha256'); h.update(prefix, 'utf8'); h.update(c)
      for (const b of h.digest()) { out.push(b); if (out.length >= nbytes) break }
      counter++
    }
    return out.slice(0, nbytes)
  }
  const seededDigits = (n, seed, salt) => seededStream(seed, salt, n).map((b) => String(b % 10)).join('')
  function identityOf(rec) {
    const accountKey = rec?.accountKey || sessionIdOf(rec?.cookie) || 'anon'
    return {
      deviceId: seededDigits(19, accountKey, 'dbdev'),
      webId: seededDigits(19, accountKey, 'dbweb'),
      teaUuid: seededDigits(19, accountKey, 'dbtea'),
    }
  }

  // ---------- queries ----------
  function checkinQuery(rec) {
    const { deviceId, webId, teaUuid } = identityOf(rec)
    return [
      'version_code=20800', 'language=zh', 'device_platform=web', 'doubao_device_platform=web',
      'aid=497858', 'real_aid=497858', 'pkg_type=release_version',
      `device_id=${encodeURIComponent(deviceId)}`, `web_id=${encodeURIComponent(webId)}`, `tea_uuid=${encodeURIComponent(teaUuid)}`,
      'region=CN', 'sys_region=CN', 'samantha_web=1', 'web_platform=desktop', 'use-olympus-account=1',
    ].join('&')
  }
  function chatQuery(rec) {
    const { deviceId, webId, teaUuid } = identityOf(rec)
    const qs = new URLSearchParams({
      aid: '582478', real_aid: '582478', version_code: '20800', pc_version: CLIENT_VERSION,
      device_id: deviceId, tea_uuid: teaUuid, web_id: webId, fp: 'verify_' + deviceId,
      chromium_version: CHROMIUM_VERSION, runtime_version: RUNTIME_VERSION, channel: 'win',
      language: 'zh', region: 'CN', sys_region: 'CN', tz_name: 'Asia/Shanghai', pkg_type: 'release_version',
      client_platform: 'pc_client', device_platform: 'web', doubao_device_platform: 'desktop', web_platform: 'desktop',
      samantha_web: '1', 'use-olympus-account': '1', web_tab_id: crypto.randomUUID(),
    })
    return qs.toString()
  }
  function upstreamHeaders(cookie, extra = {}) {
    return {
      'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_VERSION} Safari/537.36 SamanthaDoubao/${CLIENT_VERSION}`,
      Referer: 'chrome://doubao-chat/',
      accept: '*/*',
      'accept-language': 'zh-CN,zh;q=0.9',
      'sec-ch-ua': '"Chromium";v="147", "Not.A/Brand";v="8"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"Windows"',
      'sec-fetch-dest': 'empty',
      'sec-fetch-mode': 'cors',
      'sec-fetch-site': 'same-origin',
      'agw-js-conv': 'str',
      'x-flow-trace': crypto.randomUUID().replace(/-/g, '') + '-' + crypto.randomUUID().replace(/-/g, '') + '-01',
      'last-event-id': 'undefined',
      cookie,
      ...extra,
    }
  }
  const parseAmount = (v) => {
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (typeof v === 'string') { const n = Number(v.replace(/,/g, '').trim()); return Number.isFinite(n) ? n : NaN }
    return NaN
  }

  // ---------- credits ----------
  async function fetchBalance(rec) {
    const q = checkinQuery(rec)
    const r = await fetch(`${BASE}${OVERVIEW_PATH}?${q}`, {
      method: 'POST',
      headers: {
        cookie: rec.cookie, 'user-agent': DOUBAO_WEB_USER_AGENT, accept: 'application/json, text/plain, */*',
        'content-type': 'application/json', 'agw-js-conv': 'str',
        referer: `${BASE}/member/quota-management?quota_tab=personal&theme=light&is_setting_iframe=1`, origin: BASE,
      },
      body: '{"product_line":"membership"}',
      signal: AbortSignal.timeout(15000),
    })
    const j = await r.json().catch(() => null)
    if (!r.ok || !j) return { ok: false, error: `HTTP ${r.status}` }
    if (typeof j.code === 'number' && j.code !== 0) {
      if (j.code === 710012001) return { ok: false, error: 'EXPIRED' }
      return { ok: false, error: `${j.code} ${j.message || j.msg || ''}`.trim() }
    }
    const ov = j.data?.quota_balance_overview
    let total = parseAmount(ov?.total_remaining_amount)
    if (!Number.isFinite(total)) total = NaN
    if (!Number.isFinite(total) && Array.isArray(ov?.summaries)) {
      let s = 0
      for (const x of ov.summaries) { const n = parseAmount(x?.remaining_amount); if (Number.isFinite(n)) s += n }
      total = s
    }
    if (!Number.isFinite(total)) return { ok: false, error: '额度接口没有返回任何额度分类（账号可能不在额度体系内）' }
    return { ok: true, total }
  }

  // ---------- models ----------
  function tagList(v) {
    if (!Array.isArray(v)) return []
    const out = []
    for (const it of v) {
      const t = typeof it === 'string' ? it : (it && typeof it.text === 'string' ? it.text : '')
      const s = String(t).trim()
      if (s) out.push(s)
    }
    return out
  }
  function parseRemoteModels(payload) {
    const found = new Map()
    const visit = (node, menuMode) => {
      if (Array.isArray(node)) { for (const x of node) visit(x, menuMode); return }
      if (!node || typeof node !== 'object') return
      const rec = node
      const mode = rec.mode_id === 1 || rec.mode_id === '1' ? '1' : rec.mode_id === 3 || rec.mode_id === '3' ? '3' : menuMode
      const key = rec.model_item_key
      if ((typeof key === 'string' || typeof key === 'number') && key !== '') {
        const id = String(key)
        const row = {
          name: typeof rec.name === 'string' ? rec.name.trim() : '',
          tags: tagList(rec.tag_list),
          modeId: mode,
          contextWindow: (rec.model_extra_params && typeof rec.model_extra_params.total_window_size === 'number') ? rec.model_extra_params.total_window_size
            : (rec.model_extra_params && rec.model_extra_params.total_window_size ? Number(rec.model_extra_params.total_window_size) : undefined),
        }
        const arr = found.get(id) || []
        arr.push(row)
        found.set(id, arr)
      }
      for (const v of Object.values(rec)) visit(v, mode)
    }
    visit(payload, undefined)
    const out = []
    for (const [key, rows] of found) {
      const name = (rows.find((r) => r.name) || {}).name || key
      const tags = (rows.find((r) => r.tags.length) || { tags: [] }).tags
      const ctx = (rows.find((r) => typeof r.contextWindow === 'number') || {}).contextWindow
      const modes = new Set(rows.map((r) => r.modeId).filter(Boolean))
      const modeId = modes.has('1') || !modes.has('3') ? '1' : '3'
      out.push({ key, name, tags, modeId, contextWindow: ctx })
    }
    return out
  }

  return {
    key: KEY, providerId, name, unit: '积分',
    isSignedIn: () => !!getRec()?.cookie,

    async credits(force) {
      const rec = getRec()
      if (!rec?.cookie) return null
      if (!force && balCache.value !== null && Date.now() - balCache.at < 60 * 1000) return balCache.value
      try {
        const r = await fetchBalance(rec)
        if (r.ok) { balCache = { at: Date.now(), value: Math.round(r.total * 100) / 100 }; return balCache.value }
        return null
      } catch { return null }
    },

    async checkin(force) {
      const rec = getRec()
      if (!rec?.cookie) return { claimable: false, label: '领取今日签到积分' }
      const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
      if (rec.lastClaimDay === today) return { claimable: false, label: '今日已签到' }
      if (!force && checkinCache.at && Date.now() - checkinCache.at < 5 * 60 * 1000) {
        return { claimable: checkinCache.claimable, label: checkinCache.label }
      }
      // Read-only campaign probe: `710010702` means no active check-in campaign
      // (quota exhausted / not targeted to this account / campaign ended), not a
      // signer failure. Without this probe we'd show "claimable" every day and
      // every click would fail. See doubao-signin notes in the reference project.
      try {
        const bogus = await signDoubaoBogus()
        const query = `${checkinQuery(rec)}&a_bogus=${encodeURIComponent(bogus)}`
        const r = await fetch(`${BASE}${CHECKIN_STATUS_PATH}?${query}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'agw-js-conv': 'str', cookie: rec.cookie, 'user-agent': DOUBAO_WEB_USER_AGENT, referer: `${BASE}/chat/`, origin: BASE },
          body: JSON.stringify({ scene: SCENE }),
          redirect: 'manual',
          signal: AbortSignal.timeout(20000),
        })
        const j = await r.json().catch(() => null)
        const d = j?.data || {}
        const hasCampaign = !!(d.landing_cards?.length || d.main_page_info?.buttons?.length || d.complete_page_info?.buttons?.length || d.chosen_type)
        const out = hasCampaign
          ? { claimable: true, label: '领取今日签到积分（豆包）' }
          : { claimable: false, label: '今日暂无可领签到活动' }
        checkinCache = { at: Date.now(), ...out }
        return out
      } catch {
        return { claimable: true, label: '领取今日签到积分（豆包）' }
      }
    },

    async claim() {
      const rec = getRec()
      if (!rec?.cookie) return { message: '尚未登录豆包' }
      const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
      let bogus
      try { bogus = await signDoubaoBogus() } catch (e) { return { message: `豆包签到签名环境不可用：${e?.message || e}` } }
      const query = `${checkinQuery(rec)}&a_bogus=${encodeURIComponent(bogus)}`
      const call = async (path) => {
        const r = await fetch(`${BASE}${path}?${query}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'agw-js-conv': 'str', cookie: rec.cookie, 'user-agent': DOUBAO_WEB_USER_AGENT, referer: `${BASE}/chat/`, origin: BASE },
          body: JSON.stringify({ scene: SCENE }),
          redirect: 'manual',
          signal: AbortSignal.timeout(20000),
        })
        const t = await r.text().catch(() => '')
        let j = null
        try { j = JSON.parse(t) } catch {}
        return { status: r.status, j, t }
      }
      try {
        // order mirrors the page: landing/get (read-only) then checkin (idempotent)
        await call(CHECKIN_STATUS_PATH).catch(() => {})
        const res = await call(CHECKIN_PATH)
        const j = res.j
        if (!j) return { message: `豆包签到响应不是 JSON（HTTP ${res.status}）` }
        const code = typeof j.code === 'number' ? j.code : -1
        const data = j.data || {}
        if (code === 0 && data.checked_in === true) {
          // idempotent:true means it was already checked in before this call
          const already = data.idempotent === true
          const cur = getRec() || rec
          saveRec({ ...cur, lastClaimDay: today })
          clearCaches()
          const bal = await this.credits(true)
          if (already) return { message: `豆包：今日已签到（连续 ${data.continuous_days || '—'} 天），当前余额 ${bal ?? '—'} 积分` }
          return { message: `豆包：签到成功 +${data.reward_amount ?? '—'} 积分（连续 ${data.continuous_days || '—'} 天），当前余额 ${bal ?? '—'}` }
        }
        if (data.idempotent === true && data.checked_in === false) {
          const cur = getRec() || rec
          saveRec({ ...cur, lastClaimDay: today })
          return { message: '豆包：今天已签到' }
        }
        if (code === 710010702) {
          checkinCache = { at: Date.now(), claimable: false, label: '今日暂无可领签到活动' }
          return { message: '豆包：当前没有可领取的签到活动（可能今日已领完或活动未对该账号投放）' }
        }
        if (code === 710012001) return { message: '豆包：登录已过期，请重新粘贴 Cookie' }
        return { message: `豆包：签到失败（${code} ${j.msg || j.message || ''}）`.trim() }
      } catch (e) { return { message: `豆包：签到请求失败（${e?.message || e}）` } }
    },

    loginChoices() {
      return [{ value: 'doubao-cookie', label: '粘贴 Cookie（浏览器登录后复制）', description: '从 doubao.com 复制 sessionid 等 Cookie 或整段 Copy as cURL' }]
    },
    async loginPaste(input) {
      const cookie = normalizeCookie(input)
      if (!cookie) return { ok: false, error: '没有解析到有效 Cookie（需包含 sessionid=…）' }
      const sid = sessionIdOf(cookie)
      if (!sid) return { ok: false, error: 'Cookie 里缺少 sessionid' }
      const rec = { cookie, accountKey: sid, deviceId: '', webId: '' }
      // verify: quota endpoint needs no signature
      try {
        const r = await fetchBalance(rec)
        if (!r.ok) {
          if (r.error === 'EXPIRED') return { ok: false, error: '豆包 Cookie 已过期，请重新登录网页版后重新复制' }
          return { ok: false, error: `无法验证该 Cookie：${r.error}` }
        }
        saveRec({ ...rec, savedAt: Date.now() })
        return { ok: true, message: `豆包登录成功，当前余额 ${Math.round(r.total * 100) / 100} 积分` }
      } catch (e) { return { ok: false, error: `验证失败：${e?.message || e}` } }
    },
    async logout() { store.removePlatformData(KEY); clearCaches() },

    async models() {
      const rec = getRec()
      if (!rec?.cookie) return []
      if (catalogCache.models.length && Date.now() - catalogCache.at < 10 * 60 * 1000) return catalogCache.models
      try {
        const r = await fetch(`${BASE}${BRIEF_LIST_PATH}?${chatQuery(rec)}`, {
          method: 'POST', headers: upstreamHeaders(rec.cookie, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ bot_id: BOT_ID, language_code: 'zh' }),
          signal: AbortSignal.timeout(15000),
        })
        if (!r.ok) return []
        const j = await r.json().catch(() => null)
        if (!j || (typeof j.code === 'number' && j.code !== 0)) return []
        const remote = parseRemoteModels(j.data)
        if (!remote.length) return []
        const models = remote.map((m) => {
          const tags = m.tags.length ? ' · ' + m.tags.join(' · ') : ''
          return {
            id: m.key, name: `${m.name}${tags}`, contextWindow: m.contextWindow || 128000,
            capabilities: { streaming: true, functionCalling: false, vision: true, reasoning: false },
            _meta: { key: m.key, modeId: m.modeId },
          }
        })
        catalogCache = { at: Date.now(), models }
        return models
      } catch { return [] }
    },

    async *chatSSE(bodyObj, signal) {
      const rec = getRec()
      if (!rec?.cookie) throw new Error('尚未登录豆包')
      const modelId = String(bodyObj.model || '')
      let meta = { key: modelId, modeId: '1' }
      try { const ms = await this.models(); const hit = ms.find((m) => m.id === modelId); if (hit?._meta) meta = hit._meta } catch {}
      const isTask = meta.modeId === '3'
      const modeId = isTask ? '3' : '1'
      const agentMode = isTask ? 1 : 2
      const conversationMode = isTask ? 2 : 1
      let reasoningEffort = '4'
      const fallbackItemId = isTask ? 10001 : 0
      const needDeepThink = fallbackItemId

      // ---- flatten all messages into one text prompt ----
      const msgs = Array.isArray(bodyObj.messages) ? bodyObj.messages : []
      const parts = []
      const said = (c) => {
        if (c == null) return ''
        if (typeof c === 'string') return c
        if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : (p?.text ?? p?.content ?? ''))).filter(Boolean).join('\n')
        return String(c?.text ?? c?.content ?? '')
      }
      for (const m of msgs) {
        if (!m) continue
        const role = String(m.role || 'user').toLowerCase()
        const text = said(m.content)
        if (!text) continue
        parts.push(`${role === 'assistant' ? ' assistant: ' : ' user: '}${text}`)
      }
      const prompt = parts.join('\n').trim()
      const textBlock = {
        block_type: 10000,
        content: { text_block: { text: prompt, icon_url: '', icon_url_dark: '', summary: '' }, pc_event_block: '' },
        block_id: 'blk_0', parent_id: '', meta_info: [], extra_info: {}, append_fields: [],
      }
      const payload = {
        client_meta: {
          local_conversation_id: 'local_' + crypto.randomUUID(),
          conversation_id: '',
          bot_id: BOT_ID, last_section_id: '', last_message_index: null,
        },
        messages: [{ local_message_id: 'msg_' + crypto.randomUUID(), content_block: [textBlock], message_status: 0 }],
        option: {
          agent_mode: agentMode, need_deep_think: needDeepThink, scene_type: 0,
          need_create_conversation: true,
          conversation_init_option: { need_ack_conversation: true },
          conversation_init_ext: { model_item_key: meta.key, reasoning_effort: reasoningEffort, mode_id: modeId },
          sse_recv_event_options: { support_chunk_delta: true },
          support_lazy_fetch_stream: true, is_old_user: true,
          recovery_option: { is_recovery: false, req_create_time_sec: Math.floor(Date.now() / 1000), append_sse_event_scene: 0 },
          model_config: { model_item_key: meta.key, model_extra_params: {}, reasoning_effort: reasoningEffort },
          aggregate_params: {
            mention_skill_list: '[]', mention_plugin_list: '[]', mention_ext: '[{}]',
            conversation_mode: String(conversationMode), mode_id: modeId, model_item_key: meta.key,
            agent_mode: String(agentMode), reasoning_effort: reasoningEffort, provider_id: '',
          },
          conversation_mode: conversationMode, unique_key: 'uk_' + crypto.randomUUID(),
        },
        user_context: [],
        ext: {
          agent_mode: String(agentMode), use_deep_think: String(needDeepThink), sub_conv_firstmet_type: '1',
          collection_id: '', is_finish: '1', conversation_init_option: '{"need_ack_conversation":true}',
          commerce_credit_config_enable: '0',
        },
      }

      const res = await fetch(`${BASE}${CHAT_PATH}?${chatQuery(rec)}`, {
        method: 'POST', headers: upstreamHeaders(rec.cookie, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload), signal,
      })
      if (!res.ok) { const t = await res.text().catch(() => ''); throw new Error(`豆包上游失败 HTTP ${res.status}：${t.slice(0, 200)}`) }

      // ---- parse ByteDance 3-line frames (event:/data:/blank) ----
      const decoder = new TextDecoder()
      let buf = ''
      let curEvent = ''
      let curData = []
      const id = 'db-' + crypto.randomUUID()
      const send = (delta, fr) => `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: modelId, choices: [{ index: 0, delta, finish_reason: fr ?? null }] })}\n\n`
      const pending = []
      // block bookkeeping
      const thinkingHeaders = new Set()
      const owners = new Map()
      const upstreamText = new Map()
      const emitText = (kind, text) => {
        if (!text) return
        if (kind === 'reasoning') pending.push(send({ reasoning_content: text }))
        else pending.push(send({ content: text }))
      }
      const blocksOf = (value, out = []) => {
        if (Array.isArray(value)) { for (const x of value) blocksOf(x, out); return out }
        if (!value || typeof value !== 'object') return out
        if (value.block_type === 10000 || value.block_type === 10040) { out.push(value); return out }
        for (const v of Object.values(value)) blocksOf(v, out)
        return out
      }
      const pushBlocks = (blocks, snapshot) => {
        for (const b of blocks) if (b.block_type === 10040 && b.block_id) thinkingHeaders.add(String(b.block_id))
        for (const b of blocks) {
          if (b.block_type !== 10000) continue
          const bid = b.block_id ? String(b.block_id) : undefined
          const pid = b.parent_id ? String(b.parent_id) : undefined
          const kind = (pid && thinkingHeaders.has(pid)) ? 'reasoning' : (bid && owners.get(bid)) || 'text'
          if (bid) owners.set(bid, kind)
          const text = b?.content?.text_block?.text
          if (typeof text !== 'string') continue
          if (!text) continue
          let delta = text
          if (bid) {
            const prev = upstreamText.get(bid) || ''
            if (text.startsWith(prev)) delta = text.slice(prev.length)
            else if (snapshot || prev.startsWith(text)) continue
          }
          if (!delta) continue
          if (bid) upstreamText.set(bid, (upstreamText.get(bid) || '') + delta)
          emitText(kind, delta)
        }
      }
      const handleFrame = (evName, dataStr) => {
        if (!dataStr) return
        let rec
        try { rec = JSON.parse(dataStr) } catch { return }
        if (!rec || typeof rec !== 'object') return
        if (evName === 'error' || (rec.code != null && rec.code !== 0 && !rec.message && !rec.patch_op)) {
          const code = typeof rec.code === 'number' ? rec.code : (typeof rec.error_code === 'number' ? rec.error_code : 0)
          pending.push(`data: ${JSON.stringify({ error: { message: rec.message || rec.msg || rec.error_msg || ('豆包错误 ' + code), type: 'upstream_error' } })}\n\n`)
          return
        }
        if (evName === 'STREAM_MSG_NOTIFY' || evName === 'FULL_MSG_NOTIFY') {
          const message = (rec.message && typeof rec.message === 'object') ? rec.message : rec
          if (String(message.user_type) === '1' || message.role === 'user') return
          pushBlocks(blocksOf(message.content ?? rec.content), true)
        } else if (evName === 'STREAM_CHUNK') {
          const ops = Array.isArray(rec.patch_op) ? rec.patch_op : []
          for (const op of ops) {
            if (!op || typeof op !== 'object') continue
            if (String(op.patch_object) === '111') continue
            pushBlocks(blocksOf(op.patch_value), false)
          }
        } else if (evName === 'CHUNK_DELTA' && typeof rec.text === 'string' && rec.text) {
          emitText('text', rec.text)
        }
      }

      const flushFrames = function* () {
        while (pending.length) yield pending.shift()
      }
      for await (const part of res.body) {
        buf += decoder.decode(part, { stream: true })
        let idx
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).replace(/\r$/, '')
          buf = buf.slice(idx + 1)
          if (line === '') {
            if (curEvent || curData.length) {
              handleFrame(curEvent, curData.join('\n'))
              curEvent = ''; curData = []
              yield* flushFrames()
            }
            continue
          }
          if (line.startsWith('event:')) { curEvent = line.slice(6).trim(); continue }
          if (line.startsWith('data:')) { curData.push(line.slice(5).trimStart()); continue }
        }
      }
      if (curEvent || curData.length) { handleFrame(curEvent, curData.join('\n')); yield* flushFrames() }
      yield send({}, 'stop')
      yield 'data: [DONE]\n\n'
    },
  }
}
