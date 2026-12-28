/* OhMyAlma — State, Persistence, I18N, Alma Host Bridge & Formatting */
(function () {
  const UI_STATE_KEY = 'oh-my-alma.uiState.v1';

  const VALID_RANGES = new Set(['today', 'yesterday', '7d', 'month', '30d', 'custom']);
  const VALID_TABS = new Set(['overview', 'monitor']);
  const VALID_SUB_TABS = new Set(['rate', 'requests']);
  const VALID_GROUPS = new Set(['model', 'source']);
  const VALID_METRICS = new Set(['tokens', 'cost', 'reqs', 'speed']);
  const VALID_RANKS = new Set(['model', 'source', 'project', 'session']);

  // 兼容旧版 5-Tab 持久化值：避免升级后出现空白页
  function normalizeTab(rawTab) {
    if (rawTab === 'monitor') return { tab: 'monitor', sub: null };
    if (rawTab === 'live') return { tab: 'monitor', sub: 'requests' };
    if (rawTab === 'breakdown' || rawTab === 'sources' || rawTab === 'overview') return { tab: 'overview', sub: null };
    return { tab: 'overview', sub: null };
  }

  const I18N = {
    zh: {
      tabOverview: '概览',
      tabMonitor: '实时',
      subRate: '速率',
      subRequests: '请求明细',
      rToday: '今天', rYesterday: '昨天', r7d: '7天', rMonth: '本月', r30d: '30天', rCustom: '自定义',
      btnFilter: '筛选',
      clearAll: '清除全部',
      kpiTokLbl: '总 Tokens',
      kpiCostLbl: '预估费用',
      kpiReqLbl: '总请求数',
      kpiCacheLbl: '缓存命中',
      insightsEntry: '费用洞察 ›',
      secComp: 'Token 构成',
      secTrend: '用量趋势',
      secHeatmap: '近 26 周活跃度',
      grpModel: '模型', grpSource: '来源',
      mTokens: 'Tokens', mCost: '费用', mReqs: '请求', mSpeed: '速度',
      rkModel: '模型', rkSource: '来源', rkProject: '项目/分支', rkSession: '会话',
      hmLess: '少', hmMore: '多',
      hmHint: '点击任意日期格筛选单日',
      exportCsv: '导出 CSV',
      privacyNote: '仅读取本机日志 · 不上传',
      settingsTitle: '设置',
      insightsTitle: '费用洞察与异常拆解',
      searchPlaceholder: '搜索模型 / 项目 / 来源…',
      explainBtn: '解释',
      closeBtn: '关闭',
      copyBtn: '复制 Prompt',
      loading: '加载中…',
      noData: '暂无数据',
      applyBtn: '应用',
      resetBtn: '重置'
    },
    en: {
      tabOverview: 'Overview',
      tabMonitor: 'Live',
      subRate: 'Rate',
      subRequests: 'Requests',
      rToday: 'Today', rYesterday: 'Yest', r7d: '7d', rMonth: 'Month', r30d: '30d', rCustom: 'Custom',
      btnFilter: 'Filter',
      clearAll: 'Clear all',
      kpiTokLbl: 'Total Tokens',
      kpiCostLbl: 'Est. Cost',
      kpiReqLbl: 'Requests',
      kpiCacheLbl: 'Cache Hit',
      insightsEntry: 'Insights ›',
      secComp: 'Token Mix',
      secTrend: 'Usage Trend',
      secHeatmap: '26-Week Activity',
      grpModel: 'Model', grpSource: 'Source',
      mTokens: 'Tokens', mCost: 'Cost', mReqs: 'Reqs', mSpeed: 'Speed',
      rkModel: 'Model', rkSource: 'Source', rkProject: 'Project/Branch', rkSession: 'Session',
      hmLess: 'Less', hmMore: 'More',
      hmHint: 'Click any day to filter',
      exportCsv: 'Export CSV',
      privacyNote: 'Local logs only · No upload',
      settingsTitle: 'Settings',
      insightsTitle: 'Spend Insights & Breakdown',
      searchPlaceholder: 'Search model / project / source…',
      explainBtn: 'Explain',
      closeBtn: 'Close',
      copyBtn: 'Copy Prompt',
      loading: 'Loading…',
      noData: 'No data',
      applyBtn: 'Apply',
      resetBtn: 'Reset'
    }
  };

  const state = {
    lang: 'zh',
    tab: 'overview',
    monitorSubTab: 'rate',
    range: '7d',
    customStart: '',
    customEnd: '',
    chartMetric: 'tokens',
    chartGroup: 'model',
    rankMode: 'model',
    hiddenTrendSeries: new Set(),
    worktreeOnly: false,
    noCache: false,
    provider: 'all',
    machine: 'all',
    projectFilter: '',
    sessionFilter: '',
    availableModels: [],
    availableMachines: [],
    selectedModels: new Set(),
    // 以下业务配置由 Alma context.settings 作为唯一真相源驱动
    currency: 'USD',
    usdToCny: 7.25,
    showBudgetStrip: false,
    refreshSec: 60,
    warnK: 400,
    dangerK: 500,
    dailyBudgetUsd: 0,
    monthlyBudgetUsd: 0,
    includeAlmaAux: true,
    dedupeAlmaAcp: true,
    extraFolders: '',
    defaultView: 'overview',
    // 纯 UI 视图态（持久化到 storage.local 的 oh-my-alma.uiState.v1）
    ctxExpanded: true,
    fontScale: 1,
    monCompact: false,
    modelSearch: '',
    wideMode: false,
    lastUpdatedAt: 0,
    loadState: 'idle',      // idle | loading | ok | stale | error
    lastError: '',
    search: '',
    reqStatus: 'all',       // all | error | highCtx | slow | highCache | unpriced
    reqSortCol: 'ts',
    reqSortAsc: false,
    drillPath: [],
    sources: [],
    customPrices: {},
    priceStatus: null,
    budget: null,
    liveReport: null,
    liveBreakdown: null,
    inkstoneThemes: [],
    inkstoneActive: null,
    themeCollections: [],
    themeModeFilter: 'all',
    activeThreadId: '',
    openDrawer: null, // null | 'settings' | 'insights'
    monitor: {
      sessionId: 'all',
      highlightAgent: null,
      expandedAgents: new Set(),
      selectedBarIdx: -1,
      sessionsOpen: true,
      liveSnap: null
    },
    flags: {
      hasSavedLang: false,
      hasSavedTab: false
    }
  };

  function t(key) {
    const pack = I18N[state.lang] || I18N.zh;
    return pack[key] || I18N.zh[key] || key;
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function hasHostBridge() {
    return Boolean(window.OhMyAlma && window.OhMyAlma.isAlma && typeof window.OhMyAlma.request === 'function');
  }

  function hostRequest(name, input) {
    const clean = input == null ? undefined : JSON.parse(JSON.stringify(input));
    if (hasHostBridge()) {
      return window.OhMyAlma.request(name, clean, { timeoutMs: 25000 });
    }
    return Promise.reject(new Error('Alma host bridge unavailable'));
  }

  function hostOn(event, handler) {
    if (window.OhMyAlma && typeof window.OhMyAlma.on === 'function') {
      return window.OhMyAlma.on(event, handler);
    }
    return null;
  }

  function fmtCompactTok(n) {
    const v = Number(n || 0);
    if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(1) + 'k';
    return String(Math.round(v));
  }

  function fmtMoney(usd) {
    const v = Number(usd || 0);
    const isCny = state.currency === 'CNY';
    const amt = v * (isCny ? (state.usdToCny || 7.25) : 1);
    const sym = isCny ? '¥' : '$';
    if (Math.abs(amt) >= 100) return sym + amt.toFixed(1);
    if (Math.abs(amt) >= 1) return sym + amt.toFixed(2);
    if (Math.abs(amt) >= 0.01) return sym + amt.toFixed(3);
    return sym + amt.toFixed(2);
  }

  function fmtDeltaBadge(pct, isPp, invert) {
    if (pct == null || !Number.isFinite(Number(pct))) return '';
    const v = Number(pct);
    if (Math.abs(v) < 0.05) return '<span class="delta-badge flat">0%</span>';
    const up = v > 0;
    const good = invert ? up : !up;
    const cls = good ? 'up' : 'down';
    const sign = up ? '+' : '';
    const unit = isPp ? 'pp' : '%';
    return `<span class="delta-badge ${cls}">${sign}${v.toFixed(1)}${unit}</span>`;
  }

  function fmtShortRangeTs(ts) {
    const d = new Date(ts);
    if (!Number.isFinite(d.getTime())) return '';
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function fmtMonTok(n) {
    const v = Number(n || 0);
    if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(1) + 'k';
    return String(Math.round(v));
  }

  function fmtCtxK(tokens) {
    const k = Number(tokens || 0) / 1000;
    if (k >= 10) return `${Math.round(k)}k`;
    if (k >= 1) return `${Number(k.toFixed(1))}k`;
    return String(Math.max(0, Math.round(Number(tokens || 0))));
  }

  // 仅持久化纯 UI 视图态，业务配置统一由 context.settings 管理
  function saveUiState() {
    try {
      const payload = {
        range: state.range,
        tab: state.tab,
        monitorSubTab: state.monitorSubTab,
        provider: state.provider,
        machine: state.machine,
        projectFilter: state.projectFilter || '',
        sessionFilter: state.sessionFilter || '',
        selectedModels: [...state.selectedModels],
        worktreeOnly: Boolean(state.worktreeOnly),
        noCache: Boolean(state.noCache),
        chartGroup: state.chartGroup,
        chartMetric: state.chartMetric,
        rankMode: state.rankMode,
        lang: state.lang,
        wideMode: Boolean(state.wideMode),
        customStart: state.customStart || '',
        customEnd: state.customEnd || '',
        search: state.search || '',
        reqStatus: state.reqStatus || 'all',
        reqSortCol: state.reqSortCol || 'ts',
        reqSortAsc: Boolean(state.reqSortAsc),
        monSessionId: state.monitor.sessionId || 'all',
        ctxExpanded: state.ctxExpanded !== false,
        fontScale: [0.9, 1, 1.1].includes(Number(state.fontScale)) ? Number(state.fontScale) : 1,
        monCompact: Boolean(state.monCompact),
        themeModeFilter: ['all', 'light', 'dark'].includes(state.themeModeFilter) ? state.themeModeFilter : 'all'
      };
      const store = window.OhMyAlma?.storage || window.localStorage;
      store?.setItem(UI_STATE_KEY, JSON.stringify(payload));
    } catch {}
  }

  function restoreUiState() {
    try {
      const store = window.OhMyAlma?.storage || window.localStorage;
      const raw = store?.getItem(UI_STATE_KEY);
      if (!raw) return false;
      const saved = JSON.parse(raw);
      if (!saved || typeof saved !== 'object') return false;
      if (VALID_RANGES.has(saved.range)) state.range = saved.range;
      else if (saved.range === '90d' || saved.range === 'all') state.range = '30d';
      if (typeof saved.tab === 'string') {
        const mapped = normalizeTab(saved.tab);
        state.tab = VALID_TABS.has(mapped.tab) ? mapped.tab : 'overview';
        if (mapped.sub) state.monitorSubTab = mapped.sub;
        state.flags.hasSavedTab = true;
      }
      if (VALID_SUB_TABS.has(saved.monitorSubTab)) state.monitorSubTab = saved.monitorSubTab;
      if (typeof saved.provider === 'string' && saved.provider) state.provider = saved.provider;
      if (typeof saved.machine === 'string' && saved.machine) state.machine = saved.machine;
      if (typeof saved.projectFilter === 'string') state.projectFilter = saved.projectFilter;
      if (typeof saved.sessionFilter === 'string') state.sessionFilter = saved.sessionFilter;
      if (Array.isArray(saved.selectedModels)) {
        state.selectedModels = new Set(saved.selectedModels.filter(x => typeof x === 'string' && x));
      }
      if (typeof saved.worktreeOnly === 'boolean') state.worktreeOnly = saved.worktreeOnly;
      if (typeof saved.noCache === 'boolean') state.noCache = saved.noCache;
      if (VALID_GROUPS.has(saved.chartGroup)) state.chartGroup = saved.chartGroup;
      if (VALID_METRICS.has(saved.chartMetric)) state.chartMetric = saved.chartMetric;
      if (VALID_RANKS.has(saved.rankMode)) state.rankMode = saved.rankMode;
      if (typeof saved.wideMode === 'boolean') state.wideMode = saved.wideMode;
      if (saved.lang === 'zh' || saved.lang === 'en') {
        state.lang = saved.lang;
        state.flags.hasSavedLang = true;
      }
      if (typeof saved.customStart === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(saved.customStart)) state.customStart = saved.customStart;
      if (typeof saved.customEnd === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(saved.customEnd)) state.customEnd = saved.customEnd;
      if (typeof saved.search === 'string') state.search = saved.search;
      if (['all', 'error', 'highCtx', 'slow', 'highCache', 'unpriced'].includes(saved.reqStatus)) state.reqStatus = saved.reqStatus;
      if (typeof saved.reqSortCol === 'string' && saved.reqSortCol) state.reqSortCol = saved.reqSortCol;
      if (typeof saved.reqSortAsc === 'boolean') state.reqSortAsc = saved.reqSortAsc;
      if (typeof saved.monSessionId === 'string' && saved.monSessionId) state.monitor.sessionId = saved.monSessionId;
      if (typeof saved.ctxExpanded === 'boolean') state.ctxExpanded = saved.ctxExpanded;
      if ([0.9, 1, 1.1].includes(Number(saved.fontScale))) state.fontScale = Number(saved.fontScale);
      if (typeof saved.monCompact === 'boolean') state.monCompact = saved.monCompact;
      if (['all', 'light', 'dark'].includes(saved.themeModeFilter)) state.themeModeFilter = saved.themeModeFilter;
      return true;
    } catch {
      return false;
    }
  }

  function applySavedOrHostTheme() {
    try {
      if (window.OhMyAlma?.syncHostThemeClass) {
        window.OhMyAlma.syncHostThemeClass();
        return;
      }
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        document.documentElement.classList.add('dark');
      } else {
        document.documentElement.classList.remove('dark');
      }
    } catch {}
  }

  function getActiveFilterCount() {
    let n = 0;
    if (state.worktreeOnly) n++;
    if (state.noCache) n++;
    if (state.provider && state.provider !== 'all') n++;
    if (state.machine && state.machine !== 'all') n++;
    if (state.projectFilter) n++;
    if (state.sessionFilter) n++;
    if (state.selectedModels.size > 0) n++;
    return n;
  }

  window.OMT_STATE = {
    UI_STATE_KEY,
    state,
    normalizeTab,
    t,
    escHtml,
    hasHostBridge,
    hostRequest,
    hostOn,
    fmtCompactTok,
    fmtMoney,
    fmtDeltaBadge,
    fmtShortRangeTs,
    fmtMonTok,
    fmtCtxK,
    saveUiState,
    restoreUiState,
    applySavedOrHostTheme,
    getActiveFilterCount
  };
})();
