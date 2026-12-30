/* OhMyAlma — State, Persistence, I18N, Alma Host Bridge & Formatting */
(function () {
  const UI_STATE_KEY = 'oh-my-alma.uiState.v1';

  const VALID_RANGES = new Set(['today', 'yesterday', '7d', 'month', '30d', 'custom']);
  const VALID_TABS = new Set(['overview', 'monitor', 'modes']);
  const VALID_SUB_TABS = new Set(['rate', 'requests']);
  const VALID_GROUPS = new Set(['model', 'source']);
  const VALID_METRICS = new Set(['tokens', 'cost', 'reqs', 'speed']);
  const VALID_RANKS = new Set(['model', 'source', 'project', 'session']);

  // 兼容旧版 5-Tab 持久化值：避免升级后出现空白页
  function normalizeTab(rawTab) {
    if (rawTab === 'modes' || rawTab === 'green') return { tab: 'modes', sub: null };
    if (rawTab === 'monitor') return { tab: 'monitor', sub: null };
    if (rawTab === 'live') return { tab: 'monitor', sub: 'requests' };
    if (rawTab === 'breakdown' || rawTab === 'sources' || rawTab === 'overview') return { tab: 'overview', sub: null };
    return { tab: 'overview', sub: null };
  }

  const I18N = {
    zh: {
      tabOverview: '概览',
      tabMonitor: '实时',
      tabModes: '功能',
      greenTitle: '节能模式',
      greenSettingsBtn: '设置',
      greenStateOn: '已开启',
      greenStateOff: '未开启',
      greenStatePartial: '部分匹配',
      greenBotsTitle: '机器人当前模型',
      greenInheritTool: '继承默认工具模型',
      greenSave: '保存配置',
      greenSaveApply: '保存并应用',
      greenEffortNone: '无强度',
      greenBridgeRequired: '请在 Alma 侧边栏面板中管理节能模式',
      greenConfigCorrupt: '节能配置文件损坏，已拒绝覆写，请修复后重试',
      greenBusy: '正在切换…',
      greenStatusOn: '当前：节能模式',
      greenStatusOff: '当前：常规模式',
      greenStatusPartial: '当前：部分节能',
      greenStatusSubOn: '机器人已切换至配置的节能模型',
      greenStatusSubOff: '点击开关一键降级至节能模型',
      greenStatusSubPartial: '部分机器人已匹配节能目标',
      greenBotCount: '个机器人',
      greenModelSaveOk: '节能配置已保存',
      greenModelAppliedOk: '节能配置已保存并应用',
      greenToggleOnOk: '已开启节能模式',
      greenToggleOffOk: '已恢复常规模式',
      greenSavedFallback: '已保存 / 当前未启用',
      greenCfgSubOn: '当前处于节能模式，保存后会立即应用到下方机器人。',
      greenCfgSubOff: '当前未开启节能模式，保存仅写入配置，不会改动机器人。',
      greenCfgNow: '当前：',
      greenEffortLabel: '强度',
      greenStatusLoadFail: '读取节能状态失败：',
      greenCfgLoadFail: '读取节能配置失败：',
      greenWriteFail: '写入节能配置失败：',
      greenBusyOther: '正在处理其他节能操作，请稍后重试',
      greenOpFail: '操作失败',
      greenToggleFail: '切换失败：',
      greenSaveFail: '保存失败：',
      greenEnergyModel: '节能模型',
      greenRestoreModel: '正常态（非节能）',
      greenRestoreDrift: '与 Alma 不一致',
      greenRestoreOk: '与 Alma 一致',
      greenRestoreMissing: '未记录快照',
      greenSyncFromAlma: '从 Alma 同步',
      greenSyncOk: '已从 Alma 同步正常态模型',
      greenSyncFail: '同步失败：',
      greenRestoreHintOn: '当前处于节能模式：修改正常态模型只更新恢复快照，关闭节能后才会写入 Alma。',
      greenRestoreHintOff: '当前未开启节能模式：保存正常态模型会同时更新 Alma 中机器人当前设置。',
      greenRestoreAllOk: '正常态模型已保存',
      greenRestoreAppliedOk: '正常态模型已保存并同步到 Alma',
      wdTitle: '定时巡检',
      wdStateOn: '运行中',
      wdStateRunning: '运行中',
      wdStatePaused: '已暂停',
      wdStateDisabled: '已停用',
      wdStateMissing: '未安装',
      wdStateError: '异常',
      wdRunNow: '立即巡检',
      wdRunNowBusy: '巡检中…',
      wdMetaLastRun: '上次运行',
      wdMetaDuration: '耗时',
      wdMetaExit: '退出码',
      wdMetaCycles: '周期数',
      wdMetaError: '最近错误',
      wdLogTitle: '最近日志',
      wdLogOpen: '打开日志',
      wdLogEmpty: '暂无日志',
      wdLaunchAgentBadge: '旧 LaunchAgent 仍在',
      wdLaunchAgentHint: '检测到旧 LaunchAgent 配置文件仍在（~/Library/LaunchAgents/com.alma.room-watchdog.plist）：下次登录后会与插件重复巡检，建议删除或改名。',
      wdMissingHint: '未检测到巡检组件：请确认 OhMyAlma 插件已启用。',
      wdDisabledHint: '定时巡检已停用：打开右侧开关即可启用定时巡检。',
      wdToggleOnOk: '已启用定时巡检',
      wdToggleOffOk: '已停用定时巡检',
      wdToggleFail: '切换定时巡检失败：',
      wdRunOk: '已触发立即巡检',
      wdRunFail: '立即巡检失败：',
      wdStatusFail: '读取巡检状态失败：',
      wdOpenLogFail: '打开日志失败：',
      wdSettingsBtn: '巡检设置',
      wdCfgTitle: '巡检设置',
      wdCfgSub: '修改后保存，下一轮巡检生效',
      wdCfgInterval: '巡检间隔',
      wdCfgSilence: '静默判定阈值',
      wdCfgCooldown: '唤醒冷却',
      wdCfgMaxWakes: '每批最多唤醒',
      wdCfgUnitSec: '秒',
      wdCfgUnitMin: '分钟',
      wdCfgUnitTimes: '次',
      wdCfgRoom: '巡检房间',
      wdCfgRoomsAll: '全部房间（默认）',
      wdCfgRoomsAllMeta: '自动巡检所有群聊房间',
      wdCfgRoomsSelAll: '全选',
      wdCfgRoomsClear: '清空',
      wdCfgRoomsLoading: '正在读取房间列表…',
      wdCfgRoomsEmpty: '没有可巡检的群聊房间',
      wdCfgRoomsErr: '读取房间列表失败：',
      wdCfgRoomsRetry: '重试',
      wdCfgRoomsNeed: '至少选择一个房间',
      wdCfgRoomsMembers: '{n} 人',
      wdCfgRoomsPaused: '已暂停',
      wdCfgScopeRoots: '巡检范围（herdr 回报）',
      wdCfgScopeRootsHint: '每行一个绝对路径；留空则不做范围过滤（日志会提示 warn）',
      wdCfgScopeErr: '每行需为绝对路径（以 / 开头）',
      wdCfgReportGuard: '汇报转发兜底（未转发时 @ 提醒）',
      wdCfgErrInt: '需为整数',
      wdCfgErrRange: '超出范围，允许',
      wdCfgSave: '保存',
      wdCfgSaveOk: '已保存，下一轮巡检生效',
      wdCfgSaveFail: '保存巡检设置失败：',
      wdCfgLoadFail: '读取巡检设置失败：',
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
      hmMon: '一', hmWed: '三', hmFri: '五',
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
      tabModes: 'Functions',
      greenTitle: 'Energy Saver',
      greenSettingsBtn: 'Settings',
      greenStateOn: 'On',
      greenStateOff: 'Off',
      greenStatePartial: 'Partial',
      greenBotsTitle: 'Bot Models',
      greenInheritTool: 'Inherit tool model',
      greenSave: 'Save Config',
      greenSaveApply: 'Save & Apply',
      greenEffortNone: 'No effort',
      greenBridgeRequired: 'Manage Energy Saver inside the Alma sidebar panel',
      greenConfigCorrupt: 'Energy config is corrupted and left untouched; fix it first',
      greenBusy: 'Switching…',
      greenStatusOn: 'Current: Energy Saver',
      greenStatusOff: 'Current: Standard',
      greenStatusPartial: 'Current: Partial',
      greenStatusSubOn: 'Bots switched to configured energy models',
      greenStatusSubOff: 'Click the orb to switch to energy models',
      greenStatusSubPartial: 'Some bots match the energy target',
      greenBotCount: 'bots',
      greenModelSaveOk: 'Energy config saved',
      greenModelAppliedOk: 'Energy config saved and applied',
      greenToggleOnOk: 'Energy Saver on',
      greenToggleOffOk: 'Standard mode restored',
      greenSavedFallback: 'Saved / not enabled',
      greenCfgSubOn: 'Energy Saver is active; saving applies to the bots below immediately.',
      greenCfgSubOff: 'Energy Saver is off; saving only writes config without touching bots.',
      greenCfgNow: 'Now: ',
      greenEffortLabel: 'Effort',
      greenStatusLoadFail: 'Failed to load energy status: ',
      greenCfgLoadFail: 'Failed to load energy config: ',
      greenWriteFail: 'Write energy config failed: ',
      greenBusyOther: 'Another energy-saver operation is in progress',
      greenOpFail: 'Operation failed',
      greenToggleFail: 'Toggle failed: ',
      greenSaveFail: 'Save failed: ',
      greenEnergyModel: 'Energy model',
      greenRestoreModel: 'Normal (non-energy)',
      greenRestoreDrift: 'Differs from Alma',
      greenRestoreOk: 'Matches Alma',
      greenRestoreMissing: 'No snapshot',
      greenSyncFromAlma: 'Sync from Alma',
      greenSyncOk: 'Normal model synced from Alma',
      greenSyncFail: 'Sync failed: ',
      greenRestoreHintOn: 'Energy Saver is on: editing the normal model only updates the restore snapshot and applies to Alma after turning it off.',
      greenRestoreHintOff: 'Energy Saver is off: saving the normal model also updates the bot settings in Alma.',
      greenRestoreAllOk: 'Normal models saved',
      greenRestoreAppliedOk: 'Normal models saved and applied to Alma',
      wdTitle: 'Scheduled Watch',
      wdStateOn: 'Active',
      wdStateRunning: 'Running',
      wdStatePaused: 'Paused',
      wdStateDisabled: 'Disabled',
      wdStateMissing: 'Not installed',
      wdStateError: 'Error',
      wdRunNow: 'Run now',
      wdRunNowBusy: 'Running…',
      wdMetaLastRun: 'Last run',
      wdMetaDuration: 'Duration',
      wdMetaExit: 'Exit code',
      wdMetaCycles: 'Cycles',
      wdMetaError: 'Last error',
      wdLogTitle: 'Recent log',
      wdLogOpen: 'Open log',
      wdLogEmpty: 'No log yet',
      wdLaunchAgentBadge: 'Legacy LaunchAgent',
      wdLaunchAgentHint: 'Legacy LaunchAgent plist still exists (~/Library/LaunchAgents/com.alma.room-watchdog.plist): it will duplicate plugin cycles after next login — remove or rename it.',
      wdMissingHint: 'Watch component not found: make sure the OhMyAlma plugin is enabled.',
      wdDisabledHint: 'Scheduled patrol is disabled: flip the switch to enable it.',
      wdToggleOnOk: 'Scheduled watch enabled',
      wdToggleOffOk: 'Scheduled watch disabled',
      wdToggleFail: 'Toggle scheduled watch failed: ',
      wdRunOk: 'Watch run triggered',
      wdRunFail: 'Run now failed: ',
      wdStatusFail: 'Failed to load watch status: ',
      wdOpenLogFail: 'Open log failed: ',
      wdSettingsBtn: 'Watch settings',
      wdCfgTitle: 'Watch Settings',
      wdCfgSub: 'Saved changes take effect from the next cycle',
      wdCfgInterval: 'Interval',
      wdCfgSilence: 'Silence threshold',
      wdCfgCooldown: 'Wake cooldown',
      wdCfgMaxWakes: 'Max wakes per batch',
      wdCfgUnitSec: 'sec',
      wdCfgUnitMin: 'min',
      wdCfgUnitTimes: 'times',
      wdCfgRoom: 'Rooms',
      wdCfgRoomsAll: 'All rooms (default)',
      wdCfgRoomsAllMeta: 'Patrol every group room automatically',
      wdCfgRoomsSelAll: 'Select all',
      wdCfgRoomsClear: 'Clear',
      wdCfgRoomsLoading: 'Loading rooms…',
      wdCfgRoomsEmpty: 'No group rooms to patrol',
      wdCfgRoomsErr: 'Failed to load rooms: ',
      wdCfgRoomsRetry: 'Retry',
      wdCfgRoomsNeed: 'Select at least one room',
      wdCfgRoomsMembers: '{n} members',
      wdCfgRoomsPaused: 'Paused',
      wdCfgScopeRoots: 'Patrol scope (herdr reports)',
      wdCfgScopeRootsHint: 'One absolute path per line; leave empty to disable scope filtering (logs a warning)',
      wdCfgScopeErr: 'Each line must be an absolute path (starting with /)',
      wdCfgReportGuard: 'Report-forward guard (@remind when not forwarded)',
      wdCfgErrInt: 'Whole number required',
      wdCfgErrRange: 'Out of range, allowed',
      wdCfgSave: 'Save',
      wdCfgSaveOk: 'Saved; takes effect from the next cycle',
      wdCfgSaveFail: 'Save watch settings failed: ',
      wdCfgLoadFail: 'Load watch settings failed: ',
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
      hmMon: 'Mon', hmWed: 'Wed', hmFri: 'Fri',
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
    ctxUserExpanded: null,  // null=按水位自动，true/false=用户手动
    ctxShowAll: false,
    trendColorMap: { group: '', colors: {} },
    isSwitching: false,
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
      green: { loading: false, busy: false, error: '', data: null },
      watchdog: { loading: false, busy: false, acting: false, error: '', data: null, rooms: null },
    monitor: {
      sessionId: 'auto',
      monRawMode: false,
      herdrTurns: null,
      herdrTurnsLoading: false,
      herdrExpanded: new Set(),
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
    const cls = invert === 'neutral' ? 'neutral' : (good ? 'up' : 'down');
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
