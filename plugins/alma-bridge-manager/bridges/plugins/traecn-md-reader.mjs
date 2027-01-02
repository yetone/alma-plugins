#!/usr/bin/env node
// Trae CN (CDP / SOLO UI 桥) Markdown 回执插件
// -----------------------------------------------------------------------------
// 背景：traecn-ui-acp.mjs 原先用 `element.innerText` 读取 Trae CN 桌面端
// `.turn__agent-message .markdown-renderer` 的回复。innerText 会丢掉所有
// Markdown 语法（# 标题、**加粗**、- 列表、``` 代码块、| 表格 |、> 引用），
// 段落被压扁、重点丢失，T3 Code 里的回执就变成一大坨纯文本。
//
// 本插件在 Trae CN 渲染进程内（经 CDP Runtime.evaluate 注入）把
// `.markdown-renderer` 的 DOM 重新序列化为规范的 GitHub-Flavored Markdown：
//   - 标题 / 段落 / 加粗 / 斜体 / 删除线 / 行内代码
//   - 有序、无序、嵌套列表、任务列表
//   - 围栏代码块（自动识别 language-xxx / data-language / 代码块标题栏语言）
//   - GFM 表格、引用块、分割线、链接、图片、KaTeX 公式
//   - 跳过复制按钮、代码块工具栏、折叠区（思考过程/工具调用）等 UI 噪声
// T3 Code 前端本身用 Markdown 渲染器（marked / remark-gfm）展示助手消息，
// 因此桥接器把规范 Markdown 作为 agent_message_chunk 流式回传后，
// T3 里就会以 Markdown 阅读器样式呈现：标题分级、段落清晰、重点加粗。
//
// 另外（v1.1.0）：Trae CN SOLO 的“下一步建议”（Smart Follow-ups / Chat Suggest）渲染在
// 消息尾部 .core-agent-response-tail（AgentMessageConversationTips 槽位）里的
// div.container-rryINc > div.item-SF8npo，不在 .markdown-renderer 内，原先会被漏掉。
// 本插件新增 extractSuggestions() 单独抓取（正文 div.text-ehkE1o + 引用计数 @N），
// 由桥接器在回执末尾以 Markdown 列表（### 下一步建议）追加。
//
// 导出：
//   PAGE_PLUGIN_SOURCE        —— 注入到 Trae CN 页面的自包含脚本源码（IIFE 字符串）
//   normalizeMarkdown()       —— Node 侧 Markdown 规整工具（清理多余空行等，可选）
//   formatSuggestionsMarkdown() —— 把建议数组格式化为 Markdown 列表（桥接器 / 测试共用）
// 页面注入后提供 window.__traecnMdReader：
//   { version, nodeToMarkdown(el), extractFromAgentMessage(agentMsgEl), extractStableFromAgentMessage(agentMsgEl, generating),
//     extractFromTurn(turnEl), extractSuggestions(root), formatSuggestionsMarkdown(list) }
// -----------------------------------------------------------------------------

function pagePlugin() {
  const VERSION = '1.1.0';
  if (window.__traecnMdReader && window.__traecnMdReader.version === VERSION) return window.__traecnMdReader;

  const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIV', 'DL', 'DT',
    'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'UL',
  ]);
  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'BUTTON', 'TEXTAREA', 'SELECT',
    'CANVAS', 'VIDEO', 'AUDIO', 'IFRAME', 'OBJECT', 'EMBED',
  ]);
  const SKIP_CLASS_RE = /(^|[\s_-])(copy|copy-btn|copy-button|code-copy|code-block-header|code-header|code-toolbar|toolbar|katex-html|sr-only|visually-hidden|core-expandable-section|expandable-section)([\s_-]|$)/i;

  function isEl(n) { return !!n && n.nodeType === 1; }
  function tagOf(n) { return isEl(n) ? String(n.tagName || '').toUpperCase() : ''; }
  function clsOf(n) {
    if (!isEl(n)) return '';
    try {
      const c = (typeof n.className === 'string' && n.className) || (n.getAttribute && n.getAttribute('class')) || '';
      return String(c);
    } catch { return ''; }
  }
  function attr(n, name) {
    try { return (n && n.getAttribute && n.getAttribute(name)) || ''; } catch { return ''; }
  }
  function hasAttr(n, name) {
    try { return !!(n && n.hasAttribute && n.hasAttribute(name)); } catch { return false; }
  }
  function normInline(s) {
    return String(s == null ? '' : s).replace(/\u00a0/g, ' ').replace(/[ \t\r\n\f]+/g, ' ');
  }
  function isHidden(n) {
    if (!isEl(n)) return false;
    const t = tagOf(n);
    if (SKIP_TAGS.has(t)) return true;
    if (attr(n, 'aria-hidden') === 'true' || hasAttr(n, 'hidden')) return true;
    const style = attr(n, 'style');
    if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) return true;
    const c = clsOf(n);
    if (c && SKIP_CLASS_RE.test(c)) return true;
    // 折叠区（Trae SOLO 的思考过程 / 工具调用折叠块）不算回执正文
    if (isEl(n) && n.closest && n.closest('.core-expandable-section') && !n.matches('.markdown-renderer')) return true;
    return false;
  }
  function codeSpan(text) {
    let s = String(text == null ? '' : text).replace(/\u00a0/g, ' ').replace(/\s*\n\s*/g, ' ');
    if (!s) return '';
    const runs = s.match(/`+/g) || [];
    let n = 1;
    for (const r of runs) if (r.length >= n) n = r.length + 1;
    const fence = '`'.repeat(n);
    const pad = (n > 1 || s.startsWith('`') || s.endsWith('`')) ? ' ' : '';
    return fence + pad + s + pad + fence;
  }
  function wrapMark(inner, mark) {
    if (!inner) return '';
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
    if (!m || !m[2]) return inner;
    return m[1] + mark + m[2] + mark + m[3];
  }
  function katexTex(el) {
    try {
      const ann = el.querySelector && el.querySelector('annotation[encoding="application/x-tex"], annotation');
      return ann ? String(ann.textContent || '').trim() : '';
    } catch { return ''; }
  }
  function serializeInline(node) {
    if (!node) return '';
    if (node.nodeType === 3) return normInline(node.nodeValue);
    if (node.nodeType !== 1) return '';
    if (isHidden(node)) return '';
    const t = tagOf(node);
    const c = clsOf(node);

    // KaTeX 公式（DOM 里是双层结构，取 MathML annotation 里的 TeX 源）
    if (c && /(^|\s)katex-display(\s|$)/.test(c)) {
      const tex = katexTex(node);
      return tex ? '\n\n$$\n' + tex + '\n$$\n\n' : '';
    }
    if (c && /(^|\s)katex(\s|$)/.test(c)) {
      const tex = katexTex(node);
      return tex ? '$' + tex + '$' : '';
    }

    if (t === 'BR') return '  \n';
    if (t === 'CODE') {
      // 行内代码（不在 pre 里的 code）
      const raw = String(node.textContent || '');
      if (!raw.trim()) return '';
      return codeSpan(raw);
    }
    if (t === 'STRONG' || t === 'B') return wrapMark(serializeChildrenInline(node), '**');
    if (t === 'EM' || t === 'I') return wrapMark(serializeChildrenInline(node), '*');
    if (t === 'DEL' || t === 'S' || t === 'STRIKE') return wrapMark(serializeChildrenInline(node), '~~');
    if (t === 'KBD') return codeSpan(node.textContent || '');
    if (t === 'IMG') {
      const alt = attr(node, 'alt') || '';
      const src = attr(node, 'src') || attr(node, 'data-src') || '';
      if (!src) return alt;
      return '![' + alt.replace(/[\[\]]/g, '') + '](' + src.replace(/ /g, '%20') + ')';
    }
    if (t === 'A') {
      const inner = serializeChildrenInline(node).trim();
      const href = attr(node, 'href') || '';
      if (!href || /^javascript:/i.test(href)) return inner;
      if (!inner) return '';
      return '[' + inner + '](' + href.replace(/ /g, '%20').replace(/\)/g, '%29') + ')';
    }
    if (t === 'INPUT') {
      if (String(attr(node, 'type')).toLowerCase() === 'checkbox') {
        return (node.checked || hasAttr(node, 'checked')) ? '[x] ' : '[ ] ';
      }
      return '';
    }
    if (t === 'SUP' || t === 'SUB' || t === 'MARK' || t === 'SMALL' || t === 'U') return serializeChildrenInline(node);
    return serializeChildrenInline(node);
  }
  function serializeChildrenInline(node) {
    let out = '';
    const kids = node.childNodes || [];
    for (let i = 0; i < kids.length; i++) out += serializeInline(kids[i]);
    return out;
  }

  function renderPre(pre) {
    let codeEl = null;
    try { codeEl = pre.querySelector ? pre.querySelector('code') : null; } catch {}
    let text = String((codeEl || pre).textContent || '');
    text = text.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
    let lang = '';
    const clsStr = clsOf(codeEl) + ' ' + clsOf(pre);
    const m = clsStr.match(/(?:language|lang)-([A-Za-z0-9_+#.-]+)/i);
    if (m) lang = m[1];
    if (!lang) {
      let cur = pre;
      for (let i = 0; i < 3 && cur; i++, cur = cur.parentElement) {
        const dl = attr(cur, 'data-language') || attr(cur, 'data-lang') || attr(cur, 'data-language-id');
        if (dl) { lang = String(dl).trim(); break; }
      }
    }
    if (!lang && pre.parentElement) {
      try {
        const header = pre.parentElement.querySelector('[class*="header"], [class*="lang"], [class*="title"]');
        if (header) {
          const ht = normInline(header.textContent || '').trim();
          if (/^[A-Za-z0-9_+#.-]{1,20}$/.test(ht)) lang = ht;
        }
      } catch {}
    }
    let fence = '```';
    while (text.indexOf(fence) !== -1) fence += '`';
    return fence + lang + '\n' + text + '\n' + fence;
  }

  function renderTable(table) {
    let trs = [];
    try { trs = Array.from(table.querySelectorAll('tr')); } catch {}
    const rows = [];
    for (const tr of trs) {
      const cells = [];
      const kids = tr.children || [];
      for (const c of kids) {
        const ct = tagOf(c);
        if (ct !== 'TH' && ct !== 'TD') continue;
        let s = serializeInline(c).replace(/\n+/g, '<br>').trim();
        s = s.replace(/\|/g, '\\|');
        cells.push(s);
      }
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return '';
    let cols = 0;
    for (const r of rows) if (r.length > cols) cols = r.length;
    const pad = (r) => { const x = r.slice(); while (x.length < cols) x.push(''); return x; };
    const header = pad(rows[0]);
    const sep = header.map(() => '---');
    const out = ['| ' + header.join(' | ') + ' |', '| ' + sep.join(' | ') + ' |'];
    for (let i = 1; i < rows.length; i++) out.push('| ' + pad(rows[i]).join(' | ') + ' |');
    return out.join('\n');
  }

  function renderList(list) {
    const ordered = tagOf(list) === 'OL';
    let idx = Number(attr(list, 'start') || 1) || 1;
    const lines = [];
    const items = [];
    const kids = list.children || [];
    for (const k of kids) {
      const kt = tagOf(k);
      if (kt === 'LI') items.push(k);
      else if (kt === 'UL' || kt === 'OL') items.push({ __sublist: k });
    }
    for (const item of items) {
      if (item && item.__sublist) {
        const sub = renderList(item.__sublist);
        if (sub) lines.push(sub);
        continue;
      }
      const li = item;
      const marker = ordered ? (idx++) + '.' : '-';
      let taskPrefix = '';
      try {
        const cb = li.querySelector && li.querySelector('input[type="checkbox"]');
        if (cb) taskPrefix = (cb.checked || hasAttr(cb, 'checked')) ? '[x] ' : '[ ] ';
      } catch {}
      const parts = [];
      let inlineBuf = '';
      const flush = () => {
        const s = inlineBuf.replace(/[ \t]+\n/g, '\n').trim();
        if (s) parts.push({ type: 'inline', text: s });
        inlineBuf = '';
      };
      const liKids = li.childNodes || [];
      for (const gc of liKids) {
        if (isEl(gc) && (tagOf(gc) === 'UL' || tagOf(gc) === 'OL')) {
          flush();
          const sub = renderList(gc);
          if (sub) parts.push({ type: 'nested', text: sub });
          continue;
        }
        if (isEl(gc) && tagOf(gc) === 'INPUT' && String(attr(gc, 'type')).toLowerCase() === 'checkbox') continue;
        if (isEl(gc) && (tagOf(gc) === 'P' || tagOf(gc) === 'DIV' || tagOf(gc) === 'PRE' || tagOf(gc) === 'BLOCKQUOTE' || tagOf(gc) === 'TABLE')) {
          if (tagOf(gc) === 'P') {
            flush();
            const t = serializeInline(gc).trim();
            if (t) parts.push({ type: 'inline', text: t });
          } else {
            flush();
            const b = renderBlock(gc);
            if (b) parts.push({ type: 'block', text: b });
          }
          continue;
        }
        inlineBuf += serializeInline(gc);
      }
      flush();
      const indent = ' '.repeat(marker.length + 1);
      if (!parts.length) { lines.push(marker + (taskPrefix ? ' ' + taskPrefix.trim() : '')); continue; }
      let first = true;
      for (const part of parts) {
        if (part.type === 'inline') {
          if (first) { lines.push(marker + ' ' + taskPrefix + part.text); first = false; }
          else lines.push(indent + part.text);
        } else {
          const sub = String(part.text || '').split('\n').map((l) => (l ? indent + l : l)).join('\n');
          if (first) { lines.push(marker + (taskPrefix ? ' ' + taskPrefix.trim() : '')); first = false; }
          if (sub) lines.push(sub);
        }
      }
    }
    return lines.join('\n');
  }

  function renderBlock(el) {
    const t = tagOf(el);
    const c = clsOf(el);
    if (c && /(^|\s)katex-display(\s|$)/.test(c)) {
      const tex = katexTex(el);
      return tex ? '$$\n' + tex + '\n$$' : '';
    }
    if (/^H[1-6]$/.test(t)) {
      const level = Number(t.charAt(1));
      const text = serializeInline(el).trim();
      if (!text) return '';
      return '#'.repeat(level) + ' ' + text;
    }
    if (t === 'P') return serializeInline(el).trim();
    if (t === 'HR') return '---';
    if (t === 'PRE') return renderPre(el);
    if (t === 'BLOCKQUOTE') {
      const inner = renderBlocks(el);
      if (!inner) return '';
      return inner.split('\n').map((l) => (l ? '> ' + l : '>')).join('\n');
    }
    if (t === 'UL' || t === 'OL') return renderList(el);
    if (t === 'TABLE') return renderTable(el);
    if (t === 'FIGCAPTION') {
      const s = serializeInline(el).trim();
      return s ? '*' + s + '*' : '';
    }
    if (t === 'DETAILS') {
      const parts = [];
      let summary = '';
      const kids = el.childNodes || [];
      for (const k of kids) {
        if (isEl(k) && tagOf(k) === 'SUMMARY') { summary = serializeInline(k).trim(); continue; }
        if (isEl(k) && isHidden(k)) continue;
        const seg = isEl(k) && BLOCK_TAGS.has(tagOf(k)) ? renderBlock(k) : serializeInline(k).trim();
        if (seg) parts.push(seg);
      }
      const head = summary ? '**' + summary + '**' : '';
      return [head, parts.join('\n\n')].filter(Boolean).join('\n\n');
    }
    if (t === 'DL') {
      const lines = [];
      const kids = el.children || [];
      for (const k of kids) {
        const kt = tagOf(k);
        if (kt === 'DT') { const s = serializeInline(k).trim(); if (s) lines.push('**' + s + '**'); }
        else if (kt === 'DD') { const s = serializeInline(k).trim(); if (s) lines.push(s); }
      }
      return lines.join('\n\n');
    }
    if (t === 'LI') {
      // 游离的 li（不在 ul/ol 内）按普通块处理
      return serializeInline(el).trim();
    }
    return renderBlocks(el);
  }

  function isBlockNode(n) {
    if (!isEl(n)) return false;
    const t = tagOf(n);
    if (BLOCK_TAGS.has(t)) return true;
    const c = clsOf(n);
    if (/(^|\s)(katex-display|code-block|markdown-table)(\s|$)/.test(c)) return true;
    return false;
  }

  function renderBlocks(root) {
    const blocks = [];
    let inlineBuf = '';
    const flush = () => {
      const s = inlineBuf.replace(/[ \t]+\n/g, '\n').trim();
      if (s) blocks.push(s);
      inlineBuf = '';
    };
    const kids = root.childNodes || [];
    for (const child of kids) {
      if (child.nodeType === 3) { inlineBuf += normInline(child.nodeValue); continue; }
      if (child.nodeType !== 1) continue;
      if (isHidden(child)) continue;
      if (isBlockNode(child)) {
        flush();
        const b = renderBlock(child);
        if (b && b.trim()) blocks.push(b);
      } else {
        inlineBuf += serializeInline(child);
      }
    }
    flush();
    return blocks.join('\n\n');
  }

  function normalizeOut(md) {
    return String(md || '')
      .replace(/\r\n?/g, '\n')
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+$/gm, (m) => (m === '  ' ? '  ' : '')) // 保留 Markdown 硬换行的两个空格
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function nodeToMarkdown(el) {
    if (!isEl(el)) return '';
    return normalizeOut(renderBlocks(el));
  }

  // 渲染一个 markdown-renderer 的顶层块；dropLast=true 时跳过最后一个顶层块
  // （流式生成中最后一个块还可能继续增长/补全闭合标记，先不发送，保证已发送内容始终是新结果的前缀）
  function renderTopLevel(md, dropLast) {
    const kids = [];
    const list = md.childNodes || [];
    for (const c of list) {
      if (c.nodeType === 3) { if (normInline(c.nodeValue).trim()) kids.push(c); }
      else if (c.nodeType === 1 && !isHidden(c)) kids.push(c);
    }
    const use = dropLast ? kids.slice(0, Math.max(0, kids.length - 1)) : kids;
    const blocks = [];
    let inlineBuf = '';
    const flush = () => {
      const s = inlineBuf.replace(/[ \t]+\n/g, '\n').trim();
      if (s) blocks.push(s);
      inlineBuf = '';
    };
    for (const child of use) {
      if (child.nodeType === 3) { inlineBuf += normInline(child.nodeValue); continue; }
      if (isBlockNode(child)) {
        flush();
        const b = renderBlock(child);
        if (b && b.trim()) blocks.push(b);
      } else {
        inlineBuf += serializeInline(child);
      }
    }
    flush();
    return normalizeOut(blocks.join('\n\n'));
  }

  function topLevelMarkdownRenderers(agentMsg) {
    let mds = [];
    try {
      mds = Array.from(agentMsg.querySelectorAll('.markdown-renderer')).filter((m) => {
        if (m.closest && m.closest('.core-expandable-section')) return false;
        // 只取顶层 markdown-renderer，避免嵌套时重复输出
        const p = m.parentElement;
        if (p && p.closest && p.closest('.markdown-renderer')) return false;
        return true;
      });
    } catch {}
    return mds;
  }

  function extractFromAgentMessage(agentMsg) {
    if (!isEl(agentMsg)) return '';
    const mds = topLevelMarkdownRenderers(agentMsg);
    const parts = [];
    for (const m of mds) {
      const md = nodeToMarkdown(m);
      if (md) parts.push(md);
    }
    if (parts.length) return normalizeOut(parts.join('\n\n'));
    return normalizeOut(String(agentMsg.innerText || '').trim());
  }

  // 流式安全输出：generating=true 时最后一个顶层块视为“未完成”，只输出之前的完整块；
  // generating=false 时输出全部。返回值 { full, stable }，stable 始终是 full 的前缀。
  function extractStableFromAgentMessage(agentMsg, generating) {
    if (!isEl(agentMsg)) return { full: '', stable: '' };
    const mds = topLevelMarkdownRenderers(agentMsg);
    if (!mds.length) {
      const fb = normalizeOut(String(agentMsg.innerText || '').trim());
      return { full: fb, stable: generating ? '' : fb };
    }
    const fullParts = [];
    const stableParts = [];
    for (let i = 0; i < mds.length; i++) {
      const isLast = i === mds.length - 1;
      const full = renderTopLevel(mds[i], false);
      const stable = renderTopLevel(mds[i], !!generating && isLast);
      if (full) fullParts.push(full);
      if (stable) stableParts.push(stable);
    }
    const full = normalizeOut(fullParts.join('\n\n'));
    const stable = normalizeOut(stableParts.join('\n\n'));
    return { full, stable: full.startsWith(stable) ? stable : '' };
  }

  function extractFromTurn(turnEl) {
    if (!isEl(turnEl)) return '';
    const agentMsg = turnEl.querySelector ? turnEl.querySelector('.turn__agent-message') : null;
    return extractFromAgentMessage(agentMsg);
  }

  // ---------------- 下一步建议（Smart Follow-ups / Chat Suggest） ----------------
  // 当前 Trae CN SOLO 的 DOM（CSS Modules 哈希类名，随版本可能变化）：
  //   div.container-rryINc
  //     div.item-SF8npo                        ← 一条建议（整块可点击发送）
  //       div.left-g9ZZPd
  //         div.text-ehkE1o                    ← 建议正文
  //         div.tag-vibDjp > span.tagCount-mAwI_m  ← 引用文件数 @N（可无）
  //       div.actions-S1Whpa
  //         button[aria-label="发送" / "Send"]
  //         button[aria-label="添加到对话" / "Add to chat"]
  // 只提取建议正文，忽略按钮/引用标签等 UI 噪声；类名哈希变化时按结构兜底。
  const SUGGEST_ACTION_RE = /(^|\s)(发送|添加到对话|send|add to chat)(\s|$)/i;

  function suggestionTextOf(item) {
    if (!isEl(item)) return '';
    let text = '';
    try {
      const t = item.querySelector('.text-ehkE1o, [class*="text-"]');
      if (t) text = normInline(t.textContent || t.innerText || '').trim();
    } catch {}
    if (!text) {
      // 兜底：克隆后去掉按钮/引用标签/动作栏，再取剩余文本
      try {
        const clone = item.cloneNode(true);
        for (const junk of Array.from(clone.querySelectorAll('button, [class*="tag-"], [class*="actions-"], [class*="hover"]'))) {
          if (junk && junk.remove) junk.remove();
        }
        text = normInline(clone.textContent || '').trim();
      } catch {}
    }
    return text;
  }

  function suggestionRefsOf(item) {
    if (!isEl(item)) return 0;
    try {
      const cnt = item.querySelector('.tagCount-mAwI_m, [class*="tagCount-"]');
      if (cnt) {
        const n = parseInt(String(cnt.textContent || '').replace(/[^0-9]/g, ''), 10);
        if (n > 0) return n;
      }
      const tag = item.querySelector('.tag-vibDjp, [class*="tag-"]');
      if (tag) {
        const m = String(tag.textContent || '').match(/(\d+)/);
        if (m) return parseInt(m[1], 10) || 0;
      }
    } catch {}
    return 0;
  }

  function collectSuggestions(scope) {
    if (!scope || !scope.querySelectorAll) return [];
    const items = [];
    const seenEl = new Set();
    const seenText = new Set();
    const pushItem = (el) => {
      if (!isEl(el) || seenEl.has(el)) return;
      seenEl.add(el);
      const text = suggestionTextOf(el);
      if (!text) return;
      // 过滤误抓的按钮文案（“发送”/“添加到对话”等）
      if (text.length <= 16 && SUGGEST_ACTION_RE.test(text)) return;
      const key = text.replace(/\s+/g, ' ').trim();
      if (!key || seenText.has(key)) return;
      seenText.add(key);
      items.push({ text: key, refs: suggestionRefsOf(el) });
    };

    // 1) 已知结构（当前 Trae CN SOLO 版本）
    try { scope.querySelectorAll('.container-rryINc .item-SF8npo').forEach(pushItem); } catch {}
    if (!items.length) {
      try { scope.querySelectorAll('.item-SF8npo').forEach(pushItem); } catch {}
    }

    // 2) 结构兜底：消息尾部里带“发送/添加到对话”按钮的建议卡片（类名哈希变化时仍可用）
    if (!items.length) {
      let tails = [];
      try {
        tails = Array.from(scope.querySelectorAll('.core-agent-response-tail, [data-item-type="TaskTail"], [class*="core-agent-response-tail"]'));
      } catch {}
      if (!tails.length && scope.matches && scope.matches('.core-agent-response-tail, [data-item-type="TaskTail"]')) tails = [scope];
      for (const tail of tails) {
        let btns = [];
        try { btns = Array.from(tail.querySelectorAll('button[aria-label]')); } catch {}
        for (const b of btns) {
          const label = String(attr(b, 'aria-label') || '').trim();
          if (!SUGGEST_ACTION_RE.test(label)) continue;
          let el = b.parentElement;
          for (let i = 0; el && i < 6; i++, el = el.parentElement) {
            const c = clsOf(el);
            if (/(^|\s)item-/.test(c)) { pushItem(el); break; }
            if (/(^|\s)container-/.test(c) && el.children && el.children.length) {
              for (const ch of Array.from(el.children)) pushItem(ch);
              break;
            }
          }
        }
      }
    }
    return items;
  }

  function extractSuggestions(root) {
    // 优先从最新一轮对话取（避免旧轮次残留），再退到整个文档
    const scopes = [];
    if (isEl(root)) scopes.push(root);
    try {
      const turns = document.querySelectorAll('.turn');
      const lastTurn = turns.length ? turns[turns.length - 1] : null;
      if (isEl(lastTurn) && lastTurn !== root) scopes.push(lastTurn);
    } catch {}
    scopes.push(document);
    for (const scope of scopes) {
      const got = collectSuggestions(scope);
      if (got.length) return got;
    }
    return [];
  }

  function formatSuggestionsMarkdown(list) {
    const arr = Array.isArray(list) ? list : [];
    const lines = [];
    const seen = new Set();
    for (const s of arr) {
      const raw = typeof s === 'string' ? s : (s && s.text) || '';
      const text = normInline(raw).trim();
      if (!text) continue;
      const key = text.replace(/\s+/g, ' ');
      if (seen.has(key)) continue;
      seen.add(key);
      const refs = s && typeof s === 'object' && Number(s.refs) > 0 ? Math.floor(Number(s.refs)) : 0;
      lines.push(lines.length + 1 + '. ' + text + (refs ? '（引用 ' + refs + ' 处）' : ''));
    }
    if (!lines.length) return '';
    return '---\n\n### 下一步建议\n\n' + lines.join('\n');
  }

  const api = {
    version: VERSION,
    nodeToMarkdown,
    extractFromAgentMessage,
    extractStableFromAgentMessage,
    extractFromTurn,
    extractSuggestions,
    formatSuggestionsMarkdown,
    normalizeOut,
  };
  try { window.__traecnMdReader = api; } catch {}
  return api;
}

// 注入到 Trae CN 渲染进程的自包含源码（IIFE）
export const PAGE_PLUGIN_SOURCE = '(' + pagePlugin.toString() + ')()';

// Node 侧 Markdown 规整（可选，用于最终回执或单元测试）
export function normalizeMarkdown(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+$/gm, (m) => (m === '  ' ? '  ' : ''))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Node 侧：把下一步建议格式化为 Markdown 列表（与页面插件内实现保持同构）
export function formatSuggestionsMarkdown(list) {
  const arr = Array.isArray(list) ? list : [];
  const lines = [];
  const seen = new Set();
  for (const s of arr) {
    const raw = typeof s === 'string' ? s : (s && s.text) || '';
    const text = String(raw || '').replace(/\u00a0/g, ' ').replace(/[ \t\r\n\f]+/g, ' ').trim();
    if (!text) continue;
    const key = text.replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    const refs = s && typeof s === 'object' && Number(s.refs) > 0 ? Math.floor(Number(s.refs)) : 0;
    lines.push(lines.length + 1 + '. ' + text + (refs ? '（引用 ' + refs + ' 处）' : ''));
  }
  if (!lines.length) return '';
  return '---\n\n### 下一步建议\n\n' + lines.join('\n');
}

export const PLUGIN_VERSION = '1.1.0';
export const PLUGIN_ID = 'traecn-md-reader';

// 直接运行时可做自检：打印插件元信息
if (process.argv[1] && /traecn-md-reader\.mjs$/i.test(process.argv[1].replace(/\\/g, '/'))) {
  process.stdout.write(JSON.stringify({
    plugin: PLUGIN_ID,
    version: PLUGIN_VERSION,
    pagePluginSourceBytes: Buffer.byteLength(PAGE_PLUGIN_SOURCE, 'utf8'),
    exports: ['PAGE_PLUGIN_SOURCE', 'normalizeMarkdown', 'formatSuggestionsMarkdown', 'PLUGIN_ID', 'PLUGIN_VERSION'],
  }, null, 2) + '\n');
}
