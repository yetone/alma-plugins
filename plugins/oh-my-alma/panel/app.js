/* OhMyAlma — Main Controller, Lazy Scheduler, RPC & Event Wiring */
(function () {
  const S = window.OMT_STATE;
  const IC = window.OMT_ICONS;
  const V = window.OMT_VIEWS;

  let _reportSeq = 0;
  let _reportInFlight = false;
  let _monRenewTimer = null;
  let _toastTimer = null;
  let _herdrTurnsSeq = 0;
  let _switchTimer = null;
  let _greenStatusSeq = 0;
  let _greenCfgSaving = false;
  let _wdPollTimer = null;
  let _wdSeq = 0;
  const WD_POLL_MS = 15000;

  function endSwitchSkeleton() {
    clearTimeout(_switchTimer);
    _switchTimer = null;
    S.state.isSwitching = false;
  }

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
    document.body.classList.toggle('is-modes-tab', st.tab === 'modes');
    document.getElementById('wideBtn')?.classList.toggle('active', Boolean(st.wideMode));
    document.querySelectorAll('#setFontScaleTabs button').forEach(b => b.classList.toggle('active', Number(b.dataset.fs) === fs));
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
          if (res.openedThread) {
            showToast(zh ? `已跳转到 Alma 会话 · ${res.workspaceName || res.threadId}` : `Opened Alma thread · ${res.workspaceName || res.threadId}`);
          } else if (res.openedExternal) {
            showToast(zh ? `已在访达打开 · ${res.workspaceName || res.cwd}` : `Opened · ${res.workspaceName || res.cwd}`);
          } else if (res.copiedOnly && res.cwd) {
            copyText(res.cwd);
            const why = res.reason ? (zh ? `未跳转：${res.reason} · ` : `Not opened: ${res.reason} · `) : '';
            showToast(zh ? `${why}已复制路径 · ${res.workspaceName || res.cwd}` : `${why}Copied path · ${res.workspaceName || res.cwd}`);
          } else {
            showToast(res?.reason || (zh ? '无法打开对应工作目录' : 'Cannot open workspace'));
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
      const stepCtx = Number(r.contextTokens || 0);
      const cumIn = Number(r.cumulativeTokens || (Number(r.inputTokens || 0) + Number(r.cacheReadTokens || 0) + Number(r.cacheWriteTokens || 0)));
      const ctxHtml = stepCtx > 0 && Math.abs(stepCtx - cumIn) > 1000
        ? kv(zh ? '单步上下文' : 'Step Context', S.fmtCompactTok(stepCtx)) +
          kv(zh ? '整轮累计输入' : 'Turn Cumulative In', S.fmtCompactTok(cumIn))
        : kv(zh ? '上下文水位' : 'Context', `${r.ctxK}k`);
      openDialog({
        title: zh ? '请求详情' : 'Request Detail',
        sub: new Date(r.ts || Date.now()).toLocaleString(zh ? 'zh-CN' : 'en-US'),
        bodyHtml: tagsHtml +
          kv(zh ? '来源' : 'Source', `<span class="mini-b" style="--c:${brand.color};display:inline-flex;vertical-align:middle;margin-right:4px">${brand.svg}</span>${S.escHtml(r.source)}`) +
          kv(zh ? '模型' : 'Model', S.escHtml(r.model)) +
          kv(zh ? '项目 · 会话' : 'Project · Sess', projHtml) +
          kv(zh ? '输入 / 缓存读 / 写' : 'In / CR / CW', `${S.fmtCompactTok(r.inputTokens)} / ${S.fmtCompactTok(r.cacheReadTokens)} / ${S.fmtCompactTok(r.cacheWriteTokens)}`) +
          kv(zh ? '输出 / 思考' : 'Out / Think', `${S.fmtCompactTok(r.outputTokens)} / ${S.fmtCompactTok(r.thinkingTokens)}`) +
          ctxHtml +
          kv(zh ? '缓存命中率' : 'Cache Hit', `${r.hit}%`) +
          kv(zh ? '首字 / 总耗时' : 'TTFT / Dur', `${fmtSec(r.ttftMs)} / ${fmtSec(r.durationMs)}`) +
          kv(zh ? '速度' : 'Speed', r.speed ? `${Math.round(r.speed)} tok/s` : '—') +
          kv(zh ? '预估费用' : 'Est. Cost', r.unpriced ? `<span class="ptag-no">${zh ? '未定价' : 'unpriced'}</span>` : S.fmtMoney(r.usd)) +
          kv(zh ? '状态' : 'Status', stHtml),
        actions: [
          {
            label: zh ? '打开工作目录' : 'Open Folder',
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
      S.state.monitor.herdrTurns = null;
      S.state.monitor.herdrExpanded = new Set();
      S.saveUiState();
      if (S.hasHostBridge()) {
        S.hostRequest('telemetry.select', { sessionId: sid }).then(snap => {
          if (snap?.bars) {
            S.state.monitor.liveSnap = snap;
            ensureHerdrTurns(true);
            if (S.state.tab === 'monitor') V.renderMonitorView(viewCallbacks);
          }
        }).catch(() => {});
      } else {
        V.renderMonitorView(viewCallbacks);
      }
    },
    onOpenHerdrTurns: () => setMonitorSubTab('requests'),
    onSetHerdrRawMode: raw => {
      S.state.monitor.monRawMode = Boolean(raw);
      S.saveUiState();
      V.renderMonitorView(viewCallbacks);
    },
    onToggleHerdrTurn: tid => {
      const set = S.state.monitor.herdrExpanded;
      if (set.has(tid)) set.delete(tid);
      else set.add(tid);
      V.renderMonitorView(viewCallbacks);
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
    onOpenPriceSync: () => openPriceSyncDialog(),
    onToggleGreen: enabled => toggleGreenMode(enabled),
    onOpenGreenConfig: () => openGreenConfigDialog(),
    onToggleWatchdog: enabled => toggleWatchdog(enabled),
    onRunWatchdog: () => runWatchdogNow(),
    onOpenWatchdogLog: () => openWatchdogLog(),
    onOpenWatchdogConfig: () => openWatchdogConfigDialog()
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
    } else if (S.state.tab === 'modes') {
      V.renderModesView(viewCallbacks);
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

  function herdrTarget(snap) {
    const st = S.state;
    const sid = st.monitor.sessionId || 'auto';
    let eff = null;
    if (sid === 'auto') eff = snap?.detectedSession || null;
    else if (sid !== 'all') eff = (snap?.sessions || []).find(s => s.sessionId === sid) || null;
    if (eff?.kind !== 'herdr') return null;
    return { paneId: eff.paneId || '', sessionId: eff.sessionId || '', key: eff.paneId || eff.sessionId };
  }

  function ensureHerdrTurns(force = false) {
    if (!S.hasHostBridge()) return;
    const st = S.state;
    const target = herdrTarget(st.monitor.liveSnap);
    if (!target) {
      if (st.monitor.herdrTurns) st.monitor.herdrTurns = null;
      return;
    }
    if (!force && st.monitor.herdrTurns?.key === target.key) return;
    const seq = ++_herdrTurnsSeq;
    st.monitor.herdrTurnsLoading = true;
    if (st.tab === 'monitor') V.renderMonitorView(viewCallbacks);
    S.hostRequest('herdr.turns', { paneId: target.paneId, sessionId: target.sessionId, limit: 50 }).then(res => {
      if (seq !== _herdrTurnsSeq || !res?.ok) return;
      st.monitor.herdrTurns = { key: target.key, turns: res.turns || [], totals: res.totals || {}, session: res.session };
      st.monitor.herdrExpanded = new Set(res.turns?.[0]?.id ? [res.turns[0].id] : []);
    }).catch(() => {}).finally(() => {
      if (seq !== _herdrTurnsSeq) return;
      st.monitor.herdrTurnsLoading = false;
      if (st.tab === 'monitor') V.renderMonitorView(viewCallbacks);
    });
  }

  function attachMonitorLease() {
    if (!S.hasHostBridge()) return;
    S.hostRequest('telemetry.attach', { sessionId: S.state.monitor.sessionId }).then(snap => {
      if (snap?.bars) {
        S.state.monitor.liveSnap = snap;
        V.renderHeaderStatus();
        ensureHerdrTurns();
        if (S.state.tab === 'monitor') V.renderMonitorView(viewCallbacks);
      }
    }).catch(() => {});
  }

  function switchTab(rawTab, skipSave) {
    const mapped = S.normalizeTab(rawTab);
    S.state.tab = mapped.tab;
    if (mapped.sub) S.state.monitorSubTab = mapped.sub;
    document.getElementById('filterPopover')?.classList.remove('open');
    if (S.state.tab === 'monitor') {
      attachMonitorLease();
      clearMonRenewTimer();
      if (S.state.monitorSubTab === 'rate') _monRenewTimer = setInterval(attachMonitorLease, 45_000);
    } else {
      clearMonRenewTimer();
      if (S.hasHostBridge()) S.hostRequest('telemetry.detach').catch(() => {});
    }
    if (!skipSave) S.saveUiState();
    renderActive();
    if (S.state.tab === 'modes') {
      refreshGreenStatus();
      startWatchdogPolling();
    } else {
      stopWatchdogPolling();
    }
  }

  function setMonitorSubTab(sub) {
    S.state.monitorSubTab = sub === 'requests' ? 'requests' : 'rate';
    S.saveUiState();
    if (S.state.tab === 'monitor') {
      if (S.state.monitorSubTab === 'rate') {
        attachMonitorLease();
        clearMonRenewTimer();
        _monRenewTimer = setInterval(attachMonitorLease, 45_000);
      } else {
        clearMonRenewTimer();
        if (!S.state.monitor.liveSnap) attachMonitorLease();
        else ensureHerdrTurns();
      }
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
    if (!opts.auto && S.state.liveReport) {
      clearTimeout(_switchTimer);
      _switchTimer = setTimeout(() => {
        _switchTimer = null;
        S.state.isSwitching = true;
        renderActive();
      }, 120);
    }
    const query = buildFilterPayload(opts.forceScan ? { forceScan: true } : {});
    return S.hostRequest('usage.report', query).then(res => {
      if (seq !== _reportSeq) return null;
      endSwitchSkeleton();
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
        endSwitchSkeleton();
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
      html += `<div class="price-edit-grid" style="margin-top:8px;padding-top:6px;border-top:1px solid var(--border)">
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

  function greenErrText(res) {
    if (res?.busy) return S.t('greenBusyOther');
    if (res?.error === 'config_corrupted') return S.t('greenConfigCorrupt') + (res?.detail ? ` (${res.detail})` : '');
    if (res?.error === 'config_write_failed') return S.t('greenWriteFail') + (res?.detail || '');
    if (Array.isArray(res?.errors) && res.errors.length) {
      return res.errors.map(e => e?.slug ? `${e.slug}: ${e?.error || ''}` : `${e?.step || 'error'}: ${e?.error || ''}`).join('; ');
    }
    if (res?.error) return String(res.error);
    return S.t('greenOpFail');
  }

  function renderModesOnly() {
    if (S.state.tab === 'modes') V.renderModesView(viewCallbacks);
  }

  // 读取 green.status 并写入 st.green.data / error，随后重渲染模式页
  function refreshGreenStatus(opts = {}) {
    if (!S.hasHostBridge()) return Promise.resolve(null);
    const g = S.state.green;
    const seq = ++_greenStatusSeq;
    const keepErr = opts.keepError ? (g.error || '') : '';
    g.loading = true;
    renderModesOnly();
    return S.hostRequest('green.status').then(res => {
      if (seq !== _greenStatusSeq) return null;
      if (res?.busy || (res && res.ok === false)) {
        g.error = greenErrText(res);
      } else if (res && typeof res === 'object') {
        g.data = res;
        const partialErr = Array.isArray(res.errors) && res.errors.length ? greenErrText({ errors: res.errors }) : '';
        g.error = keepErr || partialErr;
      } else {
        g.error = S.t('greenStatusLoadFail') + (S.state.lang === 'zh' ? '空响应' : 'empty response');
      }
      return g.data;
    }).catch(err => {
      if (seq !== _greenStatusSeq) return null;
      g.error = S.t('greenStatusLoadFail') + (err?.message || String(err));
      return null;
    }).finally(() => {
      if (seq !== _greenStatusSeq) return;
      g.loading = false;
      renderModesOnly();
    });
  }

  function toggleGreenMode(enabled) {
    const st = S.state;
    if (!S.hasHostBridge()) { showToast(S.t('greenBridgeRequired')); return; }
    if (st.green.busy) return;
    st.green.busy = true;
    st.green.error = '';
    renderModesOnly();
    S.hostRequest('green.toggle', { enabled: Boolean(enabled) }).then(res => {
      if (res?.busy || (res && res.ok === false)) {
        const msg = greenErrText(res);
        st.green.error = msg;
        showToast(S.t('greenToggleFail') + msg);
      } else {
        st.green.error = '';
        showToast(enabled ? S.t('greenToggleOnOk') : S.t('greenToggleOffOk'));
      }
    }).catch(err => {
      const msg = err?.message || String(err);
      st.green.error = msg;
      showToast(S.t('greenToggleFail') + msg);
    }).finally(() => {
      st.green.busy = false;
      // 回读 green.status，刷新每个 bot 的实际模型列表；保留本次切换错误提示
      refreshGreenStatus({ keepError: true });
    });
  }

  // ===== 定时巡检（room-watchdog 内嵌调度器）=====
  function refreshWatchdogStatus() {
    if (!S.hasHostBridge()) return Promise.resolve(null);
    const wd = S.state.watchdog;
    const seq = ++_wdSeq;
    wd.loading = true;
    return S.hostRequest('watchdog.status').then(res => {
      if (seq !== _wdSeq) return null;
      if (res && typeof res === 'object' && res.ok !== false) {
        wd.data = res;
        wd.error = '';
      } else if (res && typeof res === 'object' && res.ok === false) {
        wd.error = String(res.error || S.t('greenOpFail'));
      }
      return wd.data;
    }).catch(err => {
      if (seq !== _wdSeq) return null;
      wd.error = S.t('wdStatusFail') + (err?.message || String(err));
      return null;
    }).finally(() => {
      if (seq !== _wdSeq) return;
      wd.loading = false;
      renderModesOnly();
    });
  }

  function startWatchdogPolling() {
    stopWatchdogPolling();
    if (!S.hasHostBridge()) return;
    refreshWatchdogStatus();
    _wdPollTimer = setInterval(refreshWatchdogStatus, WD_POLL_MS);
    _wdPollTimer?.unref?.();
  }

  function stopWatchdogPolling() {
    if (_wdPollTimer) { clearInterval(_wdPollTimer); _wdPollTimer = null; }
  }

  function toggleWatchdog(enabled) {
    const wd = S.state.watchdog;
    if (!S.hasHostBridge()) return;
    if (wd.busy) return;
    wd.busy = true;
    wd.error = '';
    renderModesOnly();
    S.hostRequest('watchdog.toggle', { enabled: Boolean(enabled) }).then(res => {
      if (!res || res.ok === false) {
        const msg = res?.error ? String(res.error) : S.t('greenOpFail');
        wd.error = msg;
        showToast(S.t('wdToggleFail') + msg);
      } else {
        if (res.status) wd.data = res.status;
        showToast(enabled ? S.t('wdToggleOnOk') : S.t('wdToggleOffOk'));
      }
    }).catch(err => {
      const msg = err?.message || String(err);
      wd.error = msg;
      showToast(S.t('wdToggleFail') + msg);
    }).finally(() => {
      wd.busy = false;
      renderModesOnly();
    });
  }

  function runWatchdogNow() {
    const wd = S.state.watchdog;
    if (!S.hasHostBridge()) return;
    if (wd.acting || wd.busy) return;
    wd.acting = true;
    wd.error = '';
    renderModesOnly();
    S.hostRequest('watchdog.runNow').then(res => {
      if (!res || res.ok === false) {
        const msg = res?.error ? String(res.error) : S.t('greenOpFail');
        wd.error = msg;
        showToast(S.t('wdRunFail') + msg);
      } else {
        if (res.status) wd.data = res.status;
        showToast(S.t('wdRunOk'));
      }
    }).catch(err => {
      const msg = err?.message || String(err);
      wd.error = msg;
      showToast(S.t('wdRunFail') + msg);
    }).finally(() => {
      wd.acting = false;
      renderModesOnly();
    });
  }

  function openWatchdogLog() {
    if (!S.hasHostBridge()) return;
    S.hostRequest('watchdog.openLog').then(res => {
      if (!res || res.ok === false) showToast(S.t('wdOpenLogFail') + (res?.error || ''));
    }).catch(err => showToast(S.t('wdOpenLogFail') + (err?.message || String(err))));
  }

  // 巡检设置：4 个数值字段（分钟类在 UI 换算为分钟）+ 房间多选列表（默认全部群聊房间）+ 巡检范围 scopeRoots
  const WD_CFG_FIELDS = [
    { key: 'intervalSec', id: 'wdCfgInterval', min: 30, max: 3600, scale: 1, def: 120, step: 10, labelKey: 'wdCfgInterval', unitKey: 'wdCfgUnitSec' },
    { key: 'silenceSec', id: 'wdCfgSilence', min: 1, max: 1440, scale: 60, def: 12, step: 1, labelKey: 'wdCfgSilence', unitKey: 'wdCfgUnitMin' },
    { key: 'cooldownSec', id: 'wdCfgCooldown', min: 0, max: 1440, scale: 60, def: 30, step: 1, labelKey: 'wdCfgCooldown', unitKey: 'wdCfgUnitMin' },
    { key: 'maxWakes', id: 'wdCfgMaxWakes', min: 1, max: 10, scale: 1, def: 2, step: 1, labelKey: 'wdCfgMaxWakes', unitKey: 'wdCfgUnitTimes' }
  ];
  const WD_ROOM_RE = /^[A-Za-z0-9_-]{6,64}$/;
  const WD_SCOPE_ABS_RE = /^(\/|[A-Za-z]:[\\/])/;

  function openWatchdogConfigDialog() {
    if (!S.hasHostBridge()) { showToast(S.t('greenBridgeRequired')); return; }

    const build = raw => {
      const cur = {
        enabled: raw?.enabled !== false,
        intervalSec: Number(raw?.intervalSec) || 120,
        silenceSec: Number(raw?.silenceSec) || 720,
        cooldownSec: Number.isFinite(Number(raw?.cooldownSec)) ? Number(raw.cooldownSec) : 1800,
        maxWakes: Number(raw?.maxWakes) || 2,
        scopeRoots: Array.isArray(raw?.scopeRoots) ? raw.scopeRoots.filter(x => typeof x === 'string') : [],
        rooms: Array.isArray(raw?.rooms) ? raw.rooms.filter(x => typeof x === 'string' && WD_ROOM_RE.test(x)) : [],
        reportGuard: raw?.reportGuard === true
      };
      const allRooms = cur.rooms.length === 0;
      const selected = new Set(cur.rooms);
      let roomList = Array.isArray(S.state.watchdog?.rooms) ? S.state.watchdog.rooms : null;

      const rowsHtml = WD_CFG_FIELDS.map(f => {
        const uiVal = Math.round(cur[f.key] / f.scale);
        return `<div class="green-cfg-row" data-wd-field="${f.key}">` +
          `<div class="green-cfg-row-hd">` +
            `<span>${S.escHtml(S.t(f.labelKey))}</span>` +
            `<span class="wd-cfg-err" data-wd-err="${f.key}" hidden></span>` +
          `</div>` +
          `<div class="green-cfg-num-wrap">` +
            `<input type="number" class="green-cfg-num" id="${f.id}" min="${f.min}" max="${f.max}" step="${f.step}" value="${uiVal}" inputmode="numeric">` +
            `<span class="green-cfg-num-unit">${S.escHtml(S.t(f.unitKey))}</span>` +
            `<span class="green-cfg-num-unit">${f.min}–${f.max}</span>` +
          `</div>` +
        `</div>`;
      }).join('');

      const roomRow =
        `<div class="green-cfg-row" data-wd-field="rooms">` +
          `<div class="green-cfg-row-hd">` +
            `<span>${S.escHtml(S.t('wdCfgRoom'))}</span>` +
            `<span class="wd-cfg-err" data-wd-err="rooms" hidden></span>` +
            `<span class="wd-room-tools" id="wdCfgRoomsTools" hidden>` +
              `<button type="button" class="btn btn-sm" id="wdCfgRoomsSelAll">${S.escHtml(S.t('wdCfgRoomsSelAll'))}</button>` +
              `<button type="button" class="btn btn-sm" id="wdCfgRoomsClear">${S.escHtml(S.t('wdCfgRoomsClear'))}</button>` +
            `</span>` +
          `</div>` +
          `<label class="wd-room-item wd-room-all" for="wdCfgRoomsAll">` +
            `<input type="checkbox" id="wdCfgRoomsAll"${allRooms ? ' checked' : ''}>` +
            `<span class="wd-room-name">${S.escHtml(S.t('wdCfgRoomsAll'))}</span>` +
            `<span class="wd-room-meta">${S.escHtml(S.t('wdCfgRoomsAllMeta'))}</span>` +
          `</label>` +
          `<div class="wd-room-list" id="wdCfgRoomList" hidden></div>` +
          `<div class="wd-room-note" id="wdCfgRoomsLoading" hidden>${S.escHtml(S.t('wdCfgRoomsLoading'))}</div>` +
          `<div class="wd-room-note" id="wdCfgRoomsEmpty" hidden>${S.escHtml(S.t('wdCfgRoomsEmpty'))}</div>` +
          `<div class="wd-room-note is-err" id="wdCfgRoomsErr" hidden>` +
            `${S.escHtml(S.t('wdCfgRoomsErr'))}<span id="wdCfgRoomsErrMsg"></span>` +
            `<button type="button" class="btn btn-sm" id="wdCfgRoomsRetry">${S.escHtml(S.t('wdCfgRoomsRetry'))}</button>` +
          `</div>` +
        `</div>`;

      const scopeRow =
        `<div class="green-cfg-row" data-wd-field="scopeRoots">` +
          `<div class="green-cfg-row-hd">` +
            `<span>${S.escHtml(S.t('wdCfgScopeRoots'))}</span>` +
            `<span class="wd-cfg-err" data-wd-err="scopeRoots" hidden></span>` +
          `</div>` +
          `<textarea class="green-cfg-txt" id="wdCfgScopeRoots" rows="2" spellcheck="false" autocomplete="off">${S.escHtml(cur.scopeRoots.join('\n'))}</textarea>` +
          `<div class="green-cfg-num-unit">${S.escHtml(S.t('wdCfgScopeRootsHint'))}</div>` +
        `</div>`;

      const reportGuardRow =
        `<div class="green-cfg-row" data-wd-field="reportGuard">` +
          `<label class="wd-room-item" for="wdCfgReportGuard">` +
            `<input type="checkbox" id="wdCfgReportGuard"${cur.reportGuard ? ' checked' : ''}>` +
            `<span class="wd-room-name">${S.escHtml(S.t('wdCfgReportGuard'))}</span>` +
          `</label>` +
        `</div>`;

      const bodyHtml =
        `<div id="wdCfgErr" class="green-notice is-err" hidden style="margin-bottom:8px"></div>` +
        `<div class="green-cfg-list">${rowsHtml}${roomRow}${scopeRow}${reportGuardRow}</div>`;

      const collect = () => {
        const errors = {};
        const cfg = { enabled: cur.enabled };
        WD_CFG_FIELDS.forEach(f => {
          const el = document.getElementById(f.id);
          const rawStr = String(el?.value ?? '').trim();
          const n = Number(rawStr);
          if (rawStr === '' || !Number.isFinite(n) || !Number.isInteger(n)) {
            errors[f.key] = S.t('wdCfgErrInt');
            return;
          }
          if (n < f.min || n > f.max) {
            errors[f.key] = `${S.t('wdCfgErrRange')} ${f.min}–${f.max}`;
            return;
          }
          cfg[f.key] = n * f.scale;
        });
        const allEl = document.getElementById('wdCfgRoomsAll');
        const isAll = allEl ? Boolean(allEl.checked) : true;
        if (isAll) {
          cfg.rooms = [];
        } else {
          let rooms = [];
          try {
            const boxes = Array.from(document.querySelectorAll('#wdCfgRoomList .wd-room-cb:checked') || []);
            rooms = boxes.map(b => String(b.value || '')).filter(v => WD_ROOM_RE.test(v));
          } catch {}
          if (rooms.length === 0) rooms = [...selected].filter(v => WD_ROOM_RE.test(v));
          if (rooms.length === 0) errors.rooms = S.t('wdCfgRoomsNeed');
          else cfg.rooms = rooms;
        }
        const scopeEl = document.getElementById('wdCfgScopeRoots');
        const scopeLines = String(scopeEl?.value ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        const scopeBad = scopeLines.filter(s => !WD_SCOPE_ABS_RE.test(s));
        if (scopeBad.length > 0) errors.scopeRoots = S.t('wdCfgScopeErr');
        else cfg.scopeRoots = scopeLines;
        cfg.reportGuard = Boolean(document.getElementById('wdCfgReportGuard')?.checked);
        return { ok: Object.keys(errors).length === 0, cfg, errors };
      };

      const refresh = () => {
        const res = collect();
        [...WD_CFG_FIELDS, { key: 'rooms', id: 'wdCfgRoomsAll' }, { key: 'scopeRoots', id: 'wdCfgScopeRoots' }].forEach(f => {
          const msg = res.errors[f.key] || '';
          const errEl = document.querySelector(`#dialogBody [data-wd-err="${f.key}"]`);
          if (errEl) {
            errEl.textContent = msg;
            errEl.hidden = !msg;
          }
          const inp = document.getElementById(f.id);
          if (inp?.classList && f.key !== 'rooms') inp.classList.toggle('is-invalid', Boolean(msg));
        });
        const saveBtn = document.querySelector('#dialogActions .btn-primary');
        if (saveBtn) saveBtn.disabled = !res.ok;
        return res;
      };

      const renderRoomList = list => {
        const listEl = document.getElementById('wdCfgRoomList');
        if (!listEl) return;
        const rows = (Array.isArray(list) ? list : []).map(r => {
          const id = String(r?.id || '');
          const checked = selected.has(id);
          const meta = String(S.t('wdCfgRoomsMembers')).replace('{n}', String(Number(r?.memberCount) || 0));
          return `<label class="wd-room-item${checked ? ' is-checked' : ''}" data-room-id="${S.escHtml(id)}">` +
            `<input type="checkbox" class="wd-room-cb" value="${S.escHtml(id)}"${checked ? ' checked' : ''}>` +
            `<span class="wd-room-name" title="${S.escHtml(String(r?.title || id))}">${S.escHtml(String(r?.title || id))}</span>` +
            `<span class="wd-room-meta">${S.escHtml(meta)}</span>` +
            (r?.paused ? `<span class="wd-room-tag">${S.escHtml(S.t('wdCfgRoomsPaused'))}</span>` : '') +
          `</label>`;
        }).join('');
        listEl.innerHTML = rows;
      };

      const showRoomsNote = (loading, empty, errMsg) => {
        const loadingEl = document.getElementById('wdCfgRoomsLoading');
        const emptyEl = document.getElementById('wdCfgRoomsEmpty');
        const errEl = document.getElementById('wdCfgRoomsErr');
        const errMsgEl = document.getElementById('wdCfgRoomsErrMsg');
        if (loadingEl) loadingEl.hidden = !loading;
        if (emptyEl) emptyEl.hidden = !empty;
        if (errEl) errEl.hidden = !errMsg;
        if (errMsgEl) errMsgEl.textContent = errMsg || '';
      };

      const applyAllMode = on => {
        const allEl = document.getElementById('wdCfgRoomsAll');
        if (allEl) allEl.checked = on;
        const listEl = document.getElementById('wdCfgRoomList');
        const toolsEl = document.getElementById('wdCfgRoomsTools');
        if (listEl) listEl.hidden = on;
        if (toolsEl) toolsEl.hidden = on;
        if (!on) loadRooms();
        refresh();
      };

      const loadRooms = () => {
        if (roomList) {
          renderRoomList(roomList);
          showRoomsNote(false, roomList.length === 0, '');
          refresh();
          return;
        }
        showRoomsNote(true, false, '');
        S.hostRequest('watchdog.rooms').then(res => {
          showRoomsNote(false, false, '');
          if (res && res.ok !== false && Array.isArray(res.rooms)) {
            roomList = res.rooms;
            if (S.state.watchdog) S.state.watchdog.rooms = res.rooms;
            renderRoomList(roomList);
            showRoomsNote(false, roomList.length === 0, '');
          } else {
            showRoomsNote(false, false, res?.error ? String(res.error) : S.t('greenOpFail'));
          }
          refresh();
        }).catch(err => {
          showRoomsNote(false, false, err?.message || String(err));
          refresh();
        });
      };

      let saving = false;
      const doSave = () => {
        if (saving) return;
        const res = refresh();
        if (!res.ok) return;
        const errBox = document.getElementById('wdCfgErr');
        if (errBox) { errBox.textContent = ''; errBox.hidden = true; }
        saving = true;
        document.querySelectorAll('#dialogActions button').forEach(b => { b.disabled = true; });
        S.hostRequest('watchdog.saveConfig', res.cfg).then(r => {
          if (!r || r.ok === false) {
            const msg = r?.error ? String(r.error) : S.t('greenOpFail');
            if (errBox) { errBox.textContent = msg; errBox.hidden = false; }
            showToast(S.t('wdCfgSaveFail') + msg);
            return;
          }
          if (S.state.watchdog?.data && r.config) S.state.watchdog.data.config = r.config;
          closeDialog();
          showToast(S.t('wdCfgSaveOk'));
          renderModesOnly();
        }).catch(err => {
          const msg = err?.message || String(err);
          if (errBox) { errBox.textContent = msg; errBox.hidden = false; }
          showToast(S.t('wdCfgSaveFail') + msg);
        }).finally(() => {
          saving = false;
          document.querySelectorAll('#dialogActions button').forEach(b => { b.disabled = false; });
          if (document.getElementById('dialogOverlay')?.classList.contains('open')) refresh();
        });
      };

      openDialog({
        title: S.t('wdCfgTitle'),
        sub: S.t('wdCfgSub'),
        bodyHtml,
        actions: [
          { label: S.t('closeBtn'), onClick: closeDialog },
          { label: S.t('wdCfgSave'), primary: true, onClick: doSave }
        ]
      });

      WD_CFG_FIELDS.forEach(f => {
        const inp = document.getElementById(f.id);
        inp?.addEventListener('input', refresh);
        inp?.addEventListener('change', refresh);
      });
      document.getElementById('wdCfgScopeRoots')?.addEventListener('input', refresh);

      const allCb = document.getElementById('wdCfgRoomsAll');
      if (allCb) {
        allCb.checked = allRooms;
        allCb.addEventListener('change', () => applyAllMode(Boolean(allCb.checked)));
      }
      const listEl = document.getElementById('wdCfgRoomList');
      if (listEl) {
        listEl.addEventListener('change', e => {
          const target = e?.target;
          const id = String(target?.value || '');
          if (!id) return;
          if (target.checked) selected.add(id); else selected.delete(id);
          const row = target?.closest?.('.wd-room-item');
          if (row?.classList) row.classList.toggle('is-checked', Boolean(target.checked));
          refresh();
        });
      }
      document.getElementById('wdCfgRoomsSelAll')?.addEventListener('click', () => {
        const list = Array.isArray(roomList) ? roomList : [];
        list.forEach(r => { if (r?.id) selected.add(String(r.id)); });
        renderRoomList(list);
        refresh();
      });
      document.getElementById('wdCfgRoomsClear')?.addEventListener('click', () => {
        selected.clear();
        renderRoomList(Array.isArray(roomList) ? roomList : []);
        refresh();
      });
      document.getElementById('wdCfgRoomsRetry')?.addEventListener('click', () => {
        roomList = null;
        loadRooms();
      });

      const toolsEl = document.getElementById('wdCfgRoomsTools');
      if (toolsEl) toolsEl.hidden = allRooms;
      if (listEl) listEl.hidden = allRooms;
      if (!allRooms) loadRooms();

      refresh();
    };

    const cur = S.state.watchdog?.data?.config;
    if (cur && typeof cur === 'object') {
      build(cur);
      return;
    }
    S.hostRequest('watchdog.status').then(res => {
      if (res && typeof res === 'object' && res.ok !== false) {
        if (S.state.watchdog) S.state.watchdog.data = res;
        build(res.config || null);
      } else {
        showToast(S.t('wdCfgLoadFail') + (res?.error ? String(res.error) : S.t('greenOpFail')));
      }
    }).catch(err => showToast(S.t('wdCfgLoadFail') + (err?.message || String(err))));
  }

  function openGreenConfigDialog() {
    const zh = S.state.lang === 'zh';
    if (!S.hasHostBridge()) { showToast(S.t('greenBridgeRequired')); return; }

    const build = data => {
      const rows = Array.isArray(data.botRows) ? data.botRows : [];
      // 列出全部 bot（含 @alma）：正常态模型需要反显，不再按 switchable 隐藏
      const list = rows;
      const catalog = Array.isArray(data.catalog) ? data.catalog : [];
      const byId = new Map();
      catalog.forEach(c => { if (c?.id) byId.set(String(c.id), c); });
      const botCfg = (data.config && data.config.green && data.config.green.bots && typeof data.config.green.bots === 'object')
        ? data.config.green.bots : {};
      const restoreCfg = (data.config && data.config.restore && data.config.restore.bots && typeof data.config.restore.bots === 'object')
        ? data.config.restore.bots : {};

      const levelsFor = (modelId, current) => {
        const hit = byId.get(String(modelId || ''));
        if (!hit) return current ? [current] : [];
        return Array.isArray(hit.reasoningLevels) ? hit.reasoningLevels : [];
      };
      const effortOptionsHtml = (modelId, current) => {
        const levels = levelsFor(modelId, current);
        const chosen = levels.includes(current) ? current : '';
        return `<option value="">${S.escHtml(S.t('greenEffortNone'))}</option>` +
          levels.map(l => `<option value="${S.escHtml(l)}"${l === chosen ? ' selected' : ''}>${S.escHtml(l)}</option>`).join('');
      };
      const modelOptionsHtml = selected => {
        let html = `<option value="">${S.escHtml(S.t('greenInheritTool'))}</option>`;
        const groups = new Map();
        catalog.forEach(c => {
          const key = String(c.providerName || c.providerId || '');
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(c);
        });
        for (const [prov, items] of groups) {
          html += `<optgroup label="${S.escHtml(prov)}">` + items.map(c =>
            `<option value="${S.escHtml(c.id)}"${c.id === selected ? ' selected' : ''}>${S.escHtml(c.label || c.modelId || c.id)}${c.modelId && c.label && c.label !== c.modelId ? ` · ${S.escHtml(c.modelId)}` : ''}</option>`
          ).join('') + `</optgroup>`;
        }
        if (selected && !byId.has(selected)) html += `<option value="${S.escHtml(selected)}" selected>${S.escHtml(selected)}</option>`;
        return html;
      };

      const rowsHtml = list.map(row => {
        const slug = String(row.slug || '');
        const entry = (botCfg[slug] && typeof botCfg[slug] === 'object') ? botCfg[slug] : {};
        const modelSel = String(entry.model || '');
        const effortSel = typeof entry.reasoningEffort === 'string' ? entry.reasoningEffort : '';
        const levels = levelsFor(modelSel, effortSel);

        const restoreEntry = (restoreCfg[slug] && typeof restoreCfg[slug] === 'object') ? restoreCfg[slug] : null;
        const actualModel = String(row.actual?.model || '');
        const actualEffort = String(row.actual?.effort || '');
        const hasRestore = Boolean(restoreEntry && restoreEntry.model);
        // restore 快照缺失时反显 GET /api/bots 当前模型；快照与 Alma 不一致时标漂移并提供「从 Alma 同步」
        const restoreModelSel = hasRestore ? String(restoreEntry.model) : actualModel;
        const restoreEffortSel = hasRestore
          ? (typeof restoreEntry.reasoningEffort === 'string' ? restoreEntry.reasoningEffort : '')
          : actualEffort;
        const restoreLevels = levelsFor(restoreModelSel, restoreEffortSel);
        const restoreDrift = !hasRestore || row.matchRestore === false;
        const restoreTagCls = !hasRestore ? 'is-warn' : restoreDrift ? 'is-drift' : 'is-ok';
        const restoreTagText = !hasRestore ? S.t('greenRestoreMissing') : restoreDrift ? S.t('greenRestoreDrift') : S.t('greenRestoreOk');

        const cur = actualModel
          ? `${actualModel}${actualEffort ? ` · ${actualEffort}` : ''}`
          : '—';
        const botName = row.name || slug;
        return `<div class="green-cfg-row" data-slug="${S.escHtml(slug)}">` +
          `<div class="green-cfg-row-hd">` +
            `<span class="green-cfg-bot"><span class="green-bot-name">${S.escHtml(botName)}</span><span class="green-bot-slug">@${S.escHtml(slug)}</span></span>` +
            `<span class="green-cfg-cur" title="${S.escHtml(cur)}">${S.escHtml(S.t('greenCfgNow') + cur)}</span>` +
          `</div>` +
          `<div class="green-cfg-pair">` +
            `<div class="green-cfg-sub is-green">` +
              `<div class="green-cfg-sublbl"><span>${S.escHtml(S.t('greenEnergyModel'))}</span></div>` +
              `<div class="green-cfg-controls">` +
                `<select class="green-cfg-sel" data-green-model="${S.escHtml(slug)}" aria-label="${S.escHtml(`${S.t('greenEnergyModel')} · ${botName}`)}">${modelOptionsHtml(modelSel)}</select>` +
                `<select class="green-cfg-sel" data-green-effort="${S.escHtml(slug)}" aria-label="${S.escHtml(`${S.t('greenEffortLabel')} · ${botName}`)}"${levels.length ? '' : ' disabled'}>${effortOptionsHtml(modelSel, effortSel)}</select>` +
              `</div>` +
            `</div>` +
            `<div class="green-cfg-sub">` +
              `<div class="green-cfg-sublbl">` +
                `<span>${S.escHtml(S.t('greenRestoreModel'))}</span>` +
                `<span style="display:inline-flex;align-items:center;gap:4px">` +
                  `<span class="green-cfg-tag ${restoreTagCls} green-cfg-restore-state">${S.escHtml(restoreTagText)}</span>` +
                  (restoreDrift ? `<button type="button" class="green-cfg-tag is-sync" data-restore-sync="${S.escHtml(slug)}" style="cursor:pointer">${S.escHtml(S.t('greenSyncFromAlma'))}</button>` : '') +
                `</span>` +
              `</div>` +
              `<div class="green-cfg-controls">` +
                `<select class="green-cfg-sel" data-restore-model="${S.escHtml(slug)}" aria-label="${S.escHtml(`${S.t('greenRestoreModel')} · ${botName}`)}">${modelOptionsHtml(restoreModelSel)}</select>` +
                `<select class="green-cfg-sel" data-restore-effort="${S.escHtml(slug)}" aria-label="${S.escHtml(`${S.t('greenEffortLabel')} · ${S.t('greenRestoreModel')} · ${botName}`)}"${restoreLevels.length ? '' : ' disabled'}>${effortOptionsHtml(restoreModelSel, restoreEffortSel)}</select>` +
              `</div>` +
            `</div>` +
          `</div>` +
        `</div>`;
      }).join('');

      const active = data.mode === 'on';
      const bodyHtml =
        `<div id="greenCfgErr" class="green-notice is-err" hidden style="margin-bottom:8px"></div>` +
        `<div class="green-notice" style="margin-bottom:8px">${S.escHtml(active ? S.t('greenRestoreHintOn') : S.t('greenRestoreHintOff'))}</div>` +
        (rowsHtml
          ? `<div class="green-cfg-list">${rowsHtml}</div>`
          : `<div class="green-empty">${S.escHtml(S.t('noData'))}</div>`);

      const showErr = msg => {
        const box = document.getElementById('greenCfgErr');
        if (!box) return;
        box.textContent = msg || '';
        box.hidden = !msg;
      };

      openDialog({
        title: S.t('greenTitle'),
        sub: active ? S.t('greenCfgSubOn') : S.t('greenCfgSubOff'),
        bodyHtml,
        actions: [
          { label: S.t('closeBtn'), onClick: closeDialog },
          {
            label: active ? S.t('greenSaveApply') : S.t('greenSave'),
            primary: true,
            onClick: () => {
              if (_greenCfgSaving) return;
              showErr('');
              const bots = {};
              const restoreBots = {};
              document.querySelectorAll('#dialogBody .green-cfg-row').forEach(rowEl => {
                const slug = rowEl.dataset.slug;
                if (!slug) return;
                const model = rowEl.querySelector('select[data-green-model]')?.value || '';
                const effort = rowEl.querySelector('select[data-green-effort]')?.value || '';
                bots[slug] = { model, reasoningEffort: effort || null };
                const rmodel = rowEl.querySelector('select[data-restore-model]')?.value || '';
                const reffort = rowEl.querySelector('select[data-restore-effort]')?.value || '';
                restoreBots[slug] = { model: rmodel, reasoningEffort: reffort || null };
              });
              _greenCfgSaving = true;
              document.querySelectorAll('#dialogActions button').forEach(b => { b.disabled = true; });
              S.hostRequest('green.saveConfig', { bots, applyIfActive: active }).then(res => {
                if (res?.busy || (res && res.ok === false)) {
                  const msg = greenErrText(res);
                  showErr(msg);
                  showToast(S.t('greenSaveFail') + msg);
                  return null;
                }
                return S.hostRequest('green.saveRestore', { bots: restoreBots }).then(r2 => {
                  if (r2?.busy || (r2 && r2.ok === false)) {
                    const msg = greenErrText(r2);
                    showErr(msg);
                    showToast(S.t('greenSaveFail') + msg);
                    return null;
                  }
                  return { res, r2 };
                });
              }).then(out => {
                if (!out) return;
                const applied = Boolean(out.res?.applied);
                const restoreApplied = Boolean(out.r2?.applied);
                showToast(restoreApplied
                  ? S.t('greenRestoreAppliedOk')
                  : applied
                    ? S.t('greenModelAppliedOk')
                    : active ? S.t('greenModelSaveOk') : S.t('greenSavedFallback'));
                closeDialog();
                refreshGreenStatus();
              }).catch(err => {
                const msg = err?.message || String(err);
                showErr(msg);
                showToast(S.t('greenSaveFail') + msg);
              }).finally(() => {
                _greenCfgSaving = false;
                document.querySelectorAll('#dialogActions button').forEach(b => { b.disabled = false; });
              });
            }
          }
        ]
      });

      if (data.configError) showErr(S.t('greenConfigCorrupt'));

      // 模型切换联动强度选项（节能模型与正常态模型各自独立）
      const wireModelEffort = (modelAttr, effortAttr) => {
        document.querySelectorAll(`#dialogBody select[${modelAttr}]`).forEach(sel => {
          sel.addEventListener('change', () => {
            const rowEl = sel.closest('.green-cfg-row');
            const effSel = rowEl?.querySelector(`select[${effortAttr}]`);
            if (!effSel) return;
            const levels = levelsFor(sel.value, '');
            effSel.innerHTML = effortOptionsHtml(sel.value, '');
            effSel.disabled = levels.length === 0;
          });
        });
      };
      wireModelEffort('data-green-model', 'data-green-effort');
      wireModelEffort('data-restore-model', 'data-restore-effort');

      // 「从 Alma 同步」：把该 bot 的 restore 快照刷新为 GET /api/bots 当前值并落盘
      document.querySelectorAll('#dialogBody [data-restore-sync]').forEach(btn => {
        btn.addEventListener('click', () => {
          const slug = btn.dataset.restoreSync;
          const row = rows.find(r => String(r.slug) === slug);
          if (!row) return;
          const actualModel = String(row.actual?.model || '');
          const actualEffort = String(row.actual?.effort || '');
          btn.disabled = true;
          S.hostRequest('green.saveRestore', { bots: { [slug]: { model: actualModel, reasoningEffort: actualEffort || null } } }).then(r => {
            if (r?.busy || (r && r.ok === false)) {
              const msg = greenErrText(r);
              showErr(msg);
              showToast(S.t('greenSyncFail') + msg);
              return;
            }
            const rowEl = btn.closest('.green-cfg-row');
            const mSel = rowEl?.querySelector('select[data-restore-model]');
            const eSel = rowEl?.querySelector('select[data-restore-effort]');
            if (mSel) mSel.value = actualModel;
            if (eSel) {
              eSel.innerHTML = effortOptionsHtml(actualModel, actualEffort);
              eSel.value = actualEffort;
              eSel.disabled = levelsFor(actualModel, actualEffort).length === 0;
            }
            const tag = rowEl?.querySelector('.green-cfg-restore-state');
            if (tag) {
              tag.className = 'green-cfg-tag is-ok green-cfg-restore-state';
              tag.textContent = S.t('greenRestoreOk');
            }
            btn.hidden = true;
            showToast(S.t('greenSyncOk'));
            refreshGreenStatus({ keepError: true });
          }).catch(err => {
            const msg = err?.message || String(err);
            showErr(msg);
            showToast(S.t('greenSyncFail') + msg);
          }).finally(() => {
            btn.disabled = false;
          });
        });
      });
    };

    openDialog({
      title: S.t('greenTitle'),
      sub: S.t('loading'),
      bodyHtml: '',
      actions: [{ label: S.t('closeBtn'), onClick: closeDialog }]
    });
    S.hostRequest('green.status').then(res => {
      if (!document.getElementById('dialogOverlay')?.classList.contains('open')) return;
      if (res?.busy || (res && res.ok === false)) {
        closeDialog();
        showToast(S.t('greenCfgLoadFail') + greenErrText(res));
        return;
      }
      if (!res || typeof res !== 'object') {
        closeDialog();
        showToast(S.t('greenCfgLoadFail') + (zh ? '空响应' : 'empty response'));
        return;
      }
      S.state.green.data = res;
      S.state.green.error = '';
      if (S.state.tab === 'modes') V.renderModesView(viewCallbacks);
      build(res);
    }).catch(err => {
      closeDialog();
      showToast(S.t('greenCfgLoadFail') + (err?.message || String(err)));
    });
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
    if (S.state.flags.staticEventsWired) return;
    S.state.flags.staticEventsWired = true;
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

    // 全局 Esc：最顶层优先、每次只关一层（弹窗 → 筛选浮层 → 抽屉）
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      if (document.getElementById('dialogOverlay')?.classList.contains('open')) {
        e.preventDefault();
        closeDialog();
        return;
      }
      const filterPop = document.getElementById('filterPopover');
      if (filterPop?.classList.contains('open')) {
        e.preventDefault();
        filterPop.classList.remove('open');
        document.getElementById('filterBtn')?.focus();
        return;
      }
      if (S.state.openDrawer || document.querySelector('.drawer-mask.open')) {
        e.preventDefault();
        closeDrawers();
      }
    });

    // 主 2-Tab 切换
    document.querySelectorAll('#viewTabs button').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // 实时页内部分段（速率 / 请求明细）
    document.querySelectorAll('#monSubTabs button').forEach(btn => {
      btn.addEventListener('click', () => setMonitorSubTab(btn.dataset.sub));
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
          ensureHerdrTurns();
          if (S.state.tab === 'monitor') V.renderMonitorView(viewCallbacks);
        }
      });
      if (S.state.tab === 'monitor') {
        if (!S.state.monitor.liveSnap) attachMonitorLease();
        else ensureHerdrTurns();
        if (S.state.monitorSubTab === 'rate') _monRenewTimer = setInterval(attachMonitorLease, 45_000);
      }
      if (S.state.tab === 'modes') {
        refreshGreenStatus();
        startWatchdogPolling();
      }
    }
  }

  // 供调试与测试直接驱动面板控制器
  window.OMT_APP = {
    viewCallbacks,
    switchTab,
    renderActive,
    openGreenConfigDialog,
    refreshGreenStatus,
    refreshWatchdogStatus,
    startWatchdogPolling,
    stopWatchdogPolling,
    toggleWatchdog,
    runWatchdogNow,
    openWatchdogLog,
    openWatchdogConfigDialog
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
