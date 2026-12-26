// WorkBuddy provider for Alma (v2, standalone — no DeepSeek Harness required).
//
// Starts a loopback-only OpenAI-compatible proxy (proxy.mjs) which handles OAuth
// sign-in with WorkBuddy directly, token refresh and the upstream protocol, and
// registers it as an Alma model provider with `authType: 'oauth'`.
import { spawn } from 'node:child_process'
import * as path from 'node:path'
import * as os from 'node:os'

const PROVIDER_ID = 'workbuddy'
const PROXY_PORT = 17992
const HEALTH_TIMEOUT_MS = 1500
const OAUTH_TIMEOUT_MS = 9 * 60 * 1000

interface ProxyHandle {
  port: number
  child: any | null // null when we adopted an already-running proxy
}

let state: { context: any; proxy: ProxyHandle; base: string } | null = null

function nodeCandidates(): string[] {
  const list: string[] = []
  const env = process.env
  if (env.WORKBUDDY_NODE) list.push(env.WORKBUDDY_NODE)
  if (process.execPath && /node(\.exe)?$/i.test(process.execPath)) list.push(process.execPath)
  // Alma ships its own node under its install dir; try it relative to the app path.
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
    if (!j || j.service !== 'workbuddy-proxy') return null
    // Only adopt a v2 standalone proxy; an old v1 (DSH-based) one would be wrong here.
    return j.version === 2 ? j : null
  } catch {
    return null
  }
}

async function startProxy(context: any): Promise<ProxyHandle> {
  const storageDir = context.storagePath || path.join(os.homedir(), '.workbuddy-alma-provider')
  const existing = await proxyHealth(PROXY_PORT)
  if (existing) {
    context.logger.info(`reusing workbuddy proxy on 127.0.0.1:${PROXY_PORT}`)
    return { port: PROXY_PORT, child: null }
  }

  const script = path.join(context.extensionPath, 'proxy.mjs')
  const bins = nodeCandidates()
  let index = 0
  let lastErr: any

  return new Promise((resolve, reject) => {
    const tryNext = () => {
      if (index >= bins.length) {
        reject(lastErr || new Error('no usable node runtime found'))
        return
      }
      const bin = bins[index++]
      let child: any
      try {
        child = spawn(bin, [script], {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          env: {
            ...process.env,
            WORKBUDDY_PROXY_PORT: String(PROXY_PORT),
            WORKBUDDY_DATA_DIR: storageDir,
            DSH_HOME: storageDir,
          },
        })
      } catch (e) {
        lastErr = e
        setTimeout(tryNext, 50)
        return
      }

      let settled = false
      let out = ''
      const finishFail = async (err: any) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        lastErr = err
        try { child.kill() } catch {}
        if (await proxyHealth(PROXY_PORT)) {
          resolve({ port: PROXY_PORT, child: null })
          return
        }
        tryNext()
      }
      const timer = setTimeout(() => finishFail(new Error(`proxy start timeout (${bin})`)), 15000)

      child.stdout.on('data', (d: any) => {
        if (settled) return
        out += d.toString()
        const m = /READY (\d+)/.exec(out)
        if (m) {
          settled = true
          clearTimeout(timer)
          resolve({ port: Number(m[1]), child })
        }
      })
      child.stderr.on('data', (d: any) => {
        const line = d.toString().trim()
        if (line) context.logger.warn(`[workbuddy-proxy] ${line}`)
      })
      child.on('exit', (code: number) => finishFail(new Error(`proxy process exited with code ${code}`)))
      child.on('error', (e: any) => finishFail(e))
    }
    tryNext()
  })
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function runOAuthLogin(context: any, baseUrl: string): Promise<{ success: boolean; error?: string }> {
  const ui = context.ui || {}
  const regionChoices = [
    { label: '国际版（workbuddy.ai）', description: '使用 workbuddy.ai 域名的账号登录', value: JSON.stringify({ region: 'global', base: 'https://www.workbuddy.ai' }) },
    { label: '国际版（codebuddy.ai）', description: '使用 codebuddy.ai 域名的账号登录', value: JSON.stringify({ region: 'global', base: 'https://www.codebuddy.ai' }) },
    { label: '国内版（codebuddy.cn）', description: '使用 codebuddy.cn 域名的国内账号登录', value: JSON.stringify({ region: 'cn', base: 'https://www.codebuddy.cn' }) },
  ]

  let picked = regionChoices[0].value
  if (ui.showQuickPick) {
    try {
      const choice = await ui.showQuickPick(regionChoices, { title: '选择 WorkBuddy 登录区域' })
      if (choice === undefined) return { success: false, error: '已取消登录' }
      picked = typeof choice === 'string' ? choice : choice?.value
    } catch {}
  }
  let chosen: any
  try { chosen = JSON.parse(picked) } catch { chosen = { region: 'global', base: 'https://www.workbuddy.ai' } }

  const startRes = await fetch(`${baseUrl}/oauth/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ region: chosen.region, base: chosen.base }),
  })
  const start: any = await startRes.json().catch(() => null)
  if (!startRes.ok || !start?.ok || !start.verificationUri) {
    const msg = start?.error || `HTTP ${startRes.status}`
    ui.showNotification?.(`WorkBuddy 登录发起失败：${msg}`, { type: 'error' })
    return { success: false, error: msg }
  }

  const url: string = start.verificationUri
  try { await ui.openExternal?.(url) } catch {}
  ui.showNotification?.('已打开 WorkBuddy 登录页，请在浏览器中完成登录并确认授权。', { type: 'info', duration: 12000 })

  const deadline = Date.now() + OAUTH_TIMEOUT_MS
  while (Date.now() < deadline) {
    await sleep(2000)
    try {
      const r = await fetch(`${baseUrl}/oauth/poll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ loginId: start.loginId }),
      })
      const j: any = await r.json()
      if (j?.done) {
        if (j.error) {
          ui.showNotification?.(`WorkBuddy 登录失败：${j.error}`, { type: 'error' })
          return { success: false, error: j.error }
        }
        const name = j.account?.nickname || j.region || ''
        ui.showNotification?.(`WorkBuddy 登录成功${name ? '：' + name : ''}，现在可以在模型选择器里选模型了。`, { type: 'success' })
        return { success: true }
      }
    } catch {}
  }
  ui.showNotification?.('WorkBuddy 登录超时，请重试。', { type: 'warning' })
  return { success: false, error: 'sign-in timed out' }
}

async function manageAccounts(context: any, baseUrl: string) {
  const ui = context.ui || {}
  const options = [
    { label: '登录 / 添加 WorkBuddy 账号', value: 'login' },
    { label: '切换当前使用的账号区域', value: 'switch' },
    { label: '退出登录', value: 'logout' },
  ]
  const picked = await ui.showQuickPick?.(options, { title: 'WorkBuddy 账号管理' })
  const val = typeof picked === 'string' ? picked : picked?.value
  if (!val) return

  if (val === 'login') {
    const res = await runOAuthLogin(context, baseUrl)
    return { signedIn: res.success }
  }
  if (val === 'switch') {
    const r = await fetch(`${baseUrl}/accounts`)
    const j: any = await r.json().catch(() => null)
    const accounts: any[] = j?.accounts || []
    if (!accounts.length) return { error: '当前没有已登录的账号' }
    const choices = accounts.map((a) => ({
      label: `${a.region === 'cn' ? '国内版' : '国际版'} · ${a.nickname || a.domain}${a.active ? '（当前）' : ''}`,
      value: a.region,
    }))
    const sel = await ui.showQuickPick?.(choices, { title: '选择要使用的账号区域' })
    const region = typeof sel === 'string' ? sel : sel?.value
    if (!region) return
    await fetch(`${baseUrl}/accounts/select`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ region }),
    })
    ui.showNotification?.('已切换 WorkBuddy 账号区域', { type: 'info' })
    return { activeRegion: region }
  }
  if (val === 'logout') {
    const ok = await ui.showConfirmDialog?.('确定退出 WorkBuddy 登录吗？已保存的 token 会被清除。', { title: '退出登录' })
    if (ok === false) return
    await fetch(`${baseUrl}/logout`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    ui.showNotification?.('已退出 WorkBuddy 登录', { type: 'info' })
    return { signedIn: false }
  }
  return { ok: true }
}

export async function activate(context: any) {
  let proxy: ProxyHandle
  try {
    proxy = await startProxy(context)
    context.logger.info(`workbuddy proxy ready on 127.0.0.1:${proxy.port}`)
  } catch (e: any) {
    context.logger.error(`workbuddy proxy failed to start: ${e?.message || e}`)
    return { dispose() {} }
  }

  state = { context, proxy, base: `http://127.0.0.1:${proxy.port}` }
  const base = () => `http://127.0.0.1:${proxy.port}`

  const fetchModels = async () => {
    const r = await fetch(`${base()}/models-alma`)
    if (!r.ok) return []
    const j: any = await r.json()
    return Array.isArray(j.models) ? j.models : []
  }

  // Status bar entry (composer tools row) so login / account switching is one click.
  let statusItem: any = null
  let timer: any = null
  const refreshStatus = async () => {
    if (!statusItem) return
    const h = await proxyHealth(proxy.port)
    if (h?.signedIn) {
      const regions = (h.regions || []).map((r: string) => (r === 'cn' ? '国内版' : '国际版')).join('/')
      statusItem.text = `WorkBuddy（${regions}）`
      statusItem.tooltip = '点击管理 WorkBuddy 登录与账号区域'
    } else {
      statusItem.text = '登录 WorkBuddy'
      statusItem.tooltip = '登录你的 WorkBuddy 账号以在模型选择器中使用其模型'
    }
  }

  const registration = context.providers.register({
    id: PROVIDER_ID,
    name: 'WorkBuddy',
    description: '本机登录的 WorkBuddy 模型（OAuth 登录，无需 DeepSeek Harness）',
    authType: 'oauth',
    sdkType: 'openai-compatible',
    isAuthenticated: async () => {
      let h = await proxyHealth(proxy.port)
      if (!h) {
        try {
          proxy = await startProxy(context)
          state = { context, proxy, base: `http://127.0.0.1:${proxy.port}` }
          h = await proxyHealth(proxy.port)
        } catch {
          return false
        }
      }
      return !!h?.signedIn
    },
    authenticate: async () => {
      const res = await runOAuthLogin(context, base())
      return res
    },
    logout: async () => {
      try {
        await fetch(`${base()}/logout`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      } catch (e: any) {
        context.logger.warn(`logout failed: ${e?.message || e}`)
      }
    },
    getModels: fetchModels,
    fetchModels,
    getSDKConfig: async () => ({
      apiKey: 'workbuddy-local',
      baseURL: `${base()}/v1`,
    }),
  })

  try {
    const cmd = context.commands?.register?.('manage', {
      title: '管理 WorkBuddy 登录与账号',
      description: '登录 WorkBuddy、切换账号区域或退出登录',
      handler: async () => manageAccounts(context, base()),
    })
    statusItem = context.ui?.createStatusBarItem?.({ id: 'workbuddy-status', alignment: 'left', priority: 20 })
    if (statusItem) {
      statusItem.text = 'WorkBuddy'
      statusItem.command = `${context.id}.manage`
      statusItem.show?.()
      refreshStatus()
      timer = setInterval(refreshStatus, 15000)
    }
    return {
      dispose() {
        try { timer && clearInterval(timer) } catch {}
        try { statusItem?.dispose?.() } catch {}
        try { cmd?.dispose?.() } catch {}
        try { registration?.dispose?.() } catch {}
        try { if (proxy?.child) proxy.child.kill() } catch {}
      },
    }
  } catch {
    return {
      dispose() {
        try { registration?.dispose?.() } catch {}
        try { if (proxy?.child) proxy.child.kill() } catch {}
      },
    }
  }
}
