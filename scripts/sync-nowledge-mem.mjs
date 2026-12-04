#!/usr/bin/env node
// Copies Nowledge Mem's Alma plugin from nowledge-co/community into
// plugins/nowledge-mem and moves its registry.json entry to the same
// version. Never downgrades: an upstream manifest older than ours is left out.
// Usage: node scripts/sync-nowledge-mem.mjs <path to nowledge-mem-alma-plugin>
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = process.argv[2];
if (!src) {
    console.error('usage: sync-nowledge-mem.mjs <nowledge-mem-alma-plugin dir>');
    process.exit(2);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dest = path.join(root, 'plugins/nowledge-mem');
const version = (dir) => JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')).version;
const newer = (a, b) => {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
    }
    return false;
};

const ours = version(dest);
const theirs = version(src);
if (!newer(theirs, ours)) {
    console.log(`nowledge-mem: upstream ${theirs}, ours ${ours}; nothing to sync`);
    process.exit(0);
}
execFileSync('rsync', ['-a', '--delete', '--exclude', 'node_modules', `${src.replace(/\/$/, '')}/`, `${dest}/`], { stdio: 'inherit' });

const regPath = path.join(root, 'registry.json');
// Change only that one line, so the file keeps its hand formatting.
const text = readFileSync(regPath, 'utf8');
const at = text.indexOf('"id": "nowledge-mem"');
const rest = text.slice(at).replace(/"version":\s*"[^"]*"/, `"version": "${theirs}"`);
if (at < 0 || rest === text.slice(at)) throw new Error('nowledge-mem entry not found in registry.json');
writeFileSync(regPath, text.slice(0, at) + rest);
console.log(`nowledge-mem: synced ${ours} -> ${theirs}`);
