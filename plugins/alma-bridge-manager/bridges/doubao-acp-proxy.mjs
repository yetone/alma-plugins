// ACP proxy for 豆包 Doubao CLI (doubao.exe acp serve) -> T3 Code.
// Why: doubao 2.41.1's ACP server fails session/new with "MCP server startup failed"
// whenever the client passes stdio mcpServers (its MCP helper cannot launch external
// stdio processes on Windows, even a plain node.exe probe). T3 Code always injects
// its built-in "t3-code" MCP server, so every doubao thread fails to open.
// Fix: transparently replace mcpServers with an empty list on session/new|load|resume|fork
// so the session opens without T3's MCP tools. Everything else is forwarded verbatim.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const DOUBAO_EXE = process.env.DOUBAO_ACP_EXE || 'C:/Users/ZhuanZ1/AppData/Local/doubao_cli/app/current/doubao.exe';
const LOG_FILE = process.env.DOUBAO_ACP_PROXY_LOG || 'E:/T3Code/home/userdata/logs/doubao-acp-proxy.log';
const STRIP_METHODS = new Set(['session/new', 'session/load', 'session/resume', 'session/fork']);

function log(line) {
  try {
    const stat = fs.existsSync(LOG_FILE) ? fs.statSync(LOG_FILE) : null;
    if (stat && stat.size > 2 * 1024 * 1024) fs.writeFileSync(LOG_FILE, '');
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${line}\n`);
  } catch {}
}

const child = spawn(DOUBAO_EXE, ['acp', 'serve'], {
  cwd: process.cwd(),
  env: process.env,
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
});

child.stdout.on('data', (chunk) => process.stdout.write(chunk));
child.stderr.on('data', (chunk) => process.stderr.write(chunk));

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 1);
    if (!line.trim()) continue;
    let out = line;
    try {
      const msg = JSON.parse(line);
      // Alma's ACP initialize omits clientInfo; doubao rejects that with
      // -32602 "Product name is required". Fill in a non-empty name.
      if (msg && msg.method === 'initialize' && msg.params && typeof msg.params === 'object') {
        const ci = msg.params.clientInfo && typeof msg.params.clientInfo === 'object' ? msg.params.clientInfo : {};
        if (!ci.name || !String(ci.name).trim()) {
          msg.params.clientInfo = { ...ci, name: ci.name && String(ci.name).trim() ? ci.name : 'alma', title: ci.title || 'Alma', version: ci.version || '1' };
          log(`injected clientInfo.name=alma into initialize (id=${msg.id})`);
          out = JSON.stringify(msg);
        }
      }
      if (msg && typeof msg.method === 'string' && STRIP_METHODS.has(msg.method) && msg.params && typeof msg.params === 'object') {
        const removed = [];
        if ('mcpServers' in msg.params) {
          const n = Array.isArray(msg.params.mcpServers) ? msg.params.mcpServers.length : 1;
          // doubao requires the field to exist; an empty list is accepted.
          msg.params.mcpServers = [];
          removed.push(`mcpServers(${n}->0)`);
        }
        for (const key of ['acpMcpServers', 'httpMcpServers']) {
          if (key in msg.params) {
            const n = Array.isArray(msg.params[key]) ? msg.params[key].length : 1;
            delete msg.params[key];
            removed.push(`${key}(${n})`);
          }
        }
        if (removed.length > 0) {
          log(`stripped ${removed.join(',')} from ${msg.method} (id=${msg.id})`);
          out = JSON.stringify(msg);
        }
      }
    } catch {
      // not JSON: forward as-is
    }
    child.stdin.write(out + '\n');
  }
});

process.stdin.on('end', () => {
  try { child.stdin.end(); } catch {}
});

child.on('exit', (code, signal) => {
  log(`doubao exited code=${code} signal=${signal}`);
  process.exit(code ?? 0);
});

child.on('error', (err) => {
  log(`spawn error: ${err.message}`);
  process.stderr.write(`doubao-acp-proxy: ${err.message}\n`);
  process.exit(1);
});

for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
  try {
    process.on(sig, () => { try { child.kill(sig); } catch {} });
  } catch {}
}
