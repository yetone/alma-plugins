// WorkBuddy provider — bridges the WorkBuddy sign-in stored by the DSH plugin
// `dsh-connect-workbuddy` into Alma as an OpenAI-compatible model provider.
//
// A small Node child process (proxy.mjs) does the talking; this file starts it
// (on a fixed loopback port, reused if already healthy) and registers the
// provider with Alma.
import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'

const PROVIDER_ID = 'workbuddy'
const PROXY_PORT = 17992
const HEALTH_TIMEOUT_MS = 1500

interface ProxyHandle {
  port: number
  child: any | null // null when we adopted an already-running proxy
}

function nodeCandidates(): string[] {
  const list: string[] = []
  const env = process.env
  if (env.WORKBUDDY_NODE) list.push(env.WORKBUDDY_NODE)
  if (process.execPath && /node(\.exe)?$/i.test(process.execPath)) list.push(process.execPath)
  list.push('D:\\Alma\\alma-server\\runtime\\node.exe')
  list.push('node')
  return list.filter((v, i, a) => v && a.indexOf(v) === i)
}

function dshLibPresent(): boolean {
  const home = process.env.WORKBUDDY_DSH_HOME || path.join(os.homedir(), '.dsh')
  const profilesDir = path.join(home, 'profiles')
  try {
    for (const p of fs.readdirSync(profilesDir)) {
      const lib = path.join(profilesDir, p, 'node_modules', 'dsh-connect-workbuddy', 'lib')
      if (fs.existsSync(lib)) return true
    }
  } catch {}
  return false
}

async function proxyHealthy(port: number): Promise<boolean> {
  if (!port) return false
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), HEALTH_TIMEOUT_MS)
    const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: ctrl.signal })
    clearTimeout(t)
    if (!r.ok) return false
    const j: any = await r.json().catch(() => null)
    return !!j && j.service === 'workbuddy-proxy'
  } catch {
    return false
  }
}

async function startProxy(context: any): Promise<ProxyHandle> {
  // Reuse a healthy instance (another activation, or one left by an earlier load).
  if (await proxyHealthy(PROXY_PORT)) {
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
          env: { ...process.env, WORKBUDDY_PROXY_PORT: String(PROXY_PORT) },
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
        // Lost a race with a sibling activation? Adopt the winner's proxy.
        if (await proxyHealthy(PROXY_PORT)) {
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

export async function activate(context: any) {
  if (!dshLibPresent()) {
    context.logger.warn('未找到 dsh-connect-workbuddy（DSH 插件），WorkBuddy 提供商未注册')
    return { dispose() {} }
  }

  let proxy: ProxyHandle
  try {
    proxy = await startProxy(context)
    context.logger.info(`workbuddy proxy ready on 127.0.0.1:${proxy.port}`)
  } catch (e: any) {
    context.logger.error(`workbuddy proxy failed to start: ${e?.message || e}`)
    return { dispose() {} }
  }

  const base = () => `http://127.0.0.1:${proxy.port}`

  const fetchModels = async () => {
    const r = await fetch(`${base()}/models-alma`)
    if (!r.ok) throw new Error(`workbuddy /models-alma -> ${r.status}`)
    const j: any = await r.json()
    return Array.isArray(j.models) ? j.models : []
  }

  const registration = context.providers.register({
    id: PROVIDER_ID,
    name: 'WorkBuddy',
    description: '本机 WorkBuddy 登录态模型（经 dsh-connect-workbuddy 接入）',
    authType: 'none',
    sdkType: 'openai-compatible',
    isAuthenticated: async () => {
      if (await proxyHealthy(proxy.port)) return true
      try {
        proxy = await startProxy(context)
        return true
      } catch {
        return false
      }
    },
    getModels: async () => {
      try { return await fetchModels() } catch (e: any) { context.logger.warn(`getModels failed: ${e?.message || e}`); return [] }
    },
    fetchModels: async () => {
      try { return await fetchModels() } catch (e: any) { context.logger.warn(`fetchModels failed: ${e?.message || e}`); return [] }
    },
    getSDKConfig: async () => ({
      apiKey: 'workbuddy-local',
      baseURL: `${base()}/v1`,
    }),
  })

  return {
    dispose() {
      try { registration?.dispose?.() } catch {}
      // Only stop the process we own; an adopted proxy belongs to another activation.
      try { if (proxy?.child) proxy.child.kill() } catch {}
    },
  }
}
