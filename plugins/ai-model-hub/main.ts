// ai-model-hub — multi-platform AI account aggregator plugin for Alma.
// Integrates WorkBuddy, WPS 灵犀, MiniMax Code, Loomy, ZCode, ModelScope, 千问办公, AutoClaw, 豆包.
import { spawn } from 'node:child_process'
import * as path from 'node:path'
import * as os from 'node:os'

const PROXY_PORT = 17994
const HEALTH_TIMEOUT_MS = 1500
const OAUTH_TIMEOUT_MS = 11 * 60 * 1000

const PLATFORMS = [
  { key: 'wb-cn', providerId: 'workbuddy', name: 'WorkBuddy', short: 'WB国内' },
  { key: 'wb-global', providerId: 'workbuddy-global', name: 'WorkBuddy 国际版', short: 'WB国际' },
  { key: 'lingxi', providerId: 'lingxi', name: 'WPS 灵犀', short: '灵犀' },
  { key: 'mm-cn', providerId: 'minimax', name: 'MiniMax', short: 'MM国内' },
  { key: 'mm-global', providerId: 'minimax-global', name: 'MiniMax 国际版', short: 'MM国际' },
  { key: 'loomy', providerId: 'loomy', name: 'Loomy', short: 'Loomy' },
  { key: 'zcode', providerId: 'zcode', name: 'ZCode（智谱）', short: 'ZCode' },
  { key: 'zcode-intl', providerId: 'zcode-intl', name: 'ZCode 国际版', short: 'ZCodeI' },
  { key: 'modelscope', providerId: 'modelscope', name: 'ModelScope (魔搭)', short: '魔搭' },
  { key: 'modelscope-intl', providerId: 'modelscope-intl', name: 'ModelScope 国际版', short: '魔搭I' },
  { key: 'qwenwork', providerId: 'qwenwork', name: '千问办公', short: '千问' },
  { key: 'qwenwork-intl', providerId: 'qwenwork-intl', name: '千问办公 (国际版)', short: '千问I' },
  { key: 'autoclaw', providerId: 'autoclaw', name: 'AutoClaw (智谱)', short: 'AC' },
  { key: 'autoclaw-intl', providerId: 'autoclaw-intl', name: 'AutoClaw 国际版', short: 'ACI' },
  { key: 'doubao', providerId: 'doubao', name: '豆包', short: '豆包' },
]
const P_BY_KEY: Record<string, typeof PLATFORMS[number]> = Object.fromEntries(PLATFORMS.map((p) => [p.key, p]))

function nodeCandidates(): string[] {
  const list: string[] = []
  const env = process.env
  if (env.WORKBUDDY_NODE) list.push(env.WORKBUDDY_NODE)
  if (process.execPath && /node(\.exe)?$/i.test(process.execPath)) list.push(process.execPath)
  if (process.execPath) {
    const appDir = path.dirname(process.execPath)
    list.push(path.join(appDir, 'alma-server', 'runtime', 'node.exe'))
    list.push(path.join(appDir, 'resources', 'runtime', 'node.exe'))
  }
  list.push('node')
  return list.filter((v, i, a) => v && a.indexOf(v) === i)
}

async function proxyHealth(port: number): Promise<any | null> {
  if (!port) return null
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), HEALTH_TIMEOUT_MS)
    const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: ctrl.signal })
    clearTimeout(t)
    if (!r.ok) return null
    const j: any = await r.json().catch(() => null)
    return j && j.service === 'ai-hub-proxy' ? j : null
  } catch { return null }
}

async function startProxy(context: any): Promise<{ port: number; child: any | null }> {
  const storageDir = context.storagePath || path.join(os.homedir(), '.ai-model-hub-provider')
  const legacyWbDir = path.join(path.dirname(storageDir), 'workbuddy-provider')
  if (await proxyHealth(PROXY_PORT)) return { port: PROXY_PORT, child: null }

  const script = path.join(context.extensionPath, 'proxy.mjs')
  const bins = nodeCandidates()
  let index = 0
  let lastErr: any

  return new Promise((resolve, reject) => {
    const tryNext = () => {
      if (index >= bins.length) { reject(lastErr || new Error('no usable node runtime')); return }
      const bin = bins[index++]
      let child: any
      try {
        child = spawn(bin, [script], {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          env: {
            ...process.env,
            AIHUB_PROXY_PORT: String(PROXY_PORT),
            AIHUB_DATA_DIR: storageDir,
            AIHUB_LEGACY_WB_DIR: legacyWbDir,
            DSH_HOME: storageDir,
          },
        })
      } catch (e) { lastErr = e; setTimeout(tryNext, 50); return }

      let settled = false
      let out = ''
      const finishFail = async (err: any) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        lastErr = err
        try { child.kill() } catch {}
        if (await proxyHealth(PROXY_PORT)) { resolve({ port: PROXY_PORT, child: null }); return }
        tryNext()
      }
      const timer = setTimeout(() => finishFail(new Error('proxy start timeout')), 15000)

      child.stdout.on('data', (d: any) => {
        if (settled) return
        out += d.toString()
        const m = /READY (\d+)/.exec(out)
        if (m) { settled = true; clearTimeout(timer); resolve({ port: Number(m[1]), child }) }
      })
      child.stderr.on('data', (d: any) => {
        const line = d.toString().trim()
        if (line) context.logger.info(`[ai-hub] ${line}`)
      })
      child.on('exit', (code: number) => finishFail(new Error(`proxy exited with code ${code}`)))
      child.on('error', (e: any) => finishFail(e))
    }
    tryNext()
  })
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const almaBase = () => process.env.ALMA_API_URL || 'http://127.0.0.1:23001'

async function pGet(baseUrl: string, platKey: string, action: string, force = false): Promise<any> {
  const r = await fetch(`${baseUrl}/p/${platKey}/${action}${force ? '?force=1' : ''}`)
  const j: any = await r.json().catch(() => null)
  if (!r.ok || (j && j.ok === false)) throw new Error(j?.error?.message || j?.error || `HTTP ${r.status}`)
  return j
}
async function pPost(baseUrl: string, platKey: string, action: string, body: any): Promise<any> {
  const r = await fetch(`${baseUrl}/p/${platKey}/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
  })
  const j: any = await r.json().catch(() => null)
  if (!r.ok || (j && j.ok === false)) throw new Error(j?.error?.message || j?.error || `HTTP ${r.status}`)
  return j
}

// Open a URL in the system default browser. Alma's context.ui.openExternal is a no-op
// when the server runs headless (it only logs "[headless] openExternal: …"), so fall back
// to spawning the platform opener ourselves.
async function openInBrowser(ui: any, url: string): Promise<boolean> {
  if (!url) return false
  try {
    const ok = await ui?.openExternal?.(url)
    // headless openExternal resolves true without opening anything → still spawn ourselves
    void ok
  } catch {}
  try {
    const p = process.platform
    if (p === 'win32') {
      // Avoid `cmd /c start`: URLs containing `&` get split into separate commands.
      const c = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true })
      c.on('error', () => {})
      c.unref()
      return true
    }
    if (p === 'darwin') {
      const c = spawn('open', [url], { detached: true, stdio: 'ignore' })
      c.on('error', () => {})
      c.unref()
      return true
    }
    const c = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' })
    c.on('error', () => {})
    c.unref()
    return true
  } catch { return false }
}

export async function activate(context: any) {
  let proxy: { port: number; child: any | null }
  try {
    proxy = await startProxy(context)
    context.logger.info(`ai-hub proxy ready on 127.0.0.1:${proxy.port}`)
  } catch (e: any) {
    context.logger.error(`ai-hub proxy failed: ${e?.message || e}`)
    return { dispose() {} }
  }

  const base = () => `http://127.0.0.1:${proxy.port}`
  const disposables: any[] = []
  let statusItem: any = null
  let claimItem: any = null
  let timer: any = null

  async function autoEnableModels(provId: string, platKey: string) {
    try {
      const pid = `plugin:${context.id}:${provId}`
      const listJ: any = await (await fetch(`${almaBase()}/api/models`)).json().catch(() => null)
      const existing = Array.isArray(listJ?.data) ? listJ.data.filter((m: any) => m.providerId === pid).map((m: any) => m.id) : []
      const j = await pGet(base(), platKey, 'models')
      const ids = (j.models || []).map((m: any) => m.id)
      const merged = Array.from(new Set([...existing, ...ids]))
      if (!merged.length) return
      await fetch(`${almaBase()}/api/providers/${encodeURIComponent(pid)}/models`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ models: merged }),
      })
    } catch (e: any) {
      context.logger.warn(`autoEnableModels failed: ${e?.message || e}`)
    }
  }

  async function runPlatformLogin(platKey: string, method?: string): Promise<{ success: boolean; error?: string }> {
    const plat = P_BY_KEY[platKey]
    const ui = context.ui || {}
    try {
      if (!method) {
        const ch = await pGet(base(), platKey, 'login-choices')
        const choices = ch.choices || []
        const pickFrom = async (list: any[]) => {
          if (ui.showQuickPick) {
            const picked = await ui.showQuickPick(list, { title: `登录 ${plat.name} · 选择登录方式` })
            return typeof picked === 'string' ? list.find((c) => c.value === picked) || { value: picked } : picked
          }
          return list[0]
        }
        if (choices.length === 1) {
          const c0 = choices[0]
          if (c0?.url) { await openInBrowser(ui, c0.url) }
          method = c0?.then || c0?.value
        } else {
          const picked: any = await pickFrom(choices)
          if (picked === undefined) return { success: false, error: '已取消' }
          if (picked?.url) {
            await openInBrowser(ui, picked.url)
            ui.showNotification?.(`已在浏览器打开：${picked.url}`, { type: 'info', duration: 8000 })
            // after opening the page, continue with the follow-up method (e.g. paste the key)
            method = picked.then || picked.value
          } else method = picked?.value
        }
      }

      if (method === 'loomy-sms' || method.endsWith('-sms')) {
        if (!ui.showInputBox) return { success: false, error: '不支持输入框' }
        const phone = await ui.showInputBox({ title: `登录 ${plat.name}`, prompt: '输入手机号（11 位中国大陆手机号，用于接收短信验证码）', placeholder: '13800000000' })
        if (phone === undefined) return { success: false, error: '已取消' }
        const sent = await pPost(base(), platKey, 'sms/send', { phone })
        if (!sent?.ok) {
          ui.showNotification?.(`${plat.name}发送验证码失败：${sent?.error || '未知错误'}`, { type: 'error' })
          return { success: false, error: sent?.error }
        }
        ui.showNotification?.(`${plat.name}验证码已发送，请查收手机短信。`, { type: 'info' })
        const code = await ui.showInputBox({ title: `登录 ${plat.name} · 输入验证码`, prompt: '输入收到的 6 位短信验证码', password: false })
        if (code === undefined) return { success: false, error: '已取消' }
        const ver = await pPost(base(), platKey, 'sms/verify', { flowId: sent.flowId, code })
        if (ver?.ok) {
          ui.showNotification?.(ver.message || `${plat.name}登录成功`, { type: 'success' })
          await autoEnableModels(plat.providerId, platKey)
          await refreshStatus(true)
          return { success: true }
        }
        ui.showNotification?.(`${plat.name}登录失败：${ver?.error || '未知错误'}`, { type: 'error' })
        return { success: false, error: ver?.error }
      }
      if (method === 'modelscope-key') {
        if (!ui.showInputBox) return { success: false, error: '不支持输入框' }
        const isIntl = platKey.endsWith('-intl')
        const tokenUrl = isIntl ? 'https://www.modelscope.ai/my/myaccesstoken' : 'https://www.modelscope.cn/my/myaccesstoken'
        const input = await ui.showInputBox({
          title: `登录 ${plat.name} · 粘贴 API Key`,
          prompt: `粘贴魔搭访问令牌（形如 ms-…）。还没有？去 ${tokenUrl} 生成 → 复制`,
          placeholder: 'ms-…',
          password: true,
        })
        if (input === undefined) return { success: false, error: '已取消' }
        const j = await pPost(base(), platKey, 'login/paste', { input })
        if (j?.ok) {
          ui.showNotification?.(`${plat.name}：${j.message || '登录成功'}`, { type: 'success' })
          await autoEnableModels(plat.providerId, platKey)
          await refreshStatus(true)
          return { success: true }
        }
        ui.showNotification?.(`${plat.name}登录失败：${j?.error || '未知错误'}`, { type: 'error' })
        return { success: false, error: j?.error }
      }
      if (method === 'doubao-cookie') {
        if (!ui.showInputBox) return { success: false, error: '不支持输入框' }
        const input = await ui.showInputBox({
          title: `登录 ${plat.name} · 粘贴 Cookie`,
          prompt: '在浏览器登录 doubao.com 后，复制整段 Cookie（含 sessionid=…）或整段 Copy as cURL',
          password: true,
        })
        if (input === undefined) return { success: false, error: '已取消' }
        const j = await pPost(base(), platKey, 'login/paste', { input })
        if (j?.ok) {
          ui.showNotification?.(`${plat.name}：${j.message || '登录成功'}`, { type: 'success' })
          await autoEnableModels(plat.providerId, platKey)
          await refreshStatus(true)
          return { success: true }
        }
        ui.showNotification?.(`${plat.name}登录失败：${j?.error || '未知错误'}`, { type: 'error' })
        return { success: false, error: j?.error }
      }
      if (method === 'lingxi-paste') {
        if (!ui.showInputBox) return { success: false, error: '不支持输入框' }
        const input = await ui.showInputBox({
          title: `登录 ${plat.name} · 粘贴 wps_sid`,
          prompt: '粘贴 wps_sid 的值或整段 Cookie（会自动解析）',
          password: true,
        })
        if (input === undefined) return { success: false, error: '已取消' }
        const j = await pPost(base(), platKey, 'login/paste', { input })
        if (j?.ok) {
          ui.showNotification?.(`${plat.name}：${j.message || '登录成功'}`, { type: 'success' })
          await autoEnableModels(plat.providerId, platKey)
          await refreshStatus(true)
          return { success: true }
        }
        ui.showNotification?.(`${plat.name}登录失败：${j?.error || '未知错误'}`, { type: 'error' })
        return { success: false, error: j?.error }
      }

      const start = await pPost(base(), platKey, 'login/start', { method })
      if (start.verificationUri) {
        await openInBrowser(ui, start.verificationUri)
        ui.showNotification?.(start.message || `已打开 ${plat.name} 授权页，请在浏览器确认。`, { type: 'info', duration: 15000 })
      } else if (start.message) {
        ui.showNotification?.(start.message, { type: 'info', duration: 12000 })
      }

      const deadline = Date.now() + OAUTH_TIMEOUT_MS
      while (Date.now() < deadline) {
        await sleep(2000)
        try {
          const j = await pPost(base(), platKey, 'login/poll', { loginId: start.loginId })
          if (j?.done) {
            if (j.error) {
              ui.showNotification?.(`${plat.name}登录失败：${j.error}`, { type: 'error' })
              return { success: false, error: j.error }
            }
            ui.showNotification?.(`${plat.name}：${j.message || '登录成功'}`, { type: 'success' })
            await autoEnableModels(plat.providerId, platKey)
            await refreshStatus(true)
            return { success: true }
          }
        } catch {}
      }
      return { success: false, error: '登录超时' }
    } catch (e: any) {
      const msg = String(e?.message || e)
      context.ui?.showNotification?.(`${plat.name}登录异常：${msg}`, { type: 'error' })
      return { success: false, error: msg }
    }
  }

  // Map an Alma model string to our platform key, e.g.
  // "plugin:ai-model-hub:workbuddy:fast-model" or "<...>:workbuddy:fast-model"
  const modelToPlatKey = (modelStr: string | undefined): string | null => {
    if (!modelStr) return null
    const m = String(modelStr)
    if (!m.includes(context.id)) return null
    for (const plat of PLATFORMS) {
      if (m.includes(`:${plat.providerId}:`) || m.startsWith(`${plat.providerId}:`)) return plat.key
    }
    return null
  }

  let lastShownPlatKey: string | null | undefined = undefined
  let lastShownBalanceText = ''

  const currentPlatKey = async (): Promise<string | null> => {
    try {
      const t = await context.chat?.getActiveThread?.()
      return modelToPlatKey(t?.model)
    } catch { return null }
  }

  const refreshStatus = async (force = false) => {
    const platKey = await currentPlatKey()
    const plat = platKey ? P_BY_KEY[platKey] : null

    if (!plat) {
      if (statusItem) { statusItem.text = ''; statusItem.hide?.() }
      if (claimItem) claimItem.hide?.()
      return
    }

    // Show cached text immediately (no network wait), then refresh in the background
    if (statusItem) {
      statusItem.show?.()
      const cached = menuCache[plat.key]
      if (cached) statusItem.text = `${plat.name} · ${cached.balStr}`
      else if (lastShownPlatKey === platKey && lastShownBalanceText) statusItem.text = lastShownBalanceText
      statusItem.tooltip = `当前模型所属：${plat.name}（点击查看实时积分、领取签到或切换账号）`
    }

    // credits + checkin fetched in parallel (one round trip)
    const st = await fetchPlatStatus(plat.key, force).catch(() => null)
    if (!st) return

    if (statusItem) {
      statusItem.text = `${plat.name} · ${st.balStr}`
      lastShownPlatKey = platKey
      lastShownBalanceText = statusItem.text
    }

    if (claimItem) {
      if (st.claimable) {
        claimItem.text = '领积分'
        claimItem.tooltip = `${plat.name}今日有可领积分（点击领取）`
        claimItem.show?.()
      } else claimItem.hide?.()
    }
  }

  // Background prewarm: fill the cache for all signed-in platforms so the menu opens with data
  const prewarmAll = async () => {
    try {
      const h: any = await proxyHealth(proxy.port)
      if (!h?.platforms) return
      const keys = PLATFORMS.filter((p) => h.platforms?.[p.key]?.signedIn).map((p) => p.key)
      await Promise.all(keys.map((k) => fetchPlatStatus(k, false).catch(() => null)))
    } catch {}
  }

  const claimOne = async (platKey: string): Promise<string> => {
    try {
      const j = await pPost(base(), platKey, 'claim', {})
      return j?.message || `${P_BY_KEY[platKey].name} 领取完成`
    } catch (e: any) {
      return `${P_BY_KEY[platKey].name} 领取失败：${e?.message || e}`
    }
  }

  const claimAllClaimable = async () => {
    const msgs: string[] = []
    for (const p of PLATFORMS) {
      try {
        const ck = await pGet(base(), p.key, 'checkin', true)
        if (ck?.claimable) msgs.push(await claimOne(p.key))
      } catch {}
    }
    context.ui?.showNotification?.(msgs.length ? msgs.join('；') : '今天没有可领取的积分了', { type: msgs.length ? 'success' : 'info', duration: 12000 })
    await refreshStatus(true)
  }

  const fmtNum = (n: number) => Math.abs(n - Math.round(n)) < 0.005 ? Math.round(n).toLocaleString('en-US') : n.toFixed(2)

  // ---- Same-model, multi-channel speed benchmark ----
  // Normalise model ids/display names so channels with date/region/promo suffixes
  // (e.g. `deepseek-v4.1-flash`, `deepseek-v4.1-flash-1214`,
  // `person-deepseek-v4-1-flash-261017` / `DeepSeek V4.1 Flash · 1214 更新 0.01x`)
  // group under the same model for side-by-side comparison.
  function canonicalModel(id: string, name: string): string {
    let s = String(name || '').trim()
    s = s.replace(/[（(][^）)]*[）)]\s*$/, '').split(/·|\||—/)[0].trim()
    if (!/[A-Za-z]/.test(s)) s = String(id || '')
    s = s.replace(/^[A-Za-z0-9_.-]+\//, '').replace(/^(?:person-|zai_|zaicoding_)/i, '')
    s = s.toLowerCase().replace(/[_\s.]+/g, '-')
    s = s.replace(/^qwen-/i, 'qwen')
    s = s.replace(/-+/g, '-').replace(/^-|-$/g, '')
    for (let i = 0; i < 4; i++) {
      const prev = s
      s = s.replace(/-(?:\d{4}|\d{6}|\d{8}|sg|paid|free)$/, '')
      if (s === prev) break
    }
    return s || String(id || '').toLowerCase()
  }

  const BENCH_PROMPTS = [
    { label: '长输出（推荐：测吐字速度，约 200 字）', value: 'long', prompt: '请写一段约 200 字的中文介绍，主题是秋天，不要使用列表或标题。', max_tokens: 512 },
    { label: '短回复（测首字延迟）', value: 'short', prompt: '请只回复两个字：成功', max_tokens: 64 },
    { label: '代码题（测长文本生成）', value: 'code', prompt: '请用 JavaScript 写一个防抖函数 debounce，并附上简短说明。', max_tokens: 768 },
  ]

  async function runBenchmark() {
    const ui = context.ui || {}
    if (!ui.showQuickPick) return
    const h: any = await proxyHealth(proxy.port)
    const signedIn = PLATFORMS.filter((p) => !!h?.platforms?.[p.key]?.signedIn)
    if (!signedIn.length) { ui.showNotification?.('请先登录至少一个平台', { type: 'info' }); return }

    // Collect each platform's model catalog (in parallel) and group by canonical model name
    const catalogs = await Promise.all(signedIn.map(async (p) => {
      try { return { key: p.key, name: p.name, models: (await pGet(base(), p.key, 'models')).models || [] } }
      catch { return { key: p.key, name: p.name, models: [] } }
    }))
    const byModel = new Map<string, Map<string, { id: string; name: string }>>()
    for (const c of catalogs) {
      for (const m of c.models) {
        const id = String(m?.id || '')
        if (!id) continue
        const ck = canonicalModel(id, String(m?.name || ''))
        if (!byModel.has(ck)) byModel.set(ck, new Map())
        const cur = byModel.get(ck)!.get(c.key)
        // Prefer the least-suffixed / shortest exact id as this channel's representative
        if (!cur || id.length < cur.id.length) byModel.get(ck)!.set(c.key, { id, name: String(m?.name || '') })
      }
    }
    const shared = [...byModel.entries()]
      .filter(([, chans]) => chans.size >= 2)
      .sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))
    if (!shared.length) { ui.showNotification?.('当前已登录平台之间没有共同的模型', { type: 'info' }); return }

    const modelPick = await ui.showQuickPick(
      shared.map(([ck, chans]) => {
        const ids = [...chans.values()].map((v) => v.id)
        const display = ids.sort((a, b) => a.length - b.length)[0]
        return {
          label: display,
          description: `${chans.size} 个渠道`,
          detail: [...chans.keys()].map((k) => P_BY_KEY[k]?.name || k).join(' · '),
          value: ck,
        }
      }),
      { title: '同模型多渠道测速 · 选择模型', placeholder: '已合并日期/区域/促销等说明后缀，只列出共同模型' },
    )
    const ck = typeof modelPick === 'string' ? modelPick : modelPick?.value
    if (!ck) return
    const chans = byModel.get(ck)!
    const modelIds: Record<string, string> = {}
    for (const [k, v] of chans) modelIds[k] = v.id

    const presetPick = await ui.showQuickPick(
      BENCH_PROMPTS.map((p) => ({ label: p.label, value: p.value })),
      { title: '选择测试内容', placeholder: '同一提示词在所有渠道并发测试，会消耗少量真实额度' },
    )
    const presetVal = typeof presetPick === 'string' ? presetPick : presetPick?.value
    if (!presetVal) return
    const preset = BENCH_PROMPTS.find((p) => p.value === presetVal) || BENCH_PROMPTS[0]

    ui.showNotification?.(`正在并发测速 ${chans.size} 个渠道（${preset.label}）…`, { type: 'info', duration: 3000 })
    let resp: any
    try {
      const r = await fetch(`${base()}/benchmark`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: ck, modelIds, prompt: preset.prompt, max_tokens: preset.max_tokens, platforms: [...chans.keys()] }),
        signal: AbortSignal.timeout(150000),
      })
      resp = await r.json()
    } catch (e: any) {
      ui.showNotification?.(`测速失败：${e?.message || e}`, { type: 'error' })
      return
    }
    const results = Array.isArray(resp?.results) ? resp.results : []
    const okRes = results.filter((r: any) => r.ok)
    const summary = okRes.map((r: any) => `${r.name} ${r.tokensPerSec} tok/s（首字 ${(r.ttfbMs / 1000).toFixed(1)}s）`).join('；')
    ui.showNotification?.(summary ? `测速完成：${summary}` : '测速完成：所有渠道均失败', { type: 'info', duration: 12000 })

    const options = results.map((r: any, idx: number) => ({
      label: `${idx === 0 && r.ok ? '🏆 ' : ''}${r.name || P_BY_KEY[r.platform]?.name || r.platform} · ${r.ok ? `${r.tokensPerSec} tok/s` : '失败'}`,
      detail: r.ok
        ? `模型 ${r.model} · 首字 ${(r.ttfbMs / 1000).toFixed(2)}s · 总 ${(r.totalMs / 1000).toFixed(2)}s · 输出 ${r.outputTokens} tok${r.tokensEstimated ? '（估算）' : ''} · ${r.outputChars} 字`
        : `模型 ${r.model || modelIds[r.platform] || ck} · ${String(r.error || '未知错误').slice(0, 160)}`,
      value: `detail:${idx}`,
    }))
    options.push({ label: '重新测一次…', value: 'again' })
    const picked = await ui.showQuickPick(options, {
      title: `测速结果 · ${ck}（按 tok/s 排序）`,
      placeholder: '结果会消耗真实额度，数值受当时网络与上游负载影响',
    })
    const v = typeof picked === 'string' ? picked : picked?.value
    if (v === 'again') return runBenchmark()
  }

  // ---- per-platform cache (menu opens instantly; data refreshed on demand) ----
  type PlatCache = { balStr: string; claimable: boolean; checkKnown: boolean; at: number }
  const menuCache: Record<string, PlatCache> = {}

  const unitOf = (k: string) => k === 'lingxi' ? '智点' : (k === 'zcode' || k === 'zcode-intl') ? 'token' : '积分'

  const isAuthErr = (msg: string) => /401|revoked|登录已过期|登录失效|尚未登录|rejected by the upstream gateway|re-login/i.test(msg)

  async function fetchPlatStatus(k: string, force = false): Promise<PlatCache> {
    let balStr = '读取失败'
    let claimable = false
    let checkKnown = false
    const [cRes, ckRes] = await Promise.allSettled([
      pGet(base(), k, 'credits', force),
      pGet(base(), k, 'checkin', force),
    ])
    if (cRes.status === 'fulfilled') {
      const c = cRes.value
      if (typeof c?.total === 'number') balStr = `${fmtNum(c.total)} ${c.unit || unitOf(k)}`
    } else {
      const msg = String(cRes.reason?.message || cRes.reason || '')
      if (isAuthErr(msg)) balStr = '登录已失效'
    }
    if (ckRes.status === 'fulfilled') {
      const ck = ckRes.value
      if (ck && typeof ck.claimable === 'boolean') { claimable = !!ck.claimable; checkKnown = true }
    }
    const out = { balStr, claimable, checkKnown, at: Date.now() }
    menuCache[k] = out
    return out
  }

  const openMainMenu = async (): Promise<any> => {
    const ui = context.ui || {}
    if (!ui.showQuickPick) return
    // signed-in list comes from the proxy health (fast, local)
    let h: any = await proxyHealth(proxy.port)
    const signedIn = PLATFORMS.filter((p) => !!h?.platforms?.[p.key]?.signedIn)
    const signedInKeys = signedIn.map((p) => p.key)
    const unsignedCount = PLATFORMS.length - signedIn.length

    // Build rows purely from cache — no network here, so the menu opens instantly.
    const rows = signedIn.map((p) => {
      const c = menuCache[p.key]
      return {
        plat: p,
        balStr: c ? c.balStr : '点此刷新',
        claimable: c ? c.claimable : false,
        checkKnown: c ? c.checkKnown : false,
      }
    })
    rows.sort((a, b) => Number(b.claimable) - Number(a.claimable))

    const options: any[] = []
    for (const r of rows) {
      const stateText = r.balStr === '登录已失效'
        ? '点我重新登录'
        : r.claimable
        ? '✦ 今日可领 · 点击领取'
        : r.checkKnown ? (r.claimable ? '' : '今日已领') : '点击刷新余额'
      options.push({
        label: r.balStr === '登录已失效' ? `${r.plat.name}（需重新登录）` : r.plat.name,
        detail: `${r.balStr}  ·  ${stateText}`,
        value: r.balStr === '登录已失效' ? `relogin:${r.plat.key}` : `plat:${r.plat.key}`,
      })
    }

    options.push({ label: '📊 同模型多渠道测速对比…', value: 'benchmark' })
    options.push({ label: '刷新全部实时积分', value: 'refresh-all' })
    if (rows.some((r) => r.claimable)) {
      options.push({ label: `一键领取全部可领积分（${rows.filter((r) => r.claimable).length} 个平台）`, value: 'claim-all' })
    }
    options.push({
      label: unsignedCount > 0 ? `登录平台…（${unsignedCount} 个未登录）` : '登录平台…',
      value: 'sub-login',
    })
    if (rows.length) options.push({ label: `退出登录…（已登录 ${rows.length} 个）`, value: 'sub-logout' })

    const picked = await ui.showQuickPick(options, {
      title: '多平台 AI 模型聚合 · 积分与账号',
      placeholder: '点平台行即可刷新该平台余额 / 领取签到',
    })
    const val: string | undefined = typeof picked === 'string' ? picked : picked?.value
    if (!val) return

    if (val === 'benchmark') { await runBenchmark(); return openMainMenu() }
    if (val === 'refresh-all') {
      ui.showNotification?.('正在刷新所有平台积分…', { type: 'info', duration: 2000 })
      await Promise.all(signedInKeys.map((k) => fetchPlatStatus(k, true).catch(() => null)))
      await refreshStatus(true)
      return openMainMenu()
    }
    if (val === 'claim-all') { await claimAllClaimable(); return openMainMenu() }

    if (val.startsWith('plat:')) {
      const k = val.slice(5)
      const p = P_BY_KEY[k]
      // 1) refresh this platform's balance + checkin state
      let st: PlatCache
      try { st = await fetchPlatStatus(k, true) } catch { st = { balStr: '读取失败', claimable: false, checkKnown: false, at: Date.now() } }
      if (st.claimable) {
        // 2) claimable → claim right away, then refresh again
        const msg = await claimOne(k)
        ui.showNotification?.(msg, { type: 'success', duration: 8000 })
        try { await fetchPlatStatus(k, true) } catch {}
      } else {
        ui.showNotification?.(`${p.name}：${st.balStr}${st.checkKnown ? (st.claimable ? '' : ' · 今日已领') : ''}`, { type: 'info', duration: 4000 })
      }
      await refreshStatus(true)
      return openMainMenu()
    }

    if (val.startsWith('relogin:')) {
      const k = val.slice(8)
      await runPlatformLogin(k)
      delete menuCache[k]
      await refreshStatus(true)
      return openMainMenu()
    }

    const signedOutKeys = PLATFORMS.filter((p) => !signedInKeys.includes(p.key)).map((p) => p.key)
    if (val === 'sub-login') {
      const s2 = await ui.showQuickPick(
        PLATFORMS.map((p) => ({
          label: p.name,
          detail: !signedInKeys.includes(p.key) ? '未登录 · 点击登录' : (menuCache[p.key]?.balStr === '登录已失效' ? '登录已失效 · 点击重新登录' : '已登录 · 点击可重新登录（切换账号）'),
          value: p.key,
        })),
        { title: '选择要登录 / 重新登录的平台' },
      )
      const k = typeof s2 === 'string' ? s2 : s2?.value
      if (k) await runPlatformLogin(k)
      await refreshStatus(true)
      return openMainMenu()
    }
    if (val === 'sub-logout') {
      const s2 = await ui.showQuickPick(
        signedInKeys.map((k) => ({ label: P_BY_KEY[k].name, detail: '点击退出此平台登录', value: k })),
        { title: '选择要退出的平台' },
      )
      const k = typeof s2 === 'string' ? s2 : s2?.value
      if (k) {
        const ok = await ui.showConfirmDialog?.(`确定退出 ${P_BY_KEY[k].name} 登录吗？`, { title: '退出登录' })
        if (ok !== false) {
          await pPost(base(), k, 'logout', {})
          delete menuCache[k]
          await refreshStatus(true)
        }
      }
      return openMainMenu()
    }
  }

  for (const plat of PLATFORMS) {
    const fetchModels = async () => {
      try { return (await pGet(base(), plat.key, 'models')).models || [] } catch (e: any) { context.logger.warn(`models ${plat.key}: ${e?.message || e}`); return [] }
    }
    disposables.push(context.providers.register({
      id: plat.providerId,
      name: plat.name,
      description: `${plat.name} 模型（多平台聚合插件）`,
      authType: 'oauth',
      sdkType: 'openai-compatible',
      isAuthenticated: async () => {
        let h = await proxyHealth(proxy.port)
        if (!h) { try { proxy = await startProxy(context); h = await proxyHealth(proxy.port) } catch { return false } }
        return !!h?.platforms?.[plat.key]?.signedIn
      },
      authenticate: async () => runPlatformLogin(plat.key),
      logout: async () => { await pPost(base(), plat.key, 'logout', {}); await refreshStatus(true) },
      getModels: fetchModels,
      fetchModels,
      getSDKConfig: async () => ({ apiKey: 'ai-hub-local', baseURL: `${base()}/v1`, headers: { 'X-AIHub-Platform': plat.key } }),
    }))
  }

  setTimeout(async () => {
    for (const plat of PLATFORMS) {
      try {
        const h = await proxyHealth(proxy.port)
        if (h?.platforms?.[plat.key]?.signedIn) await autoEnableModels(plat.providerId, plat.key)
      } catch {}
    }
  }, 3000).unref?.()

  try {
    const cmd = context.commands?.register?.('manage', { title: '多平台 AI 积分与账号管理', description: '查看实时积分、领取签到、登录或退出平台', handler: openMainMenu })
    const claimCmd = context.commands?.register?.('claimAll', { title: '一键领取各平台积分', description: '领取所有已登录平台今日可领的积分', handler: claimAllClaimable })
    disposables.push(cmd, claimCmd)

    statusItem = context.ui?.createStatusBarItem?.({ id: 'ai-hub-status', alignment: 'left', priority: 20 })
    if (statusItem) { statusItem.text = 'AI 积分'; statusItem.command = `${context.id}.manage`; statusItem.show?.() }
    claimItem = context.ui?.createStatusBarItem?.({ id: 'ai-hub-claim', alignment: 'left', priority: 21 })
    if (claimItem) { claimItem.text = '领积分'; claimItem.command = `${context.id}.claimCurrent`; claimItem.hide?.() }
    const claimCurrentCmd = context.commands?.register?.('claimCurrent', { title: '领取当前平台积分', handler: async () => {
      const k = await currentPlatKey()
      if (k) {
        const msg = await claimOne(k)
        context.ui?.showNotification?.(msg, { type: 'success', duration: 8000 })
      }
      await refreshStatus(true)
    } })
    disposables.push(claimCurrentCmd)

    refreshStatus(true)
    // prewarm the menu cache in the background (so opening the menu shows values right away)
    setTimeout(() => { prewarmAll().catch(() => {}) }, 1500).unref?.()
    let lastCreditPollAt = 0
    timer = setInterval(async () => {
      const k = await currentPlatKey()
      const now = Date.now()
      // Re-read credits when switching models, after an action, or every 60s (local model check every 3s)
      if (k !== lastShownPlatKey || now - lastCreditPollAt >= 60000) {
        lastCreditPollAt = now
        await refreshStatus(true)
      }
    }, 3000)
    // refresh on thread switch only (avoid hitting the network on every message send/receive)
    try {
      for (const hk of ['thread.activated', 'app.ready']) {
        const sub = context.events?.on?.(hk, async () => { await refreshStatus(true); prewarmAll().catch(() => {}) })
        if (sub) disposables.push(sub)
      }
    } catch {}
  } catch {}

  return {
    dispose() {
      try { timer && clearInterval(timer) } catch {}
      try { statusItem?.dispose?.() } catch {}
      try { claimItem?.dispose?.() } catch {}
      for (const d of disposables) try { d?.dispose?.() } catch {}
      try { if (proxy?.child) proxy.child.kill() } catch {}
    },
  }
}
