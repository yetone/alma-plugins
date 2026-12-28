/* OhMyAlma — Main Controller, Lazy Scheduler, RPC & Event Wiring */
(function () {
  const S = window.OMT_STATE;
  const IC = window.OMT_ICONS;
  const V = window.OMT_VIEWS;

  let _reportSeq = 0;
  let _reportInFlight = false;
  let _monRenewTimer = null;
  let _toastTimer = null;

  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(_toastTimer);
    _toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  function openDialog({ title, sub, bodyHtml, actions }) {
    document.getElementById('dialogTitle').textContent = title || '';
    document.getElementById('dialogSub').textContent = sub || '';
    document.getElementById('dialogBody').innerHTML = bodyHtml || '';
    const act = document.getElementById('dialogActions');
    act.innerHTML = '';
    (actions || []).forEach(a => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn btn-sm${a.primary ? ' btn-primary' : ''}`;
      btn.textContent = a.label;
      btn.addEventListener('click', a.onClick);
      act.appendChild(btn);
    });
    document.getElementById('dialogOverlay').classList.add('open');
  }

  function closeDialog() {
    document.getElementById('dialogOverlay')?.classList.remove('open');
  }

  function copyText(text) {
    if (navigator.clipboard?.writeText) {
      return navigator.clipboard.writeText(text)
        .then(() => {
          showToast(S.state.lang === 'zh' ? '已复制到剪贴板' : 'Copied');
          return true;
        })
        .catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (ok) showToast(S.state.lang === 'zh' ? '已复制到剪贴板' : 'Copied');
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  function applyI18n() {
    document.querySelectorAll('[data-i18n]').forEach(el => {
      const key = el.dataset.i18n;
      if (key) el.textContent = S.t(key);
    });
    const hmLess = document.getElementById('hmLess');
    const hmMore = document.getElementById('hmMore');
    if (hmLess) hmLess.textContent = S.t('hmLess');
    if (hmMore) hmMore.textContent = S.t('hmMore');
  }

  function syncChromeControls() {
    const st = S.state;
    const fs = [0.9, 1, 1.1].includes(Number(st.fontScale)) ? Number(st.fontScale) : 1;
    document.documentElement.style.setProperty('--omt-fs-scale', String(fs));
    document.body.classList.toggle('wide-mode', Boolean(st.wideMode));
    document.body.classList.toggle('is-monitor-tab', st.tab === 'monitor');
    document.getElementById('wideBtn')?.classList.toggle('active', Boolean(st.wideMode));
    document.querySelectorAll('#fontScaleTabs button').forEach(b => b.classList.toggle('active', Number(b.dataset.fs) === fs));
    const refSel = document.getElementById('refSel');
    if (refSel) refSel.value = String(st.refreshSec);

    document.querySelectorAll('#viewTabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === st.tab));
    document.querySelectorAll('.view-pane').forEach(p => p.classList.toggle('active', p.id === `view-${st.tab}`));
    document.querySelectorAll('#rangeSeg button').forEach(b => b.classList.toggle('active', b.dataset.range === st.range));
    document.getElementById('customDateBar')?.classList.toggle('open', st.tab === 'overview' && st.range === 'custom');
    const dStart = document.getElementById('dateStart');
    const dEnd = document.getElementById('dateEnd');
    if (dStart && st.customStart) dStart.value = st.customStart;
    if (dEnd && st.customEnd) dEnd.value = st.customEnd;

    document.querySelectorAll('#chartMetricTabs button').forEach(b => b.classList.toggle('active', b.dataset.metric === st.chartMetric));
    document.querySelectorAll('#chartGroupTabs button').forEach(b => b.classList.toggle('active', b.dataset.group === st.chartGroup));
    document.querySelectorAll('#rankTabs button').forEach(b => b.classList.toggle('active', b.dataset.rank === st.rankMode));
  }

  const viewCallbacks = {
    onFilterChange: () => {
      S.saveUiState();
      syncChromeControls();
      V.renderFilterPopover(viewCallbacks);
      V.renderActiveChips(viewCallbacks);
      if (S.hasHostBridge()) fetchReport();
      else renderActive();
    },
    onSelectDay: day => {
      const st = S.state;
      if (st.range === 'custom' && st.customStart === day && st.customEnd === day) {
        st.range = '7d';
        st.customStart = '';
        st.customEnd = '';
      } else {
        st.range = 'custom';
        st.customStart = day;
        st.customEnd = day;
      }
      S.saveUiState();
      syncChromeControls();
      if (S.hasHostBridge()) fetchReport();
      else renderActive();
    },
    onFixUnpriced: rawModel => openFuzzyBindDialog(rawModel),
    onOpenSettings: () => openDrawer('settings'),
    onOpenWorkspace: payload => {
      const zh = S.state.lang === 'zh';
      if (!S.hasHostBridge()) {
        showToast(zh ? '请在 Alma 侧边栏面板中打开工作区' : 'Available inside Alma panel');
        return;
      }
      S.hostRequest('usage.workspace.open', payload || {}).then(res => {
        if (res?.ok) {
          if (res.openedExternal) {
            showToast(zh ? `已在访达打开 · ${res.workspaceName || res.cwd}` : `Opened · ${res.workspaceName || res.cwd}`);
          } else if (res.copiedOnly && res.cwd) {
            copyText(res.cwd);
            showToast(zh ? `已复制路径 · ${res.workspaceName || res.cwd}` : `Copied path · ${res.workspaceName || res.cwd}`);
          }
        } else {
          showToast(res?.reason || (zh ? '无法打开对应工作目录' : 'Cannot open workspace'));
        }
      }).catch(err => showToast(err?.message || String(err)));
    },
    onApplyInkstone: slug => {
      const zh = S.state.lang === 'zh';
      const target = String(slug || '');
      const card = target
        ? Array.from(document.querySelectorAll('#inkstoneThemeGrid [data-ink]')).find(el => el.dataset.ink === target)
        : null;
      if (card) card.setAttribute('aria-busy', 'true');
      const clearBusy = () => { if (card) card.removeAttribute('aria-busy'); };
      S.hostRequest('inkstone.apply', { name: target }).then(res => {
        if (res?.ok) {
          if (res.superseded) {
            showToast(zh ? '已合并为最新一次主题切换' : 'Coalesced to latest theme switch');
          } else if (!target) {
            showToast(zh ? `已同步 ${res.total || ''} 套主题` : `Synced ${res.total || ''} themes`);
          } else {
            showToast(zh ? `已切换主题 · ${res.applied || target}` : `Applied ${res.applied || target}`);
          }
          fetchInkstoneThemes();
          setTimeout(() => renderActive(), 180);
        }
      }).catch(err => showToast(err?.message || String(err))).finally(clearBusy);
    },
    onOpenRequestDetail: r => {
      const zh = S.state.lang === 'zh';
      const fmtSec = ms => ms > 0 ? `${(ms / 1000).toFixed(ms >= 10_000 ? 1 : 2)}s` : '—';
      const kv = (k, v) => `<div class="dlg-kv"><span class="muted">${S.escHtml(k)}</span><span class="mono" style="text-align:right;word-break:break-all">${v}</span></div>`;
      const brand = IC.getBrandMeta('source', r.source);
      const tagsHtml = (r.tags || []).length
        ? `<div class="req-tags" style="margin-bottom:8px">${r.tags.map(tg => `<span class="rtag ${tg.cls}">${S.escHtml(tg.txt)}</span>`).join('')}</div>`
        : '';
      const stHtml = r.status === 'ok'
        ? `<span style="color:var(--ok)">● ${zh ? '成功' : 'OK'}</span>`
        : `<span style="color:var(--danger)">● ${S.escHtml(r.status)}</span>`;
      const projHtml = `${S.escHtml(r.project)}${r.branch ? ` / ${S.escHtml(r.branch)}` : ''}${r.sessionId ? ` · <span class="muted">${S.escHtml(String(r.sessionId).slice(0, 12))}</span>` : ''}`;
      openDialog({
        title: zh ? '请求详情' : 'Request Detail',
        sub: new Date(r.ts || Date.now()).toLocaleString(zh ? 'zh-CN' : 'en-US'),
        bodyHtml: tagsHtml +
          kv(zh ? '来源' : 'Source', `<span class="mini-b" style="--c:${brand.color};display:inline-flex;vertical-align:middle;margin-right:4px">${brand.svg}</span>${S.escHtml(r.source)}`) +
          kv(zh ? '模型' : 'Model', S.escHtml(r.model)) +
          kv(zh ? '项目 · 会话' : 'Project · Sess', projHtml) +
          kv(zh ? '输入 / 缓存读 / 写' : 'In / CR / CW', `${S.fmtCompactTok(r.inputTokens)} / ${S.fmtCompactTok(r.cacheReadTokens)} / ${S.fmtCompactTok(r.cacheWriteTokens)}`) +
          kv(zh ? '输出 / 思考' : 'Out / Think', `${S.fmtCompactTok(r.outputTokens)} / ${S.fmtCompactTok(r.thinkingTokens)}`) +
          kv(zh ? '上下文水位' : 'Context', `${r.ctxK}k`) +
          kv(zh ? '缓存命中率' : 'Cache Hit', `${r.hit}%`) +
          kv(zh ? '首字 / 总耗时' : 'TTFT / Dur', `${fmtSec(r.ttftMs)} / ${fmtSec(r.durationMs)}`) +
          kv(zh ? '速度' : 'Speed', r.speed ? `${Math.round(r.speed)} tok/s` : '—') +
          kv(zh ? '预估费用' : 'Est. Cost', r.unpriced ? `<span class="ptag-no">${zh ? '未定价' : 'unpriced'}</span>` : S.fmtMoney(r.usd)) +
          kv(zh ? '状态' : 'Status', stHtml),
        actions: [
          {
            label: zh ? '打开会话 / 工作树' : 'Open Workspace',
            onClick: () => {
              closeDialog();
              viewCallbacks.onOpenWorkspace({ session: r.sessionId || '', cwd: r.cwd || '', project: r.project || '', branch: r.branch || '' });
            }
          },
          {
            label: zh ? '自定义单价' : 'Custom Price',
            onClick: () => { closeDialog(); openCustomPriceDialog(); }
          },
          { label: S.t('closeBtn'), primary: true, onClick: closeDialog }
        ]
      });
    },
    onSelectMonSession: sid => {
      S.state.monitor.sessionId = sid;
      S.state.monitor.selectedBarIdx = -1;
      S.saveUiState();
      if (S.hasHostBridge()) {
        S.hostRequest('telemetry.select', { sessionId: sid }).then(snap => {
          if (snap?.bars) {
            S.state.monitor.liveSnap = snap;
            if (S.state.tab === 'monitor' && S.state.monitorSubTab === 'rate') V.renderMonitorView(viewCallbacks);
          }
        }).catch(() => {});
      } else {
        V.renderMonitorView(viewCallbacks);
      }
    },
    onCopyMonitorMd: snap => {
      const t = snap?.totals || {};
      const md = S.state.lang === 'zh'
        ? `### OhMyAlma 实时监控 (${(snap?.status || 'idle').toUpperCase()})\n- 速率: ${snap?.mainTokPerSec || 0} tok/s (峰 ${snap?.peakTokPerSec || 0} · 均 ${snap?.avgTokPerSec || 0})\n- 总计: ${S.fmtMonTok(t.total)} | 新输入 ${S.fmtMonTok(t.inFresh)} | 缓存读 ${S.fmtMonTok(t.cacheRead)} | 缓存写 ${S.fmtMonTok(t.cacheWrite)} | 输出 ${S.fmtMonTok(t.out)}\n- 缓存命中: ${t.cacheHitRate || 0}% | 上下文: ${S.fmtMonTok(t.contextPeak)}/${S.fmtMonTok(t.contextWindow)} (${t.contextPct || 0}%)`
        : `### OhMyAlma Live (${(snap?.status || 'idle').toUpperCase()})\n- Speed: ${snap?.mainTokPerSec || 0} tok/s (Peak ${snap?.peakTokPerSec || 0} · Avg ${snap?.avgTokPerSec || 0})\n- Total: ${S.fmtMonTok(t.total)} | Fresh ${S.fmtMonTok(t.inFresh)} | CR ${S.fmtMonTok(t.cacheRead)} | CW ${S.fmtMonTok(t.cacheWrite)} | Out ${S.fmtMonTok(t.out)}\n- Hit: ${t.cacheHitRate || 0}% | Context: ${S.fmtMonTok(t.contextPeak)}/${S.fmtMonTok(t.contextWindow)} (${t.contextPct || 0}%)`;
      copyText(md);
    },
    onExportCsv: () => exportCsv(),
    onExplainPattern: pattern => {
      const zh = S.state.lang === 'zh';
      const title = zh ? (pattern.titleZh || pattern.title || '异常消耗') : (pattern.titleEn || pattern.title || 'Spend Pattern');
      const cost = Number(pattern.usd || pattern.cost || 0);
      const fallbackPrompt = zh
        ? `请分析「${title}」（预估额外支出 ${S.fmtMoney(cost)}）的原因并给出精简策略。`
        : `Analyze "${title}" (est. ${S.fmtMoney(cost)}) and suggest optimizations.`;
      const show = promptText => {
        const actions = [{ label: S.t('closeBtn'), onClick: closeDialog }];
        if (S.hasHostBridge()) {
          actions.push({
            label: zh ? '新建 Alma 诊断会话并复制' : 'New Alma Thread & Copy',
            onClick: () => {
              copyText(promptText);
              S.hostRequest('usage.explain.openThread', { title: `费用洞察 · ${title}` })
                .then(res => {
                  closeDialog();
                  showToast(res?.ok ? (zh ? '已新建诊断会话并复制 Prompt' : 'Thread created & prompt copied') : (zh ? 'Prompt 已复制' : 'Prompt copied'));
                })
                .catch(err => showToast(err?.message || String(err)));
            }
          });
        }
        actions.push({ label: S.t('copyBtn'), primary: true, onClick: () => { copyText(promptText); closeDialog(); } });
        openDialog({
          title: `Explain · ${title}`,
          sub: zh ? '仅含统计摘要与安全路径，不会上传对话内容。' : 'Stats and safe paths only. No chat content uploaded.',
          bodyHtml: `<div class="dialog-code">${S.escHtml(promptText)}</div>`,
          actions
        });
      };
      if (S.hasHostBridge()) {
        S.hostRequest('usage.explain', { pattern, lang: S.state.lang }).then(r => show(r?.prompt || fallbackPrompt)).catch(() => show(fallbackPrompt));
      } else show(fallbackPrompt);
    },
    onThemeOrLangChange: () => {
      applyI18n();
      syncChromeControls();
      renderActive();
    },
    onSetRefreshSec: sec => {
      const next = Math.max(0, Number(sec) || 0);
      S.state.refreshSec = next;
      syncChromeControls();
      saveSettingsPatch(
        { refreshSec: next },
        next === 0
          ? (S.state.lang === 'zh' ? '已切换为手动刷新' : 'Manual refresh')
          : `${S.state.lang === 'zh' ? '自动刷新 ' : 'Auto refresh '}${next}s`
      );
    },
    onSaveSettings: (patch, okMsg) => saveSettingsPatch(patch, okMsg),
    onOpenCustomPrice: () => openCustomPriceDialog(),
    onOpenPriceSync: () => openPriceSyncDialog()
  };

  // 懒渲染调度：仅渲染当前激活的 Tab 与已打开的抽屉
  function renderActive() {
    applyI18n();
    syncChromeControls();
    V.renderHeaderStatus();
    V.renderStatusNotice();
    V.renderActiveChips(viewCallbacks);
    if (S.state.tab === 'overview') {
      V.renderOverview(viewCallbacks);
    } else if (S.state.tab === 'monitor') {
      V.renderMonitorView(viewCallbacks);
    }
    if (S.state.openDrawer === 'settings') V.renderSettingsDrawer(viewCallbacks);
    if (S.state.openDrawer === 'insights') V.renderInsightsDrawer(viewCallbacks);
  }

  function clearMonRenewTimer() {
    if (_monRenewTimer) { clearInterval(_monRenewTimer); _monRenewTimer = null; }
  }

  function fetchInkstoneThemes() {
    if (!S.hasHostBridge()) return Promise.resolve(null);
    return S.hostRequest('inkstone.list').then(res => {
      if (res && Array.isArray(res.themes)) {
        S.state.inkstoneThemes = res.themes;
        S.state.inkstoneActive = res.active || null;
        if (Array.isArray(res.collections)) S.state.themeCollections = res.collections;
        if (S.state.openDrawer === 'settings') V.renderSettingsDrawer(viewCallbacks);
      }
      return res;
    }).catch(() => null);
  }

  function attachMonitorLease() {
    if (!S.hasHostBridge()) return;
    S.hostRequest('telemetry.attach', { sessionId: S.state.monitor.sessionId }).then(snap => {
      if (snap?.bars) {
        S.state.monitor.liveSnap = snap;
        V.renderHeaderStatus();
        if (S.state.tab === 'monitor' && S.state.monitorSubTab === 'rate') V.renderMonitorView(viewCallbacks);
      }
    }).catch(() => {});
  }

  function switchTab(rawTab, skipSave) {
    const mapped = S.normalizeTab(rawTab);
    S.state.tab = mapped.tab;
    if (mapped.sub) S.state.monitorSubTab = mapped.sub;
    document.getElementById('filterPopover')?.classList.remove('open');
    if (S.state.tab === 'monitor' && S.state.monitorSubTab === 'rate') {
      attachMonitorLease();
      clearMonRenewTimer();
      _monRenewTimer = setInterval(attachMonitorLease, 45_000);
    } else {
      clearMonRenewTimer();
      if (S.hasHostBridge()) S.hostRequest('telemetry.detach').catch(() => {});
    }
    if (!skipSave) S.saveUiState();
    renderActive();
  }

  function setMonitorSubTab(sub) {
    S.state.monitorSubTab = sub === 'requests' ? 'requests' : 'rate';
    S.saveUiState();
    if (S.state.tab === 'monitor' && S.state.monitorSubTab === 'rate') {
      attachMonitorLease();
      clearMonRenewTimer();
      _monRenewTimer = setInterval(attachMonitorLease, 45_000);
    } else {
      clearMonRenewTimer();
    }
    V.renderMonitorView(viewCallbacks);
  }

  function openDrawer(name) {
    S.state.openDrawer = name;
    document.getElementById('filterPopover')?.classList.remove('open');
    document.getElementById('settingsDrawer')?.classList.toggle('open', name === 'settings');
    document.getElementById('insightsDrawer')?.classList.toggle('open', name === 'insights');
    if (name === 'settings') {
      V.renderSettingsDrawer(viewCallbacks);
      if (S.hasHostBridge() && !S.state.inkstoneThemes.length) fetchInkstoneThemes();
    }
    if (name === 'insights') {
      V.renderInsightsDrawer(viewCallbacks);
      if (S.hasHostBridge() && !S.state.liveBreakdown) fetchBreakdown();
    }
  }

  function closeDrawers() {
    S.state.openDrawer = null;
    document.getElementById('settingsDrawer')?.classList.remove('open');
    document.getElementById('insightsDrawer')?.classList.remove('open');
  }

  function buildFilterPayload(extra = {}) {
    const st = S.state;
    const selectedModelsArr = st.selectedModels.size > 0 ? [...st.selectedModels] : undefined;
    return {
      range: st.range,
      customFrom: st.range === 'custom' && st.customStart ? st.customStart : undefined,
      customTo: st.range === 'custom' && st.customEnd ? st.customEnd : undefined,
      customStart: st.range === 'custom' && st.customStart ? st.customStart : undefined,
      customEnd: st.range === 'custom' && st.customEnd ? st.customEnd : undefined,
      worktreeOnly: Boolean(st.worktreeOnly),
      noCache: Boolean(st.noCache),
      excludeCache: Boolean(st.noCache),
      provider: st.provider,
      sources: st.provider && st.provider !== 'all' ? [st.provider] : undefined,
      models: selectedModelsArr,
      model: selectedModelsArr && selectedModelsArr.length === 1 ? selectedModelsArr[0] : undefined,
      project: st.projectFilter || undefined,
      session: st.sessionFilter || undefined,
      machine: st.machine,
      ...extra
    };
  }

  function fetchBreakdown() {
    if (!S.hasHostBridge()) return;
    S.hostRequest('usage.breakdown', buildFilterPayload()).then(bd => {
      if (bd) {
        S.state.liveBreakdown = bd;
        if (S.state.openDrawer === 'insights') V.renderInsightsDrawer(viewCallbacks);
      }
    }).catch(() => {});
  }

  function applySettingsSnapshot(s) {
    if (!s || typeof s !== 'object') return;
    const st = S.state;
    if (s.usdToCny) st.usdToCny = Number(s.usdToCny);
    if (s.currency) st.currency = s.currency;
    if (typeof s.showBudgetStrip === 'boolean') st.showBudgetStrip = s.showBudgetStrip;
    if (typeof s.refreshSec === 'number' && Number.isFinite(s.refreshSec)) st.refreshSec = s.refreshSec;
    if (s.contextWarnK) st.warnK = Number(s.contextWarnK);
    if (s.contextDangerK) st.dangerK = Number(s.contextDangerK);
    if (s.dailyBudgetUsd != null) st.dailyBudgetUsd = Number(s.dailyBudgetUsd) || 0;
    if (s.monthlyBudgetUsd != null) st.monthlyBudgetUsd = Number(s.monthlyBudgetUsd) || 0;
    if (typeof s.includeAlmaAux === 'boolean') st.includeAlmaAux = s.includeAlmaAux;
    if (typeof s.dedupeAlmaAcp === 'boolean') st.dedupeAlmaAcp = s.dedupeAlmaAcp;
    if (typeof s.extraFolders === 'string') st.extraFolders = s.extraFolders;
    if (s.defaultView) {
      const defMapped = S.normalizeTab(s.defaultView);
      st.defaultView = defMapped.tab;
      if (!st.flags.hasSavedTab) {
        st.flags.hasSavedTab = true;
        st.tab = defMapped.tab;
        if (defMapped.sub) st.monitorSubTab = defMapped.sub;
        if (st.tab === 'monitor' && st.monitorSubTab === 'rate') {
          attachMonitorLease();
          clearMonRenewTimer();
          _monRenewTimer = setInterval(attachMonitorLease, 45_000);
        }
      }
    }
  }

  function fetchReport(opts = {}) {
    if (!S.hasHostBridge()) return Promise.resolve(null);
    if (opts.auto && _reportInFlight) return Promise.resolve(null);
    const seq = ++_reportSeq;
    _reportInFlight = true;
    if (!S.state.liveReport) S.state.loadState = 'loading';
    const refBtn = document.getElementById('refBtn');
    if (refBtn && !opts.auto) refBtn.classList.add('is-spinning');
    const query = buildFilterPayload(opts.forceScan ? { forceScan: true } : {});
    return S.hostRequest('usage.report', query).then(res => {
      if (seq !== _reportSeq) return null;
      _reportInFlight = false;
      refBtn?.classList.remove('is-spinning');
      if (!res) {
        S.state.loadState = S.state.liveReport ? 'stale' : 'error';
        S.state.lastError = S.state.lang === 'zh' ? '返回结果为空' : 'Empty response';
        renderActive();
        return null;
      }
      const st = S.state;
      st.loadState = 'ok';
      st.lastError = '';
      if (res.report) {
        st.liveReport = res.report;
        st.liveBreakdown = null;
        st.lastUpdatedAt = Date.now();
        if (Array.isArray(res.report.availableModels)) st.availableModels = res.report.availableModels;
        if (Array.isArray(res.report.availableMachines)) st.availableMachines = res.report.availableMachines;
      }
      if (res.budget) st.budget = res.budget;
      if (Array.isArray(res.sources)) st.sources = res.sources;
      if (res.customPrices) st.customPrices = { ...st.customPrices, ...res.customPrices };
      if (res.prices) st.priceStatus = res.prices;
      if (typeof res.activeThreadId === 'string') st.activeThreadId = res.activeThreadId;
      applySettingsSnapshot(res.settings);
      if (st.openDrawer === 'insights') fetchBreakdown();
      renderActive();
      return res;
    }).catch(err => {
      if (seq === _reportSeq) {
        _reportInFlight = false;
        S.state.loadState = S.state.liveReport ? 'stale' : 'error';
        S.state.lastError = err?.message || String(err);
        renderActive();
      }
      refBtn?.classList.remove('is-spinning');
      return null;
    });
  }

  function saveSettingsPatch(patch, okMsg) {
    if (!S.hasHostBridge()) {
      if (okMsg) showToast(okMsg);
      return Promise.resolve({ ok: true });
    }
    return S.hostRequest('settings.save', patch).then(res => {
      if (res && res.ok === false) {
        const msg = (res.errors || []).map(e => `${e.key}: ${e.error}`).join('; ') || 'save failed';
        showToast((S.state.lang === 'zh' ? '保存失败：' : 'Save failed: ') + msg);
        return res;
      }
      if (res?.settings) applySettingsSnapshot(res.settings);
      if (okMsg) showToast(okMsg);
      return res || { ok: true };
    }).catch(err => {
      showToast((S.state.lang === 'zh' ? '保存失败：' : 'Save failed: ') + (err?.message || err));
      return { ok: false };
    });
  }

  function downloadCsvText(csvText, filename) {
    try {
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {}
  }

  function exportCsv() {
    const filename = `oh-my-alma-${S.state.range}.csv`;
    if (S.hasHostBridge()) {
      S.hostRequest('usage.exportCsv', buildFilterPayload()).then(res => {
        if (res?.csv) {
          downloadCsvText(res.csv, filename);
          showToast(S.state.lang === 'zh' ? `已导出 ${res.count || 0} 条 CSV` : `Exported ${res.count || 0} rows`);
        }
      }).catch(err => showToast(String(err)));
    } else {
      showToast(S.state.lang === 'zh' ? '请在 Alma 面板中导出 CSV' : 'Export available inside Alma panel');
    }
  }

  function openCustomPriceDialog() {
    const zh = S.state.lang === 'zh';
    const build = modelsMap => {
      let html = `<div class="price-edit-grid muted" style="font-weight:600"><span>Model</span><span style="text-align:right">In</span><span style="text-align:right">Out</span><span style="text-align:right">CR</span><span style="text-align:right">CW</span></div>`;
      Object.entries(modelsMap).forEach(([m, p]) => {
        const iv = p.input ?? p.in ?? 0, ov = p.output ?? p.out ?? 0, cr = p.cacheRead ?? p.cr ?? 0;
        const cw = typeof p.cacheWrite === 'object' ? (p.cacheWrite['5m'] ?? iv) : (p.cacheWrite ?? p.cw ?? iv);
        html += `<div class="price-edit-grid"><span class="mono" style="overflow:hidden;text-overflow:ellipsis">${S.escHtml(m)}</span>
          <input type="number" step="0.1" value="${iv}" data-pm="${S.escHtml(m)}" data-pk="input">
          <input type="number" step="0.1" value="${ov}" data-pm="${S.escHtml(m)}" data-pk="output">
          <input type="number" step="0.05" value="${cr}" data-pm="${S.escHtml(m)}" data-pk="cacheRead">
          <input type="number" step="0.1" value="${cw}" data-pm="${S.escHtml(m)}" data-pk="cacheWrite"></div>`;
      });
      html += `<div class="price-edit-grid" style="margin-top:8px;padding-top:6px;border-top:1px dashed var(--border)">
        <input type="text" id="newCustomModelName" placeholder="${zh ? '新增模型…' : 'New model…'}" style="text-align:left">
        <input type="number" step="0.1" id="newCustomIn" placeholder="In">
        <input type="number" step="0.1" id="newCustomOut" placeholder="Out">
        <input type="number" step="0.05" id="newCustomCr" placeholder="CR">
        <input type="number" step="0.1" id="newCustomCw" placeholder="CW">
      </div>`;
      openDialog({
        title: zh ? '自定义模型单价' : 'Custom Model Pricing',
        sub: zh ? '优先级：自定义 > Alma 宿主定价 > 在线同步 > 内置快照。' : 'Priority: Custom > Alma Host > Synced > Bundled.',
        bodyHtml: html,
        actions: [
          { label: S.t('closeBtn'), onClick: closeDialog },
          { label: zh ? '保存' : 'Save', primary: true, onClick: () => {
            const payload = {};
            document.querySelectorAll('#dialogBody input[data-pm]').forEach(inp => {
              const m = inp.dataset.pm;
              if (!payload[m]) payload[m] = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
              payload[m][inp.dataset.pk] = Math.max(0, Number(inp.value) || 0);
            });
            const nm = (document.getElementById('newCustomModelName')?.value || '').trim();
            if (nm) payload[nm] = {
              input: Math.max(0, Number(document.getElementById('newCustomIn')?.value) || 0),
              output: Math.max(0, Number(document.getElementById('newCustomOut')?.value) || 0),
              cacheRead: Math.max(0, Number(document.getElementById('newCustomCr')?.value) || 0),
              cacheWrite: Math.max(0, Number(document.getElementById('newCustomCw')?.value) || 0)
            };
            S.state.customPrices = { ...S.state.customPrices, ...payload };
            if (S.hasHostBridge()) {
              S.hostRequest('prices.saveCustom', { models: payload }).then(() => {
                closeDialog();
                showToast(zh ? '已保存自定义单价' : 'Custom prices saved');
                fetchReport();
              }).catch(err => showToast(String(err)));
            } else {
              closeDialog();
              showToast(zh ? '已保存' : 'Saved');
            }
          }}
        ]
      });
    };
    if (S.hasHostBridge()) {
      S.hostRequest('prices.getCustom').then(r => build({ ...S.state.customPrices, ...(r?.custom || {}) })).catch(() => build({ ...S.state.customPrices }));
    } else build({ ...S.state.customPrices });
  }

  function openPriceSyncDialog() {
    const zh = S.state.lang === 'zh';
    const showDiffs = diffs => {
      const body = diffs.length
        ? `<div style="display:flex;flex-direction:column;gap:6px;max-height:260px;overflow-y:auto">` +
          diffs.map((d, idx) => `<label style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:7px 9px;border-radius:8px;background:var(--surface-2);border:1px solid var(--border);font-size:11px">
            <span><input type="checkbox" data-sync-idx="${idx}" ${d.preChecked ? 'checked' : ''} style="margin-right:6px"><strong class="mono">${S.escHtml(d.model)}</strong> · $${d.next.input}/$${d.next.output}</span>
            <span class="mono" style="color:${d.agreed ? 'var(--ok)' : 'var(--warn)'}">${d.agreed ? 'OK' : `${d.jumpPct || 0}%`}</span>
          </label>`).join('') + `</div>`
        : `<div class="muted" style="padding:10px 0">${zh ? '价格已与在线数据源一致。' : 'Prices are up to date.'}</div>`;
      openDialog({
        title: zh ? '同步价格 (LiteLLM + models.dev)' : 'Sync Prices',
        sub: zh ? '双源一致且波动 <35% 自动勾选。' : 'Agreed rows (<35% jump) are pre-ticked.',
        bodyHtml: body,
        actions: [
          { label: zh ? '重置内置' : 'Reset', onClick: () => {
            if (S.hasHostBridge()) {
              S.hostRequest('prices.resetConfirm').then(r => {
                if (r?.cancelled) return;
                closeDialog();
                showToast(zh ? '已重置为内置价格' : 'Reset to bundled');
                fetchReport();
              }).catch(e => showToast(String(e)));
            } else closeDialog();
          }},
          { label: zh ? '应用勾选' : 'Apply', primary: true, onClick: () => {
            const selected = [];
            document.querySelectorAll('#dialogBody input[data-sync-idx]:checked').forEach(cb => {
              const d = diffs[Number(cb.dataset.syncIdx)];
              if (d) selected.push(d);
            });
            if (!selected.length) { closeDialog(); return; }
            if (S.hasHostBridge()) {
              S.hostRequest('prices.apply', { selected }).then(() => { closeDialog(); showToast(zh ? `已更新 ${selected.length} 条价格` : `Applied ${selected.length}`); fetchReport(); }).catch(e => showToast(String(e)));
            } else closeDialog();
          }}
        ]
      });
    };
    if (S.hasHostBridge()) {
      openDialog({ title: zh ? '同步价格' : 'Sync Prices', sub: S.t('loading'), bodyHtml: '', actions: [{ label: S.t('closeBtn'), onClick: closeDialog }] });
      S.hostRequest('prices.syncPreview').then(r => showDiffs(r?.diffs || [])).catch(e => { closeDialog(); showToast(String(e)); });
    } else showDiffs([]);
  }

  function openFuzzyBindDialog(rawModel) {
    const zh = S.state.lang === 'zh';
    if (!rawModel || rawModel === 'unknown') return openCustomPriceDialog();
    if (S.hasHostBridge()) {
      S.hostRequest('prices.pickAlias', { rawModel }).then(res => {
        if (res?.ok) {
          showToast(zh ? `已绑定到 ${res.target}` : `Bound to ${res.target}`);
          fetchReport();
        }
      }).catch(() => openCustomPriceDialog());
      return;
    }
    openCustomPriceDialog();
  }

  function wireStaticIconsAndEvents() {
    document.getElementById('brandMark').innerHTML = IC.UI_SVG.brand;
    document.getElementById('refBtn').innerHTML = IC.UI_SVG.refresh;
    document.getElementById('wideBtn').innerHTML = IC.UI_SVG.wide;
    document.getElementById('gearBtn').innerHTML = IC.UI_SVG.gear;
    document.querySelectorAll('.js-ico-close').forEach(el => { el.innerHTML = IC.UI_SVG.close; });
    document.querySelectorAll('.js-ico-kpi, .js-ico-sec').forEach(el => {
      const k = el.dataset.ico;
      if (k && IC.UI_SVG[k]) el.innerHTML = IC.UI_SVG[k];
    });

    document.getElementById('refSel')?.addEventListener('change', e => viewCallbacks.onSetRefreshSec(Number(e.target.value)));
    document.getElementById('refBtn')?.addEventListener('click', () => {
      if (S.hasHostBridge()) fetchReport({ forceScan: true });
      else showToast(S.state.lang === 'zh' ? '请在 Alma 面板中刷新' : 'Refresh inside Alma panel');
    });
    document.getElementById('wideBtn')?.addEventListener('click', () => {
      S.state.wideMode = !S.state.wideMode;
      S.saveUiState();
      syncChromeControls();
    });
    document.getElementById('gearBtn')?.addEventListener('click', () => openDrawer('settings'));
    document.getElementById('kpiCostCard')?.addEventListener('click', () => openDrawer('insights'));
    document.getElementById('btnOpenInsights')?.addEventListener('click', e => { e.stopPropagation(); openDrawer('insights'); });
    document.getElementById('exportCsvBtn')?.addEventListener('click', exportCsv);

    // 抽屉关闭
    document.querySelectorAll('.js-close-drawer').forEach(btn => btn.addEventListener('click', closeDrawers));
    document.querySelectorAll('.drawer-mask').forEach(mask => {
      mask.addEventListener('click', e => { if (e.target === mask) closeDrawers(); });
    });
    document.getElementById('dialogOverlay')?.addEventListener('click', e => {
      if (e.target.id === 'dialogOverlay') closeDialog();
    });

    // 主 2-Tab 切换
    document.querySelectorAll('#viewTabs button').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // 实时页内部分段（速率 / 请求明细）与字号调节
    document.querySelectorAll('#monSubTabs button').forEach(btn => {
      btn.addEventListener('click', () => setMonitorSubTab(btn.dataset.sub));
    });
    document.querySelectorAll('#fontScaleTabs button').forEach(btn => {
      btn.addEventListener('click', () => {
        S.state.fontScale = Number(btn.dataset.fs) || 1;
        S.saveUiState();
        syncChromeControls();
      });
    });

    // 日期范围
    document.querySelectorAll('#rangeSeg button').forEach(btn => {
      btn.addEventListener('click', () => {
        S.state.range = btn.dataset.range;
        S.saveUiState();
        syncChromeControls();
        if (S.state.range !== 'custom') {
          if (S.hasHostBridge()) fetchReport();
          else renderActive();
        }
      });
    });
    document.getElementById('btnApplyCustomDate')?.addEventListener('click', () => {
      const s = document.getElementById('dateStart')?.value || '';
      const e = document.getElementById('dateEnd')?.value || '';
      if (!s || !e) return;
      S.state.customStart = s;
      S.state.customEnd = e;
      S.state.range = 'custom';
      S.saveUiState();
      if (S.hasHostBridge()) fetchReport();
      else renderActive();
    });

    // 统一筛选弹出层
    const filterBtn = document.getElementById('filterBtn');
    const filterPop = document.getElementById('filterPopover');
    filterBtn?.addEventListener('click', e => {
      e.stopPropagation();
      const willOpen = !filterPop.classList.contains('open');
      filterPop.classList.toggle('open', willOpen);
      if (willOpen) V.renderFilterPopover(viewCallbacks);
    });
    document.addEventListener('click', e => {
      if (filterPop && filterPop.classList.contains('open') && !e.target.closest('.filter-wrap')) {
        filterPop.classList.remove('open');
      }
    });
    document.getElementById('chkWorktreeOnly')?.addEventListener('change', e => { S.state.worktreeOnly = e.target.checked; viewCallbacks.onFilterChange(); });
    document.getElementById('chkNoCache')?.addEventListener('change', e => { S.state.noCache = e.target.checked; viewCallbacks.onFilterChange(); });
    document.getElementById('selProvider')?.addEventListener('change', e => { S.state.provider = e.target.value; viewCallbacks.onFilterChange(); });
    document.getElementById('modelSearchInp')?.addEventListener('input', e => {
      S.state.modelSearch = e.target.value;
      V.renderFilterPopover(viewCallbacks);
    });
    document.getElementById('btnResetFilters')?.addEventListener('click', () => {
      S.state.worktreeOnly = false;
      S.state.noCache = false;
      S.state.provider = 'all';
      S.state.machine = 'all';
      S.state.projectFilter = '';
      S.state.sessionFilter = '';
      S.state.modelSearch = '';
      S.state.selectedModels.clear();
      viewCallbacks.onFilterChange();
    });

    // 趋势图指标与分组切换
    document.querySelectorAll('#chartMetricTabs button').forEach(btn => {
      btn.addEventListener('click', () => {
        S.state.chartMetric = btn.dataset.metric;
        S.saveUiState();
        syncChromeControls();
        V.renderOverview(viewCallbacks);
      });
    });
    document.querySelectorAll('#chartGroupTabs button').forEach(btn => {
      btn.addEventListener('click', () => {
        S.state.chartGroup = btn.dataset.group;
        S.state.hiddenTrendSeries.clear();
        S.saveUiState();
        syncChromeControls();
        V.renderOverview(viewCallbacks);
      });
    });

    // 4-Tab 排行切换
    document.querySelectorAll('#rankTabs button').forEach(btn => {
      btn.addEventListener('click', () => {
        S.state.rankMode = btn.dataset.rank;
        S.saveUiState();
        syncChromeControls();
        V.renderOverview(viewCallbacks);
      });
    });
  }

  async function init() {
    if (window.OhMyAlma?.ready) {
      try { await window.OhMyAlma.ready; } catch {}
    }
    S.applySavedOrHostTheme();
    S.restoreUiState();
    wireStaticIconsAndEvents();
    renderActive();

    if (S.hasHostBridge()) {
      fetchReport({ forceScan: false });
      S.hostOn('usage.changed', () => fetchReport());
      S.hostOn('settings.changed', s => {
        applySettingsSnapshot(s);
        fetchReport();
      });
      S.hostOn('alma.copy.text', p => {
        if (!p?.text) return;
        copyText(p.text).then(ok => {
          if (p.copyId) {
            window.OhMyAlma?.postRaw?.({ type: 'copy:ack', copyId: p.copyId, ok });
          }
        });
      });
      S.hostOn('alma.theme.changed', t => {
        if (t?.colorScheme) document.documentElement.classList.toggle('dark', t.colorScheme === 'dark');
        else S.applySavedOrHostTheme();
        renderActive();
      });
      S.hostOn('telemetry.snapshot', snap => {
        if (snap?.bars) {
          S.state.monitor.liveSnap = snap;
          V.renderHeaderStatus();
          if (S.state.tab === 'monitor' && S.state.monitorSubTab === 'rate') V.renderMonitorView(viewCallbacks);
        }
      });
      if (S.state.tab === 'monitor' && S.state.monitorSubTab === 'rate') {
        attachMonitorLease();
        _monRenewTimer = setInterval(attachMonitorLease, 45_000);
      }
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
