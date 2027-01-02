// Copies the bundled bridges into a bridge pack and rewrites machine-specific paths.
import fs from 'node:fs';
import path from 'node:path';
import { ADAPTERS } from './catalog.mjs';
import { normalizePath, joinPath } from './discover.mjs';

function dirnamePosix(p) {
  const n = normalizePath(p);
  const i = n.lastIndexOf('/');
  return i > 0 ? n.slice(0, i) : n;
}

// Returns ordered rewrite rules. Literal rules map the default app paths baked into the
// bridge scripts onto the desktop apps found on THIS machine; generic regex rules then map
// any leftover `<drive>:/Users/<name>` to the current home and `<drive>:/T3Code` to the pack
// root, so the bundled scripts carry no machine-specific assumptions.
export function buildRewrites({ packRoot, home, apps = {} }) {
  const root = normalizePath(packRoot);
  const h = normalizePath(home);
  const rules = [];
  const add = (from, to) => { if (from && to) rules.push([from, normalizePath(to)]); };

  if (apps.scnet) {
    add('E:/scnet-client/计算服务.exe', apps.scnet);
    add('E:/scnet-client', dirnamePosix(apps.scnet));
  }
  if (apps.raccoon) add('E:/@raccoonoffice-desktop', apps.raccoon);
  if (apps.qwenwork) {
    for (const p of ['C:/QwenWork', 'D:/QwenWork', 'E:/QwenWork']) add(p, apps.qwenwork);
  }
  if (apps.traecn) add('D:/Trae CN', apps.traecn);
  if (apps.zhipu) add('D:/ZP/chatglm', apps.zhipu);
  if (apps.phanthy) add('E:////PhanthyWork', apps.phanthy);
  if (apps.teleagentExe) add('E:/T3Code/providers/teleagent/bin/TeleAgent.exe', apps.teleagentExe);

  // Generic rewrites (any drive letter, any user name; backslash forms are double-escaped in source).
  rules.push({ re: /[A-Za-z]:\/Users\/[A-Za-z0-9_.-]+/g, to: h });
  rules.push({ re: /[A-Za-z]:\\{2}Users\\{2}[A-Za-z0-9_.-]+/g, to: h });
  rules.push({ re: /[A-Za-z]:\/T3Code(?![A-Za-z0-9_-])/g, to: root });
  rules.push({ re: /[A-Za-z]:\\{2}T3Code(?![A-Za-z0-9_-])/g, to: root });
  return rules;
}

export function rewriteText(text, rules) {
  let out = text;
  const applied = [];
  for (const rule of rules) {
    if (Array.isArray(rule)) {
      const [from, to] = rule;
      if (!from || !out.includes(from)) continue;
      const hits = out.split(from).length - 1;
      out = out.split(from).join(to);
      applied.push({ from, to, count: hits });
    } else if (rule && rule.re) {
      const flags = rule.re.flags.includes('g') ? rule.re.flags : rule.re.flags + 'g';
      const re = new RegExp(rule.re.source, flags);
      let hits = 0;
      out = out.replace(re, () => { hits++; return rule.to; });
      if (hits) applied.push({ from: String(rule.re), to: rule.to, count: hits });
    }
  }
  return { text: out, applied };
}

// Install bundled bridge scripts into the pack directory. Existing files are kept unless overwrite=true.
export function installBundled({ pluginRoot, packRoot, home, apps = {}, overwrite = false, only = [] }) {
  const rules = buildRewrites({ packRoot, home, apps });
  const allowed = only && only.length ? new Set(only) : null;
  const files = [];
  const seen = new Set();
  let copied = 0;
  let skipped = 0;
  const errors = [];

  for (const adapter of ADAPTERS) {
    if (allowed && !allowed.has(adapter.id)) continue;
    const src = path.join(pluginRoot, adapter.file);
    const destRel = adapter.dest;
    if (seen.has(destRel)) continue;
    seen.add(destRel);
    const dest = joinPath(packRoot, destRel);
    try {
      if (!fs.existsSync(src)) {
        files.push({ dest: destRel, source: adapter.file, status: 'source-missing' });
        skipped++;
        continue;
      }
      const existsAlready = fs.existsSync(dest);
      if (existsAlready && !overwrite) {
        files.push({ dest: destRel, source: adapter.file, status: 'exists' });
        skipped++;
        continue;
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (existsAlready) {
        const bak = dest + '.bak-bridge-manager';
        if (!fs.existsSync(bak)) fs.copyFileSync(dest, bak);
      }
      const raw = fs.readFileSync(src, 'utf8');
      const { text, applied } = rewriteText(raw, rules);
      fs.writeFileSync(dest, text, 'utf8');
      files.push({ dest: destRel, source: adapter.file, status: existsAlready ? 'updated' : 'copied', replacements: applied.length });
      copied++;
    } catch (err) {
      errors.push({ dest: destRel, error: err && err.message ? err.message : String(err) });
    }
  }

  // Companion modules some bridges import (e.g. bridges/plugins/zhipu-md-reader.mjs).
  const pluginsSrc = path.join(pluginRoot, 'bridges', 'plugins');
  if (fs.existsSync(pluginsSrc)) {
    for (const entry of fs.readdirSync(pluginsSrc, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const destRel = `bridges/plugins/${entry.name}`;
      const dest = joinPath(packRoot, destRel);
      try {
        const existsAlready = fs.existsSync(dest);
        if (existsAlready && !overwrite) {
          files.push({ dest: destRel, source: `bridges/plugins/${entry.name}`, status: 'exists' });
          skipped++;
          continue;
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const raw = fs.readFileSync(path.join(pluginsSrc, entry.name), 'utf8');
        const { text } = rewriteText(raw, rules);
        fs.writeFileSync(dest, text, 'utf8');
        files.push({ dest: destRel, source: `bridges/plugins/${entry.name}`, status: existsAlready ? 'updated' : 'copied' });
        copied++;
      } catch (err) {
        errors.push({ dest: destRel, error: err && err.message ? err.message : String(err) });
      }
    }
  }
  return { targetRoot: normalizePath(packRoot), copied, skipped, files, errors };
}

const DOUBAO_PATCH_MARK = 'injected clientInfo.name=alma';

// Older doubao bridges reject Alma's ACP initialize ("Product name is required"); patch them in place.
export function ensureDoubaoPatch(file) {
  try {
    if (!fs.existsSync(file)) return 'missing';
    const src = fs.readFileSync(file, 'utf8');
    if (src.includes(DOUBAO_PATCH_MARK)) return 'already';
    const re = /(^[ \t]*try \{\r?\n[ \t]*const msg = JSON\.parse\(line\);\r?\n)/m;
    if (!re.test(src)) return 'unmatched';
    const nl = src.includes('\r\n') ? '\r\n' : '\n';
    const insert = [
      "      // Alma's ACP initialize omits clientInfo; doubao rejects that with",
      "      // -32602 `Product name is required`. Fill in a non-empty name.",
      "      if (msg && msg.method === 'initialize' && msg.params && typeof msg.params === 'object') {",
      "        const ci = msg.params.clientInfo && typeof msg.params.clientInfo === 'object' ? msg.params.clientInfo : {};",
      "        if (!ci.name || !String(ci.name).trim()) {",
      "          msg.params.clientInfo = { ...ci, name: ci.name && String(ci.name).trim() ? ci.name : 'alma', title: ci.title || 'Alma', version: ci.version || '1' };",
      "          log(`injected clientInfo.name=alma into initialize (id=${msg.id})`);",
      "          out = JSON.stringify(msg);",
      "        }",
      "      }",
      '',
    ].join(nl);
    const bak = file + '.bak-alma';
    if (!fs.existsSync(bak)) fs.copyFileSync(file, bak);
    fs.writeFileSync(file, src.replace(re, `$1${insert}`), 'utf8');
    return 'patched';
  } catch (err) {
    return 'error: ' + (err && err.message ? err.message : String(err));
  }
}
