// ZCode (智谱 z.ai / bigmodel) adapter for ai-model-hub.
// Login: server-mediated CLI OAuth polling. Chat: Anthropic Messages (start-plan or coding-plan channel).
// Credits: billing/balance buckets; daily claim = mint Aliyun captcha in a local browser, then claim plans.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

// Version gating (matches the official client's thresholds):
// inference + claim require >= 4.0.0; model catalog requires >= 4.1.2
const APP_VERSION = '4.0.0'
const CATALOG_VERSION = '4.1.2'
const ORIGIN = 'https://zcode.z.ai'
const API_ZAI = 'https://api.z.ai'
const PLAN_MESSAGES = `${ORIGIN}/api/v1/zcode-plan/anthropic/v1/messages`
const CODING_MESSAGES = `${API_ZAI}/api/anthropic/v1/messages`

const FALLBACK_MODELS = [
  { id: 'GLM-5.4', name: 'GLM-5.4', contextWindow: 500000, maxTokens: 128000, supportsImage: false, reasoningLevels: ['low', 'high', 'max'] },
  { id: 'GLM-5.3-Flash', name: 'GLM-5.3-Flash', contextWindow: 1000000, maxTokens: 128000, supportsImage: true, reasoningLevels: ['low', 'high', 'max'] },
  { id: 'GLM-5.3', name: 'GLM-5.3', contextWindow: 1000000, maxTokens: 128000, supportsImage: false, reasoningLevels: ['low', 'high', 'max'] },
]

// Official identity blocks (3012 admission requires the system to carry them; version must match APP_VERSION generation)
const IDENTITY = JSON.parse(fs.readFileSync(new URL('./zcode-official-identity.json', import.meta.url), 'utf8'))

const CAPTCHA_ELEMENT_ID = 'zcode-captcha-holder'
const CAPTCHA_BUTTON_ID = 'zcode-captcha-button'

export function createZcodeAdapter({ deps, region = 'cn', providerId = 'zcode', name = 'ZCode' }) {
  const { store } = deps
  const KEY = 'zcode' + (region === 'global' ? '-intl' : '')
  const loginProvider = region === 'global' ? 'zai' : 'bigmodel'

  const getRec = () => store.getPlatformData(KEY)
  const saveRec = (v) => { store.setPlatformData(KEY, v) }
  let catalogCache = { at: 0, models: [] }
  let balCache = { at: 0, value: null }
  let pendingClaim = null
  const sessionIds = new Map()
  const loginFlows = new Map()

  function sessionId(devMid) {
    let v = sessionIds.get(devMid)
    if (!v) { v = crypto.randomUUID(); sessionIds.set(devMid, v) }
    return v
  }
  function clientPlatform() {
    return { platform: 'win32-x64', osCategory: 'windows', osVersion: '10.0.26100' }
  }
  function headers(extra = {}) {
    const rec = getRec()
    const h = {
      'User-Agent': `ZCode/${APP_VERSION}`,
      'HTTP-Referer': ORIGIN,
      'X-Title': 'Z Code@electron',
      'X-ZCode-App-Version': APP_VERSION,
      'X-Release-Channel': 'production',
      'X-Client-Language': 'zh-CN',
      'X-Client-Timezone': 'Asia/Shanghai',
      'X-Device-Mid': rec?.device_mid || '',
      'X-Platform': 'win32-x64',
      'X-Os-Category': 'windows',
      'X-Os-Version': '10.0.26100',
      'X-ZCode-Agent': 'glm',
      'X-Session-Id': sessionId(rec?.device_mid || ''),
      'X-ZCode-Session-Type': 'other',
      'X-Request-Id': crypto.randomUUID(),
      'X-ZCode-Trace-Id': crypto.randomUUID(),
      'Accept': 'application/json',
      ...extra,
    }
    delete h['X-Device-Mid']
    if (rec?.device_mid) h['X-Device-Mid'] = rec.device_mid
    return h
  }

  async function apiGet(url, extra = {}, timeout = 30000) {
    const r = await fetch(url, { method: 'GET', headers: headers(extra), signal: AbortSignal.timeout(timeout) })
    const j = await r.json().catch(() => null)
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return j
  }
  async function apiPost(url, body, extra = {}, timeout = 30000) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers(extra) }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) })
    const j = await r.json().catch(() => null)
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return j
  }
  function bizCode(p) {
    const c = p?.code
    if (typeof c === 'number') return c
    if (typeof c === 'string' && c.trim()) { const n = Number(c); if (Number.isFinite(n)) return n }
    return undefined
  }

  // ---------------- login: server-mediated CLI OAuth polling ----------------
  function oauthPollUrl(flowId) { return `${ORIGIN}/api/v1/oauth/cli/poll/${encodeURIComponent(flowId)}` }
  function oauthHeaders(secret) {
    return { Authorization: `Bearer ${secret}`, 'User-Agent': `ZCode/${APP_VERSION}`, 'HTTP-Referer': ORIGIN, 'X-ZCode-App-Version': APP_VERSION, Accept: 'application/json' }
  }

  async function loginStart() {
    const secret = crypto.randomBytes(32).toString('hex')
    const j = await apiPost(`${ORIGIN}/api/v1/oauth/cli/init`, { provider: loginProvider }, oauthHeaders(secret), 30000)
    const data = j?.data || {}
    if (!data.flow_id || !data.authorize_url) return { ok: false, error: 'ZCode 登录初始化失败：上游未返回 flow_id' }
    loginFlows.set(data.flow_id, { secret, expiresAt: Date.now() + 10 * 60 * 1000 })
    return {
      ok: true,
      loginId: data.flow_id,
      verificationUri: data.authorize_url,
      message: '已打开 ZCode 授权页，请在浏览器完成登录授权。',
      pollIntervalMs: (data.poll_interval_sec || 2) * 1000,
    }
  }
  async function loginPoll(loginId) {
    const flow = loginFlows.get(String(loginId || ''))
    if (!flow || flow.expiresAt < Date.now()) return { done: true, error: 'ZCode 登录会话已过期，请重新发起登录' }
    let r
    try {
      r = await fetch(oauthPollUrl(loginId), { headers: oauthHeaders(flow.secret), signal: AbortSignal.timeout(20000) })
    } catch {
      return { done: false } // network jitter: keep polling
    }
    if (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) {
      const t = await r.text().catch(() => '')
      loginFlows.delete(loginId)
      return { done: true, error: `ZCode 轮询被拒（HTTP ${r.status}）：${t.slice(0, 200)}` }
    }
    if (!r.ok) return { done: false }
    const j = await r.json().catch(() => null)
    const data = j?.data
    if (!j || j.code !== 0 || !data) return { done: false }
    const status = data.status
    if (status === 'pending') return { done: false }
    if (status === 'failed') { loginFlows.delete(loginId); return { done: true, error: 'ZCode 授权被拒绝或失败' } }
    if (status !== 'ready') { loginFlows.delete(loginId); return { done: true, error: `ZCode 轮询状态无法识别：${status}` } }
    loginFlows.delete(loginId)
    const token = data.token
    const userId = String(data.user?.user_id || '')
    if (!token || !userId) return { done: true, error: 'ZCode 登录返回缺少令牌或用户标识' }
    const access = String(data[loginProvider]?.access_token || '')
    const rec = {
      zcode_jwt: token,
      device_mid: crypto.randomUUID(),
      user_id: userId,
      account_label: String(data.user?.name || userId),
      [loginProvider + '_access_token']: access,
      app_version: APP_VERSION,
      savedAt: Date.now(),
    }
    saveRec(rec)
    clearCaches()
    // best-effort: exchange coding-plan API key (GET only, never create)
    try {
      const key = await fetchCodingPlanKey(rec)
      if (key) rec[`coding_plan_key_${loginProvider}`] = key
    } catch {}
    saveRec(rec)
    return { done: true, message: `ZCode 登录成功${rec.account_label ? `（${rec.account_label}）` : ''}` }
  }

  async function fetchCodingPlanKey(rec) {
    const token = rec.zai_access_token || rec.bigmodel_access_token
    if (!token) return undefined
    const h = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'X-ZCode-App-Version': APP_VERSION }
    const info = await fetch(`${API_ZAI}/api/biz/customer/getCustomerInfo`, { headers: h, signal: AbortSignal.timeout(20000) }).then(r => r.json()).catch(() => null)
    const orgs = info?.data?.organizations
    if (!Array.isArray(orgs) || !orgs.length) return undefined
    const org = orgs.find((o) => String(o.name || '') === '默认机构') || orgs[0]
    const proj = (Array.isArray(org?.projects) ? org.projects : []).find((p) => String(p.name || '') === '默认项目') || org?.projects?.[0]
    if (!org || !proj) return undefined
    const base = `${API_ZAI}/api/biz/v1/organization/${encodeURIComponent(org.id || org.organization_id || org.id)}/projects/${encodeURIComponent(proj.id || proj.project_id || proj.id)}/api_keys`
    const list = await fetch(base, { headers: h, signal: AbortSignal.timeout(20000) }).then(r => r.json()).catch(() => null)
    const entry = (Array.isArray(list) ? list : []).find((e) => e.name === 'zcode-api-key')
    const apiKey = String(entry?.apiKey || '')
    if (!apiKey) return undefined
    const copied = await fetch(`${base}/copy/${encodeURIComponent(apiKey)}`, { headers: h, signal: AbortSignal.timeout(20000) }).then(r => r.json()).catch(() => null)
    const secret = String(copied?.secretKey || '')
    return secret ? `${apiKey}.${secret}` : undefined
  }

  // ---------------- identity / environment blocks ----------------
  function environmentBlock(cwd, model) {
    const dir = (cwd || '.').trim() || '.'
    const git = fs.existsSync(path.join(dir, '.git')) ? 'yes' : 'no'
    return [
      '# Environment',
      'You have been invoked in the following environment:',
      ` - Primary working directory: ${dir}`,
      ` - Is a git repository: ${git}`,
      ` - Platform: win32`,
      ` - Shell: powershell`,
      ` - OS Version: win32 x64`,
      ` - You are powered by the model named ${providerId}/${model}.`,
    ].join('\n')
  }
  function contextPrefixBlock() {
    const d = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    const body = [
      "As you answer the user's questions, you can use the following context:",
      `# currentDate\nToday's date is ${date}.`,
      '',
      '      IMPORTANT: this context may or may not be relevant to your tasks. You should not respond to this context unless it is highly relevant to your task.',
    ].join('\n')
    return { type: 'text', text: `<system-reminder>${body}</system-reminder>` }
  }
  function systemBlocks(model) {
    const blocks = [
      { type: 'text', text: IDENTITY.cliPrefix },
      { type: 'text', text: IDENTITY.stableSections.join('\n\n') },
      { type: 'text', text: environmentBlock(deps.cwd || process.cwd(), model) },
    ]
    blocks[blocks.length - 1].cache_control = { type: 'ephemeral' }
    return blocks
  }

  // ---------------- credits / checkin / claim ----------------
  async function fetchBalance() {
    const rec = getRec()
    if (!rec?.zcode_jwt) return null
    const j = await apiGet(`${ORIGIN}/api/v1/zcode-plan/billing/balance`, { authorization: `Bearer ${rec.zcode_jwt}` })
    const data = j?.data
    if (bizCode(j) !== 0) return null
    if (data?.displayMode === 'enterprise') return { total: 0, unit: 'token', enterprise: true }
    const buckets = Array.isArray(data?.balances) ? data.balances : []
    let sum = 0
    for (const b of buckets) sum += Number(b?.remaining_units || 0) || 0
    return { total: sum, unit: 'token', buckets }
  }
  async function reportActivation() {
    const rec = getRec()
    if (!rec?.device_mid) return
    for (const event of ['app_launch', 'app_daily_active']) {
      try {
        await apiPost(`${ORIGIN}/api/v1/event/report`, { event, device_mid: rec.device_mid, platform: 'win32', app_version: APP_VERSION })
      } catch {}
    }
  }
  async function fetchPreview() {
    const rec = getRec()
    const url = `${ORIGIN}/api/v1/zcode-plan/billing/preview?app_version=${encodeURIComponent(APP_VERSION)}&platform=win32`
    const j = await apiGet(url, { authorization: `Bearer ${rec.zcode_jwt}` })
    if (bizCode(j) !== 0) throw new Error(`可领取额度查询失败（${j?.msg || j?.code}）`)
    const plans = Array.isArray(j?.data?.plans) ? j.data.plans : []
    const out = []
    for (const p of plans) {
      if (typeof p?.plan_id !== 'string' || !p.plan_id) continue
      const ents = Array.isArray(p.entitlements) ? p.entitlements : []
      const first = ents[0] || {}
      out.push({
        planId: p.plan_id,
        priority: Number(p.priority) || 0,
        name: p.name,
        grantUnits: Number(first.grant_units),
        unitType: first.unit_type,
      })
    }
    return out.sort((a, b) => b.priority - a.priority)
  }
  // Marketing delivery source: official client also receives campaign plans here.
  async function fetchMarketingPlans() {
    const rec = getRec()
    if (!rec?.zcode_jwt) return []
    try {
      const j = await apiGet(`${ORIGIN}/api/v1/marketing/touch?seq=0`, { authorization: `Bearer ${rec.zcode_jwt}` })
      if (bizCode(j) !== 0) return []
      const deliveries = Array.isArray(j?.data?.deliveries) ? j.data.deliveries : []
      const out = []
      for (const d of deliveries) {
        const planId = d?.plan_id || d?.planId || d?.campaign?.plan_id
        if (typeof planId !== 'string' || !planId) continue
        const grant = Number(d?.grant_units ?? d?.grantUnits ?? d?.entitlements?.[0]?.grant_units)
        out.push({
          planId,
          priority: Number(d?.priority) || 0,
          name: d?.name || d?.title,
          grantUnits: Number.isFinite(grant) ? grant : undefined,
          unitType: d?.unit_type || d?.entitlements?.[0]?.unit_type,
          campaignId: d?.campaign_id || d?.campaignId,
        })
      }
      return out
    } catch { return [] }
  }
  async function reportMarketingConfirm(campaignId) {
    if (!campaignId) return
    try {
      await apiPost(`${ORIGIN}/api/v1/marketing/touch/action`, { campaign_id: campaignId, action_type: 'confirm' }, { authorization: `Bearer ${getRec()?.zcode_jwt}` })
    } catch {}
  }
  async function fetchAllClaimable() {
    const preview = await fetchPreview()
    const marketing = await fetchMarketingPlans()
    const byId = new Map()
    for (const p of marketing) byId.set(p.planId, p)
    for (const p of preview) {
      const m = byId.get(p.planId)
      byId.set(p.planId, { ...p, ...(m?.campaignId ? { campaignId: m.campaignId } : {}) })
    }
    return [...byId.values()].sort((a, b) => b.priority - a.priority)
  }
  async function fetchCaptchaConfig() {
    const rec = getRec()
    const url = `${ORIGIN}/api/v1/client/configs?app_version=${encodeURIComponent(APP_VERSION)}&platform=unknown`
    const j = await apiGet(url, { authorization: `Bearer ${rec.zcode_jwt}` })
    const c = j?.data?.configs?.captcha
    if (!c || typeof c.region !== 'string' || typeof c.prefix !== 'string' || typeof c.sceneId !== 'string') return undefined
    return { region: c.region, prefix: c.prefix, sceneId: c.sceneId }
  }
  function claimHeaders(captcha) {
    return headers({ authorization: `Bearer ${getRec()?.zcode_jwt}`, 'x-aliyun-captcha-verify-param': captcha.param, 'x-aliyun-captcha-verify-region': captcha.region })
  }

  // ---------------- captcha minting via local browser (CDP) ----------------
  const BROWSER_CANDIDATES = [
    process.env.ZCODE_CHROME_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    'C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
  ].filter(Boolean)

  function findBrowser() {
    for (const c of BROWSER_CANDIDATES) if (fs.existsSync(c)) return c
    return null
  }

  function buildMintExpression(config) {
    return `new Promise((resolve) => {
      const done = (payload) => resolve(JSON.stringify(payload));
      let sawInteractive = false;
      const detectInteractive = () => {
        try {
          if (sawInteractive) return;
          if (document.querySelector('#aliyunCaptcha-window-popup') || document.querySelector('#aliyunCaptcha-sliding-slider') || document.querySelector('#aliyunCaptcha-puzzle')) sawInteractive = true;
        } catch (e) {}
      };
      const pollTimer = setInterval(detectInteractive, 200);
      try {
        window.AliyunCaptchaConfig = ${JSON.stringify({ region: config.region, prefix: config.prefix })};
      } catch (error) { done({ stage: 'cfg-throw', err: String(error) }); }
      try {
        initAliyunCaptcha({
          SceneId: ${JSON.stringify(config.sceneId)},
          mode: 'popup',
          element: '#${CAPTCHA_ELEMENT_ID}',
          button: document.getElementById('${CAPTCHA_BUTTON_ID}'),
          getInstance: (instance) => {
            try {
              if (typeof instance.startTracelessVerification === 'function') instance.startTracelessVerification();
              else if (typeof instance.show === 'function') { sawInteractive = true; instance.show(); }
            } catch (error) { done({ stage: 'call-throw', err: String((error && error.message) || error) }); }
          },
          success: (param) => { detectInteractive(); clearInterval(pollTimer); done({ stage: 'success', param, interactive: sawInteractive }); },
          fail: (error) => { clearInterval(pollTimer); done({ stage: 'fail', err: String((error && error.message) || JSON.stringify(error)), interactive: sawInteractive }); },
          onError: (error) => { clearInterval(pollTimer); done({ stage: 'onError', err: String((error && error.message) || JSON.stringify(error)), interactive: sawInteractive }); },
        });
      } catch (error) { clearInterval(pollTimer); done({ stage: 'throw', err: String((error && error.stack) || error) }); }
    })`
  }

  async function mintCaptcha(config) {
    const exe = findBrowser()
    if (!exe) return { ok: false, error: '未找到本机浏览器（Edge/Chrome），无法铸造阿里云验证令牌。可设置环境变量 ZCODE_CHROME_PATH 指向浏览器可执行文件' }
    const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-captcha-'))
    const proc = spawn(exe, [
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      `--user-data-dir=${userDir}`,
      '--window-position=-32000,-32000',
      '--window-size=900,700',
      'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] })
    let port = 0
    let stderr = ''
    try {
      const portPromise = new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('等待浏览器调试端口超时')), 25000)
        proc.stderr.on('data', (chunk) => {
          stderr += chunk.toString()
          const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(stderr)
          if (m) { clearTimeout(t); resolve(Number(m[1])) }
        })
        proc.on('exit', () => { clearTimeout(t); reject(new Error('浏览器进程提前退出')) })
      })
      port = await portPromise
      const version = await fetch(`http://127.0.0.1:${port}/json/version`).then(r => r.json())
      if (!globalThis.WebSocket) return { ok: false, error: '当前运行环境不支持浏览器调试连接（WebSocket）' }
      const ws = new WebSocket(version.webSocketDebuggerUrl)
      const wait = (pred, timeout = 20000) => new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('CDP 等待超时')), timeout)
        const check = () => { if (pred()) { clearTimeout(t); resolve() } }
        ws.addEventListener('message', (ev) => { try { const msg = JSON.parse(ev.data); check() } catch {} })
        ws.addEventListener('open', check)
      })
      await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', () => rej(new Error('CDP 连接失败'))) })
      const send = (method, params = {}) => new Promise((resolve, reject) => {
        const id = Math.floor(Math.random() * 1e9)
        const handler = (ev) => {
          try {
            const msg = JSON.parse(ev.data)
            if (msg.id === id) { ws.removeEventListener('message', handler); msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result) }
          } catch {}
        }
        ws.addEventListener('message', handler)
        ws.send(JSON.stringify({ id, method, params }))
        setTimeout(() => { ws.removeEventListener('message', handler); reject(new Error('CDP 请求超时')) }, 30000)
      })
      await send('Page.enable')
      await send('Page.navigate', { url: 'https://zcode.z.ai/' })
      // wait for the page to be ready on the real origin
      const evalResult = await send('Runtime.evaluate', {
        expression: `new Promise((resolve) => { if (document.readyState === 'complete') return resolve('ready'); const t = setInterval(() => { if (document.readyState === 'complete') { clearInterval(t); resolve('ready') } }, 100); setTimeout(() => { clearInterval(t); resolve('timeout') }, 15000) })`,
        awaitPromise: true,
        returnByValue: true,
      })
      if (evalResult?.result?.value !== 'ready') return { ok: false, error: '验证页面未能加载完成' }
      const holder = await send('Runtime.evaluate', {
        expression: `(function(){ const d=document.createElement('div'); d.id='${CAPTCHA_ELEMENT_ID}'; const b=document.createElement('button'); b.id='${CAPTCHA_BUTTON_ID}'; b.textContent='verify'; document.body.appendChild(d); document.body.appendChild(b); return 'ok'; })()`,
        returnByValue: true,
      })
      if (holder?.result?.value !== 'ok') return { ok: false, error: '验证页 DOM 初始化失败' }
      const loaded = await send('Runtime.evaluate', {
        expression: `new Promise((resolve) => {
          if (window.initAliyunCaptcha) return resolve('sdk');
          const s = document.createElement('script');
          s.src = 'https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js';
          s.onload = () => resolve(window.initAliyunCaptcha ? 'sdk' : 'no-sdk');
          s.onerror = () => resolve('load-fail');
          document.head.appendChild(s);
          setTimeout(() => resolve(window.initAliyunCaptcha ? 'sdk' : 'timeout'), 10000);
        })`,
        awaitPromise: true,
        returnByValue: true,
      })
      if (loaded?.result?.value !== 'sdk') return { ok: false, error: `阿里云验证码 SDK 加载失败（${loaded?.result?.value || 'unknown'}）` }
      const res = await send('Runtime.evaluate', {
        expression: buildMintExpression(config),
        awaitPromise: true,
        returnByValue: true,
      })
      const value = res?.result?.value
      if (!value) return { ok: false, error: `铸令牌无返回（${res?.result?.description || 'unknown'}）` }
      const parsed = JSON.parse(value)
      if (parsed.stage !== 'success' || !parsed.param) return { ok: false, error: `验证码铸造失败：${parsed.stage} ${parsed.err || ''}`.trim() }
      return { ok: true, captcha: { param: parsed.param, region: config.region } }
    } catch (e) {
      return { ok: false, error: String(e?.message || e) }
    } finally {
      try { proc.kill('SIGKILL') } catch {}
      try { fs.rmSync(userDir, { recursive: true, force: true }) } catch {}
    }
  }

  function clearCaches() { catalogCache.at = 0; balCache.at = 0 }

  return {
    key: KEY,
    providerId,
    name,
    unit: 'token',

    isSignedIn: () => !!getRec()?.zcode_jwt,
    async credits(force) {
      if (!getRec()?.zcode_jwt) return null
      if (!force && balCache.value !== null && Date.now() - balCache.at < 60 * 1000) return balCache.value
      try {
        const b = await fetchBalance()
        const total = typeof b?.total === 'number' ? b.total : null
        if (total !== null) balCache = { at: Date.now(), value: total }
        return total
      } catch { return null }
    },
    async checkin(force) {
      if (!getRec()?.zcode_jwt) return { claimable: false, label: '领取每日额度' }
      try {
        await reportActivation()
        const plans = await fetchAllClaimable()
        const claimable = plans.length > 0
        const first = plans[0]
        const pts = first?.grantUnits || 0
        return { claimable, label: claimable ? `领取今日 ZCode 额度（+${fmtTokens(pts)}）` : '今日暂无可领额度' }
      } catch (e) {
        return { claimable: false, label: `领取每日额度（${e?.message || '查询失败'}）` }
      }
    },
    async claim() {
      const rec = getRec()
      if (!rec?.zcode_jwt) return { message: '尚未登录 ZCode' }
      clearCaches()
      try {
        await reportActivation()
        const plans = await fetchAllClaimable()
        if (!plans.length) return { message: 'ZCode：今日暂无可领取的额度（活动每天 19:00 开放）' }
        const cfg = await fetchCaptchaConfig()
        if (!cfg) return { message: 'ZCode：未能获取验证码配置，无法领取（请稍后重试或到 ZCode 客户端领取）' }
        let claimed = 0
        let total = 0
        const unit = plans[0]?.unitType || 'token'
        for (const plan of plans) {
          const minted = await mintCaptcha(cfg)
          if (!minted.ok) return { message: `ZCode：${plan.name || plan.planId} 领取失败（${minted.error}）` }
          const j = await apiPost(`${ORIGIN}/api/v1/zcode-plan/billing/claim`, { plan_id: plan.planId }, claimHeaders(minted.captcha), 60000)
          const code = bizCode(j)
          if (code !== 0) {
            if (code === 3007) return { message: `ZCode：${plan.name || plan.planId} 验证码校验失败，请稍后重试（别连续领取）` }
            if (code === 1004) return { message: `ZCode：${plan.name || plan.planId} 领取被拒（客户端版本不满足），已自动抬版本仍失败` }
            return { message: `ZCode：${plan.name || plan.planId} 领取失败（${j?.msg || code}）` }
          }
          total += plan.grantUnits || 0
          claimed++
          await reportMarketingConfirm(plan.campaignId)
        }
        clearCaches()
        const bal = await this.credits(true)
        return {
          message: `ZCode：已领取 ${claimed} 份活动额度共 ${fmtTokens(total)}${unit === 'token' ? ' token' : ''}，当前余额 ${fmtTokens(bal || 0)}${unit === 'token' ? ' token' : ''}`,
        }
      } catch (e) {
        return { message: `ZCode：领取异常（${e?.message || e}）` }
      }
    },

    loginChoices() {
      return [{ value: 'zcode-oauth', label: '浏览器授权登录（智谱）', description: '打开授权页完成登录，无需安装 ZCode 客户端' }]
    },
    async loginStart() {
      const j = await loginStart()
      return j
    },
    async loginPoll(loginId) {
      return loginPoll(loginId)
    },
    async logout() { store.removePlatformData(KEY); clearCaches(); pendingClaim = null },

    async models() {
      if (!getRec()?.zcode_jwt) return []
      if (catalogCache.models.length && Date.now() - catalogCache.at < 10 * 60 * 1000) return catalogCache.models
      try {
        // 1) client/configs gives a CDN URL for the model catalog (builtin_provider_config_json)
        const j = await apiGet(`${ORIGIN}/api/v1/client/configs?app_version=${encodeURIComponent(CATALOG_VERSION)}&platform=unknown`, { authorization: `Bearer ${getRec()?.zcode_jwt}` })
        const cfg = j?.data?.configs || {}
        const cdnUrl = typeof cfg.builtin_provider_config_json === 'string' ? cfg.builtin_provider_config_json.trim() : ''
        const models = []
        if (/^https:\/\//.test(cdnUrl)) {
          try {
            const cat = await fetch(cdnUrl, { signal: AbortSignal.timeout(20000) }).then((r) => r.json())
            const c = cat?.config || {}
            const ids = new Set()
            const providerRules = (c.providerConfigRules && Array.isArray(c.providerConfigRules.providerRules)) ? c.providerConfigRules.providerRules : []
            for (const rule of providerRules) {
              const list = rule?.config?.builtinModelIds
              if (Array.isArray(list)) for (const id of list) if (typeof id === 'string' && id.trim()) ids.add(id.trim())
            }
            const builtinProvider = (c.modelConfigRules && Array.isArray(c.modelConfigRules.builtinProviderModelRules)) ? c.modelConfigRules.builtinProviderModelRules : []
            for (const rule of builtinProvider) {
              const list = rule?.config?.builtinModelIds
              if (Array.isArray(list)) for (const id of list) if (typeof id === 'string' && id.trim()) ids.add(id.trim())
            }
            // per-model properties from modelRules (last matching rule wins)
            const rules = (c.modelConfigRules && Array.isArray(c.modelConfigRules.modelRules)) ? c.modelConfigRules.modelRules : []
            for (const id of ids) {
              const lowId = id.toLowerCase()
              let ctxWindow, maxOut, vision = false, levels = []
              for (const rule of rules) {
                const mm = rule?.modelMatch
                if (typeof mm !== 'string') continue
                let re
                try { re = new RegExp(mm, 'i') } catch { continue }
                if (!re.test(id) && !re.test(lowId)) continue
                const props = rule?.config?.properties || {}
                if (typeof props.contextWindow === 'number') ctxWindow = props.contextWindow
                if (props.inputFormat && typeof props.inputFormat.supportsImage === 'boolean') vision = props.inputFormat.supportsImage
                const rl = rule?.config?.optionSpecs?.reasoningLevel?.values
                if (Array.isArray(rl)) levels = rl.filter((x) => ['low', 'medium', 'high', 'xhigh', 'max'].includes(x))
                const mo = rule?.config?.optionSpecs?.maxOutputTokens?.max
                if (typeof mo === 'number') maxOut = mo
              }
              if (levels.length === 0) levels = ['low', 'high', 'max']
              models.push({
                id, name: id,
                contextWindow: ctxWindow || undefined,
                maxTokens: maxOut || undefined,
                capabilities: { streaming: true, functionCalling: true, vision, reasoning: true, reasoningLevels: levels },
              })
            }
          } catch {}
        }
        // 2) legacy builtinModels object (older servers)
        if (!models.length) {
          const raw = j?.data?.builtinModels
          const entries = raw && typeof raw === 'object' ? (Array.isArray(raw) ? raw : Object.values(raw)) : null
          if (Array.isArray(entries)) {
            for (const item of entries) {
              const id = item?.modelId || item?.id
              if (typeof id !== 'string' || !id) continue
              const caps = item?.capabilities || {}
              const reasoning = item?.reasoning || {}
              const lv = Array.isArray(reasoning?.levels) ? reasoning.levels.filter((x) => ['low', 'high', 'max'].includes(x)) : []
              models.push({
                id, name: id,
                contextWindow: Number(item.contextWindow) || undefined,
                maxTokens: Number(item.maxCompletionTokens || item.maxTokens) || undefined,
                capabilities: { streaming: true, functionCalling: true, vision: caps.vision === true, reasoning: lv.length > 0, ...(lv.length ? { reasoningLevels: lv } : {}) },
              })
            }
          }
        }
        if (!models.length) return FALLBACK_MODELS.map((m) => ({ id: m.id, name: m.name, contextWindow: m.contextWindow, maxTokens: m.maxTokens, capabilities: { streaming: true, functionCalling: true, vision: m.supportsImage, reasoning: true, reasoningLevels: m.reasoningLevels } }))
        catalogCache = { at: Date.now(), models }
        return models
      } catch {
        return FALLBACK_MODELS.map((m) => ({ id: m.id, name: m.name, contextWindow: m.contextWindow, maxTokens: m.maxTokens, capabilities: { streaming: true, functionCalling: true, vision: m.supportsImage, reasoning: true, reasoningLevels: m.reasoningLevels } }))
      }
    },

    async *chatSSE(bodyObj, signal) {
      const rec = getRec()
      if (!rec?.zcode_jwt) throw new Error('尚未登录 ZCode')
      const model = String(bodyObj.model || 'glm-5.3-flash')
      const low = model.toLowerCase()
      const channelModels = { 'start-plan': ['glm-5.4', 'glm-5.3-flash', 'glm-5.2', 'glm-5-turbo'], 'coding-plan': ['glm-5.4', 'glm-5.3', 'glm-5.3-flash'] }
      const inStart = channelModels['start-plan'].includes(low)
      const inCoding = channelModels['coding-plan'].includes(low)
      const channel = inStart ? 'start-plan' : (inCoding && rec[`coding_plan_key_${loginProvider}`]) ? 'coding-plan' : 'start-plan'
      const token = channel === 'coding-plan' ? rec[`coding_plan_key_${loginProvider}`] : rec.zcode_jwt

      // Build Anthropic body
      const callerSystem = bodyObj.system || (Array.isArray(bodyObj.messages) ? bodyObj.messages.find((m) => m.role === 'system')?.content : undefined)
      const msgs = (Array.isArray(bodyObj.messages) ? bodyObj.messages : [])
        .filter((m) => m.role !== 'system')
        .map((m) => ({ role: m.role === 'developer' ? 'user' : m.role, content: m.content }))
      // first user gets context prefix (+ caller system appended, matching official shape)
      if (msgs.length && msgs[0].role === 'user') {
        const content = Array.isArray(msgs[0].content) ? msgs[0].content.slice() : (typeof msgs[0].content === 'string' ? [{ type: 'text', text: msgs[0].content }] : [{ type: 'text', text: '' }])
        if (!(Array.isArray(content) && content[0]?.text?.startsWith('<system-reminder>'))) content.unshift(contextPrefixBlock())
        if (typeof callerSystem === 'string' && callerSystem.trim() && !content.some((b) => b?.text === callerSystem)) content.push({ type: 'text', text: callerSystem })
        msgs[0].content = content
      }
      const payload = {
        model,
        max_tokens: Number(bodyObj.max_tokens || bodyObj.max_completion_tokens || 4096),
        system: systemBlocks(model),
        messages: msgs,
        stream: true,
      }
      if (Array.isArray(bodyObj.tools) && bodyObj.tools.length) {
        payload.tools = bodyObj.tools.map((t) => ({ name: t.function.name, description: t.function.description || '', input_schema: t.function.parameters || { type: 'object', properties: {} } }))
        payload.tool_choice = bodyObj.tool_choice === 'none' ? { type: 'none' } : { type: 'auto' }
      }
      const effort = bodyObj.reasoning_effort
      if (effort && ['low', 'high', 'max'].includes(effort)) payload.output_config = { effort }

      const url = channel === 'coding-plan' ? CODING_MESSAGES : PLAN_MESSAGES
      const hh = headers({ authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01' })
      if (channel === 'coding-plan') delete hh['HTTP-Referer']
      const res = await fetch(url, { method: 'POST', headers: hh, body: JSON.stringify(payload), signal })
      if (!res.ok) {
        const t = await res.text().catch(() => '')
        throw new Error(`ZCode 上游失败 HTTP ${res.status}：${t.slice(0, 200)}`)
      }
      const decoder = new TextDecoder()
      let buf = ''
      for await (const part of res.body) {
        buf += decoder.decode(part, { stream: true })
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''
        for (const line of lines) {
          const l = line.trim()
          if (!l.startsWith('data:')) continue
          const data = l.slice(5).trim()
          if (data === '[DONE]') continue
          try {
            const ev = JSON.parse(data)
            if (ev.type === 'content_block_delta') {
              const d = ev.delta || {}
              if (typeof d.text === 'string' && d.text) yield `data: ${JSON.stringify({ id: 'zc', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta: { content: d.text }, finish_reason: null }] })}\n\n`
              if (typeof d.thinking === 'string' && d.thinking) yield `data: ${JSON.stringify({ id: 'zc', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta: { reasoning_content: d.thinking }, finish_reason: null }] })}\n\n`
            } else if (ev.type === 'message_stop') {
              yield `data: ${JSON.stringify({ id: 'zc', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`
            } else if (ev.type === 'error') {
              yield `data: ${JSON.stringify({ error: { message: ev.error?.message || 'ZCode 上游错误', type: 'upstream_error' } })}\n\n`
            }
          } catch {}
        }
      }
      if (buf) yield `data: ${JSON.stringify({ id: 'zc', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`
      yield 'data: [DONE]\n\n'
    },
  }

  function fmtTokens(n) {
    const v = Number(n) || 0
    if (v >= 1e8) return (v / 1e8).toFixed(2).replace(/\.00$/, '') + ' 亿'
    if (v >= 1e4) return (v / 1e4).toFixed(2).replace(/\.00$/, '') + ' 万'
    return String(v)
  }
}
