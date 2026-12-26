#!/usr/bin/env node
/**
 * Maintainer script (build-time only): bundles the protocol transport from a
 * locally installed `dsh-connect-workbuddy` package into ../transport.js.
 *
 * Users running the plugin do NOT need DeepSeek Harness or dsh-connect-workbuddy
 * installed — transport.js is committed to the repo and loaded at runtime.
 *
 * Usage (from the repo root, with bun on PATH):
 *   node scripts/build-transport.mjs
 *   # or: WORKBUDDY_TRANSPORT_BUN=/path/to/bun.exe node scripts/build-transport.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DSH_HOME = process.env.WORKBUDDY_DSH_HOME || path.join(os.homedir(), '.dsh')
const BUN = process.env.WORKBUDDY_TRANSPORT_BUN || 'bun'

function findChunk() {
  const profilesDir = path.join(DSH_HOME, 'profiles')
  for (const p of fs.readdirSync(profilesDir)) {
    const lib = path.join(profilesDir, p, 'node_modules', 'dsh-connect-workbuddy', 'lib')
    try {
      const f = fs.readdirSync(lib).find((n) => /^host-heartbeat-.*\.js$/.test(n))
      if (f) return path.join(lib, f)
    } catch {}
  }
  throw new Error(`dsh-connect-workbuddy chunk not found under ${profilesDir} (set WORKBUDDY_DSH_HOME)`)
}

const chunk = findChunk().replaceAll('\\', '/')
const tmpDir = path.join(ROOT, '.build-tmp')
fs.mkdirSync(tmpDir, { recursive: true })
const entryPath = path.join(tmpDir, 'transport-entry.mjs')
// Named imports below map to dsh-connect-workbuddy's internal chunk exports (minified
// symbol names); if a new version of dsh-connect-workbuddy renames them, update here.
fs.writeFileSync(entryPath, `import * as hb from ${JSON.stringify(chunk)}
export const WorkBuddyUpstreamClient = hb.Tt
export const prepareChatBody = hb.nn
export const forceSystemHead = hb.Lt
export const perturbChannelFingerprints = hb.tn
export const forceNeutralHead = hb.It
`)

const outPath = path.join(ROOT, 'transport.js')
const r = spawnSync(BUN, ['build', entryPath, '--target', 'node', '--format', 'esm', '--outfile', outPath], { stdio: 'inherit' })
fs.rmSync(tmpDir, { recursive: true, force: true })
if (r.status !== 0) process.exit(r.status || 1)

const banner = `/*!
 * Bundled from dsh-connect-workbuddy (MIT License, Copyright (c) 2026 LaoDing)
 * https://github.com/dingminhua/dsh-connect-workbuddy
 * Built at package-release time only; this file is self-contained at runtime.
 * Full license text: see THIRD_PARTY_NOTICES.md in this package.
 */
`
fs.writeFileSync(outPath, banner + fs.readFileSync(outPath, 'utf8'))
console.log(`transport.js written (${fs.statSync(outPath).size} bytes) from ${path.basename(chunk)}`)
