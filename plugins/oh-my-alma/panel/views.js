/* OhMyAlma — Lazy View & Drawer Renderers */
(function () {
  const S = window.OMT_STATE;
  const IC = window.OMT_ICONS;
  const CH = window.OMT_CHARTS;

  // 代理归因色沿用来源品牌色（明暗双主题，杜绝浅色 hex 泄漏到深色主题）
  const MON_AGENT_KEYS = new Set(['alma', 'claude', 'codex', 'antigravity', 'gemini', 'pi']);

  const SOURCE_ENABLE_KEYS = {
    alma: 'enableAlma',
    claude: 'enableClaude',
    codex: 'enableCodex',
    antigravity: 'enableAntigravity',
    gemini: 'enableGemini',
    pi: 'enablePi'
  };

  function getEffectiveReport() {
    return S.state.liveReport || null;
  }

  function getEffectiveSnapshot() {
    return S.state.monitor.liveSnap || null;
  }

  function effectiveMonSession(snap) {
    const sid = S.state.monitor.sessionId || 'auto';
    if (sid === 'all') return null;
    if (sid === 'auto') return snap?.detectedSession || null;
    return (snap?.sessions || []).find(s => s.sessionId === sid) || null;
  }

  function monKindLabel(kind) {
    return kind === 'herdr' ? 'herdr' : kind === 'alma' ? 'Alma' : 'CLI';
  }

  function monKindBadge(kind) {
    return `<span class="mon-kind-badge is-${S.escHtml(kind || 'cli')}">${monKindLabel(kind)}</span>`;
  }

  function monSessionOptions(snap) {
    const st = S.state;
    const cur = st.monitor.sessionId || 'auto';
    const det = snap?.detectedSession || null;
    const autoLabel = det
      ? `${st.lang === 'zh' ? '自动识别' : 'Auto'} · [${monKindLabel(det.kind)}] ${det.label || det.sessionId}`
      : (st.lang === 'zh' ? '自动识别' : 'Auto');
    const opts = [
      `<option value="auto"${cur === 'auto' ? ' selected' : ''}>${S.escHtml(autoLabel)}</option>`,
      `<option value="all"${cur === 'all' ? ' selected' : ''}>${st.lang === 'zh' ? '全部活跃会话' : 'All sessions'}</option>`
    ];
    for (const s of snap?.sessions || []) {
      opts.push(`<option value="${S.escHtml(s.sessionId)}"${cur === s.sessionId ? ' selected' : ''}>[${monKindLabel(s.kind)}] ${S.escHtml(s.label || s.project)}</option>`);
    }
    return opts.join('');
  }

  function fmtHerdrDur(ms) {
    if (!ms || ms <= 0) return '—';
    const sec = ms / 1000;
    if (sec < 60) return `${sec.toFixed(sec >= 10 ? 1 : 2)}s`;
    return `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
  }

  function fmtHerdrTok(n) {
    return S.fmtCompactTok ? S.fmtCompactTok(n) : S.fmtMonTok(n);
  }

  function fmtHerdrSpeed(v) {
    return Number(v) > 0 ? `${v} tok/s` : '—';
  }

  // Alma 同款 9 行「用量」卡片（TTFT / 峰值 Token/秒 无实测时显示 —）
  function buildHerdrUsageCardHtml(turn, zh) {
    const note = zh ? 'CLI 日志未记录' : 'Not in CLI log';
    const rows = [
      [zh ? '输入 Token' : 'Input Tokens', fmtHerdrTok(turn.totalInputTokens)],
      [zh ? '输出 Token' : 'Output Tokens', fmtHerdrTok(turn.outputTokens) + (turn.thinkingTokens > 0 ? ` <span class="muted">(${zh ? '含思考' : 'incl. think'} ${fmtHerdrTok(turn.thinkingTokens)})</span>` : '')],
      [zh ? '缓存读取' : 'Cache Read', fmtHerdrTok(turn.cacheReadTokens)],
      [zh ? '缓存命中率' : 'Cache Hit', `${turn.cacheHitRate || 0}%`],
      [zh ? '总 Token' : 'Total Tokens', fmtHerdrTok(turn.totalTokens)],
      [zh ? '首个 Token 时间' : 'Time to First Token', turn.ttftMs > 0 ? fmtHerdrDur(turn.ttftMs) : `— <span class="muted">(${note})</span>`],
      [zh ? '总耗时' : 'Duration', fmtHerdrDur(turn.durationMs) + (turn.durationEstimated ? ` <span class="muted">≈</span>` : '')],
      [zh ? 'Token/秒' : 'Tokens/s', turn.avgTokPerSec > 0 ? `${turn.avgTokPerSec} tok/s` : '—'],
      [zh ? '峰值 Token/秒' : 'Peak Tokens/s', `— <span class="muted">(${note})</span>`]
    ];
    return `<div class="herdr-usage-card">
      <div class="herdr-usage-hd"><b class="sec-title">${zh ? '用量' : 'Usage'}</b><span class="grow"></span><span class="mono">${turn.unpriced ? `<span class="ptag-no">${zh ? '未定价' : 'unpriced'}</span>` : S.fmtMoney(turn.usd)}</span></div>
      <dl class="mon-kv-grid">${rows.map(([k, v]) => `<div class="mon-kv-row"><dt>${S.escHtml(k)}</dt><dd class="mono">${v}</dd></div>`).join('')}</dl>
    </div>`;
  }

  function renderHeaderStatus() {
    const upd = document.getElementById('upd');
    if (!upd) return;
    const zh = S.state.lang === 'zh';
    if (!S.hasHostBridge()) {
      upd.innerHTML = `<i class="live-dot is-demo"></i>${zh ? '等待宿主' : 'Waiting'}`;
      return;
    }
    if (!S.state.lastUpdatedAt) {
      if (S.state.tab === 'monitor' && S.state.monitor.liveSnap) {
        upd.innerHTML = `<i class="live-dot"></i>${zh ? '实时在线' : 'Live'}`;
      } else {
        upd.innerHTML = `<i class="live-dot"></i>${S.t('loading')}`;
      }
      return;
    }
    const d = new Date(S.state.lastUpdatedAt);
    const ts = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    upd.innerHTML = `<i class="live-dot"></i>${zh ? '更新 ' : ''}${ts}`;
  }

  function renderActiveChips(cb) {
    const st = S.state;
    const wrap = document.getElementById('activeChips');
    const filterBtn = document.getElementById('filterBtn');
    const filterCount = S.getActiveFilterCount();
    if (filterBtn) {
      filterBtn.classList.toggle('has-active', filterCount > 0);
      const badge = filterBtn.querySelector('.filter-badge');
      if (badge) {
        badge.textContent = String(filterCount);
        badge.style.display = filterCount > 0 ? 'inline-flex' : 'none';
      }
    }
    if (!wrap) return;
    const zh = st.lang === 'zh';
    const chips = [];
    if (st.worktreeOnly) chips.push({ label: zh ? '仅当前工作树' : 'Worktree only', clear: () => { st.worktreeOnly = false; } });
    if (st.noCache) chips.push({ label: zh ? '排除缓存' : 'No cache', clear: () => { st.noCache = false; } });
    if (st.provider && st.provider !== 'all') {
      const lbl = IC.SRC_LABELS[st.provider] ? (zh ? IC.SRC_LABELS[st.provider].zh : IC.SRC_LABELS[st.provider].en) : st.provider;
      chips.push({ label: `${zh ? '来源' : 'Source'}: ${lbl}`, clear: () => { st.provider = 'all'; } });
    }
    if (st.machine && st.machine !== 'all') {
      chips.push({ label: `${zh ? '主机' : 'Host'}: ${st.machine}`, clear: () => { st.machine = 'all'; } });
    }
    if (st.projectFilter) {
      chips.push({ label: `${zh ? '项目' : 'Project'}: ${st.projectFilter}`, clear: () => { st.projectFilter = ''; } });
    }
    if (st.sessionFilter) {
      const short = st.sessionFilter.length > 16 ? st.sessionFilter.slice(0, 14) + '…' : st.sessionFilter;
      chips.push({ label: `${zh ? '会话' : 'Sess'}: ${short}`, clear: () => { st.sessionFilter = ''; } });
    }
    if (st.selectedModels.size > 0) {
      const lbl = st.selectedModels.size === 1 ? [...st.selectedModels][0] : `${st.selectedModels.size} ${zh ? '个模型' : 'models'}`;
      chips.push({ label: lbl, clear: () => { st.selectedModels.clear(); } });
    }

    wrap.classList.toggle('has-chips', chips.length > 0 && st.tab === 'overview');
    if (!chips.length) {
      wrap.innerHTML = '';
      return;
    }
    wrap.innerHTML = chips.map((c, i) => `<button type="button" class="af-chip" data-ci="${i}">${S.escHtml(c.label)} ×</button>`).join('') +
      `<button type="button" class="af-clear" id="btnClearAllFilters">${S.t('clearAll')}</button>`;
    wrap.querySelectorAll('button.af-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        chips[Number(btn.dataset.ci)]?.clear();
        cb.onFilterChange();
      });
    });
    wrap.querySelector('#btnClearAllFilters')?.addEventListener('click', () => {
      st.worktreeOnly = false;
      st.noCache = false;
      st.provider = 'all';
      st.machine = 'all';
      st.projectFilter = '';
      st.sessionFilter = '';
      st.selectedModels.clear();
      cb.onFilterChange();
    });
  }

  function renderStatusNotice() {
    const el = document.getElementById('statusNotice');
    if (!el) return;
    const st = S.state;
    const zh = st.lang === 'zh';
    if (st.loadState === 'error' && st.lastError) {
      el.className = 'status-notice is-visible is-error';
      el.innerHTML = `<span>${IC.UI_SVG.alert} ${zh ? '数据加载失败：' : 'Load error: '}${S.escHtml(st.lastError)}</span>`;
    } else if (st.loadState === 'stale') {
      el.className = 'status-notice is-visible is-stale';
      el.innerHTML = `<span>${IC.UI_SVG.alert} ${zh ? '刷新超时，当前展示的是上次缓存数据' : 'Refresh failed, showing cached data'}</span>`;
    } else {
      el.className = 'status-notice';
      el.innerHTML = '';
    }
  }

  function renderFilterPopover(cb) {
    const st = S.state;
    const wtCb = document.getElementById('chkWorktreeOnly');
    const ncCb = document.getElementById('chkNoCache');
    const srcSel = document.getElementById('selProvider');
    const mSearch = document.getElementById('modelSearchInp');
    const mWrap = document.getElementById('modelChecks');
    const searchIcon = document.querySelector('#modelSearchWrap .js-ico-search');
    if (searchIcon && !searchIcon.innerHTML) searchIcon.innerHTML = IC.UI_SVG.search;
    if (wtCb) wtCb.checked = Boolean(st.worktreeOnly);
    if (ncCb) ncCb.checked = Boolean(st.noCache);
    if (mSearch && mSearch.value !== (st.modelSearch || '')) mSearch.value = st.modelSearch || '';
    if (srcSel) {
      const known = new Set(['all', 'alma', 'claude', 'codex', 'antigravity', 'gemini', 'pi']);
      (st.sources || []).forEach(s => { if (s.id) known.add(s.id); });
      const zh = st.lang === 'zh';
      srcSel.innerHTML = [...known].map(id => {
        const lbl = IC.SRC_LABELS[id] ? (zh ? IC.SRC_LABELS[id].zh : IC.SRC_LABELS[id].en) : id;
        return `<option value="${S.escHtml(id)}"${st.provider === id ? ' selected' : ''}>${S.escHtml(lbl)}</option>`;
      }).join('');
    }
    if (mWrap) {
      const rep = getEffectiveReport();
      const unpricedSet = new Set(rep?.kpis?.unpricedModels || []);
      const allModels = st.availableModels.length ? st.availableModels : (rep?.rankings?.model || []).map(x => x.name);
      const kw = String(st.modelSearch || '').trim().toLowerCase();
      const filtered = kw ? allModels.filter(m => m.toLowerCase().includes(kw)) : allModels;
      if (!filtered.length) {
        mWrap.innerHTML = `<div class="muted" style="font-size:10.5px;padding:4px 6px">${kw ? (st.lang === 'zh' ? '无匹配模型' : 'No matching models') : S.t('noData')}</div>`;
      } else {
        mWrap.innerHTML = filtered.map(m => {
          const checked = st.selectedModels.size === 0 || st.selectedModels.has(m);
          const isUnpriced = unpricedSet.has(m);
          return `<label><input type="checkbox" data-model="${S.escHtml(m)}"${checked ? ' checked' : ''}><span class="mono m-name">${S.escHtml(m)}</span>${isUnpriced ? `<span class="ptag-no">${st.lang === 'zh' ? '未定价' : 'unpriced'}</span>` : ''}</label>`;
        }).join('');
        mWrap.querySelectorAll('input[data-model]').forEach(inp => {
          inp.addEventListener('change', () => {
            const model = inp.dataset.model;
            if (st.selectedModels.size === 0) {
              if (!inp.checked) st.selectedModels = new Set(allModels.filter(x => x !== model));
            } else if (inp.checked) {
              st.selectedModels.add(model);
              if (st.selectedModels.size >= allModels.length) st.selectedModels.clear();
            } else {
              st.selectedModels.delete(model);
            }
            cb.onFilterChange();
          });
        });
      }
    }
  }

  function renderCtxAndBudgetStrips(rep, cb) {
    const st = S.state;
    const zh = st.lang === 'zh';
    // 活跃上下文水位卡片（1:1 复刻 ai-usage：默认开启展开，只要 active.length > 0 即显示）
    const ctxStrip = document.getElementById('ctxStrip');
    if (ctxStrip) {
      const cw = rep?.contextWatermark;
      const list = cw && Array.isArray(cw.active) ? cw.active : [];
      if (!list.length) {
        ctxStrip.style.display = 'none';
        ctxStrip.innerHTML = '';
      } else {
        ctxStrip.style.display = '';
        const level = cw.level || 'normal';
        const isAlert = level === 'warn' || level === 'danger';
        const expanded = st.ctxUserExpanded === null ? isAlert : Boolean(st.ctxUserExpanded);
        ctxStrip.className = 'card ctx-card' + (level === 'danger' ? ' danger' : level === 'warn' ? ' warn' : '');
        const warnK = Number(cw.warnK || st.warnK || 400);
        const dangerK = Number(cw.dangerK || st.dangerK || 500);
        const topTokens = Number(cw.top?.contextTokens || list[0]?.contextTokens || 0);
        const maxScale = Math.max(1000, dangerK * 1.4, Math.ceil((topTokens / 1000) / 100) * 100);
        const badgeTxt = level === 'danger'
          ? (zh ? `高危 ≥${dangerK}k` : `Danger ≥${dangerK}k`)
          : level === 'warn'
            ? (zh ? `预警 ≥${warnK}k` : `Warn ≥${warnK}k`)
            : (zh ? `${list.length} 个活跃` : `${list.length} active`);
        const hd = `<div class="ctx-hd" id="ctxToggle" role="button" tabindex="0" aria-expanded="${expanded ? 'true' : 'false'}">
          <b class="sec-title">${isAlert ? IC.UI_SVG.alert : '<i class="ctx-dot" aria-hidden="true"></i>'} ${zh ? '活跃上下文' : 'Active Context'}</b>
          <span class="ctx-badge">${S.escHtml(badgeTxt)}</span>
          <span class="grow"></span>
          <span class="muted num mono">${zh ? '最高 ' : 'Top '}${S.escHtml(S.fmtCtxK(topTokens))}</span>
          ${IC.UI_SVG.chevron}
        </div>`;
        if (!expanded) {
          ctxStrip.innerHTML = hd;
          ctxStrip.classList.add('is-collapsed');
        } else {
          ctxStrip.classList.remove('is-collapsed');
          const limit = st.ctxShowAll ? list.length : 4;
          const hiddenCount = Math.max(0, list.length - limit);
          const rows = list.slice(0, limit);
          const rowColors = IC.assignSeriesColors('session', rows.map(it => it.session || it.label || it.project || 'session'));
          const rowsHtml = rows.map((it, idx) => {
            const k = Number(it.contextTokens || 0) / 1000;
            const pct = Math.min(100, (k / maxScale) * 100);
            const tone = k >= dangerK ? ' danger' : k >= warnK ? ' warn' : '';
            const m200 = Math.min(98, (200 / maxScale) * 100);
            const mWarn = Math.min(98, (warnK / maxScale) * 100);
            const brand = IC.getBrandMeta('source', it.source);
            const rowColor = rowColors[idx] || brand.color;
            const label = it.label || it.project || it.title || it.session || 'session';
            const ctxWindow = Number(it.contextWindow) > 0 ? Number(it.contextWindow) : 1_000_000;
            const ctxPct = Math.round((Number(it.contextTokens || 0) / ctxWindow) * 100);
            const tipParts = [];
            if (it.title) tipParts.push(it.title);
            if (it.project && it.project !== 'unknown') tipParts.push(it.project);
            if (it.model && it.model !== 'unknown') tipParts.push(it.model);
            tipParts.push(`${S.fmtCtxK(it.contextTokens)} / ${S.fmtCtxK(ctxWindow)} (${ctxPct}%)`);
            const isAlmaThread = it.source === 'alma' && Boolean(it.session);
            if (isAlmaThread) tipParts.push(zh ? `打开 Alma 会话: ${it.title || it.session}` : `Open Alma thread: ${it.title || it.session}`);
            else if (it.cwd) tipParts.push(zh ? `在访达打开目录: ${it.cwd}` : `Open folder: ${it.cwd}`);
            const rowTitle = tipParts.join(' · ');
            const btnTitle = isAlmaThread
              ? (it.title
                  ? (zh ? `打开 Alma 会话: ${it.title}` : `Open Alma thread: ${it.title}`)
                  : (zh ? '打开 Alma 会话' : 'Open Alma thread'))
              : it.cwd
                ? (zh ? `在访达打开目录: ${it.cwd}` : `Open folder: ${it.cwd}`)
                : (zh ? '无本地工作目录' : 'No workspace folder');
            const wsBtn = (isAlmaThread || it.cwd)
              ? `<button type="button" class="ws-btn" data-open-ws="1" data-sess="${S.escHtml(it.session || '')}" data-source="${S.escHtml(it.source || '')}" data-cwd="${S.escHtml(it.cwd || '')}" data-proj="${S.escHtml(it.project || '')}" data-branch="${S.escHtml(it.branch || '')}" title="${S.escHtml(btnTitle)}" aria-label="${S.escHtml(btnTitle)}">${IC.UI_SVG.external}</button>`
              : '';
            const curBadge = it.isActiveThread
              ? `<span class="ctx-cur-badge">${zh ? '当前对话' : 'Current'}</span>`
              : '';
            return `<div class="ctx-item">
              <div class="ctx-top">
                <span class="mini-b" style="--c:${rowColor}">${brand.svg}</span>
                <span class="ctx-lbl" title="${S.escHtml(rowTitle)}">${S.escHtml(label)}</span>${curBadge}
                <span class="ctx-val${tone}">${S.escHtml(S.fmtCtxK(it.contextTokens))}<span class="ctx-pct">${ctxPct}%</span></span>
                ${wsBtn}
              </div>
              <div class="ctx-track" title="${zh ? `标线：200k 阶梯价 / ${warnK}k 预警` : `Marks: 200k tier / ${warnK}k warn`}">
                <div class="ctx-fill${tone}" style="width:${pct.toFixed(1)}%;--bar:${rowColor}"></div>
                <i class="ctx-mark" style="left:${m200.toFixed(1)}%"></i>
                <i class="ctx-mark" style="left:${mWarn.toFixed(1)}%"></i>
              </div>
            </div>`;
          }).join('');
          const scaleHtml = `<div class="ctx-scale"><span>0</span><span>${zh ? '200k 阶梯' : '200k tier'} · ${warnK}k ${zh ? '预警' : 'warn'}</span><span>${zh ? '上限' : 'Max'} ${Math.round(maxScale)}k</span></div>`;
          const moreBtn = list.length > 4
            ? `<button type="button" class="ctx-more-btn" id="ctxMoreBtn">${st.ctxShowAll ? (zh ? '收起' : 'Show less') : (zh ? `+${hiddenCount} 个活跃会话 · 展开全部` : `+${hiddenCount} more · Show all`)}</button>`
            : '';
          ctxStrip.innerHTML = hd + `<div class="ctx-list">${rowsHtml}${scaleHtml}${moreBtn}</div>`;
        }
        const toggleEl = ctxStrip.querySelector('#ctxToggle');
        const onToggle = () => {
          st.ctxUserExpanded = !expanded;
          renderCtxAndBudgetStrips(rep, cb);
        };
        toggleEl?.addEventListener('click', onToggle);
        toggleEl?.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(); } });
        ctxStrip.querySelector('#ctxMoreBtn')?.addEventListener('click', () => {
          st.ctxShowAll = !st.ctxShowAll;
          renderCtxAndBudgetStrips(rep, cb);
        });
        ctxStrip.querySelectorAll('[data-open-ws]').forEach(btn => {
          btn.addEventListener('click', e => {
            e.stopPropagation();
            if (cb?.onOpenWorkspace) {
              cb.onOpenWorkspace({
                session: btn.dataset.sess || '',
                source: btn.dataset.source || '',
                cwd: btn.dataset.cwd || '',
                project: btn.dataset.proj || '',
                branch: btn.dataset.branch || ''
              });
            }
          });
        });
      }
    }
    // 预算水位预警条（默认隐藏，仅当 showBudgetStrip === true 时显示）
    const bStrip = document.getElementById('budgetStrip');
    if (bStrip) {
      const show = Boolean(st.showBudgetStrip);
      bStrip.classList.toggle('is-visible', show);
      if (show) {
        const b = st.budget || { dailyUsd: 0, dailyLimit: st.dailyBudgetUsd || 0, dailyPct: 0, monthlyUsd: 0, monthlyLimit: st.monthlyBudgetUsd || 0, monthlyPct: 0, level: 'normal' };
        const maxPct = Math.max(b.dailyPct || 0, b.monthlyPct || 0);
        const col = b.level === 'over' ? 'var(--danger)' : b.level === 'warn' ? 'var(--warn)' : 'var(--ok)';
        bStrip.innerHTML = `<div class="budget-row">
          <span>${zh ? '预算水位预警' : 'Budget Alert'}</span>
          <span class="mono muted">${zh ? '日' : 'D'} ${S.fmtMoney(b.dailyUsd)}/${b.dailyLimit || 0} (${b.dailyPct || 0}%) · ${zh ? '月' : 'M'} ${S.fmtMoney(b.monthlyUsd)}/${b.monthlyLimit || 0} (${b.monthlyPct || 0}%)</span>
        </div>
        <div class="budget-track"><div class="budget-fill" style="width:${Math.min(100, maxPct)}%;background:${col}"></div></div>`;
      }
    }
  }

  function renderKPIs(rep, cb) {
    const zh = S.state.lang === 'zh';
    const setText = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    const setHtml = (id, v) => { const el = document.getElementById(id); if (el) el.innerHTML = v; };
    if (!rep || !rep.kpis) {
      const skel = S.state.loadState === 'loading' || S.state.isSwitching;
      ['kpiTokens', 'kpiCost', 'kpiRequests', 'kpiCacheRate'].forEach(id =>
        setHtml(id, skel ? '<span class="skel-val"></span><span class="skel-sub"></span>' : '—'));
      ['kpiTokDelta', 'kpiCostDelta', 'kpiReqDelta', 'kpiCacheDelta', 'kpiUnpricedWrap'].forEach(id => setHtml(id, ''));
      setText('kpiInOut', '');
      setText('kpiSaved', '');
      setText('kpiAvgDayCost', '');
      const avgEl = document.getElementById('kpiAvgDayCost');
      if (avgEl) avgEl.style.display = '';
      setText('kpiAvgTokReq', '');
      setText('kpiCacheSub', '');
      return;
    }

    const k = rep.kpis;
    const dl = rep.deltas || null;
    const sp = rep.speedStats || {};
    const totalStr = S.fmtCompactTok(k.totalTokens);
    const reqs = Number(k.requests || 0);
    const avgTokReq = k.avgTokensPerReq != null ? k.avgTokensPerReq : (reqs > 0 ? Math.round((k.totalTokens || 0) / reqs) : 0);
    const rangeDays = Math.max(1, Number(k.rangeDays || 1));
    const avgDayCost = k.avgUsdPerDay != null ? k.avgUsdPerDay : ((k.totalUsd || 0) / rangeDays);
    const errCnt = Number(k.errorCount ?? sp.failCount ?? 0);

    const fmtHeroHtml = str => {
      const m = String(str || '').match(/^([^0-9]*[0-9,]+)(\.[0-9]+)?([KMB%]?)$/);
      if (!m) return S.escHtml(str);
      return S.escHtml(m[1])
        + (m[2] ? `<span class="kv-sub">${S.escHtml(m[2])}</span>` : '')
        + (m[3] ? `<span class="kv-sub">${S.escHtml(m[3])}</span>` : '');
    };

    setHtml('kpiTokens', fmtHeroHtml(totalStr));
    setHtml('kpiTokDelta', dl ? S.fmtDeltaBadge(dl.tokensPct, false, 'neutral') : '');
    const inOutBase = zh
      ? `入 ${S.fmtCompactTok(k.totalIn)} / 出 ${S.fmtCompactTok(k.totalOut)}`
      : `In ${S.fmtCompactTok(k.totalIn)} / Out ${S.fmtCompactTok(k.totalOut)}`;
    const hasCacheRead = !S.state.noCache && Number(k.totalCR || 0) > 0;
    setText('kpiInOut', inOutBase + (hasCacheRead ? (zh ? ` · 缓读 ${S.fmtCompactTok(k.totalCR)}` : ` · CR ${S.fmtCompactTok(k.totalCR)}`) : ''));
    const inOutEl = document.getElementById('kpiInOut');
    if (inOutEl) inOutEl.title = zh
      ? `入 ${S.fmtCompactTok(k.totalIn)} / 出 ${S.fmtCompactTok(k.totalOut)} / 缓读 ${S.fmtCompactTok(k.totalCR)} / 缓写 ${S.fmtCompactTok(k.totalCW)}`
      : `In ${S.fmtCompactTok(k.totalIn)} / Out ${S.fmtCompactTok(k.totalOut)} / CR ${S.fmtCompactTok(k.totalCR)} / CW ${S.fmtCompactTok(k.totalCW)}`;

    setHtml('kpiCost', fmtHeroHtml(S.fmtMoney(k.totalUsd)));
    setHtml('kpiCostDelta', dl ? S.fmtDeltaBadge(dl.usdPct, false, false) : '');
    setText('kpiSaved', (zh ? '省 ' : 'Saved ') + S.fmtMoney(k.savedUsd));
    const hideAvgDay = rangeDays <= 1 || S.state.range === 'today' || S.state.range === 'yesterday';
    const avgEl = document.getElementById('kpiAvgDayCost');
    if (avgEl) avgEl.style.display = hideAvgDay ? 'none' : '';
    setText('kpiAvgDayCost', hideAvgDay ? '' : ((zh ? '· 日均 ' : '· /d ') + S.fmtMoney(avgDayCost)));
    if (Number(k.unpricedCount || 0) > 0) {
      const firstUnp = (k.unpricedModels && k.unpricedModels[0]) || '';
      setHtml('kpiUnpricedWrap', `<button type="button" class="unpriced-btn" id="btnFixUnpriced">${k.unpricedCount} ${zh ? '未定价' : 'unpriced'}</button>`);
      document.getElementById('btnFixUnpriced')?.addEventListener('click', ev => {
        ev.stopPropagation();
        cb.onFixUnpriced(firstUnp);
      });
    } else {
      setHtml('kpiUnpricedWrap', '');
    }

    setHtml('kpiRequests', fmtHeroHtml(reqs.toLocaleString()));
    setHtml('kpiReqDelta', dl ? S.fmtDeltaBadge(dl.requestsPct, false, 'neutral') : '');
    setText('kpiAvgTokReq', (zh ? `均 ${S.fmtCompactTok(avgTokReq)}/次` : `${S.fmtCompactTok(avgTokReq)}/req`) + (errCnt > 0 ? (zh ? ` · ${errCnt}失败` : ` · ${errCnt} err`) : ''));

    setHtml('kpiCacheRate', S.state.noCache ? (zh ? '已排除' : 'Off') : fmtHeroHtml(`${k.cacheHitRate}%`));
    setHtml('kpiCacheDelta', !S.state.noCache && dl ? S.fmtDeltaBadge(dl.cacheHitRateDiff, true, true) : '');
    setText('kpiCacheSub', zh
      ? `${k.sessions || 0}会话 · ${k.activeDays || 0}天 · ${k.modelCount || 0}模型`
      : `${k.sessions || 0} sess · ${k.activeDays || 0}d · ${k.modelCount || 0} models`);
  }

  function renderCompBar(rep) {
    const track = document.getElementById('compTrack');
    const leg = document.getElementById('compLegend');
    const totalEl = document.getElementById('compTotal');
    if (!track || !leg) return;
    const k = rep?.kpis;
    if (!k) { track.innerHTML = ''; leg.innerHTML = ''; if (totalEl) totalEl.textContent = ''; return; }
    const zh = S.state.lang === 'zh';
    const tIn = k.totalIn || 0, tCw = k.totalCW || 0, tCr = k.totalCR || 0, tOut = k.totalOut || 0;
    const sum = Math.max(1, tIn + tCw + tCr + tOut);
    if (totalEl) totalEl.textContent = S.fmtCompactTok(k.totalTokens || sum);
    // Token 构成语义色独立成组，跟主题 CSS 变量走，不复用模型序列 hex
    const items = [
      { label: zh ? '输入' : 'Input', val: tIn, color: 'var(--mon-fresh)' },
      { label: zh ? '缓存写' : 'Cache W', val: tCw, color: 'var(--mon-write)' },
      { label: zh ? '缓存读' : 'Cache R', val: tCr, color: 'var(--mon-read)' },
      { label: zh ? '输出' : 'Output', val: tOut, color: 'var(--mon-out)' }
    ];
    track.innerHTML = items.map(it => {
      const rawPct = (it.val / sum) * 100;
      return it.val > 0
        ? `<div class="comp-seg" style="width:${Math.max(rawPct, 0.4).toFixed(2)}%;background:${it.color}" title="${it.label}: ${S.fmtCompactTok(it.val)} (${rawPct.toFixed(1)}%)"></div>`
        : '';
    }).join('');
    leg.innerHTML = items.map(it => {
      const rawPct = (it.val / sum) * 100;
      const pctTxt = it.val > 0 && rawPct < 1 ? '<1%' : `${Math.round(rawPct)}%`;
      return `<div class="comp-item"><span class="comp-item-l"><i class="dot-sm" style="background:${it.color}"></i>${it.label}</span><span class="mono">${S.fmtCompactTok(it.val)} <span class="muted">${pctTxt}</span></span></div>`;
    }).join('');
  }

  function renderRankings(rep, cb) {
    const st = S.state;
    const list = document.getElementById('rankList');
    if (!list) return;
    const zh = st.lang === 'zh';
    const raw = (rep && rep.rankings && Array.isArray(rep.rankings[st.rankMode])) ? rep.rankings[st.rankMode] : [];
    if (!raw.length) {
      list.innerHTML = `<div class="muted" style="text-align:center;padding:12px 0;font-size:11px">${S.t('noData')}</div>`;
      return;
    }
    const totalTok = raw.reduce((s, x) => s + (x.tokens || 0), 0) || 1;
    const maxTok = Math.max(...raw.map(x => x.tokens || 0), 1);
    const rows = raw.slice(0, 15);
    const colorKeys = rows.map(x => st.rankMode === 'session' ? (x.sessionId || x.name || 'session') : (x.name || 'unknown'));
    const seriesColors = IC.assignSeriesColors(st.rankMode, colorKeys);
    const trendMap = st.rankMode === st.chartGroup && st.trendColorMap?.group === st.rankMode
      ? (st.trendColorMap.colors || {})
      : null;

    list.innerHTML = '';
    rows.forEach((x, idx) => {
      const iconKind = st.rankMode === 'session' ? 'source' : st.rankMode;
      const iconKey = st.rankMode === 'session' ? (x.source || x.name) : x.name;
      const bm = IC.getBrandMeta(iconKind, iconKey, idx);
      const rowColor = (trendMap && trendMap[x.name]) || seriesColors[idx];
      const displayName = st.rankMode === 'source' && IC.SRC_LABELS[x.name]
        ? (zh ? IC.SRC_LABELS[x.name].zh : IC.SRC_LABELS[x.name].en)
        : (x.name || 'unknown');
      const pct = ((x.tokens || 0) / totalTok) * 100;
      const share = Math.max(4, Math.round(((x.tokens || 0) / maxTok) * 100));
      const isSelected = (st.rankMode === 'source' && st.provider === x.name)
        || (st.rankMode === 'model' && st.selectedModels.size === 1 && st.selectedModels.has(x.name))
        || (st.rankMode === 'project' && st.projectFilter === (x.project || x.name))
        || (st.rankMode === 'session' && st.sessionFilter === (x.sessionId || x.name));

      const branchHtml = x.branch ? `<span class="bpill">${IC.BRAND_SVG.branch}${S.escHtml(x.branch)}</span>` : '';
      const subLeft = st.rankMode === 'project' && x.sessions
        ? `${x.sessions} ${zh ? '会话' : 'sess'} · ${x.reqs || 0} ${zh ? '次' : 'reqs'}`
        : st.rankMode === 'session' && x.model
          ? `${x.model} · ${x.reqs || 0} ${zh ? '次' : 'reqs'}`
          : `${x.reqs || 0} ${zh ? '次' : 'reqs'}`;

      const row = document.createElement('div');
      row.className = `rank-row${isSelected ? ' is-selected' : ''}`;
      row.innerHTML = `<span class="rank-icon" style="--rc:${rowColor}">${bm.svg}</span>
        <div class="rank-info">
          <div class="rank-name"><span class="rank-name-txt">${S.escHtml(displayName)}</span>${branchHtml}</div>
          <div class="rank-bar-wrap"><div class="rank-bar" style="width:${share}%;background:${rowColor}"></div></div>
          <div class="rank-sub mono"><span>${S.escHtml(subLeft)}</span><span>${S.fmtCompactTok(x.tokens || 0)}</span></div>
        </div>
        <div class="rank-metrics mono">
          <div class="rank-cost">${S.fmtMoney(x.usd || 0)}</div>
          <div class="rank-tok">${pct.toFixed(1)}%</div>
        </div>`;
      row.addEventListener('click', () => {
        if (st.rankMode === 'source') st.provider = st.provider === x.name ? 'all' : x.name;
        else if (st.rankMode === 'model') {
          if (st.selectedModels.size === 1 && st.selectedModels.has(x.name)) st.selectedModels.clear();
          else st.selectedModels = new Set([x.name]);
        } else if (st.rankMode === 'project') {
          const p = x.project || x.name;
          st.projectFilter = st.projectFilter === p ? '' : p;
        } else if (st.rankMode === 'session') {
          const sid = x.sessionId || x.name;
          st.sessionFilter = st.sessionFilter === sid ? '' : sid;
        }
        cb.onFilterChange();
      });
      list.appendChild(row);
    });
  }

  function buildSkeletonHtml() {
    return `<div class="card skel-card">
      <div class="skel-line skel-lg"></div>
      <div class="skel-line skel-short"></div>
      <div class="skel-block"></div>
    </div>`;
  }

  function renderOverview(cb) {
    const st = S.state;
    const zh = st.lang === 'zh';
    const rep = getEffectiveReport();
    renderCtxAndBudgetStrips(rep, cb);
    const emptyHost = document.getElementById('overviewEmptyHost');
    if (emptyHost) {
      if (!rep && (st.loadState === 'loading' || st.isSwitching)) {
        emptyHost.innerHTML = '';
      } else if (rep && (!rep.kpis || rep.kpis.requests === 0)) {
        emptyHost.innerHTML = `<div class="card empty-card">
          <div class="empty-title">${zh ? '当前筛选范围暂无用量记录' : 'No usage records in this range'}</div>
          <div class="empty-desc">${zh ? '可切换时间范围、清空筛选，或检查数据源开关。' : 'Adjust filters or enable data sources in Settings.'}</div>
          <button type="button" class="btn btn-primary btn-sm" id="btnEmptyOpenSettings">${zh ? '去设置开启数据源' : 'Open Settings'}</button>
        </div>`;
        emptyHost.querySelector('#btnEmptyOpenSettings')?.addEventListener('click', () => cb.onOpenSettings?.());
      } else {
        emptyHost.innerHTML = '';
      }
    }
    renderKPIs(st.isSwitching ? null : rep, cb);
    renderCompBar(rep);
    CH.renderTrendChart(rep, () => renderOverview(cb));
    renderRankings(rep, cb);
    CH.renderHeatmap(rep, day => cb.onSelectDay(day));
  }

  function renderMonitorRate(cb) {
    const snap = getEffectiveSnapshot();
    const st = S.state;
    const zh = st.lang === 'zh';
    const root = document.getElementById('monRatePane');
    if (!root) return;
    if (!snap) {
      root.innerHTML = st.loadState === 'loading'
        ? buildSkeletonHtml()
        : `<div class="card empty-card">
            <div class="empty-title">${zh ? '暂无实时速率数据' : 'No live rate data'}</div>
            <div class="empty-desc">${zh ? '确认本机 Agent 正在运行或前往设置开启数据源。' : 'Start an agent or enable data sources in Settings.'}</div>
            <button type="button" class="btn btn-primary btn-sm" id="btnMonEmptySettings">${zh ? '去设置开启数据源' : 'Open Settings'}</button>
          </div>`;
      root.querySelector('#btnMonEmptySettings')?.addEventListener('click', () => cb.onOpenSettings?.());
      return;
    }
    const t = snap.totals || {};
    const isLive = snap.status === 'live';
    const isCompact = Boolean(st.monCompact);
    const ctxPct = Math.max(0, Math.min(100, Number(t.contextPct) || 0));
    const ctxColor = ctxPct >= 85 ? 'var(--danger)' : ctxPct >= 70 ? 'var(--warn)' : 'var(--ok)';
    const sessOpts = monSessionOptions(snap);
    const eff = effectiveMonSession(snap);
    const herdrTurns = st.monitor.herdrTurns;
    const herdrLatest = eff?.kind === 'herdr' ? `<div class="card mon-herdr-latest">
      <div class="chd" style="margin-bottom:6px">
        <b class="sec-title">${zh ? '最近一轮用量（Alma 同款 9 项）' : 'Latest Turn Usage (Alma 9 metrics)'}</b>
        <span class="grow"></span>
        <button type="button" class="btn btn-sm" id="btnHerdrAllTurns">${zh ? `查看全部 ${herdrTurns?.turns?.length || 0} 轮 →` : `View all ${herdrTurns?.turns?.length || 0} turns →`}</button>
      </div>
      ${herdrTurns?.turns?.[0]
        ? `<div class="herdr-turn-line mono muted" style="margin-bottom:6px">${S.escHtml(herdrTurns.turns[0].title || '')} · ${fmtHerdrDur(herdrTurns.turns[0].durationMs)} · ${fmtHerdrSpeed(herdrTurns.turns[0].avgTokPerSec)}</div>${buildHerdrUsageCardHtml(herdrTurns.turns[0], zh)}`
        : `<div class="muted" style="font-size:11px">${st.monitor.herdrTurnsLoading ? (zh ? '正在解析本地会话日志…' : 'Parsing local transcript…') : (zh ? '暂无逐轮用量记录' : 'No per-turn usage yet')}</div>`}
    </div>` : '';

    const compactFooter = isCompact
      ? `<div class="mon-compact-footer mono muted">${zh ? '命中' : 'Hit'} ${t.cacheHitRate || 0}% · ${zh ? '上下文' : 'Ctx'} ${ctxPct}% · ${S.fmtMonTok(t.total)} · ${snap.activeAgentCount || 0} ${zh ? '代理' : 'ag'}</div>`
      : '';

    root.innerHTML = `<div class="mon-rate-grid${isCompact ? ' is-compact' : ''}">
      <div class="mon-col-main">
        <div class="card">
          <div class="chd" style="margin-bottom:6px">
            <span class="mon-status-pill ${isLive ? 'is-live' : ''}"><i class="live-dot"></i>${isLive ? 'LIVE' : 'IDLE'}</span>
            <select id="monSessionSel" class="ref-sel grow" style="max-width:170px">${sessOpts}</select>
            <button type="button" class="btn btn-sm" id="monCopyMdBtn">MD</button>
          </div>
          <div class="mon-hero is-clickable" id="monHeroToggle" role="button" tabindex="0" title="${zh ? '点击切换精简/详细模式' : 'Click to toggle compact/detail mode'}">
            <div class="mon-big-rate mono">${Math.round(snap.mainTokPerSec || 0)}<span class="mon-unit">tok/s</span></div>
            <div class="mon-meta-pills mono">
              <span>${zh ? '峰' : 'Peak'} ${Math.round(snap.peakTokPerSec || 0)}</span>
              <span>·</span>
              <span>${zh ? '均' : 'Avg'} ${Math.round(snap.avgTokPerSec || 0)}</span>
              <span>·</span>
              <span>${snap.activeAgentCount || 0} ${zh ? '代理' : 'ag'}</span>
            </div>
          </div>
          <div class="mon-chart-wrap" id="monAreaChart"></div>
          <div class="mon-inspect" id="monInspectBar"></div>
          ${compactFooter}
        </div>
        ${herdrLatest}

        <div class="card mon-detail-card">
          <div class="chd" style="margin-bottom:6px">
            <b class="sec-title">${zh ? '实时 Token 构成' : 'Live Token Breakdown'}</b>
            <span class="grow"></span>
            <span class="muted mono" style="font-size:10.5px">${zh ? '45s 自动续租' : '45s auto-renew'}</span>
          </div>
          <dl class="mon-kv-grid">
            <div class="mon-kv-row"><dt><i class="dot-sm" style="background:var(--mon-fresh)"></i>${zh ? '新输入' : 'Fresh In'}</dt><dd class="mono">${S.fmtMonTok(t.inFresh)}</dd></div>
            <div class="mon-kv-row"><dt><i class="dot-sm" style="background:var(--mon-read)"></i>${zh ? '缓存读' : 'Cache R'}</dt><dd class="mono">${S.fmtMonTok(t.cacheRead)}</dd></div>
            <div class="mon-kv-row"><dt><i class="dot-sm" style="background:var(--mon-write)"></i>${zh ? '缓存写' : 'Cache W'}</dt><dd class="mono">${S.fmtMonTok(t.cacheWrite)}</dd></div>
            <div class="mon-kv-row"><dt><i class="dot-sm" style="background:var(--mon-out)"></i>${zh ? '输出' : 'Output'}</dt><dd class="mono">${S.fmtMonTok(t.out)}</dd></div>
            <div class="mon-kv-row"><dt>${zh ? '命中率' : 'Hit'}</dt><dd class="mono" style="color:var(--ok)">${t.cacheHitRate || 0}%</dd></div>
            <div class="mon-kv-row"><dt>${zh ? '思考占比' : 'Think'}</dt><dd class="mono">${t.thinkPct || 0}%</dd></div>
          </dl>
          <div class="ctx-meter">
            <div class="ctx-meter-hd"><span class="muted">${zh ? '上下文窗口水位' : 'Context window'}</span><span class="mono">${S.fmtMonTok(t.contextPeak)} / ${S.fmtMonTok(t.contextWindow)} (${ctxPct}%)</span></div>
            <div class="ctx-track"><div class="ctx-fill" style="width:${ctxPct}%;background:${ctxColor}"></div></div>
          </div>
        </div>
      </div>

      <div class="mon-col-side">
        <div class="card mon-detail-card">
          <div class="chd" style="margin-bottom:6px"><b class="sec-title">${zh ? '代理归因' : 'Agents'}</b><span class="grow"></span><span class="muted mono" style="font-size:10.5px">${(snap.agents || []).length}</span></div>
          <div class="mon-agent-list">${(snap.agents || []).map(a => {
            const col = MON_AGENT_KEYS.has(a.agentId)
              ? IC.getBrandMeta('source', a.agentId).color
              : 'var(--accent)';
            const hi = st.monitor.highlightAgent === a.agentId;
            const dim = st.monitor.highlightAgent && !hi;
            return `<div class="mon-agent-row${hi ? ' highlighted' : ''}${dim ? ' is-dim' : ''}" data-aid="${S.escHtml(a.agentId)}" style="--ag:${col}">
              <div class="mon-agent-top">
                <div class="mon-agent-l"><i class="dot-sm" style="background:${col}"></i><b>${S.escHtml(a.agentName)}</b><span class="mon-agent-model mono">${S.escHtml(a.model)}</span></div>
                <span class="mono mon-agent-rate" style="color:${col};font-weight:700">${a.tokPerSec || 0} tok/s</span>
              </div>
              <div class="mon-share-track"><div class="mon-share-fill" style="width:${Math.max(2, Math.min(100, a.sharePct || 0))}%"></div></div>
              <div class="mon-agent-sub mono"><span>${S.fmtMonTok(a.total)} · ${a.sharePct || 0}%</span>${a.subagentCount > 0 ? `<span>${a.subagentCount} sub</span>` : ''}</div>
            </div>`;
          }).join('') || `<div class="muted" style="font-size:11px">${S.t('noData')}</div>`}</div>
        </div>

        <div class="card mon-detail-card">
          <div class="chd" style="margin-bottom:4px"><b class="sec-title">${zh ? '工作区会话' : 'Sessions'}</b><span class="grow"></span><span class="muted mono" style="font-size:10.5px">${(snap.sessions || []).length}</span></div>
          <table class="mon-sess-table">
            <thead><tr><th>${zh ? '会话' : 'Session'}</th><th class="is-num">tok/s</th><th class="is-num col-sec">Tokens</th><th class="is-num">Ctx</th></tr></thead>
            <tbody>${(snap.sessions || []).map(s => {
              const act = s.sessionId === st.monitor.sessionId;
              return `<tr data-sid="${S.escHtml(s.sessionId)}" class="${act ? 'active-sess' : ''}">
                <td><div class="sess-name-cell"><i class="live-dot${s.status === 'live' ? '' : ' is-demo'}"></i>${monKindBadge(s.kind)}<span class="sess-name-txt" title="${S.escHtml(s.label || s.project)}">${S.escHtml(s.label || s.project)}</span></div></td>
                <td class="is-num mono">${s.tokPerSec || 0}</td>
                <td class="is-num mono col-sec">${S.fmtMonTok(s.totalTokens)}</td>
                <td class="is-num mono">${s.contextPct || 0}%</td>
              </tr>`;
            }).join('') || `<tr><td colspan="4" class="muted" style="text-align:center;padding:10px">${S.t('noData')}</td></tr>`}</tbody>
          </table>
        </div>
      </div>
    </div>`;

    root.querySelector('#monSessionSel')?.addEventListener('change', e => cb.onSelectMonSession(e.target.value));
    root.querySelector('#monCopyMdBtn')?.addEventListener('click', () => cb.onCopyMonitorMd(snap));
    root.querySelector('#btnHerdrAllTurns')?.addEventListener('click', () => cb.onOpenHerdrTurns?.());
    const heroToggle = root.querySelector('#monHeroToggle');
    const toggleCompact = () => {
      st.monCompact = !st.monCompact;
      S.saveUiState();
      renderMonitorRate(cb);
    };
    heroToggle?.addEventListener('click', toggleCompact);
    heroToggle?.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleCompact(); } });
    root.querySelectorAll('.mon-agent-row').forEach(el => {
      el.addEventListener('click', () => {
        const aid = el.dataset.aid;
        st.monitor.highlightAgent = st.monitor.highlightAgent === aid ? null : aid;
        renderMonitorRate(cb);
      });
    });
    root.querySelectorAll('tr[data-sid]').forEach(tr => {
      tr.addEventListener('click', () => cb.onSelectMonSession(tr.dataset.sid));
    });
    requestAnimationFrame(() => CH.drawMonitorAreaChart(snap));
  }

  function computeAnomalyTags(r, zh) {
    const tags = [];
    if (r.status && r.status !== 'ok') tags.push({ cls: 'err', txt: zh ? '失败' : 'Error' });
    if (r.ctxK >= 200) tags.push({ cls: 'warn', txt: zh ? '超200k' : '>200k' });
    if (r.hit >= 80 && r.total >= 5000) tags.push({ cls: 'ok', txt: zh ? '高缓存' : 'High Cache' });
    if (r.durationMs >= 10_000) tags.push({ cls: 'slow', txt: zh ? '慢请求' : 'Slow' });
    if (r.unpriced) tags.push({ cls: 'no', txt: zh ? '未定价' : 'Unpriced' });
    return tags;
  }

  function renderHerdrTurnsList(st, cb) {
    const zh = st.lang === 'zh';
    const data = st.monitor.herdrTurns;
    const turns = data?.turns || [];
    const totals = data?.totals || {};
    const expanded = st.monitor.herdrExpanded || new Set();
    if (st.monitor.herdrTurnsLoading && !turns.length) {
      return `<div class="card empty-card"><div class="empty-title">${zh ? '正在解析 herdr 本地会话日志…' : 'Parsing herdr local transcript…'}</div></div>`;
    }
    if (!turns.length) {
      return `<div class="card empty-card"><div class="empty-title">${zh ? '该 herdr 会话暂无逐轮用量' : 'No per-turn usage for this herdr session'}</div></div>`;
    }
    const cards = turns.map((t, i) => {
      const open = expanded.has(t.id) || (i === 0 && expanded.size === 0);
      return `<div class="card herdr-turn-card${open ? ' is-open' : ''}">
        <div class="herdr-turn-hd is-clickable" data-toggle-tid="${S.escHtml(t.id)}" role="button" tabindex="0" aria-expanded="${open ? 'true' : 'false'}">
          <div class="herdr-turn-hd-main">
            <div class="herdr-turn-title">${S.escHtml(t.title || `Turn ${turns.length - i}`)}</div>
            <div class="herdr-turn-line mono muted">
              <span>${new Date(t.ts || Date.now()).toLocaleString(zh ? 'zh-CN' : 'en-US')}</span>
              <span>·</span><span>${fmtHerdrDur(t.durationMs)}</span>
              <span>·</span><span>${fmtHerdrSpeed(t.avgTokPerSec)}</span>
              <span>·</span><span>${fmtHerdrTok(t.totalTokens)} tok</span>
            </div>
          </div>
          ${IC.UI_SVG.chevron}
        </div>
        ${open ? buildHerdrUsageCardHtml(t, zh) : ''}
      </div>`;
    }).join('');
    return `<div class="card herdr-totals-card">
      <div class="chd" style="margin-bottom:4px"><b class="sec-title">${zh ? '逐轮用量合计' : 'Per-turn Usage Totals'}</b><span class="grow"></span><span class="muted mono">${totals.turns || turns.length} ${zh ? '轮' : 'turns'}</span></div>
      <div class="herdr-totals-line mono muted">${zh ? '总 Token' : 'Total'} ${fmtHerdrTok(totals.totalTokens)} · ${zh ? '输入' : 'In'} ${fmtHerdrTok(totals.totalInputTokens)} · ${zh ? '输出' : 'Out'} ${fmtHerdrTok(totals.outputTokens)} · ${zh ? '命中率' : 'Hit'} ${totals.cacheHitRate || 0}% · ${fmtHerdrDur(totals.durationMs)} · ${S.escHtml(totals.unpriced ? (zh ? '未定价' : 'unpriced') : S.fmtMoney(totals.usd))}</div>
    </div>${cards}`;
  }

  function renderMonSessionBar(snap, st, cb) {
    const zh = st.lang === 'zh';
    const eff = effectiveMonSession(snap);
    const rawMode = Boolean(st.monitor.monRawMode);
    const modeSeg = eff?.kind === 'herdr'
      ? `<div class="seg-sm" id="herdrModeSeg">
          <button type="button" data-raw="0"${!rawMode ? ' class="active"' : ''}>${zh ? '逐轮用量' : 'Per-turn'}</button>
          <button type="button" data-raw="1"${rawMode ? ' class="active"' : ''}>${zh ? '原始请求' : 'Raw'}</button>
        </div>`
      : '';
    return `<div class="card herdr-turns-bar">
      ${eff ? monKindBadge(eff.kind) : ''}
      <b class="sec-title">${S.escHtml(eff ? (eff.label || eff.sessionId) : (zh ? '全部活跃会话' : 'All sessions'))}</b>
      <select id="monReqSessionSel" class="ref-sel" style="max-width:210px">${monSessionOptions(snap)}</select>
      <span class="grow"></span>
      ${modeSeg}
    </div>`;
  }

  function renderMonitorRequests(cb) {
    const rep = getEffectiveReport();
    const snap = getEffectiveSnapshot();
    const st = S.state;
    const zh = st.lang === 'zh';
    const root = document.getElementById('monReqPane');
    if (!root) return;
    if (!rep && st.loadState === 'loading') {
      root.innerHTML = buildSkeletonHtml();
      return;
    }
    const eff = effectiveMonSession(snap);
    const showHerdr = eff?.kind === 'herdr' && !st.monitor.monRawMode;
    const sessionBar = renderMonSessionBar(snap, st, cb);
    if (showHerdr) {
      root.innerHTML = sessionBar + renderHerdrTurnsList(st, cb);
      root.querySelector('#monReqSessionSel')?.addEventListener('change', e => cb.onSelectMonSession(e.target.value));
      root.querySelectorAll('#herdrModeSeg button').forEach(btn => {
        btn.addEventListener('click', () => cb.onSetHerdrRawMode(btn.dataset.raw === '1'));
      });
      root.querySelectorAll('[data-toggle-tid]').forEach(el => {
        el.addEventListener('click', () => cb.onToggleHerdrTurn(el.dataset.toggleTid));
        el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cb.onToggleHerdrTurn(el.dataset.toggleTid); } });
      });
      return;
    }

    const raw = (rep && Array.isArray(rep.live)) ? rep.live : [];
    const totalFiltered = Number(rep?.totalFilteredCount ?? rep?.kpis?.requests ?? raw.length);
    const q = (st.search || '').trim().toLowerCase();
    const mapped = raw.map((r, idx) => {
      const d = new Date(r.ts || Date.now());
      const timeStr = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      const inputTokens = Number(r.inputTokens || 0);
      const outputTokens = Number(r.outputTokens || 0);
      const thinkingTokens = Number(r.thinkingTokens || 0);
      const cacheWriteTokens = Number(r.cacheWriteTokens || 0);
      const cacheReadTokens = Number(r.cacheReadTokens || 0);
      const total = inputTokens + outputTokens + cacheWriteTokens + cacheReadTokens;
      const cumulativeTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
      const contextTokens = Number(r.contextTokens || 0);
      const ctxK = Math.round((contextTokens > 0 ? contextTokens : cumulativeTokens) / 1000);
      const hitDen = inputTokens + cacheReadTokens;
      const hit = hitDen > 0 ? Math.round((cacheReadTokens / hitDen) * 100) : 0;
      const row = {
        id: r.id || `req-${idx}-${r.ts || 0}`,
        ts: Number(r.ts || 0),
        timeStr,
        source: r.source || 'unknown',
        model: r.model || 'unknown',
        project: r.project || 'unknown',
        branch: r.branch || '',
        cwd: r.cwd || '',
        sessionId: r.sessionId || r.session || '',
        inputTokens,
        outputTokens,
        thinkingTokens,
        cacheWriteTokens,
        cacheReadTokens,
        durationMs: Number(r.durationMs || 0),
        ttftMs: Number(r.ttftMs || 0),
        total,
        speed: Number(r.speed || 0),
        contextTokens,
        cumulativeTokens,
        ctxK,
        hit,
        usd: Number(r.usd || 0),
        unpriced: Boolean(r.unpriced),
        status: r.status || (r.isError ? 'error' : 'ok')
      };
      row.tags = computeAnomalyTags(row, zh);
      return row;
    }).filter(r => {
      if (q && !r.model.toLowerCase().includes(q) && !r.project.toLowerCase().includes(q) && !r.source.toLowerCase().includes(q)) return false;
      const sf = st.reqStatus || 'all';
      if (sf === 'error') return r.status && r.status !== 'ok';
      if (sf === 'highCtx') return r.ctxK >= 200;
      if (sf === 'slow') return (r.durationMs >= 20000) || (r.speed > 0 && r.speed < 20);
      if (sf === 'highCache') return r.hit >= 80;
      if (sf === 'unpriced') return Boolean(r.unpriced);
      return true;
    });

    const sortCol = st.reqSortCol || 'ts';
    const dir = st.reqSortAsc ? 1 : -1;
    mapped.sort((a, b) => {
      const av = a[sortCol], bv = b[sortCol];
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
      return String(av || '').localeCompare(String(bv || '')) * dir;
    });

    const shownRows = mapped.slice(0, 120);
    const hasLocalFilter = Boolean(q) || (st.reqStatus && st.reqStatus !== 'all');
    const countLabel = zh
      ? (hasLocalFilter ? `命中 ${mapped.length} 条（显示 ${shownRows.length}） / 共 ${totalFiltered} 条` : `显示最近 ${shownRows.length} / 共 ${totalFiltered} 条`)
      : (hasLocalFilter ? `${mapped.length} matched (${shownRows.length} shown) / ${totalFiltered} total` : `Showing ${shownRows.length} / ${totalFiltered} total`);

    const arrow = col => sortCol === col ? (st.reqSortAsc ? ' ↑' : ' ↓') : '';
    const renderTags = tags => tags.length
      ? `<div class="req-tags">${tags.slice(0, 3).map(tg => `<span class="rtag ${tg.cls}">${S.escHtml(tg.txt)}</span>`).join('')}</div>`
      : '';

    const cardsHtml = shownRows.map((r, i) => {
      const isBad = r.ctxK >= st.dangerK || (r.status && r.status !== 'ok');
      const isWarn = r.ctxK >= st.warnK;
      return `<div class="req-mini-card is-clickable${isBad ? ' is-anomaly' : ''}" data-ridx="${i}">
        <div class="req-mini-top"><strong class="mono" style="font-size:11px">${S.escHtml(r.model)}</strong><strong class="mono">${S.fmtMoney(r.usd)}</strong></div>
        <div class="req-mini-meta"><span>${S.escHtml(r.project)} · ${S.escHtml(r.source)}</span><span class="mono">${S.escHtml(r.timeStr)}</span></div>
        <div class="req-mini-meta mono"><span>${S.fmtCompactTok(r.total)} · Hit ${r.hit}% · ${r.speed} tok/s</span><span style="color:${isBad ? 'var(--danger)' : isWarn ? 'var(--warn)' : 'inherit'}">ctx ${r.ctxK}k</span></div>
        ${renderTags(r.tags)}
      </div>`;
    }).join('');

    const rowsHtml = shownRows.map((r, i) => {
      const isBad = r.ctxK >= st.dangerK || (r.status && r.status !== 'ok');
      const isWarn = r.ctxK >= st.warnK;
      return `<tr class="is-clickable${isBad ? ' is-anomaly' : ''}" data-ridx="${i}">
        <td class="mono muted">${S.escHtml(r.timeStr)}</td>
        <td class="mono col-sec">${S.escHtml(r.source)}</td>
        <td class="mono">${S.escHtml(r.model)}</td>
        <td class="col-sec">${S.escHtml(r.project)}</td>
        <td class="is-num mono">${S.fmtCompactTok(r.total)}</td>
        <td class="is-num mono col-sec" style="color:var(--ok)">${r.hit}%</td>
        <td class="is-num mono">${r.speed}</td>
        <td class="is-num mono" style="color:${isBad ? 'var(--danger)' : isWarn ? 'var(--warn)' : 'inherit'}">${r.ctxK}k</td>
        <td class="is-num mono" style="font-weight:700">${S.fmtMoney(r.usd)}</td>
      </tr>`;
    }).join('');

    const emptyBlock = `<div class="empty-inline">
      <div class="muted" style="font-size:11px">${S.t('noData')}</div>
      <button type="button" class="btn btn-sm btn-primary" data-open-settings="1">${zh ? '去设置开启数据源' : 'Open Settings'}</button>
    </div>`;

    const reqStatus = st.reqStatus || 'all';
    root.innerHTML = sessionBar + `<div class="card">
      <div class="req-toolbar" style="margin-bottom:8px">
        <input type="text" class="search-inp" id="reqSearchInp" value="${S.escHtml(st.search)}" placeholder="${S.escHtml(S.t('searchPlaceholder'))}">
        <select class="ref-sel" id="reqStatusSel" title="${zh ? '状态筛选' : 'Filter status'}">
          <option value="all"${reqStatus === 'all' ? ' selected' : ''}>${zh ? '全部状态' : 'All status'}</option>
          <option value="error"${reqStatus === 'error' ? ' selected' : ''}>${zh ? '仅失败' : 'Errors'}</option>
          <option value="highCtx"${reqStatus === 'highCtx' ? ' selected' : ''}>${zh ? '超 200k' : 'Ctx ≥200k'}</option>
          <option value="slow"${reqStatus === 'slow' ? ' selected' : ''}>${zh ? '慢请求' : 'Slow'}</option>
          <option value="highCache"${reqStatus === 'highCache' ? ' selected' : ''}>${zh ? '高缓存 ≥80%' : 'Cache ≥80%'}</option>
          <option value="unpriced"${reqStatus === 'unpriced' ? ' selected' : ''}>${zh ? '未定价' : 'Unpriced'}</option>
        </select>
        <select class="ref-sel" id="reqSortSel" title="Sort">
          <option value="ts"${sortCol === 'ts' ? ' selected' : ''}>${zh ? '时间' : 'Time'}</option>
          <option value="usd"${sortCol === 'usd' ? ' selected' : ''}>${zh ? '费用' : 'Cost'}</option>
          <option value="total"${sortCol === 'total' ? ' selected' : ''}>Tokens</option>
          <option value="speed"${sortCol === 'speed' ? ' selected' : ''}>tok/s</option>
          <option value="ctxK"${sortCol === 'ctxK' ? ' selected' : ''}>Context</option>
        </select>
        <button type="button" class="btn btn-sm" id="reqExportCsvBtn">${S.t('exportCsv')}</button>
      </div>
      <div class="req-count-bar muted mono">${S.escHtml(countLabel)}</div>
      <div class="req-table-wrap">
        <table class="req-table">
          <thead><tr>
            <th data-sc="ts">${zh ? '时间' : 'Time'}${arrow('ts')}</th>
            <th class="col-sec" data-sc="source">${zh ? '来源' : 'Source'}${arrow('source')}</th>
            <th data-sc="model">${zh ? '模型' : 'Model'}${arrow('model')}</th>
            <th class="col-sec" data-sc="project">${zh ? '项目' : 'Project'}${arrow('project')}</th>
            <th class="is-num" data-sc="total">Tokens${arrow('total')}</th>
            <th class="is-num col-sec" data-sc="hit">Hit${arrow('hit')}</th>
            <th class="is-num" data-sc="speed">tok/s${arrow('speed')}</th>
            <th class="is-num" data-sc="ctxK">Ctx${arrow('ctxK')}</th>
            <th class="is-num" data-sc="usd">${zh ? '费用' : 'Cost'}${arrow('usd')}</th>
          </tr></thead>
          <tbody>${rowsHtml || `<tr><td colspan="9">${emptyBlock}</td></tr>`}</tbody>
        </table>
      </div>
      <div class="req-cards">${cardsHtml || emptyBlock}</div>
      <div class="req-count-bar req-count-foot muted mono">${S.escHtml(countLabel)}</div>
    </div>`;

    root.querySelector('#monReqSessionSel')?.addEventListener('change', e => cb.onSelectMonSession(e.target.value));
    const sInp = root.querySelector('#reqSearchInp');
    sInp?.addEventListener('input', e => {
      st.search = e.target.value;
      S.saveUiState();
      renderMonitorRequests(cb);
      const next = document.getElementById('reqSearchInp');
      if (next) { next.focus(); next.setSelectionRange(next.value.length, next.value.length); }
    });
    root.querySelector('#reqStatusSel')?.addEventListener('change', e => {
      st.reqStatus = e.target.value || 'all';
      S.saveUiState();
      renderMonitorRequests(cb);
    });
    root.querySelector('#reqSortSel')?.addEventListener('change', e => {
      st.reqSortCol = e.target.value;
      st.reqSortAsc = false;
      S.saveUiState();
      renderMonitorRequests(cb);
    });
    root.querySelectorAll('th[data-sc]').forEach(th => {
      th.addEventListener('click', () => {
        const col = th.dataset.sc;
        if (st.reqSortCol === col) st.reqSortAsc = !st.reqSortAsc;
        else { st.reqSortCol = col; st.reqSortAsc = false; }
        S.saveUiState();
        renderMonitorRequests(cb);
      });
    });
    root.querySelectorAll('[data-ridx]').forEach(el => {
      el.addEventListener('click', () => {
        const row = shownRows[Number(el.dataset.ridx)];
        if (row && cb.onOpenRequestDetail) cb.onOpenRequestDetail(row);
      });
    });
    root.querySelectorAll('[data-open-settings]').forEach(btn => {
      btn.addEventListener('click', () => cb.onOpenSettings?.());
    });
    root.querySelector('#reqExportCsvBtn')?.addEventListener('click', () => cb.onExportCsv());
  }

  function renderMonitorView(cb) {
    const isRate = S.state.monitorSubTab !== 'requests';
    document.querySelectorAll('#monSubTabs button').forEach(b => b.classList.toggle('active', b.dataset.sub === (isRate ? 'rate' : 'requests')));
    const ratePane = document.getElementById('monRatePane');
    const reqPane = document.getElementById('monReqPane');
    if (ratePane) ratePane.style.display = isRate ? 'flex' : 'none';
    if (reqPane) reqPane.style.display = isRate ? 'none' : 'flex';
    // 懒渲染：仅渲染当前激活的内部分段
    if (isRate) renderMonitorRate(cb);
    else renderMonitorRequests(cb);
  }

  function renderInsightsDrawer(cb) {
    const body = document.getElementById('insightsDrawerBody');
    if (!body) return;
    const st = S.state;
    const zh = st.lang === 'zh';
    const lb = st.liveBreakdown;

    // 抽屉桶与项目下钻均从统一 8 色板取色，明暗主题自适应
    const bucketsRaw = lb?.buckets ? [
      { label: zh ? '工具输出' : 'Tool Results', cost: Number(lb.buckets.toolResults || 0), color: IC.paletteColor(3) },
      { label: zh ? '历史回复与上下文' : 'Earlier Replies', cost: Number(lb.buckets.earlierReplies || 0), color: IC.paletteColor(0) },
      { label: zh ? '会话启动 (System)' : 'Session Start', cost: Number(lb.buckets.sessionStart || 0), color: IC.paletteColor(1) },
      { label: zh ? '模型输出' : 'Model Output', cost: Number(lb.buckets.output || 0), color: IC.paletteColor(2) },
      { label: zh ? '缓存重建' : 'Cache Rebuilds', cost: Number(lb.buckets.cacheRebuilds || 0), color: IC.paletteColor(5) },
      { label: zh ? '用户消息 & 压缩' : 'Messages & Compact', cost: Number(lb.buckets.userAndCompact || 0), color: IC.paletteColor(7) }
    ] : [];
    const bSum = bucketsRaw.reduce((a, x) => a + x.cost, 0) || 1;

    const projects = Array.isArray(lb?.projects) ? lb.projects : [];
    let drillItems = [];
    if (!st.drillPath.length) {
      drillItems = projects.map((p, i) => ({
        id: p.name, name: p.name, cost: Number(p.usd || 0),
        hasChild: Array.isArray(p.children) && p.children.length > 0,
        sub: p.children?.length ? `${p.children.length} ${zh ? '个子项' : 'items'}` : (zh ? '项目' : 'Project'),
        color: IC.paletteColor([3, 0, 1, 2, 4][i % 5])
      }));
    } else {
      const found = projects.find(p => p.name === st.drillPath[0]);
      drillItems = (found?.children || []).map((c, i) => ({
        id: c.name, name: c.name, cost: Number(c.usd || 0), hasChild: false,
        sub: zh ? '模型消耗明细' : 'Model spend',
        color: IC.paletteColor([3, 0, 1, 2, 4][i % 5])
      }));
    }

    const patterns = Array.isArray(lb?.patterns) ? lb.patterns : [];
    const naUsd = Number(lb?.notAnalysedUsd || 0);

    body.innerHTML = `
      <div class="set-group">
        <div class="set-group-title"><span>${zh ? '费用构成 (Spend Buckets)' : 'Spend Buckets'}</span><span class="mono muted">${lb ? S.fmtMoney(lb.analysedUsd || 0) : S.t('loading')}</span></div>
        ${naUsd > 0 ? `<div class="muted" style="font-size:10.5px">${zh ? '未归类估算：' : 'Not analysed: '}<strong class="mono">+${S.fmtMoney(naUsd)}</strong></div>` : ''}
        <div class="bucket-bar">${bucketsRaw.map(b => b.cost > 0 ? `<div class="bucket-seg" style="width:${(b.cost / bSum * 100).toFixed(2)}%;background:${b.color}"></div>` : '').join('')}</div>
        <div class="bucket-legend">${bucketsRaw.map(b => `<div class="bucket-item"><span><i class="dot-sm" style="background:${b.color};margin-right:5px"></i>${S.escHtml(b.label)}</span><strong class="mono">${S.fmtMoney(b.cost)}</strong></div>`).join('') || `<div class="muted">${S.t('noData')}</div>`}</div>
      </div>

      <div class="set-group">
        <div class="set-group-title"><span>${zh ? '项目 / 模型下钻' : 'Project / Model Drilldown'}</span></div>
        <div class="breadcrumb" id="insBreadcrumb">
          <button type="button" data-dp="-1" class="${!st.drillPath.length ? 'current' : ''}">${zh ? '全部项目' : 'All'}</button>
          ${st.drillPath.map((seg, i) => `<span class="muted">/</span><button type="button" data-dp="${i}" class="${i === st.drillPath.length - 1 ? 'current' : ''}">${S.escHtml(seg)}</button>`).join('')}
        </div>
        <div class="rank-list">${drillItems.map(it => `<div class="rank-row" data-drill="${S.escHtml(it.id)}" data-child="${it.hasChild ? '1' : '0'}">
          <span class="rank-icon" style="--rc:${it.color}">${it.hasChild ? '▸' : '$'}</span>
          <div class="rank-info"><div class="rank-name mono">${S.escHtml(it.name)}</div><div class="rank-sub">${S.escHtml(it.sub)}</div></div>
          <div class="rank-metrics mono"><div class="rank-cost">${S.fmtMoney(it.cost)}</div></div>
        </div>`).join('') || `<div class="muted" style="font-size:11px">${S.t('noData')}</div>`}</div>
      </div>

      <div class="set-group">
        <div class="set-group-title"><span>${zh ? '异常消耗模式' : 'Spend Patterns'}</span><span class="mono muted">${patterns.length}</span></div>
        <div class="pattern-list">${patterns.map((p, idx) => {
          const title = zh ? (p.titleZh || p.title || p.name || '异常消耗') : (p.titleEn || p.title || p.name || 'Spend Pattern');
          const detail = zh ? (p.detailZh || p.detail || '') : (p.detailEn || p.detail || '');
          const cost = Number(p.usd || p.cost || 0);
          return `<div class="pattern-card">
            <div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><strong style="font-size:11.5px">${S.escHtml(title)}</strong><span class="pattern-cost mono">${S.fmtMoney(cost)}</span></div>
            <div class="muted" style="font-size:11px">${S.escHtml(detail)}</div>
            <div style="display:flex;justify-content:space-between;align-items:center"><span class="mono muted" style="font-size:10.5px">Est. ${S.escHtml(p.estTokens || p.est || '~2k')} tok</span><button type="button" class="btn btn-sm" data-pidx="${idx}">${S.t('explainBtn')}</button></div>
          </div>`;
        }).join('') || `<div style="font-size:11.5px;color:var(--ok);font-weight:600">✓ ${zh ? '当前范围未检测到异常高耗模式' : 'No anomalous spend patterns detected'}</div>`}</div>
      </div>`;

    body.querySelectorAll('#insBreadcrumb button[data-dp]').forEach(btn => {
      btn.addEventListener('click', () => {
        const dp = Number(btn.dataset.dp);
        st.drillPath = dp < 0 ? [] : st.drillPath.slice(0, dp + 1);
        renderInsightsDrawer(cb);
      });
    });
    body.querySelectorAll('.rank-row[data-drill]').forEach(row => {
      row.addEventListener('click', () => {
        if (row.dataset.child === '1') {
          st.drillPath.push(row.dataset.drill);
          renderInsightsDrawer(cb);
        }
      });
    });
    body.querySelectorAll('button[data-pidx]').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = patterns[Number(btn.dataset.pidx)];
        if (p) cb.onExplainPattern(p);
      });
    });
  }

  function renderSettingsDrawer(cb) {
    const body = document.getElementById('settingsDrawerBody');
    if (!body) return;
    const st = S.state;
    const zh = st.lang === 'zh';
    const fs = [0.9, 1, 1.1].includes(Number(st.fontScale)) ? Number(st.fontScale) : 1;
    const isDark = document.documentElement.classList.contains('dark');
    const sources = st.sources.length ? st.sources : [
      { id: 'alma', name: 'Alma', path: '~/Library/Application Support/Alma/chat_threads.db', files: 0, turns: 0, enabled: true },
      { id: 'claude', name: 'Claude Code', path: '~/.claude/projects', files: 0, turns: 0, enabled: true },
      { id: 'codex', name: 'Codex CLI', path: '~/.codex/sessions', files: 0, turns: 0, enabled: true },
      { id: 'antigravity', name: 'Antigravity', path: '~/.gemini/antigravity-cli', files: 0, turns: 0, enabled: true },
      { id: 'gemini', name: 'Gemini CLI', path: '~/.gemini/tmp', files: 0, turns: 0, enabled: true },
      { id: 'pi', name: 'Pi Agent', path: '~/.pi/agent/sessions', files: 0, turns: 0, enabled: true }
    ];
    const inkThemes = Array.isArray(st.inkstoneThemes) ? st.inkstoneThemes : [];
    const activeLight = st.inkstoneActive?.lightTheme || '';
    const activeDark = st.inkstoneActive?.darkTheme || '';
    const activeMode = st.inkstoneActive?.mode || (isDark ? 'dark' : 'light');
    const themeCollections = Array.isArray(st.themeCollections) && st.themeCollections.length
      ? st.themeCollections
      : [
        { id: 'inkstone', name: zh ? '墨观 Inkstone' : 'Inkstone', credit: '' },
        { id: 'texzi-origami', name: zh ? '折纸玻璃 Origami Glass' : 'Origami Glass', credit: 'Origami Glass by AiurArtanis (MIT)' }
      ];
    const themeModeFilter = ['all', 'light', 'dark'].includes(st.themeModeFilter) ? st.themeModeFilter : 'all';
    const themeMatchesMode = th => themeModeFilter === 'all' || th.type === themeModeFilter;
    const themeCollectionOf = th => th.collection || 'inkstone';
    const themeGroups = themeCollections
      .map(c => ({ ...c, themes: inkThemes.filter(th => themeCollectionOf(th) === c.id && themeMatchesMode(th)) }))
      .filter(g => g.themes.length);
    const orphanThemes = inkThemes.filter(th => !themeCollections.some(c => c.id === themeCollectionOf(th)) && themeMatchesMode(th));
    if (orphanThemes.length) {
      themeGroups.push({ id: 'other', name: zh ? '其他主题' : 'Other', credit: '', themes: orphanThemes });
    }
    const themeCardHtml = th => {
      const target = `custom:${th.name}`;
      const isAct = (th.type === 'light' && activeMode === 'light' && activeLight === target)
        || (th.type === 'dark' && activeMode !== 'light' && activeDark === target);
      const dots = (th.swatches || []).slice(0, 3).map(c => `<i style="background:${S.escHtml(c)}"></i>`).join('');
      const rib = Array.isArray(th.ribbon) ? th.ribbon.filter(c => /^#[0-9a-fA-F]{6}$/.test(c)) : [];
      const ribStyle = rib.length
        ? ` style="--rib-1:${S.escHtml(rib[0])};--rib-2:${S.escHtml(rib[1] || rib[0])};--rib-3:${S.escHtml(rib[2] || rib[0])}"`
        : '';
      return `<button type="button" class="ink-card${isAct ? ' active' : ''}" data-ink="${S.escHtml(th.name)}"${ribStyle}>
                <span class="ink-dots">${dots}</span>
                <span class="ink-lbl">${S.escHtml(th.displayName || th.name)}</span>
                <span class="ink-ribbon" aria-hidden="true"></span>
              </button>`;
    };
    const themeGridHtml = inkThemes.length
      ? (themeGroups.length
        ? themeGroups.map(g => `<div class="ink-section-head"><span class="ink-section-name">${S.escHtml(g.name)}（${g.themes.length}）</span></div>
            ${g.themes.map(themeCardHtml).join('')}
            ${g.credit ? `<div class="ink-credit">${S.escHtml(g.credit)}</div>` : ''}`).join('')
        : `<div class="muted" style="font-size:10.5px;grid-column:1/-1">${zh ? '该筛选下暂无主题' : 'No themes in this filter'}</div>`)
      : `<div class="muted" style="font-size:10.5px;grid-column:1/-1">${S.t('loading')}</div>`;

    body.innerHTML = `
      <div class="set-group">
        <div class="set-group-title">${zh ? '1. 外观与语言' : '1. Appearance & Language'}</div>
        <div class="set-row">
          <label>${zh ? '面板明暗' : 'Appearance'}</label>
          <span class="muted" style="font-size:10.5px">${zh ? '自动跟随 Alma 宿主主题' : 'Follows Alma host theme'}</span>
        </div>
        <div class="set-row">
          <label>${zh ? '面板字号' : 'Font size'}</label>
          <div class="seg-sm font-seg" id="setFontScaleTabs">
            <button type="button" data-fs="0.9" class="${fs === 0.9 ? 'active' : ''}">A-</button>
            <button type="button" data-fs="1" class="${fs === 1 ? 'active' : ''}">A</button>
            <button type="button" data-fs="1.1" class="${fs === 1.1 ? 'active' : ''}">A+</button>
          </div>
        </div>
        <div class="set-row">
          <label>${zh ? '界面语言' : 'Language'}</label>
          <div class="seg-sm">
            <button type="button" data-lang="zh" class="${zh ? 'active' : ''}">中文</button>
            <button type="button" data-lang="en" class="${!zh ? 'active' : ''}">EN</button>
          </div>
        </div>
        <div class="set-row">
          <label>${zh ? '货币单位' : 'Currency'}</label>
          <div class="seg-sm">
            <button type="button" data-cur="USD" class="${st.currency === 'USD' ? 'active' : ''}">USD $</button>
            <button type="button" data-cur="CNY" class="${st.currency === 'CNY' ? 'active' : ''}">CNY ¥</button>
          </div>
        </div>
      </div>

      <div class="set-group">
        <div class="set-group-title">${zh ? '2. 刷新与显示' : '2. Refresh & Display'}</div>
        <div class="set-row">
          <label for="setRefSel">${zh ? '自动刷新频率' : 'Auto refresh'}</label>
          <select id="setRefSel" class="ref-sel">
            ${[[0, zh ? '手动' : 'Manual'], [10, '10s'], [30, '30s'], [60, '1m'], [300, '5m'], [900, '15m']].map(([v, l]) => `<option value="${v}"${Number(st.refreshSec) === v ? ' selected' : ''}>${l}</option>`).join('')}
          </select>
        </div>
        <div class="set-row">
          <label for="setDefaultView">${zh ? '默认视图' : 'Default view'}</label>
          <select id="setDefaultView" class="ref-sel">
            <option value="overview"${st.defaultView === 'overview' ? ' selected' : ''}>${zh ? '概览' : 'Overview'}</option>
            <option value="monitor"${st.defaultView === 'monitor' ? ' selected' : ''}>${zh ? '实时' : 'Live'}</option>
          </select>
        </div>
        <div class="set-row">
          <label>${zh ? '显示预算水位预警' : 'Show budget strip'}</label>
          <button type="button" id="togBudgetStrip" class="switch-btn ${st.showBudgetStrip ? 'on' : ''}" aria-pressed="${st.showBudgetStrip ? 'true' : 'false'}"></button>
        </div>
      </div>

      <div class="set-group">
        <div class="set-group-title">${zh ? '3. 数据源与目录' : '3. Sources & Folders'}</div>
        <div>${sources.map(s => `<div class="source-row">
          <div class="source-meta">
            <div class="source-name">${S.escHtml(s.name)} <span class="mono muted" style="font-weight:400;font-size:10.5px">${s.files || 0}f · ${s.turns || 0}t</span></div>
            <div class="source-path mono">${S.escHtml(s.path || '')}</div>
          </div>
          <button type="button" class="switch-btn ${s.enabled ? 'on' : ''}" data-src-id="${S.escHtml(s.id)}"></button>
        </div>`).join('')}</div>
        <div class="set-row">
          <label>${zh ? '统计 Alma 后台辅助（记忆/工具）' : 'Include Alma Aux usage'}</label>
          <button type="button" id="togAlmaAux" class="switch-btn ${st.includeAlmaAux !== false ? 'on' : ''}" aria-pressed="${st.includeAlmaAux !== false ? 'true' : 'false'}"></button>
        </div>
        <div class="set-row">
          <label>${zh ? 'Alma ACP 跨源防重去重' : 'Dedupe Alma ACP bridge'}</label>
          <button type="button" id="togAlmaDedupe" class="switch-btn ${st.dedupeAlmaAcp !== false ? 'on' : ''}" aria-pressed="${st.dedupeAlmaAcp !== false ? 'true' : 'false'}"></button>
        </div>
        <div style="display:flex;flex-direction:column;gap:4px">
          <label class="muted" style="font-size:10.5px">${zh ? '额外本地目录（每行一个）' : 'Extra local folders (one per line)'}</label>
          <textarea id="setExtraFolders" class="set-textarea" placeholder="~/.claude-backup">${S.escHtml(st.extraFolders || '')}</textarea>
          <button type="button" class="btn btn-primary btn-sm" id="btnSaveFolders" style="align-self:flex-end">${zh ? '保存目录并重扫' : 'Save & Rescan'}</button>
        </div>
      </div>

      <div class="set-group">
        <div class="set-group-title">${zh ? '4. 预算与上下文阈值' : '4. Budget & Context Thresholds'}</div>
        <div class="set-row"><label>${zh ? '每日预算预警 (USD)' : 'Daily budget (USD)'}</label><input type="number" step="1" min="0" class="set-inp" id="setDailyBudget" value="${st.dailyBudgetUsd || 0}"></div>
        <div class="set-row"><label>${zh ? '每月预算预警 (USD)' : 'Monthly budget (USD)'}</label><input type="number" step="1" min="0" class="set-inp" id="setMonthlyBudget" value="${st.monthlyBudgetUsd || 0}"></div>
        <div class="set-row"><label>${zh ? '上下文黄灯阈值 (k)' : 'Context warn (k)'}</label><input type="number" step="10" min="50" class="set-inp" id="setWarnK" value="${st.warnK || 400}"></div>
        <div class="set-row"><label>${zh ? '上下文红灯阈值 (k)' : 'Context danger (k)'}</label><input type="number" step="10" min="50" class="set-inp" id="setDangerK" value="${st.dangerK || 500}"></div>
        <button type="button" class="btn btn-sm" id="btnSaveThresholds" style="align-self:flex-end">${zh ? '保存阈值' : 'Save Thresholds'}</button>
      </div>

      <div class="set-group">
        <div class="set-group-title">${zh ? '5. 模型价格与同步' : '5. Pricing & Sync'}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button type="button" class="btn btn-sm" id="btnCustomPrice">${zh ? '自定义单价' : 'Custom Prices'}</button>
          <button type="button" class="btn btn-sm" id="btnSyncPrice">${zh ? '同步在线价格' : 'Sync Prices'}</button>
        </div>
      </div>

      <div class="set-group">
        <div class="set-group-title">${zh ? '6. 主题（墨观 Inkstone + 折纸玻璃 Origami Glass）' : '6. Themes (Inkstone + Origami Glass)'}</div>
        <div class="ink-mode-filter" role="group" aria-label="${zh ? '按明暗筛选主题' : 'Filter themes by mode'}">
          <button type="button" class="ink-filter-pill${themeModeFilter === 'all' ? ' active' : ''}" data-theme-mode="all" aria-pressed="${themeModeFilter === 'all' ? 'true' : 'false'}">${zh ? '全部' : 'All'}</button>
          <button type="button" class="ink-filter-pill${themeModeFilter === 'light' ? ' active' : ''}" data-theme-mode="light" aria-pressed="${themeModeFilter === 'light' ? 'true' : 'false'}">${zh ? '浅色' : 'Light'}</button>
          <button type="button" class="ink-filter-pill${themeModeFilter === 'dark' ? ' active' : ''}" data-theme-mode="dark" aria-pressed="${themeModeFilter === 'dark' ? 'true' : 'false'}">${zh ? '深色' : 'Dark'}</button>
          <button type="button" class="ink-sync-all" id="btnSyncAllThemes" title="${zh ? '同步全部主题到 Alma 自定义主题库' : 'Sync all themes'}">${zh ? '同步全部' : 'Sync all'}</button>
        </div>
        <div class="inkstone-grid" id="inkstoneThemeGrid">
          ${themeGridHtml}
        </div>
        <div class="ink-credit">${zh ? '折纸玻璃主题 Origami Glass by AiurArtanis（MIT 许可）' : 'Origami Glass by AiurArtanis (MIT)'}</div>
        <div class="muted" style="font-size:10.5px;line-height:1.45;margin-top:4px">
          ${zh ? '提示：更多低频路径（如自定义 DB / CLI 目录）可在 Alma 原生「设置 → 插件 → OhMyAlma」中配置。' : 'More paths can be configured in Alma Settings → Plugins → OhMyAlma.'}
        </div>
      </div>`;

    body.querySelectorAll('#setFontScaleTabs button').forEach(btn => {
      btn.addEventListener('click', () => {
        st.fontScale = Number(btn.dataset.fs) || 1;
        S.saveUiState();
        cb.onThemeOrLangChange();
      });
    });
    body.querySelectorAll('button[data-lang]').forEach(btn => {
      btn.addEventListener('click', () => {
        st.lang = btn.dataset.lang;
        st.flags.hasSavedLang = true;
        S.saveUiState();
        cb.onThemeOrLangChange();
      });
    });
    body.querySelectorAll('button[data-cur]').forEach(btn => {
      btn.addEventListener('click', () => {
        st.currency = btn.dataset.cur;
        cb.onSaveSettings({ currency: st.currency }, `${st.currency}`);
        cb.onThemeOrLangChange();
      });
    });
    body.querySelector('#setRefSel')?.addEventListener('change', e => cb.onSetRefreshSec(Number(e.target.value)));
    body.querySelector('#setDefaultView')?.addEventListener('change', e => {
      st.defaultView = e.target.value;
      cb.onSaveSettings({ defaultView: st.defaultView }, zh ? '已更新默认视图' : 'Default view saved');
    });
    body.querySelector('#togBudgetStrip')?.addEventListener('click', () => {
      st.showBudgetStrip = !st.showBudgetStrip;
      cb.onSaveSettings({ showBudgetStrip: st.showBudgetStrip }, st.showBudgetStrip ? (zh ? '已开启预算预警条' : 'Budget strip ON') : (zh ? '已隐藏预算预警条' : 'Budget strip OFF'));
      renderSettingsDrawer(cb);
      if (st.tab === 'overview') renderCtxAndBudgetStrips(getEffectiveReport(), cb);
    });
    body.querySelectorAll('button[data-src-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        const s = sources.find(x => x.id === btn.dataset.srcId);
        if (!s) return;
        const next = !s.enabled;
        s.enabled = next;
        btn.classList.toggle('on', next);
        const key = SOURCE_ENABLE_KEYS[s.id];
        if (key) cb.onSaveSettings({ [key]: next }, `${s.name} ${next ? 'ON' : 'OFF'}`);
      });
    });
    body.querySelector('#btnSaveFolders')?.addEventListener('click', () => {
      st.extraFolders = body.querySelector('#setExtraFolders')?.value || '';
      cb.onSaveSettings({ extraFolders: st.extraFolders }, zh ? '已保存目录并触发重扫' : 'Folders saved & rescanning');
    });
    body.querySelector('#btnSaveThresholds')?.addEventListener('click', () => {
      st.dailyBudgetUsd = Math.max(0, Number(body.querySelector('#setDailyBudget')?.value) || 0);
      st.monthlyBudgetUsd = Math.max(0, Number(body.querySelector('#setMonthlyBudget')?.value) || 0);
      st.warnK = Math.max(50, Number(body.querySelector('#setWarnK')?.value) || 400);
      st.dangerK = Math.max(st.warnK, Number(body.querySelector('#setDangerK')?.value) || 500);
      cb.onSaveSettings({
        dailyBudgetUsd: st.dailyBudgetUsd,
        monthlyBudgetUsd: st.monthlyBudgetUsd,
        contextWarnK: st.warnK,
        contextDangerK: st.dangerK
      }, zh ? '已保存阈值设置' : 'Thresholds saved');
    });
    body.querySelector('#togAlmaAux')?.addEventListener('click', () => {
      st.includeAlmaAux = !(st.includeAlmaAux !== false);
      cb.onSaveSettings({ includeAlmaAux: st.includeAlmaAux }, st.includeAlmaAux ? (zh ? '已纳入 Alma 后台辅助用量' : 'Alma Aux ON') : (zh ? '已忽略 Alma 后台辅助用量' : 'Alma Aux OFF'));
      renderSettingsDrawer(cb);
    });
    body.querySelector('#togAlmaDedupe')?.addEventListener('click', () => {
      st.dedupeAlmaAcp = !(st.dedupeAlmaAcp !== false);
      cb.onSaveSettings({ dedupeAlmaAcp: st.dedupeAlmaAcp }, st.dedupeAlmaAcp ? (zh ? '已开启 ACP 跨源防重去重' : 'ACP dedupe ON') : (zh ? '已关闭 ACP 防重去重' : 'ACP dedupe OFF'));
      renderSettingsDrawer(cb);
    });
    body.querySelectorAll('button[data-ink]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (cb.onApplyInkstone) cb.onApplyInkstone(btn.dataset.ink);
      });
    });
    body.querySelectorAll('button[data-theme-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        st.themeModeFilter = btn.dataset.themeMode || 'all';
        S.saveUiState();
        renderSettingsDrawer(cb);
      });
    });
    body.querySelector('#btnSyncAllThemes')?.addEventListener('click', () => {
      if (cb.onApplyInkstone) cb.onApplyInkstone('');
    });
    body.querySelector('#btnCustomPrice')?.addEventListener('click', () => cb.onOpenCustomPrice());
    body.querySelector('#btnSyncPrice')?.addEventListener('click', () => cb.onOpenPriceSync());
  }

  function fmtGreenModel(model) {
    const s = String(model || '');
    if (!s) return '<span class="green-bot-prov">—</span>';
    const idx = s.indexOf(':');
    if (idx < 0) return S.escHtml(s);
    return `<span class="green-bot-prov">${S.escHtml(s.slice(0, idx + 1))}</span>${S.escHtml(s.slice(idx + 1))}`;
  }

  const WD_STATE_META = {
    on: { badgeCls: 'is-on', dotCls: 'is-on', labelKey: 'wdStateOn' },
    running: { badgeCls: 'is-running', dotCls: 'is-running', labelKey: 'wdStateRunning' },
    paused: { badgeCls: 'is-paused', dotCls: 'is-paused', labelKey: 'wdStatePaused' },
    disabled: { badgeCls: 'is-disabled', dotCls: 'is-disabled', labelKey: 'wdStateDisabled' },
    missing: { badgeCls: 'is-missing', dotCls: 'is-off', labelKey: 'wdStateMissing' },
    error: { badgeCls: 'is-error', dotCls: 'is-error', labelKey: 'wdStateError' }
  };

  function wdStateKey(d) {
    if (!d || typeof d !== 'object') return '';
    if (typeof d.state === 'string' && WD_STATE_META[d.state]) return d.state;
    if (d.installed === undefined && d.enabled === undefined && !d.paused && !d.running && !d.lastError) return '';
    if (d.installed === false) return 'missing';
    if (d.enabled === false) return 'disabled';
    if (d.lastError || (typeof d.lastExitCode === 'number' && d.lastExitCode !== 0)) return 'error';
    if (d.paused) return 'paused';
    if (d.running) return 'running';
    return 'on';
  }

  function fmtWdTime(v) {
    if (v == null || v === '') return '—';
    const d = typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v) : new Date(String(v));
    if (!Number.isFinite(d.getTime())) return String(v);
    const pad = n => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function fmtWdDuration(ms) {
    if (ms == null || ms === '' || !Number.isFinite(Number(ms))) return '—';
    const v = Number(ms);
    if (v < 1000) return `${Math.round(v)}ms`;
    if (v < 60_000) return `${(v / 1000).toFixed(1)}s`;
    return `${Math.floor(v / 60_000)}m${Math.round((v % 60_000) / 1000)}s`;
  }

  function fmtWdNum(v) {
    return v == null || v === '' ? '—' : String(v);
  }

  function renderWatchdogCard(wd) {
    const w = wd || { loading: false, busy: false, acting: false, error: '', data: null };
    const d = w.data && typeof w.data === 'object' ? w.data : null;
    const key = wdStateKey(d);
    const meta = key ? WD_STATE_META[key] : null;
    const badgeCls = meta ? ` ${meta.badgeCls}` : '';
    const dotCls = meta ? meta.dotCls : 'is-off';
    const badgeText = meta ? S.t(meta.labelKey) : S.t(w.loading ? 'loading' : 'noData');
    const isMissing = key === 'missing';
    const isOn = Boolean(d) && !isMissing && key !== 'disabled' && d.enabled !== false;
    const busy = Boolean(w.busy) || Boolean(w.acting);
    const runDisabled = !d || isMissing || key === 'disabled' || busy;
    const switchDisabled = !d || isMissing || Boolean(w.busy);
    const errText = w.error || '';
    const dErr = d && d.lastError ? String(d.lastError) : '';
    const logLines = Array.isArray(d?.logLines) ? d.logLines : [];
    const logHtml = logLines.length
      ? logLines.map(line => {
          const obj = typeof line === 'string' ? { time: '', text: line, level: '' } : (line || {});
          const lv = obj.level === 'err' ? ' is-err' : obj.level === 'warn' ? ' is-warn' : obj.level === 'muted' ? ' is-muted' : '';
          const time = obj.time ? `<span class="wd-log-time">${S.escHtml(obj.time)}</span>` : '';
          return `<div class="wd-log-line${lv}">${time}${S.escHtml(obj.text || '')}</div>`;
        }).join('')
      : `<div class="wd-log-empty">${S.escHtml(S.t('wdLogEmpty'))}</div>`;
    const hint = isMissing
      ? `<div class="wd-log-line is-muted">${S.escHtml(S.t('wdMissingHint'))}</div>`
      : key === 'disabled'
        ? `<div class="wd-log-line is-muted">${S.escHtml(S.t('wdDisabledHint'))}</div>`
        : '';
    const errLine = (errText || dErr)
      ? `<div class="wd-log-line is-err">${S.escHtml(S.t('wdMetaError'))}：${S.escHtml((errText || dErr).slice(0, 160))}</div>`
      : '';
    const launchAgentOn = Boolean(d) && d.launchAgentActive === true;
    const launchAgentBadge = launchAgentOn
      ? `<span class="wd-badge is-warn"><span class="wd-dot is-warn"></span>${S.escHtml(S.t('wdLaunchAgentBadge'))}</span>`
      : '';
    const launchAgentLine = launchAgentOn
      ? `<div class="wd-log-line is-warn">${S.escHtml(S.t('wdLaunchAgentHint'))}</div>`
      : '';
    const metaHtml =
      `<span class="wd-meta-item"><span class="wd-meta-k">${S.escHtml(S.t('wdMetaLastRun'))}</span><span class="wd-meta-v">${S.escHtml(fmtWdTime(d?.lastRunAt))}</span></span>` +
      `<span class="wd-meta-item"><span class="wd-meta-k">${S.escHtml(S.t('wdMetaDuration'))}</span><span class="wd-meta-v">${S.escHtml(fmtWdDuration(d?.lastDurationMs))}</span></span>` +
      `<span class="wd-meta-item"><span class="wd-meta-k">${S.escHtml(S.t('wdMetaExit'))}</span><span class="wd-meta-v">${S.escHtml(fmtWdNum(d?.lastExitCode))}</span></span>` +
      `<span class="wd-meta-item"><span class="wd-meta-k">${S.escHtml(S.t('wdMetaCycles'))}</span><span class="wd-meta-v">${S.escHtml(fmtWdNum(d?.cycles))}</span></span>`;
    return `<div class="card wd-card" id="wdCard">` +
      `<div class="wd-hd">` +
        `<div class="wd-title-wrap">` +
          `<span class="wd-ico">${IC.UI_SVG.radar}</span>` +
          `<h3 class="wd-title">${S.escHtml(S.t('wdTitle'))}</h3>` +
          `<span class="wd-badge${badgeCls}"><span class="wd-dot ${dotCls}"></span>${S.escHtml(badgeText)}</span>` +
          launchAgentBadge +
        `</div>` +
        `<div class="wd-actions">` +
          `<button type="button" class="btn btn-sm wd-act-btn is-icon" id="wdConfigBtn" aria-label="${S.escHtml(S.t('wdSettingsBtn'))}" title="${S.escHtml(S.t('wdSettingsBtn'))}">${IC.UI_SVG.gear}</button>` +
          `<button type="button" class="btn btn-sm wd-act-btn${w.acting ? ' is-busy' : ''}" id="wdRunNow"${runDisabled ? ' disabled' : ''}>${IC.UI_SVG.play}<span>${S.escHtml(w.acting ? S.t('wdRunNowBusy') : S.t('wdRunNow'))}</span></button>` +
          `<button type="button" class="wd-switch${isOn ? ' is-on' : ''}" id="wdToggle" role="switch" aria-checked="${isOn ? 'true' : 'false'}" aria-label="${S.escHtml(S.t('wdTitle'))}"${switchDisabled ? ' disabled' : ''}></button>` +
        `</div>` +
      `</div>` +
      `<div class="wd-meta">${metaHtml}</div>` +
      errLine +
      launchAgentLine +
      hint +
      `<div class="wd-log-wrap">` +
        `<div class="wd-log-hd">` +
          `<span class="wd-log-title">${S.escHtml(S.t('wdLogTitle'))}</span>` +
          `<button type="button" class="wd-log-link" id="wdOpenLog">${IC.UI_SVG.external}<span>${S.escHtml(S.t('wdLogOpen'))}</span></button>` +
        `</div>` +
        `<div class="wd-log-box">${logHtml}</div>` +
      `</div>` +
    `</div>`;
  }

  function bindWatchdogEvents(el, cb, wd) {
    const w = wd || {};
    const d = w.data && typeof w.data === 'object' ? w.data : null;
    const key = wdStateKey(d);
    const isOn = Boolean(d) && key !== 'missing' && key !== 'disabled' && d.enabled !== false;
    el.querySelector('#wdToggle')?.addEventListener('click', () => {
      if (!cb?.onToggleWatchdog || !d || key === 'missing' || w.busy) return;
      cb.onToggleWatchdog(!isOn);
    });
    el.querySelector('#wdRunNow')?.addEventListener('click', () => {
      if (!cb?.onRunWatchdog || !d || key === 'missing' || key === 'disabled' || w.acting || w.busy) return;
      cb.onRunWatchdog();
    });
    el.querySelector('#wdOpenLog')?.addEventListener('click', () => {
      if (cb?.onOpenWatchdogLog) cb.onOpenWatchdogLog();
    });
    el.querySelector('#wdConfigBtn')?.addEventListener('click', () => {
      if (cb?.onOpenWatchdogConfig) cb.onOpenWatchdogConfig();
    });
  }

  function renderModesView(cb) {
    const el = document.getElementById('view-modes');
    if (!el) return;
    const st = S.state;
    const g = st.green || { loading: false, busy: false, error: '', data: null };
    const wd = st.watchdog || { loading: false, busy: false, acting: false, error: '', data: null };
    const wdHtml = renderWatchdogCard(wd);
    if (!S.hasHostBridge()) {
      el.innerHTML = `<div class="card green-hero-card"><div class="green-empty">${S.escHtml(S.t('greenBridgeRequired'))}</div></div>` + wdHtml;
      return;
    }
    if (g.loading && !g.data) {
      el.innerHTML = `<div class="card green-hero-card"><div class="green-stage"><span class="skel-val"></span><span class="skel-sub"></span></div></div>` + wdHtml;
      bindWatchdogEvents(el, cb, wd);
      return;
    }
    const d = g.data;
    if (!d) {
      el.innerHTML = `<div class="card green-hero-card"><div class="green-empty">${S.escHtml(g.error || S.t('loading'))}</div></div>` + wdHtml;
      bindWatchdogEvents(el, cb, wd);
      return;
    }
    const mode = d.mode || 'off';
    const badgeCls = mode === 'on' ? ' is-on' : mode === 'partial' ? ' is-partial' : '';
    const badgeText = mode === 'on' ? S.t('greenStateOn')
      : mode === 'partial' ? `${S.t('greenStatePartial')} ${d.switchableMatched || 0}/${d.switchableTotal || 0}`
      : S.t('greenStateOff');
    const orbCls = `green-orb${mode === 'on' ? ' is-on' : mode === 'partial' ? ' is-partial' : ''}${g.busy ? ' is-busy' : ''}`;
    const statusTitle = mode === 'on' ? S.t('greenStatusOn') : mode === 'partial' ? S.t('greenStatusPartial') : S.t('greenStatusOff');
    const statusSub = mode === 'on' ? S.t('greenStatusSubOn') : mode === 'partial' ? S.t('greenStatusSubPartial') : S.t('greenStatusSubOff');
    const notice = d.configError
      ? `<div class="green-notice is-warn">${S.escHtml(S.t('greenConfigCorrupt'))}</div>`
      : (g.error ? `<div class="green-notice is-err">${S.escHtml(g.error)}</div>` : '');
    const rows = Array.isArray(d.botRows) ? d.botRows : [];
    const botHtml = rows.map(row => {
      const dotCls = row.matched ? 'is-on' : mode === 'partial' ? 'is-warn' : 'is-off';
      const effort = row.actual?.effort ? `<span class="green-effort-pill">${S.escHtml(row.actual.effort)}</span>` : '';
      return `<div class="green-bot-row">` +
        `<div class="green-bot-id"><span class="green-dot ${dotCls}"></span>` +
        `<span class="green-bot-name">${S.escHtml(row.name)}</span>` +
        `<span class="green-bot-slug">@${S.escHtml(row.slug)}</span></div>` +
        `<div class="green-bot-model-wrap"><span class="green-bot-model" title="${S.escHtml(row.actual?.model || '')}">${fmtGreenModel(row.actual?.model)}</span>${effort}</div>` +
        `</div>`;
    }).join('');

    el.innerHTML =
      `<div class="card green-hero-card">` +
        `<div class="green-hero-hd"><div class="green-hero-title-wrap">` +
          `<h3 class="green-hero-title">${S.escHtml(S.t('greenTitle'))}</h3>` +
          `<span class="green-badge${badgeCls}">${S.escHtml(badgeText)}</span>` +
        `</div>` +
        `<button type="button" class="btn green-cfg-btn" id="greenConfigBtn">${IC.UI_SVG.gear}<span>${S.escHtml(S.t('greenSettingsBtn'))}</span></button></div>` +
        `<div class="green-stage">` +
          `<button type="button" id="greenOrb" class="${orbCls}" role="switch" aria-checked="${mode === 'on' ? 'true' : 'false'}" aria-label="${S.escHtml(S.t('greenTitle'))}"${g.busy ? ' disabled' : ''}>` +
            `${IC.UI_SVG.power}<span class="green-orb-ring"></span>` +
          `</button>` +
          `<div class="green-status-wrap"><div class="green-status-title">${S.escHtml(g.busy ? S.t('greenBusy') : statusTitle)}</div>` +
          `<div class="green-status-sub">${S.escHtml(statusSub)}</div></div>` +
        `</div>` +
        notice +
      `</div>` +
      `<div class="card green-bots-card">` +
        `<div class="green-bots-hd"><h3 class="green-hero-title">${S.escHtml(S.t('greenBotsTitle'))}</h3>` +
        `<span class="green-bots-count">${rows.length} ${S.escHtml(S.t('greenBotCount'))}</span></div>` +
        (botHtml ? `<div class="green-bot-list">${botHtml}</div>` : `<div class="green-empty">${S.escHtml(S.t('noData'))}</div>`) +
      `</div>` +
      wdHtml;

    el.querySelector('#greenOrb')?.addEventListener('click', () => {
      if (g.busy || !cb?.onToggleGreen) return;
      cb.onToggleGreen(mode !== 'on');
    });
    el.querySelector('#greenConfigBtn')?.addEventListener('click', () => {
      if (cb?.onOpenGreenConfig) cb.onOpenGreenConfig();
    });
    bindWatchdogEvents(el, cb, wd);
  }

  window.OMT_VIEWS = {
    getEffectiveReport,
    renderHeaderStatus,
    renderStatusNotice,
    renderActiveChips,
    renderFilterPopover,
    renderOverview,
    renderMonitorView,
    renderModesView,
    renderInsightsDrawer,
    renderSettingsDrawer
  };
})();
