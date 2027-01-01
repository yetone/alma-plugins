export function renderQrPanelHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>QQ 官方机器人扫码绑定</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #ffffff;
    --card: #f8fafc;
    --border: #e2e8f0;
    --text: #0f172a;
    --muted: #64748b;
    --accent: #2563eb;
    --ok: #16a34a;
    --err: #dc2626;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0f172a;
      --card: #1e293b;
      --border: #334155;
      --text: #f1f5f9;
      --muted: #94a3b8;
      --accent: #3b82f6;
      --ok: #22c55e;
      --err: #f87171;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 20px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.5;
  }
  .card {
    max-width: 380px;
    margin: 0 auto;
    padding: 20px;
    border-radius: 14px;
    background: var(--card);
    border: 1px solid var(--border);
    text-align: center;
  }
  h1 {
    margin: 0 0 6px;
    font-size: 17px;
    font-weight: 600;
  }
  .sub {
    margin: 0 0 16px;
    font-size: 13px;
    color: var(--muted);
  }
  .qr-box {
    width: 248px;
    height: 248px;
    margin: 0 auto 14px;
    padding: 8px;
    border-radius: 12px;
    background: #ffffff;
    border: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .qr-box svg {
    width: 100%;
    height: 100%;
    display: block;
  }
  .status {
    font-size: 13px;
    margin: 10px 0 14px;
    min-height: 20px;
  }
  .status.ok { color: var(--ok); font-weight: 600; }
  .status.err { color: var(--err); }
  .actions {
    display: flex;
    gap: 8px;
    justify-content: center;
    flex-wrap: wrap;
  }
  button {
    padding: 8px 14px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
    font-size: 13px;
    cursor: pointer;
  }
  button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }
  .steps {
    margin-top: 16px;
    padding-top: 14px;
    border-top: 1px solid var(--border);
    text-align: left;
    font-size: 12px;
    color: var(--muted);
  }
  .steps ol {
    margin: 6px 0 0;
    padding-left: 18px;
  }
  .steps li { margin: 4px 0; }
</style>
</head>
<body>
  <div class="card">
    <h1>QQ 官方机器人扫码绑定</h1>
    <p class="sub">使用手机 QQ 扫码即可自动创建/绑定官方 Bot，免手动配置密钥</p>
    <div id="qrBox" class="qr-box">正在生成二维码...</div>
    <div id="status" class="status">正在连接 QQ 开放平台...</div>
    <div class="actions">
      <button id="refreshBtn" class="primary">刷新二维码</button>
      <button id="manualBtn">改为手动填 AppID</button>
    </div>
    <div class="steps">
      <strong>扫码绑定后仅需 1 步授权：</strong>
      <ol>
        <li>在手机 QQ 给刚绑定的机器人随便发一条消息；</li>
        <li>在 Alma 打开 <strong>设置 → 通道 → 插件 → QQ 官方机器人</strong>，允许该会话并勾选 <strong>This is me</strong>。</li>
      </ol>
    </div>
  </div>
  <script>
    const qrBox = document.getElementById('qrBox');
    const statusEl = document.getElementById('status');
    document.getElementById('refreshBtn').addEventListener('click', () => {
      qrBox.textContent = '正在刷新二维码...';
      statusEl.className = 'status';
      statusEl.textContent = '正在请求新的绑定任务...';
      window.alma?.postMessage({ type: 'refresh' });
    });
    document.getElementById('manualBtn').addEventListener('click', () => {
      window.alma?.postMessage({ type: 'manual' });
    });
    window.alma?.onMessage((msg) => {
      if (!msg || msg.type !== 'state') return;
      const s = msg.state || {};
      if (s.qrSvg) qrBox.innerHTML = s.qrSvg;
      statusEl.className = 'status';
      if (s.phase === 'waiting') {
        statusEl.textContent = '请用手机 QQ 扫描上方二维码确认绑定';
      } else if (s.phase === 'completed') {
        statusEl.className = 'status ok';
        statusEl.textContent = '绑定成功！AppID ' + (s.appId || '') + ' 已自动保存并开始连接网关。';
      } else if (s.phase === 'expired') {
        statusEl.className = 'status err';
        statusEl.textContent = s.error || '二维码已过期，请点击刷新';
      } else if (s.phase === 'error') {
        statusEl.className = 'status err';
        statusEl.textContent = '绑定失败：' + (s.error || '未知错误');
      }
    });
    window.alma?.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
}
