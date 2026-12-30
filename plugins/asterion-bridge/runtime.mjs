import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { chmod, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { release } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const files = ['asterion-bridge', 'asterion-pair', 'check_mobile.mjs']
const digest = data => createHash('sha256').update(data).digest('hex')
const sha256 = /^[0-9a-f]{64}$/
const maxBytes = 32 * 1024 * 1024

export function runtimeHashes(dir) {
  if (!lstatSync(dir).isDirectory()) throw new Error('Invalid runtime directory')
  return Object.fromEntries(files.map(name => {
    const path = join(dir, name)
    const stat = lstatSync(path)
    if (!stat.isFile() || !stat.size || stat.size > maxBytes ||
        (name !== 'check_mobile.mjs' && !(stat.mode & 0o100))) throw new Error('Invalid runtime file')
    return [name, digest(readFileSync(path))]
  }))
}

export function runtimeSource({ extensionPath, globalStoragePath }) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || parseInt(release(), 10) < 24) {
    return { error: '需要 Apple Silicon、macOS 15 或更高版本及原生 ARM 版 Alma。' }
  }
  const pin = join(extensionPath, 'runtime.json')
  const bundled = join(extensionPath, 'runtime')
  if (!existsSync(pin) && existsSync(bundled)) return { bundled }
  try {
    const { version } = JSON.parse(readFileSync(join(extensionPath, 'manifest.json'), 'utf8'))
    const spec = JSON.parse(readFileSync(pin, 'utf8'))
    if (!/^\d+\.\d+\.\d+(-rc\.\d+)?$/.test(version) || spec.version !== version ||
        !Number.isSafeInteger(spec.bytes) || spec.bytes < 1 || spec.bytes > maxBytes ||
        !sha256.test(spec.sha256) || !files.every(name => sha256.test(spec.files[name]))) throw new Error()
    return {
      spec, dir: join(globalStoragePath, 'bridge-' + spec.sha256),
      url: 'https://github.com/zkevindev/asterion/releases/download/v' + version +
        '/Asterion-Bridge-v' + version + '-macos-arm64.zip'
    }
  } catch {
    return { error: '缺少匹配的 Bridge 发布清单，请重新安装市场版或使用完整插件包。' }
  }
}

export function installedRuntime(source) {
  if (source.bundled) return source.bundled
  if (source.spec) {
    try {
      const hashes = runtimeHashes(source.dir)
      if (files.every(name => hashes[name] === source.spec.files[name])) return source.dir
    } catch { /* Missing or damaged cache. Ask before fetching again. */ }
  }
}

export class InstallError extends Error {}

async function download({ url, spec }, signal, progress) {
  const response = await fetch(url, { signal, credentials: 'omit' })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new InstallError('无法下载 Bridge（HTTP ' + response.status + '），请检查 GitHub Releases 后重试。')
  }
  const data = Buffer.alloc(spec.bytes)
  let offset = 0
  let percent = -1
  for await (const chunk of response.body) {
    if (offset + chunk.length > spec.bytes) throw new InstallError('Bridge 下载大小不符，已取消安装。')
    data.set(chunk, offset)
    offset += chunk.length
    const next = Math.floor(offset * 100 / spec.bytes)
    if (next !== percent) progress('正在下载 Bridge ' + next + '%')
    percent = next
  }
  if (offset !== spec.bytes || digest(data) !== spec.sha256) {
    throw new InstallError('Bridge 压缩包校验失败，请重试或重新安装插件。')
  }
  return data
}

// Only unpack the exact release approved in the marketplace PR. No checksum
// or executable path is accepted from a network response or panel message.
export async function installRuntime(source, signal, progress) {
  const data = await download(source, AbortSignal.any([signal, AbortSignal.timeout(120000)]), progress)
  signal.throwIfAborted()
  progress('正在安装 Bridge')
  const stage = await mkdtemp(source.dir + '.tmp-')
  try {
    const zip = join(stage, 'plugin.zip')
    await writeFile(zip, data, { mode: 0o600, signal })
    await run('/usr/bin/ditto', ['-x', '-k', '--norsrc', zip, stage], {
      signal, timeout: 30000, env: { PATH: '/usr/bin:/bin' }
    })
    const dir = join(stage, 'asterion-bridge', 'runtime')
    for (const name of files.slice(0, 2)) await chmod(join(dir, name), 0o700)
    if (!installedRuntime({ ...source, dir })) throw new InstallError('Bridge 运行文件校验失败，请重新安装插件。')
    signal.throwIfAborted()
    if (!installedRuntime(source)) {
      // Keep other versions and user profiles untouched when repairing this cache.
      if (lstatSync(source.dir, { throwIfNoEntry: false })) await rename(source.dir, join(stage, 'damaged'))
      await rename(dir, source.dir)
    }
    return source.dir
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
