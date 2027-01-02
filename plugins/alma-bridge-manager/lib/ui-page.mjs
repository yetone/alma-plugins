// HTML for the dock panel. Runs inside Alma Desktop with the documented window.alma bridge
// (alma.postMessage / alma.onMessage) and theme CSS variables.

export function renderPanelHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  :root {
    --bg: var(--alma-background, #ffffff);
    --fg: var(--alma-foreground, #1f2328);
    --card: var(--alma-card, #f6f7f9);
    --muted: var(--alma-muted, #8a9199);
    --muted-fg: var(--alma-muted-foreground, #6b7280);
    --border: var(--alma-border, #d8dde3);
    --primary: var(--alma-primary, #2563eb);
    --primary-fg: var(--alma-primary-foreground, #ffffff);
    --danger: var(--alma-destructive, #dc2626);
    --ok: #16a34a;
    --warn: #d97706;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: var(--bg); color: var(--fg); font: 13px/1.5 ui-sans-serif, system-ui, "Segoe UI", "Microsoft YaHei", sans-serif; }
  .wrap { padding: 14px 16px 24px; max-width: 980px; margin: 0 auto; }
  header { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 10px; }
  h1 { font-size: 16px; margin: 0; font-weight: 650; }
  .sub { color: var(--muted-fg); font-size: 12px; }
  .grow { flex: 1 1 auto; }
  button { font: inherit; border: 1px solid var(--border); background: var(--bg); color: var(--fg); border-radius: 6px; padding: 5px 10px; cursor: pointer; }
  button:hover { border-color: var(--primary); }
  button.primary { background: var(--primary); border-color: var(--primary); color: var(--primary-fg); }
  button.small { padding: 2px 8px; font-size: 12px; }
  button:disabled { opacity: .5; cursor: default; }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0 12px; }
  .chip { background: var(--card); border: 1px solid var(--border); border-radius: 999px; padding: 2px 10px; font-size: 12px; color: var(--muted-fg); }
  .chip b { color: var(--fg); font-weight: 600; }
  .packbar { background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; font-size: 12px; color: var(--muted-fg); margin-bottom: 12px; word-break: break-all; }
  .packbar b { color: var(--fg); }
  h2 { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted-fg); margin: 16px 0 6px; font-weight: 600; }
  .row { display: flex; align-items: flex-start; gap: 10px; padding: 8px 10px; border: 1px solid var(--border); background: var(--card); border-radius: 8px; margin-bottom: 6px; }
  .dot { width: 8px; height: 8px; border-radius: 50%; margin-top: 6px; background: var(--muted); flex: none; }
  .dot.on { background: var(--ok); }
  .dot.busy { background: var(--warn); }
  .main { flex: 1 1 auto; min-width: 0; }
  .name { font-weight: 600; }
  .id { color: var(--muted-fg); font-size: 12px; margin-left: 6px; font-family: ui-monospace, Consolas, monospace; }
  .desc { color: var(--muted-fg); font-size: 12px; margin-top: 1px; }
  .meta { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
  .tag { font-size: 11px; border: 1px solid var(--border); border-radius: 4px; padding: 0 5px; color: var(--muted-fg); background: var(--bg); }
  .tag.ok { color: var(--ok); border-color: var(--ok); }
  .tag.err { color: var(--danger); border-color: var(--danger); }
  .tag.warn { color: var(--warn); border-color: var(--warn); }
  .actions { display: flex; gap: 6px; flex: none; align-items: center; }
  .log { margin-top: 16px; border: 1px solid var(--border); border-radius: 8px; background: var(--card); padding: 8px 10px; max-height: 180px; overflow: auto; font: 12px/1.45 ui-monospace, Consolas, monospace; white-space: pre-wrap; color: var(--muted-fg); }
  .empty { color: var(--muted-fg); padding: 12px 0; }
  .note { margin-top: 10px; font-size: 12px; color: var(--muted-fg); }
  .toast { position: fixed; right: 14px; bottom: 14px; background: var(--primary); color: var(--primary-fg); padding: 6px 12px; border-radius: 6px; font-size: 12px; display: none; max-width: 70%; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>桥管理</h1>
      <div class="sub">MD / UI 桥接与 Agent 验证 · Alma Bridge Manager</div>
    </div>
    <div class="grow"></div>
    <button id="btnSync" class="primary">同步到 Alma</button>
    <button id="btnInstall">安装内置桥</button>
    <button id="btnVerifyAll">全部验证</button>
    <button id="btnRefresh">刷新</button>
  </header>
  <div class="chips" id="chips"></div>
  <div class="packbar" id="packbar">正在读取…</div>
  <div id="list"></div>
  <div class="log" id="log"></div>
  <div class="note">提示：模型列表验证会执行 ACP 握手；深度测试会新建临时对话发送“只回复 OK”，完成后自动删除。桥目录与节点路径可在 Alma 设置 → 插件 → Bridge Manager 中修改。</div>
</div>
<div class="toast" id="toast"></div>
<script>
(function () {
  var state = null;
  var logs = [];
  var busy = null;
  var $ = function (id) { return document.getElementById(id); };

  function toast(text) {
    var t = $('toast');
    t.textContent = text;
    t.style.display = 'block';
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.style.display = 'none'; }, 2600);
  }
  function pushLog(line) {
    logs.push(line);
    if (logs.length > 200) logs = logs.slice(-200);
    var el = $('log');
    el.textContent = logs.join('\\n');
    el.scrollTop = el.scrollHeight;
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function btn(label, cls, fn) {
    var b = el('button', cls, label);
    b.addEventListener('click', fn);
    return b;
  }
  function ago(iso) {
    if (!iso) return '';
    var d = Date.now() - new Date(iso).getTime();
    if (!isFinite(d) || d < 0) return '';
    if (d < 60000) return Math.round(d / 1000) + 's 前';
    if (d < 3600000) return Math.round(d / 60000) + 'm 前';
    return Math.round(d / 3600000) + 'h 前';
  }
  function send(msg) {
    if (window.alma && alma.postMessage) alma.postMessage(msg);
  }

  function render() {
    var s = state;
    if (!s) return;
    var chips = $('chips');
    chips.replaceChildren();
    function chip(label, value) {
      var c = el('span', 'chip');
      c.appendChild(document.createTextNode(label + ' '));
      c.appendChild(el('b', '', String(value)));
      chips.appendChild(c);
    }
    chip('已接入', s.stats.installed + ' / ' + s.rows.length);
    chip('桥文件就绪', s.stats.packReady);
    chip('模型可用的', s.stats.withModels);
    if (s.stats.lastSyncAt) chip('上次同步', ago(s.stats.lastSyncAt));
    if (busy) chip('进行中', busy.label || '…');

    var pb = $('packbar');
    pb.replaceChildren();
    pb.appendChild(document.createTextNode('桥目录：'));
    pb.appendChild(el('b', '', s.pack.root));
    pb.appendChild(document.createTextNode('（' + (s.pack.source === 'configured' ? '手动指定' : '插件自带目录') + (s.pack.hasT3Settings ? '，含 T3 配置' : '') + (s.pack.exists ? '' : '，尚未安装内置桥') + '）'));
    pb.appendChild(document.createElement('br'));
    pb.appendChild(document.createTextNode('Node：' + s.runtime.node + '　Python：' + s.runtime.python));

    var list = $('list');
    list.replaceChildren();
    var groups = s.groups || [];
    groups.forEach(function (g) {
      list.appendChild(el('h2', '', g.label + '（' + g.rows.length + '）'));
      g.rows.forEach(function (r) {
        var row = el('div', 'row');
        var dot = el('span', 'dot' + (r.installed ? ' on' : '') + (busy && busy.id === r.id ? ' busy' : ''));
        row.appendChild(dot);
        var main = el('div', 'main');
        var nameLine = el('div');
        nameLine.appendChild(el('span', 'name', r.name));
        nameLine.appendChild(el('span', 'id', r.id));
        main.appendChild(nameLine);
        if (r.desc) main.appendChild(el('div', 'desc', r.desc));
        var meta = el('div', 'meta');
        meta.appendChild(el('span', 'tag ' + (r.installed ? 'ok' : ''), r.installed ? '已接入 Alma' : '未接入'));
        meta.appendChild(el('span', 'tag ' + (r.packFile ? '' : 'warn'), r.packFile ? '桥文件就绪' : '桥文件缺失'));
        if (r.installed) meta.appendChild(el('span', 'tag', '模型 ' + r.models));
        if (r.lastQuick) {
          var q = r.lastQuick;
          meta.appendChild(el('span', 'tag ' + (q.ok ? 'ok' : 'err'), (q.ok ? '验证 ✓ ' + q.count + ' 个模型' : '验证 ✗ ' + (q.error || '')) + (q.at ? ' · ' + ago(q.at) : '')));
        }
        if (r.lastDeep) {
          var d = r.lastDeep;
          var short = d.ok ? ('深度 ✓ ' + (d.matched ? 'OK' : (d.reply || '').slice(0, 20))) : ('深度 ✗ ' + (d.error || '').slice(0, 40));
          meta.appendChild(el('span', 'tag ' + (d.ok ? 'ok' : 'err'), short + (d.at ? ' · ' + ago(d.at) : '')));
        }
        main.appendChild(meta);
        row.appendChild(main);

        var actions = el('div', 'actions');
        var vb = btn('验证', 'small', function () { send({ type: 'verify', id: r.id }); });
        var db = btn('深度', 'small', function () { send({ type: 'deep', id: r.id }); });
        if (!r.installed) { vb.disabled = true; }
        if (busy) { vb.disabled = true; db.disabled = true; }
        actions.appendChild(vb);
        actions.appendChild(db);
        row.appendChild(actions);
        list.appendChild(row);
      });
    });
    if (!list.children.length) list.appendChild(el('div', 'empty', '没有可显示的桥。请检查桥目录设置。'));

    $('btnInstall').disabled = Boolean(busy);
    $('btnSync').disabled = Boolean(busy);
    $('btnVerifyAll').disabled = Boolean(busy);
  }

  $('btnSync').addEventListener('click', function () { send({ type: 'sync' }); });
  $('btnInstall').addEventListener('click', function () { send({ type: 'install' }); });
  $('btnVerifyAll').addEventListener('click', function () { send({ type: 'verifyAll' }); });
  $('btnRefresh').addEventListener('click', function () { send({ type: 'refresh' }); });

  if (window.alma && alma.onMessage) {
    alma.onMessage(function (msg) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'state') { state = msg.state; render(); }
      else if (msg.type === 'busy') { busy = msg.busy ? { id: msg.id || '', label: msg.label || '' } : null; render(); }
      else if (msg.type === 'log') { pushLog(msg.line); }
      else if (msg.type === 'toast') { toast(msg.text); }
    });
  } else {
    $('packbar').textContent = '未检测到 Alma 面板桥（请在 Alma Desktop 中打开本面板）。';
  }
  send({ type: 'ready' });
})();
</script>
</body>
</html>`;
}
