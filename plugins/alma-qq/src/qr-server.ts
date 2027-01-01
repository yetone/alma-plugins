import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { QrBindSession, type QrBindState } from './qr-bind.ts';

function renderBrowserQrHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Alma · QQ 官方机器人扫码绑定</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f8fafc; --card: #ffffff; --border: #e2e8f0;
    --text: #0f172a; --muted: #64748b; --accent: #2563eb;
    --ok: #16a34a; --err: #dc2626;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0b1120; --card: #1e293b; --border: #334155;
      --text: #f1f5f9; --muted: #94a3b8; --accent: #3b82f6;
      --ok: #22c55e; --err: #f87171;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    padding: 24px; background: var(--bg); color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  .card {
    width: 100%; max-width: 400px; padding: 28px 24px; border-radius: 16px;
    background: var(--card); border: 1px solid var(--border);
    box-shadow: 0 10px 30px rgba(0,0,0,0.08); text-align: center;
  }
  h1 { margin: 0 0 8px; font-size: 20px; font-weight: 600; }
  .sub { margin: 0 0 20px; font-size: 13px; color: var(--muted); }
  .qr-box {
    width: 260px; height: 260px; margin: 0 auto 16px; padding: 10px;
    border-radius: 14px; background: #fff; border: 1px solid var(--border);
    display: flex; align-items: center; justify-content: center; color: #334155; font-size: 13px;
  }
  .qr-box svg { width: 100%; height: 100%; display: block; }
  .status { font-size: 14px; margin: 10px 0 16px; min-height: 22px; }
  .status.ok { color: var(--ok); font-weight: 600; }
  .status.err { color: var(--err); }
  button {
    padding: 9px 18px; border-radius: 8px; border: none;
    background: var(--accent); color: #fff; font-size: 14px; cursor: pointer;
  }
  button:disabled { opacity: 0.6; cursor: default; }
  .steps {
    margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--border);
    text-align: left; font-size: 12.5px; color: var(--muted); line-height: 1.6;
  }
  .steps ol { margin: 6px 0 0; padding-left: 18px; }
  .steps li { margin: 4px 0; }
</style>
</head>
<body>
  <div class="card">
    <h1>QQ 官方机器人扫码绑定</h1>
    <p class="sub">用手机 QQ 扫描下方二维码，自动创建并绑定官方 Bot</p>
    <div id="qrBox" class="qr-box">正在生成二维码...</div>
    <div id="status" class="status">正在连接 QQ 开放平台...</div>
    <button id="refreshBtn">刷新二维码</button>
    <div class="steps">
      <strong>扫码完成后仅需最后 1 步授权：</strong>
      <ol>
        <li>在手机 QQ 给刚绑定的机器人随便发一条消息；</li>
        <li>回到 Alma <strong>设置 → 通道 → 插件 → QQ 官方机器人</strong>，点击<strong>允许</strong>并勾选 <strong>This is me</strong>。</li>
      </ol>
    </div>
  </div>
  <script>
    const qrBox = document.getElementById('qrBox');
    const statusEl = document.getElementById('status');
    const refreshBtn = document.getElementById('refreshBtn');
    let lastSvg = '';
    let done = false;

    async function poll() {
      if (done) return;
      try {
        const res = await fetch('/api/state', { cache: 'no-store' });
        const s = await res.json();
        if (s.qrSvg && s.qrSvg !== lastSvg) {
          lastSvg = s.qrSvg;
          qrBox.innerHTML = s.qrSvg;
        }
        statusEl.className = 'status';
        if (s.phase === 'waiting') {
          statusEl.textContent = '请用手机 QQ 扫描上方二维码确认绑定';
        } else if (s.phase === 'completed') {
          done = true;
          refreshBtn.style.display = 'none';
          qrBox.style.height = 'auto';
          qrBox.style.padding = '16px';
          qrBox.style.background = 'rgba(22, 163, 74, 0.08)';
          qrBox.style.borderColor = 'var(--ok)';
          qrBox.style.color = 'var(--text)';
          qrBox.style.textAlign = 'left';
          qrBox.innerHTML =
            '<div style="width:100%">' +
            '<div style="font-size:16px;font-weight:700;color:var(--ok);margin-bottom:8px;">✓ 扫码绑定成功（AppID: ' + (s.appId || '') + '）</div>' +
            '<div style="font-size:13px;font-weight:600;margin-bottom:6px;">⚠️ 必须完成下面 2 步，机器人才能回复消息：</div>' +
            '<ol style="margin:0;padding-left:18px;font-size:13px;line-height:1.7;">' +
            '<li>在手机 QQ 给刚绑定的机器人随便发一条消息（如「你好」）；</li>' +
            '<li>回到 Alma 打开 <strong>设置 → 通道 → 插件 → QQ 官方机器人</strong>，点击 <strong>允许</strong>，私聊请勾选 <strong>This is me</strong>。</li>' +
            '</ol>' +
            '</div>';
          statusEl.className = 'status ok';
          statusEl.textContent = '凭据已自动加密保存，完成上面 2 步授权即可正常聊天。';
          return;
        } else if (s.phase === 'expired') {
          statusEl.className = 'status err';
          statusEl.textContent = s.error || '二维码已过期，请点击刷新';
        } else if (s.phase === 'error') {
          statusEl.className = 'status err';
          statusEl.textContent = '绑定失败：' + (s.error || '未知错误');
        }
      } catch {
        if (!done) statusEl.textContent = '本地绑定服务已关闭';
        return;
      }
      setTimeout(poll, 1200);
    }

    refreshBtn.addEventListener('click', async () => {
      qrBox.textContent = '正在刷新二维码...';
      statusEl.className = 'status';
      statusEl.textContent = '正在重新获取绑定任务...';
      lastSvg = '';
      await fetch('/api/refresh', { method: 'POST' });
    });

    poll();
  </script>
</body>
</html>`;
}

export class LocalQrBindServer {
  private server: Server | null = null;
  private session: QrBindSession | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private starting: Promise<string> | null = null;
  private activeUrl: string | null = null;

  async start(onComplete: (appId: string, clientSecret: string, userOpenid?: string) => Promise<void>): Promise<string> {
    if (this.starting) return this.starting;
    if (this.server && this.activeUrl && this.session?.getState().phase === 'waiting') {
      return this.activeUrl;
    }
    this.starting = this.startInternal(onComplete).finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async startInternal(onComplete: (appId: string, clientSecret: string, userOpenid?: string) => Promise<void>): Promise<string> {
    this.stop();

    let completed = false;
    this.session = new QrBindSession((state: QrBindState) => {
      if (state.phase === 'completed' && !completed && state.appId && state.clientSecret) {
        completed = true;
        void onComplete(state.appId, state.clientSecret, state.userOpenid).finally(() => {
          // Keep page alive briefly so browser polling shows the green success banner.
          this.scheduleAutoClose(15_000);
        });
      }
    });

    const html = renderBrowserQrHtml();
    this.server = createServer((req, res) => {
      const path = (req.url || '/').split('?')[0];
      if (path === '/api/state' && req.method === 'GET') {
        const st = this.session?.getState() || { phase: 'idle' };
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          phase: st.phase,
          qrSvg: st.qrSvg,
          appId: st.appId,
          error: st.error,
        }));
        return;
      }
      if (path === '/api/refresh' && req.method === 'POST') {
        completed = false;
        void this.session?.start();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      const st = this.session?.getState();
      const rendered = st?.qrSvg
        ? html
            .replace('<div id="qrBox" class="qr-box">正在生成二维码...</div>', '<div id="qrBox" class="qr-box">' + st.qrSvg + '</div>')
            .replace('<div id="status" class="status">正在连接 QQ 开放平台...</div>', '<div id="status" class="status">请用手机 QQ 扫描上方二维码确认绑定</div>')
        : html;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(rendered);
    });

    const port = await new Promise<number>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => {
        const addr = this.server!.address();
        if (addr && typeof addr === 'object') resolve(addr.port);
        else reject(new Error('Failed to bind local QR server'));
      });
    });

    const boundUrl = `http://127.0.0.1:${port}/`;
    this.activeUrl = boundUrl;
    this.scheduleAutoClose(11 * 60 * 1000);
    await this.session.start();
    return boundUrl;
  }

  private scheduleAutoClose(ms: number) {
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.closeTimer = setTimeout(() => this.stop(), ms);
  }

  stop() {
    if (this.closeTimer) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
    if (this.session) {
      this.session.cancel();
      this.session = null;
    }
    if (this.server) {
      try {
        this.server.close();
      } catch {
        // ignore
      }
      this.server = null;
    }
    this.activeUrl = null;
  }
}

/**
 * Open a URL in the user's default OS browser directly.
 * Alma's plugin runtime runs inside alma-server where ui.openExternal may be a headless no-op.
 */
export function openUrlInBrowser(url: string): Promise<boolean> {
  if (!url || !/^https?:\/\//.test(url)) return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      let cmd: string;
      let args: string[];
      if (process.platform === 'win32') {
        cmd = 'rundll32';
        args = ['url.dll,FileProtocolHandler', url];
      } else if (process.platform === 'darwin') {
        cmd = 'open';
        args = [url];
      } else {
        cmd = 'xdg-open';
        args = [url];
      }
      const child = spawn(cmd, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.once('error', () => resolve(false));
      child.unref();
      setTimeout(() => resolve(true), 150);
    } catch {
      resolve(false);
    }
  });
}
