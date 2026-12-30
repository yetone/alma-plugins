import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync, renameSync, existsSync, rmSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { runtimeSource, installedRuntime, installRuntime, InstallError } from './runtime.mjs'

const icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><path d="M14 14h3v3h4m-7 4h3m4 0v-1"/></svg>'
const services = ['t3', 'orca']

export function activate(context) {
  const port = Number(process.env.ALMA_PORT || 23001)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid Alma port')
  const source = runtimeSource(context)
  let needsDownload = !!source.spec && !installedRuntime(source)
  let installation
  const panel = context.ui.createPanel({
    id: 'mobile', title: 'Asterion Bridge', icon,
    html: readFileSync(join(context.extensionPath, 'panel.html'), 'utf8')
  })
  const states = new Map(services.map(id => [id, { phase: 'off', address: '', error: '' }]))
  const jobs = new Map()
  const disposables = [panel]
  let disposed = false

  function snapshot() {
    return {
      port, services: Object.fromEntries(states), autoSync: existsSync(marker('history')),
      setup: { error: source.error, needsDownload, version: source.spec?.version, bytes: source.spec?.bytes }
    }
  }
  function publish() {
    if (!disposed) panel.postMessage(snapshot())
  }
  function change(id, patch) {
    states.set(id, { ...states.get(id), ...patch })
    publish()
  }
  // Only persist intent. Pairing keys and active device sessions remain in
  // the existing per-protocol profiles, outside the plugin's install tree.
  const marker = id => join(context.globalStoragePath, id + '.enabled')
  function remember(id, active) {
    try {
      const file = marker(id)
      if (active) {
        writeFileSync(file + '.tmp', '1', { mode: 0o600 })
        renameSync(file + '.tmp', file)
      } else rmSync(file, { force: true })
      return true
    } catch {
      change(id === 'history' ? 't3' : id, { error: '未能保存启动偏好' })
      return false
    }
  }

  // Both services use the same runtime. Cancelling one leaves the other
  // subscribed, and deactivation waits for the final download to unwind.
  function prepare(id) {
    if (!installation) {
      const controller = new AbortController()
      const waiting = new Set()
      const task = { controller, waiting, progress: '正在连接 GitHub' }
      installation = task
      task.done = installRuntime(source, controller.signal, progress => {
        task.progress = progress
        for (const key of waiting) change(key, { progress })
      }).then(runtime => {
        if (disposed || controller.signal.aborted) return
        needsDownload = false
        installation = undefined
        for (const key of waiting) launch(key, runtime)
      }).catch(err => {
        const error = err instanceof InstallError ? err.message : 'Bridge 安装失败，请检查网络和磁盘空间后重试。'
        for (const key of waiting) change(key, { phase: 'off', progress: '', error })
      }).finally(() => {
        if (installation === task) installation = undefined
      })
    }
    installation.waiting.add(id)
    change(id, { phase: 'installing', progress: installation.progress, error: '' })
  }

  function start(id, confirmed = false) {
    if (disposed || jobs.has(id) || installation?.waiting.has(id)) return
    const runtime = installedRuntime(source)
    if (runtime) {
      needsDownload = false
      return launch(id, runtime)
    }
    needsDownload = !!source.spec
    if (confirmed && needsDownload) return prepare(id)
    panel.show()
    publish()
  }

  function launch(id, runtime) {
    change(id, { phase: 'starting', progress: '', address: '', error: '', presence: null })
    // The sidecar may have a virtual HOME. Resolve the Mac login's real
    // profile, and never forward Alma's storage keys or cloud credentials.
    const child = spawn(join(runtime, 'asterion-bridge'), ['--mobile', id, '--port', String(port)], {
      cwd: runtime, stdio: ['pipe', 'pipe', 'ignore'],
      env: { HOME: userInfo().homedir, PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin', LANG: 'en_US.UTF-8' }
    })
    let resolve
    const done = new Promise(r => { resolve = r })
    const job = { child, done, stopping: false }
    jobs.set(id, job)
    child.stdin.on('error', () => { if (!job.stopping) child.kill() })
    child.on('error', () => change(id, { error: '无法启动 Bridge，请检查插件运行文件' }))
    const lines = createInterface({ input: child.stdout })
    lines.on('line', line => {
      if (job.stopping || disposed) return
      let event
      try { event = JSON.parse(line) } catch { child.kill(); return }
      // The UI transport can fan out. Only allow non-secret status fields.
      if (['ready','retry'].includes(event.Mirror)) {
        if (states.get(id).mirror !== event.Mirror) change(id, { mirror: event.Mirror })
        return
      }
      if (event.Presence) {
        const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null
        const { records, lastSeen, connections } = event.Presence
        const presence = { records: count(records), lastSeen: count(lastSeen), connections: count(connections) }
        if (JSON.stringify(states.get(id).presence) !== JSON.stringify(presence)) change(id, { presence })
        return
      }
      if (event.Component === 'ready') {
        change(id, { phase: 'starting', progress: '' })
        return
      }
      if (['T3 Code', 'Node.js', 'Orca'].includes(event.Component) &&
          Number.isInteger(event.Percent) && event.Percent >= -1 && event.Percent <= 100) {
        const progress = event.Percent < 0 ? '正在安装 ' + event.Component :
          '正在下载 ' + event.Component + ' ' + event.Percent + '%'
        change(id, { phase: 'installing', progress })
        return
      }
      const address = /^\d{1,3}(?:\.\d{1,3}){3}:2424[12]$/.test(event.Address) ? event.Address : ''
      const error = event.Error ? (/^[\u4e00-\u9fff A-Za-z0-9.，、。]+$/.test(event.Error) ? event.Error : '服务不可用，请检查网络和端口') : ''
      if (!address && !error) { child.kill(); return }
      change(id, { phase: address ? 'on' : 'off', address, error })
      if (address && !job.ready) {
        job.ready = true
        if (existsSync(marker('history'))) child.stdin.write('mirror-on\n')
      }
      if (address && !existsSync(marker(id))) remember(id, true)
    })
    child.once('close', () => {
      lines.close()
      clearTimeout(job.timeout)
      jobs.delete(id)
      change(id, { phase: 'off', address: '', mirror: '', presence: null, progress: '', error: job.stopping ? '' : states.get(id).error || '服务已退出，请重新启动' })
      resolve()
    })
  }

  function stop(id, persist = true) {
    if (persist) remember(id, false)
    if (installation?.waiting.delete(id)) {
      change(id, { phase: 'off', progress: '', error: '' })
      if (installation.waiting.size) return
      const task = installation
      installation = undefined
      task.controller.abort()
      return task.done
    }
    const job = jobs.get(id)
    if (!job || job.stopping) return job?.done
    job.stopping = true
    change(id, { phase: 'stopping', error: '' })
    job.child.stdin.end()
    job.timeout = setTimeout(() => job.child.kill('SIGTERM'), 2500)
    job.timeout.unref()
    return job.done
  }

  function syncHistory(enabled) {
    if (disposed || existsSync(marker('history')) === enabled) return
    if (!remember('history', enabled)) return
    for (const [id,job] of jobs) {
      if (job.ready && !job.stopping) job.child.stdin.write(enabled ? 'mirror-on\n' : 'mirror-off\n')
      states.set(id, { ...states.get(id), mirror: '' })
    }
    publish()
  }

  function receive(msg) {
    if (disposed) return
    if (msg?.action === 'status') return publish()
    if (msg?.action === 'sync' && typeof msg.enabled === 'boolean') return syncHistory(msg.enabled)
    const id = msg?.id
    if (!services.includes(id)) return
    switch (msg.action) {
      case 'install-start': start(id, true); break
      case 'start': start(id); break
      case 'stop': void stop(id); break
      case 'pair':
        if (states.get(id).phase !== 'on') return
        change(id, { phase: 'pairing', error: '' })
        jobs.get(id).child.stdin.write('pair\n')
        break
    }
  }

  disposables.push(panel.onMessage(receive))
  disposables.push(context.ui.createToolbarButton({
    id: 'bridge', tooltip: 'Asterion Bridge · 手机连接', icon,
    onClick: () => { panel.toggle(); publish() }
  }))
  function command(id, title, handler) {
    disposables.push(context.commands.register(id, { title, handler }))
  }
  command('enable-sync', 'Asterion Bridge · 开启自动同步对话到手机', () => syncHistory(true))
  command('disable-sync', 'Asterion Bridge · 停止自动同步对话到手机', () => syncHistory(false))
  command('open', 'Asterion Bridge · 手机连接', () => { panel.show(); publish() })
  // Keep the model-facing answer separate from LAN addresses and UI errors.
  function devices() {
    return {
      source: 'Asterion Bridge（独立于 Alma 原生配对）',
      note: '同一台手机可能多次配对。记录数不是设备数，TCP 连接不代表已认证。null 表示无法查询。',
      apps: services.map(id => {
        const { phase, presence } = states.get(id)
        return {
          app: id === 't3' ? 'T3 Code' : 'Orca', service: phase,
          pairingRecords: presence?.records ?? null,
          lastActivity: presence?.lastSeen && presence.lastSeen < 8640000000000000 ? new Date(presence.lastSeen).toISOString() : null,
          tcpConnections: presence?.connections ?? null
        }
      })
    }
  }
  disposables.push(context.tools.register('mobile_status', {
    description: '用户询问手机、已配对 App、已连接设备或在线状态时，查询 Asterion Bridge 的 T3 Code 与 Orca。与 Alma 原生设备列表分别统计。只读。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => devices()
  }))
  command('devices', 'Asterion Bridge · 查询手机配对', devices)
  command('status', 'Asterion Bridge · 服务状态', snapshot)
  for (const id of services) {
    command('start-' + id, 'Asterion Bridge · 启动 ' + (id === 't3' ? 'T3 Code' : 'Orca'), () => start(id))
    if (!needsDownload && !source.error && existsSync(marker(id))) start(id)
  }
  return { async dispose() {
    disposed = true
    for (const d of disposables.reverse()) d.dispose()
    await Promise.all(services.map(id => stop(id, false)))
  }}
}
