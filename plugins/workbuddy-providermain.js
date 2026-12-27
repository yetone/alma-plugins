// main.ts
import { spawn } from "node:child_process";
import * as path from "node:path";
import * as os from "node:os";
var PROXY_PORT = 17992;
var HEALTH_TIMEOUT_MS = 1500;
var OAUTH_TIMEOUT_MS = 9 * 60 * 1000;
var state = null;
var PROVIDERS = [
  { id: "workbuddy", name: "WorkBuddy", region: "cn", description: "WorkBuddy 国内版模型（内置 OAuth 登录）" },
  { id: "workbuddy-global", name: "WorkBuddy 国际版", region: "global", description: "WorkBuddy 国际版模型（内置 OAuth 登录）" }
];
function nodeCandidates() {
  const list = [];
  const env = process.env;
  if (env.WORKBUDDY_NODE)
    list.push(env.WORKBUDDY_NODE);
  if (process.execPath && /node(\.exe)?$/i.test(process.execPath))
    list.push(process.execPath);
  if (process.execPath) {
    const appDir = path.dirname(process.execPath);
    list.push(path.join(appDir, "alma-server", "runtime", "node.exe"));
    list.push(path.join(appDir, "resources", "runtime", "node.exe"));
  }
  list.push("node");
  return list.filter((v, i, a) => v && a.indexOf(v) === i);
}
async function proxyHealth(port) {
  if (!port)
    return null;
  try {
    const ctrl = new AbortController;
    const t = setTimeout(() => ctrl.abort(), HEALTH_TIMEOUT_MS);
    const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: ctrl.signal });
    clearTimeout(t);
    if (!r.ok)
      return null;
    const j = await r.json().catch(() => null);
    if (!j || j.service !== "workbuddy-proxy")
      return null;
    return j.version === 2 ? j : null;
  } catch {
    return null;
  }
}
async function startProxy(context) {
  const storageDir = context.storagePath || path.join(os.homedir(), ".workbuddy-alma-provider");
  const existing = await proxyHealth(PROXY_PORT);
  if (existing) {
    context.logger.info(`reusing workbuddy proxy on 127.0.0.1:${PROXY_PORT}`);
    return { port: PROXY_PORT, child: null };
  }
  const script = path.join(context.extensionPath, "proxy.mjs");
  const bins = nodeCandidates();
  let index = 0;
  let lastErr;
  return new Promise((resolve, reject) => {
    const tryNext = () => {
      if (index >= bins.length) {
        reject(lastErr || new Error("no usable node runtime found"));
        return;
      }
      const bin = bins[index++];
      let child;
      try {
        child = spawn(bin, [script], {
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
          env: {
            ...process.env,
            WORKBUDDY_PROXY_PORT: String(PROXY_PORT),
            WORKBUDDY_DATA_DIR: storageDir,
            DSH_HOME: storageDir
          }
        });
      } catch (e) {
        lastErr = e;
        setTimeout(tryNext, 50);
        return;
      }
      let settled = false;
      let out = "";
      const finishFail = async (err) => {
        if (settled)
          return;
        settled = true;
        clearTimeout(timer);
        lastErr = err;
        try {
          child.kill();
        } catch {}
        if (await proxyHealth(PROXY_PORT)) {
          resolve({ port: PROXY_PORT, child: null });
          return;
        }
        tryNext();
      };
      const timer = setTimeout(() => finishFail(new Error(`proxy start timeout (${bin})`)), 15000);
      child.stdout.on("data", (d) => {
        if (settled)
          return;
        out += d.toString();
        const m = /READY (\d+)/.exec(out);
        if (m) {
          settled = true;
          clearTimeout(timer);
          resolve({ port: Number(m[1]), child });
        }
      });
      child.stderr.on("data", (d) => {
        const line = d.toString().trim();
        if (line)
          context.logger.warn(`[workbuddy-proxy] ${line}`);
      });
      child.on("exit", (code) => finishFail(new Error(`proxy process exited with code ${code}`)));
      child.on("error", (e) => finishFail(e));
    };
    tryNext();
  });
}
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function runOAuthLogin(context, baseUrl, fixedRegion) {
  const ui = context.ui || {};
  const regionChoices = fixedRegion === "cn" ? [{ label: "国内版（codebuddy.cn）", description: "使用 codebuddy.cn 域名的国内账号登录", value: JSON.stringify({ region: "cn", base: "https://www.codebuddy.cn" }) }] : fixedRegion === "global" ? [
    { label: "国际版（workbuddy.ai）", description: "使用 workbuddy.ai 域名的账号登录", value: JSON.stringify({ region: "global", base: "https://www.workbuddy.ai" }) },
    { label: "国际版（codebuddy.ai）", description: "使用 codebuddy.ai 域名的账号登录", value: JSON.stringify({ region: "global", base: "https://www.codebuddy.ai" }) }
  ] : [
    { label: "国际版（workbuddy.ai）", description: "使用 workbuddy.ai 域名的账号登录", value: JSON.stringify({ region: "global", base: "https://www.workbuddy.ai" }) },
    { label: "国际版（codebuddy.ai）", description: "使用 codebuddy.ai 域名的账号登录", value: JSON.stringify({ region: "global", base: "https://www.codebuddy.ai" }) },
    { label: "国内版（codebuddy.cn）", description: "使用 codebuddy.cn 域名的国内账号登录", value: JSON.stringify({ region: "cn", base: "https://www.codebuddy.cn" }) }
  ];
  let picked = regionChoices[0].value;
  if (regionChoices.length > 1 && ui.showQuickPick) {
    try {
      const choice = await ui.showQuickPick(regionChoices, { title: "选择 WorkBuddy 登录区域" });
      if (choice === undefined)
        return { success: false, error: "已取消登录" };
      picked = typeof choice === "string" ? choice : choice?.value;
    } catch {}
  }
  let chosen;
  try {
    chosen = JSON.parse(picked);
  } catch {
    chosen = { region: regionChoices[0].value ? "global" : "cn", base: "https://www.workbuddy.ai" };
  }
  const startRes = await fetch(`${baseUrl}/oauth/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ region: chosen.region, base: chosen.base })
  });
  const start = await startRes.json().catch(() => null);
  if (!startRes.ok || !start?.ok || !start.verificationUri) {
    const msg = start?.error || `HTTP ${startRes.status}`;
    ui.showNotification?.(`WorkBuddy 登录发起失败：${msg}`, { type: "error" });
    return { success: false, error: msg };
  }
  const url = start.verificationUri;
  try {
    await ui.openExternal?.(url);
  } catch {}
  ui.showNotification?.("已打开 WorkBuddy 登录页，请在浏览器中完成登录并确认授权。", { type: "info", duration: 12000 });
  const deadline = Date.now() + OAUTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(2000);
    try {
      const r = await fetch(`${baseUrl}/oauth/poll`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loginId: start.loginId })
      });
      const j = await r.json();
      if (j?.done) {
        if (j.error) {
          ui.showNotification?.(`WorkBuddy 登录失败：${j.error}`, { type: "error" });
          return { success: false, error: j.error };
        }
        const name = j.account?.nickname || j.region || "";
        ui.showNotification?.(`WorkBuddy 登录成功${name ? "：" + name : ""}，现在可以在模型选择器里选模型了。`, { type: "success" });
        return { success: true };
      }
    } catch {}
  }
  ui.showNotification?.("WorkBuddy 登录超时，请重试。", { type: "warning" });
  return { success: false, error: "sign-in timed out" };
}
var fmtCredits = (n) => Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, "");
async function readCredits(baseUrl, region, force = false) {
  try {
    const r = await fetch(`${baseUrl}/credits?region=${region}${force ? "&force=1" : ""}`);
    if (!r.ok)
      return null;
    const j = await r.json();
    return typeof j?.total === "number" ? j.total : null;
  } catch {
    return null;
  }
}
async function readCheckin(baseUrl, region, force = false) {
  try {
    const r = await fetch(`${baseUrl}/checkin?region=${region}${force ? "&force=1" : ""}`);
    if (!r.ok)
      return null;
    const j = await r.json();
    return j?.ok ? j : null;
  } catch {
    return null;
  }
}
async function claimCreditsFlow(context, baseUrl, regions) {
  const ui = context.ui || {};
  let region = regions[0];
  if (regions.length > 1 && ui.showQuickPick) {
    try {
      const choice = await ui.showQuickPick(regions.map((r) => ({
        label: r === "cn" ? "国内版（WorkBuddy）" : "国际版（WorkBuddy 国际版）",
        value: r
      })), { title: "选择要领取积分的区域" });
      if (choice === undefined)
        return;
      region = typeof choice === "string" ? choice : choice.value;
    } catch {}
  }
  try {
    const r = await fetch(`${baseUrl}/checkin/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ region })
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j?.ok) {
      ui.showNotification?.(`领取积分失败：${j?.error?.message || `HTTP ${r.status}`}`, { type: "error" });
      return;
    }
    const gained = Number(j.credit) || 0;
    const balance = typeof j.balance === "number" ? `，当前余额 ${fmtCredits(j.balance)} 积分` : "";
    ui.showNotification?.(`签到成功，获得 ${fmtCredits(gained)} 积分${balance}`, { type: "success" });
  } catch (e) {
    ui.showNotification?.(`领取积分失败：${e?.message || e}`, { type: "error" });
  }
}
async function activate(context) {
  let proxy;
  try {
    proxy = await startProxy(context);
    context.logger.info(`workbuddy proxy ready on 127.0.0.1:${proxy.port}`);
  } catch (e) {
    context.logger.error(`workbuddy proxy failed to start: ${e?.message || e}`);
    return { dispose() {} };
  }
  state = { context, proxy, base: `http://127.0.0.1:${proxy.port}` };
  const base = () => `http://127.0.0.1:${proxy.port}`;
  const disposables = [];
  for (const def of PROVIDERS) {
    const region = def.region;
    const fetchModels = async () => {
      const r = await fetch(`${base()}/models-alma?region=${region}`);
      if (!r.ok)
        return [];
      const j = await r.json();
      return Array.isArray(j.models) ? j.models : [];
    };
    disposables.push(context.providers.register({
      id: def.id,
      name: def.name,
      description: def.description,
      authType: "oauth",
      sdkType: "openai-compatible",
      isAuthenticated: async () => {
        let h = await proxyHealth(proxy.port);
        if (!h) {
          try {
            proxy = await startProxy(context);
            state = { context, proxy, base: `http://127.0.0.1:${proxy.port}` };
            h = await proxyHealth(proxy.port);
          } catch {
            return false;
          }
        }
        return !!h && Array.isArray(h.regions) && h.regions.includes(region);
      },
      authenticate: async () => runOAuthLogin(context, base(), region),
      logout: async () => {
        try {
          await fetch(`${base()}/logout`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ region })
          });
        } catch (e) {
          context.logger.warn(`logout failed: ${e?.message || e}`);
        }
      },
      getModels: async () => {
        try {
          return await fetchModels();
        } catch (e) {
          context.logger.warn(`getModels (${region}) failed: ${e?.message || e}`);
          return [];
        }
      },
      fetchModels: async () => {
        try {
          return await fetchModels();
        } catch (e) {
          context.logger.warn(`fetchModels (${region}) failed: ${e?.message || e}`);
          return [];
        }
      },
      getSDKConfig: async () => ({
        apiKey: "workbuddy-local",
        baseURL: `${base()}/v1`,
        headers: { "X-WorkBuddy-Region": region }
      })
    }));
  }
  let statusItem = null;
  let checkinItem = null;
  let timer = null;
  const regionLabel = (r) => r === "cn" ? "WorkBuddy" : "WorkBuddy 国际版";
  const refreshStatus = async (force = false) => {
    const h = await proxyHealth(proxy.port);
    const regions = h?.regions || [];
    if (statusItem) {
      if (!regions.length) {
        statusItem.text = "登录 WorkBuddy";
        statusItem.tooltip = "登录你的 WorkBuddy 账号以在模型选择器中使用其模型";
      } else {
        const parts = [];
        for (const r of regions) {
          const credits = await readCredits(base(), r, force);
          parts.push(credits === null ? regionLabel(r) : `${regionLabel(r)} · ${fmtCredits(credits)} 积分`);
        }
        statusItem.text = parts.join(" + ");
        statusItem.tooltip = "点击查看实时积分与管理账号（领积分、切换或登录）";
      }
    }
    if (checkinItem) {
      let daily = 0;
      let claimRegions = [];
      for (const r of regions) {
        const st = await readCheckin(base(), r, force);
        if (st?.active && !st.todayCheckedIn) {
          claimRegions.push(r);
          daily += Number(st.dailyCredit) || 0;
        }
      }
      if (claimRegions.length) {
        checkinItem.text = `领积分${daily > 0 ? ` +${fmtCredits(daily)}` : ""}`;
        checkinItem.tooltip = `今日可领：${claimRegions.map(regionLabel).join("、")}（点击领取）`;
        checkinItem.show?.();
      } else {
        checkinItem.hide?.();
      }
    }
  };
  const doClaim = async () => {
    const h = await proxyHealth(proxy.port);
    const regions = h?.regions || [];
    const eligible = [];
    for (const r of regions) {
      const st = await readCheckin(base(), r, true);
      if (st?.active && !st.todayCheckedIn)
        eligible.push(r);
    }
    if (!eligible.length) {
      context.ui?.showNotification?.("今天已经签到过了，明天再来～", { type: "info" });
      await refreshStatus(true);
      return;
    }
    await claimCreditsFlow(context, base(), eligible);
    await refreshStatus(true);
  };
  const openManageMenu = async () => {
    const ui = context.ui || {};
    if (!ui.showQuickPick)
      return;
    const h = await proxyHealth(proxy.port);
    const regions = h?.regions || [];
    const balances = {};
    const claimable = [];
    for (const r of regions) {
      const c = await readCredits(base(), r, true);
      const st = await readCheckin(base(), r, true);
      balances[r] = c === null ? "读取中…" : `${fmtCredits(c)} 积分`;
      if (st?.active && !st.todayCheckedIn)
        claimable.push(r);
    }
    const options = [];
    if (regions.length) {
      const summary = regions.map((r) => `${regionLabel(r)} ${balances[r]}`).join(" + ");
      options.push({
        label: `积分余额：${summary}`,
        description: "点击重新读取实时余额",
        value: "refresh"
      });
    }
    if (claimable.length) {
      const daily = 0;
      options.push({
        label: "领取今日积分（签到）",
        description: `可领：${claimable.map(regionLabel).join("、")}`,
        value: "claim"
      });
    }
    if (!regions.includes("global")) {
      options.push({ label: "登录国际版（WorkBuddy 国际版）", description: "workbuddy.ai / codebuddy.ai", value: "login-global" });
    }
    if (!regions.includes("cn")) {
      options.push({ label: "登录国内版（WorkBuddy）", description: "codebuddy.cn", value: "login-cn" });
    }
    if (regions.length) {
      options.push({
        label: "退出登录",
        description: regions.map(regionLabel).join("、"),
        value: "logout"
      });
    }
    const picked = await ui.showQuickPick(options, { title: "WorkBuddy 实时积分与账号" });
    const val = typeof picked === "string" ? picked : picked?.value;
    if (!val)
      return;
    if (val === "refresh") {
      await refreshStatus(true);
      return openManageMenu();
    }
    if (val === "claim") {
      await doClaim();
      return openManageMenu();
    }
    if (val === "login-global") {
      await runOAuthLogin(context, base(), "global");
      await refreshStatus(true);
      return;
    }
    if (val === "login-cn") {
      await runOAuthLogin(context, base(), "cn");
      await refreshStatus(true);
      return;
    }
    if (val === "logout") {
      let targetRegion = null;
      if (regions.length > 1 && ui.showQuickPick) {
        const choices = [
          ...regions.map((r) => ({ label: `退出 ${regionLabel(r)}`, value: r })),
          { label: "退出全部", value: "" }
        ];
        const sel = await ui.showQuickPick(choices, { title: "选择要退出的区域" });
        if (sel === undefined)
          return;
        targetRegion = typeof sel === "string" ? sel : sel?.value ?? null;
      }
      const ok = await ui.showConfirmDialog?.("确定退出登录吗？已保存的 token 会被清除。", { title: "退出登录" });
      if (ok === false)
        return;
      await fetch(`${base()}/logout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(targetRegion ? { region: targetRegion } : {})
      });
      ui.showNotification?.("已退出 WorkBuddy 登录", { type: "info" });
      await refreshStatus(true);
      return;
    }
    return { ok: true };
  };
  try {
    const cmd = context.commands?.register?.("manage", {
      title: "管理 WorkBuddy 登录与账号",
      description: "查看实时积分余额、领取每日积分、登录或退出",
      handler: openManageMenu
    });
    const claimCmd = context.commands?.register?.("claimCredits", {
      title: "领取 WorkBuddy 每日积分",
      description: "签到领取今日积分（国内版 / 国际版）",
      handler: async () => {
        await doClaim();
      }
    });
    disposables.push(cmd, claimCmd);
    statusItem = context.ui?.createStatusBarItem?.({ id: "workbuddy-status", alignment: "left", priority: 20 });
    if (statusItem) {
      statusItem.text = "WorkBuddy";
      statusItem.command = `${context.id}.manage`;
      statusItem.show?.();
    }
    checkinItem = context.ui?.createStatusBarItem?.({ id: "workbuddy-checkin", alignment: "left", priority: 21 });
    if (checkinItem) {
      checkinItem.text = "领积分";
      checkinItem.tooltip = "点击领取每日签到积分";
      checkinItem.command = `${context.id}.claimCredits`;
      checkinItem.hide?.();
    }
    refreshStatus(true);
    timer = setInterval(() => refreshStatus(true), 3 * 60 * 1000);
  } catch {}
  return {
    dispose() {
      try {
        timer && clearInterval(timer);
      } catch {}
      try {
        statusItem?.dispose?.();
      } catch {}
      for (const d of disposables)
        try {
          d?.dispose?.();
        } catch {}
      try {
        if (proxy?.child)
          proxy.child.kill();
      } catch {}
    }
  };
}
export {
  activate
};
