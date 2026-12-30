import { spawn, type ChildProcess } from "node:child_process";
import os from "node:os";

interface ProviderContext {
  settings: { get(key: string, defaultValue?: any): any; onDidChange?(cb: () => void): { dispose(): void } };
  storage?: { local?: { get(key: string, defaultValue?: any): Promise<any>; set(key: string, value: any): Promise<void> } };
  providers: { register(def: any): { dispose(): void } };
  commands: { register(id: string, handler: (...args: any[]) => any): { dispose(): void } };
  chat: { getActiveThread(): Promise<any>; getThread?(id: string): Promise<any> };
  events: { on(hook: string, handler: (...args: any[]) => any): { dispose(): void } };
  ui: {
    createStatusBarItem(opts: any): { show(): void; hide(): void; dispose(): void; text: string; tooltip: string; icon: string; command: string };
    showNotification(msg: string, opts?: any): void;
    showWarning(msg: string): void;
  };
  logger: { info(...a: any[]): void; warn(...a: any[]): void; error(...a: any[]): void };
}

type Lang = "zh" | "en";

const PROVIDER_ID = "plugin:freehand-provider:freehand";
const PLUGIN_MODEL = `${PROVIDER_ID}:freehand-agent`;

export function deepLinkCommand(platform: string, url: string): { cmd: string; args: string[] } {
  if (platform === "win32") return { cmd: "cmd", args: ["/c", "start", "", url] };
  if (platform === "darwin") return { cmd: "open", args: [url] };
  return { cmd: "xdg-open", args: [url] };
}

export function localeFromSetting(setting: unknown, systemLocale = ""): Lang {
  const s = String(setting || "auto").trim().toLowerCase();
  if (s === "auto" || s === "system" || s === "") {
    return systemLocale.toLowerCase().startsWith("zh") ? "zh" : "en";
  }
  return s === "zh" || s.startsWith("zh-") || s.startsWith("zh_") ? "zh" : "en";
}

let localeCache: { lang: Lang; at: number } | null = null;

async function getLocale(settingsObj?: { get(key: string, defaultValue?: any): any }, force = false): Promise<Lang> {
  if (!force && localeCache && Date.now() - localeCache.at < 4000) return localeCache.lang;
  const pref = String(settingsObj?.get("language", "auto") || "auto").trim().toLowerCase();
  let lang: Lang = "en";
  if (pref === "zh" || pref === "en") {
    lang = pref;
  } else {
    try {
      const data = await apiFetch("/api/settings");
      lang = localeFromSetting(data?.general?.language, Intl.DateTimeFormat().resolvedOptions().locale || "");
    } catch {
      lang = localeFromSetting("auto", Intl.DateTimeFormat().resolvedOptions().locale || "");
    }
  }
  localeCache = { lang, at: Date.now() };
  return lang;
}

const COPY = {
  zh: {
    modelName: "Freehand 智能体（CLI）",
    button: "交给 Freehand",
    tooltip: "把当前对话上下文和项目目录交给 Freehand，在跳转后的会话里继续聊",
    cancelled: "已取消本次 Freehand 任务",
    failedPrefix: "⚠️ Freehand 执行未成功：",
    errStart: (msg: string) => `无法启动 Freehand：${msg}`,
    errTimeout: (sec: number) => `Freehand 执行超时（${sec} 秒）`,
    errProcess: (msg: string) => `Freehand 进程错误：${msg}`,
    errExit: (code: unknown, tail: string) => `Freehand 退出码 ${code}\n${tail}`,
    errWrite: (msg: string) => `写入任务失败：${msg}`,
    alreadyFreehand: "当前会话已经接了 Freehand，直接在输入框里发消息就行",
    noUserMsg: "当前对话里还没有你的消息。在输入框发一句想让 Freehand 做的事，再点这个按钮",
    noActiveThread: "先打开一个对话，再点「交给 Freehand」",
    handoffFailed: (msg: string) => `交给 Freehand 失败：${msg}`,
    userLabel: "用户",
    prevUserLabel: "用户",
    assistantLabel: "助手（此前回答）",
    prevAssistantLabel: "此前助手",
    defaultModelText: "Freehand 自身默认模型",
    defaultReply: "用户：你好，请回复一句确认你能正常工作。",
    cwdRegex: /^(?:项目目录|Project directory)[:：]\s*([^\n（(]+)/m,
    prompt: (cwd: string, model: string, convo: string) => [
      `工作目录：${cwd}（如需操作子目录可自行 cd）。`,
      `底层模型配置：${model || "Freehand 自身默认模型"}。`,
      "请直接处理下面的任务。你可以使用 bash 工具，不需要其他聊天框架的工具。完成后用中文简要汇报结果。",
      "",
      convo,
    ].join("\n"),
    handoffText: (title: string, cwd: string, recent: string, lastUser: string) => [
      `【来自对话「${title}」的上下文交接】`,
      `项目目录：${cwd}（后续操作都在这个项目下进行，需要时先 cd 到这里）`,
      "",
      "近期对话背景：",
      recent || "（无）",
      "",
      "本次需要接着处理的需求：",
      lastUser,
    ].join("\n"),
  },
  en: {
    modelName: "Freehand Agent (CLI)",
    button: "Hand to Freehand",
    tooltip: "Pass the current conversation context and workspace to Freehand and continue in its chat",
    cancelled: "Cancelled this Freehand run.",
    failedPrefix: "⚠️ Freehand run failed:",
    errStart: (msg: string) => `Could not start Freehand: ${msg}`,
    errTimeout: (sec: number) => `Freehand timed out after ${sec}s.`,
    errProcess: (msg: string) => `Freehand process error: ${msg}`,
    errExit: (code: unknown, tail: string) => `Freehand exited with code ${code}\n${tail}`,
    errWrite: (msg: string) => `Failed to write task input: ${msg}`,
    alreadyFreehand: "This chat already uses Freehand. Type in the composer to keep going.",
    noUserMsg: "There is no message from you in this chat yet. Send what you want Freehand to do, then click this button.",
    noActiveThread: "Open a chat first, then click Hand to Freehand.",
    handoffFailed: (msg: string) => `Could not hand off to Freehand: ${msg}`,
    userLabel: "User",
    prevUserLabel: "User",
    assistantLabel: "Assistant (previous reply)",
    prevAssistantLabel: "Previous assistant",
    defaultModelText: "Freehand's default model",
    defaultReply: "User: Hi, reply with one line confirming you are working.",
    cwdRegex: /^(?:项目目录|Project directory)[:：]\s*([^\n（(]+)/m,
    prompt: (cwd: string, model: string, convo: string) => [
      `Working directory: ${cwd} (you may cd into subdirectories as needed).`,
      `Model configuration: ${model || "Freehand's default model"}.`,
      "Work directly on the task below using your bash tool. Do not try to call tools from another chat framework. Summarize the result concisely in the language of the user's request.",
      "",
      convo,
    ].join("\n"),
    handoffText: (title: string, cwd: string, recent: string, lastUser: string) => [
      `[Context handoff from chat "${title}"]`,
      `Project directory: ${cwd} (do the work in this directory, cd here first if needed)`,
      "",
      "Recent conversation context:",
      recent || "(none)",
      "",
      "Task to continue:",
      lastUser,
    ].join("\n"),
  },
} as const;

function apiBase(): string {
  const port = process.env.ALMA_LISTEN_PORT || process.env.ALMA_PORT || "23001";
  return `http://127.0.0.1:${port}`;
}

async function apiFetch(path: string, method = "GET", body?: any): Promise<any> {
  const res = await fetch(`${apiBase()}${path}`, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = (data && typeof data === "object" && (data.error || data.message)) || `${res.status} ${text.slice(0, 200)}`;
    throw new Error(String(msg));
  }
  return data;
}

function extractText(content: any): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((p) => p && (p.type === "text" || p.type === "output_text") && typeof p.text === "string")
      .map((p) => String(p.text || ""))
      .join("\n");
  }
  return "";
}

function messageToTurn(item: any): { role: string; text: string } | null {
  const m = item?.message && typeof item.message === "object" ? item.message : item;
  if (!m) return null;
  const role = m.role === "assistant" ? "assistant" : m.role === "user" ? "user" : null;
  if (!role) return null;
  let text = (extractText(m.parts) || extractText(m.content)).trim();
  if (role === "user" && text.startsWith("[Context:")) {
    const idx = text.lastIndexOf("[Message sent-at:");
    if (idx !== -1) text = text.slice(idx).replace(/^\[Message sent-at:[^\]]*\]\s*/, "").trim();
  }
  if (!text) return null;
  return { role, text };
}

function buildPrompt(turns: Array<{ role: string; text: string }>, cwd: string, model: string, lang: Lang): string {
  const c = COPY[lang];
  const formatted = turns
    .filter((t) => t.text.trim())
    .slice(-24)
    .map((t) => `${t.role === "assistant" ? c.assistantLabel : c.userLabel}:\n${t.text.trim()}`);
  let convo = formatted.join("\n\n");
  if (convo.length > 120000) convo = convo.slice(convo.length - 120000);
  return c.prompt(cwd, model, convo || c.defaultReply);
}

function defaultCwd(ctx: ProviderContext): string {
  return String(ctx.settings.get("cwd", "") || "").trim() || os.homedir();
}

async function resolveWorkspaceCwd(ctx: ProviderContext, threadId: string): Promise<{ cwd: string; workspaceId?: string }> {
  try {
    const thread = await apiFetch(`/api/threads/${encodeURIComponent(threadId)}`);
    const workspaceId = thread?.workspaceId ? String(thread.workspaceId) : undefined;
    if (workspaceId) {
      const list = await apiFetch("/api/workspaces");
      const items = Array.isArray(list) ? list : list?.data || [];
      const ws = items.find((w: any) => String(w.id) === workspaceId);
      if (ws?.path) return { cwd: String(ws.path), workspaceId };
    }
    return { cwd: defaultCwd(ctx), workspaceId };
  } catch {
    return { cwd: defaultCwd(ctx) };
  }
}

async function runFreehand(
  ctx: ProviderContext,
  taskPrompt: string,
  opts?: { signal?: AbortSignal | null; cwd?: string; activeChildren?: Set<ChildProcess> }
): Promise<{ ok: boolean; text: string }> {
  const c = COPY[await getLocale(ctx.settings)];
  const bin = String(ctx.settings.get("freehandPath", "freehand") || "freehand").trim();
  const model = String(ctx.settings.get("model", "") || "").trim();
  const cwd = opts?.cwd || defaultCwd(ctx);
  const timeoutMs = Number(ctx.settings.get("timeoutMs", 600000)) || 600000;
  const activeChildren = opts?.activeChildren;
  const args = ["-p", "-"];
  if (model) args.push("--model", model);

  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(bin, args, {
        cwd,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          ...process.env,
          PATH: `${os.homedir()}/.local/bin:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ""}`,
        },
      });
    } catch (err: any) {
      resolve({ ok: false, text: c.errStart(err?.message || String(err)) });
      return;
    }

    if (activeChildren) activeChildren.add(child);
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (ok: boolean, text: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts?.signal?.removeEventListener("abort", onAbort);
      if (activeChildren) activeChildren.delete(child);
      resolve({ ok, text });
    };

    const killTree = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        try { child.kill("SIGKILL"); } catch {}
      }
    };

    const timer = setTimeout(() => {
      killTree();
      finish(false, c.errTimeout(Math.round(timeoutMs / 1000)));
    }, timeoutMs);

    const onAbort = () => {
      killTree();
      finish(false, c.cancelled);
    };
    opts?.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (d) => { stdout += String(d); });
    child.stderr?.on("data", (d) => { stderr += String(d); });
    child.on("error", (err) => finish(false, c.errProcess(err.message)));
    child.on("close", (code) => {
      const clean = stdout.trim();
      if (code === 0 && clean) finish(true, clean);
      else finish(false, clean || c.errExit(code, stderr.trim().slice(-1200)));
    });

    try {
      child.stdin?.write(taskPrompt);
      child.stdin?.end();
    } catch (err: any) {
      killTree();
      finish(false, c.errWrite(err?.message || String(err)));
    }
  });
}

function sseResponse(text: string, model: string): Response {
  const id = `chatcmpl-fh-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);
  const chunk1 = JSON.stringify({
    id, object: "chat.completion.chunk", created, model,
    choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
  });
  const chunk2 = JSON.stringify({
    id, object: "chat.completion.chunk", created, model,
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
  });
  return new Response(`data: ${chunk1}\n\ndata: ${chunk2}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" },
  });
}

function jsonResponse(text: string, model: string): Response {
  return new Response(JSON.stringify({
    id: `chatcmpl-fh-${Date.now()}`, object: "chat.completion", created: Math.floor(Date.now() / 1000), model,
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  }), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } });
}

export async function activate(context: ProviderContext) {
  const activeChildren = new Set<ChildProcess>();
  const registeredDisposables: Array<{ dispose(): any }> = [];
  const linkedThreads = new Map<string, string>();

  const storageGet = async (k: string): Promise<any> => {
    try { return await context.storage?.local?.get(k, undefined); } catch { return undefined; }
  };
  const storageSet = async (k: string, v: any) => {
    try { await context.storage?.local?.set(k, v); } catch {}
  };

  const providerDisposable = context.providers.register({
    id: "freehand",
    name: "Freehand",
    authType: "none",
    sdkType: "openai-compatible",
    isAuthenticated: async () => true,
    getModels: async () => [{ id: "freehand-agent", name: COPY[await getLocale(context.settings)].modelName }],
    getSDKConfig: async () => ({
      baseURL: "http://freehand-plugin.local/v1",
      apiKey: "freehand-local",
      fetch: async (_url: string, init?: RequestInit) => {
        let body: any = {};
        try { body = typeof init?.body === "string" ? JSON.parse(init.body) : {}; } catch {}
        const lang = await getLocale(context.settings);
        const c = COPY[lang];
        const model = String(body.model || "freehand-agent");
        const configuredModel = String(context.settings.get("model", "") || "").trim();
        let cwd = defaultCwd(context);
        const turns = (Array.isArray(body.messages) ? body.messages : [])
          .map(messageToTurn)
          .filter(Boolean) as Array<{ role: string; text: string }>;
        const joined = turns.map((t) => t.text).join("\n");
        const cwdMatch = joined.match(c.cwdRegex);
        if (cwdMatch && cwdMatch[1].trim()) cwd = cwdMatch[1].trim();
        const prompt = buildPrompt(turns, cwd, configuredModel, lang);
        context.logger.info("Running Freehand for model request, prompt chars:", prompt.length);
        const result = await runFreehand(context, prompt, { signal: init?.signal as AbortSignal | undefined, cwd, activeChildren });
        const text = result.ok ? result.text : `${c.failedPrefix}\n\n${result.text}`;
        return body.stream === false ? jsonResponse(text, model) : sseResponse(text, model);
      },
    }),
  });
  registeredDisposables.push(providerDisposable);

  const item = context.ui.createStatusBarItem({ id: "run-freehand", alignment: "left", priority: 90 });
  item.icon = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>';
  item.command = "freehand-provider.run";

  const syncButtonCopy = async () => {
    const c = COPY[await getLocale(context.settings)];
    if (item.text !== c.button) item.text = c.button;
    if (item.tooltip !== c.tooltip) item.tooltip = c.tooltip;
  };
  await syncButtonCopy();
  item.show();

  let buttonVisible = true;
  let visibilitySeq = 0;
  const setButtonVisible = (visible: boolean) => {
    if (buttonVisible === visible) return;
    buttonVisible = visible;
    if (visible) item.show();
    else item.hide();
  };
  const isFreehandThread = (thread: any): boolean => {
    const model = String(thread?.model || "");
    return model === PLUGIN_MODEL || model.startsWith(`${PROVIDER_ID}:`);
  };
  const syncButtonVisibility = async (threadId?: string) => {
    const seq = ++visibilitySeq;
    try {
      const thread = threadId
        ? await apiFetch(`/api/threads/${encodeURIComponent(threadId)}`)
        : await context.chat.getActiveThread();
      if (seq !== visibilitySeq) return;
      setButtonVisible(!isFreehandThread(thread));
    } catch {}
  };
  const syncButtonState = async () => {
    await Promise.all([syncButtonCopy(), syncButtonVisibility()]);
  };
  const activationDisposable = context.events.on("thread.activated", (input: any) => {
    const threadId = input?.threadId ? String(input.threadId) : undefined;
    void syncButtonCopy();
    void syncButtonVisibility(threadId);
  });
  registeredDisposables.push(activationDisposable);
  if (context.settings.onDidChange) {
    registeredDisposables.push(context.settings.onDidChange(() => {
      localeCache = null;
      void syncButtonCopy();
    }));
  }
  void syncButtonVisibility();
  const visibilityTimer = setInterval(() => { void syncButtonState(); }, 2000);
  visibilityTimer.unref?.();
  registeredDisposables.push({ dispose: () => clearInterval(visibilityTimer) });
  const pendingHandoffs = new Map<string, Promise<any>>();

  const runHandoff = async (sourceThreadId: string, opts?: { open?: boolean }) => {
    const lang = await getLocale(context.settings);
    const c = COPY[lang];
    try {
      const source = await apiFetch(`/api/threads/${encodeURIComponent(sourceThreadId)}`);
      if (isFreehandThread(source)) {
        setButtonVisible(false);
        context.ui.showNotification(c.alreadyFreehand, { type: "info" });
        return { ok: true, alreadyFreehand: true, threadId: sourceThreadId };
      }

      const raw = await apiFetch(`/api/threads/${encodeURIComponent(sourceThreadId)}/messages`);
      const turns = (Array.isArray(raw) ? raw : []).map(messageToTurn).filter(Boolean) as Array<{ role: string; text: string }>;
      const lastUser = [...turns].reverse().find((t) => t.role === "user");
      if (!lastUser) {
        context.ui.showNotification(c.noUserMsg, { type: "warning" });
        return { ok: false, reason: "no-user-message" };
      }

      const { cwd, workspaceId } = await resolveWorkspaceCwd(context, sourceThreadId);
      const recent = turns
        .slice(-10)
        .map((t) => `${t.role === "user" ? c.prevUserLabel : c.prevAssistantLabel}: ${t.text.slice(0, 1500)}`)
        .join("\n");
      const taskText = c.handoffText(
        String(source?.title || (lang === "zh" ? "未命名" : "Untitled")).slice(0, 40),
        cwd,
        recent,
        lastUser.text
      );

      const mapKey = `linked:${sourceThreadId}`;
      let targetId = linkedThreads.get(sourceThreadId) || String((await storageGet(mapKey)) || "");
      let reuse = false;
      if (targetId) {
        try {
          const existing = await apiFetch(`/api/threads/${encodeURIComponent(targetId)}`);
          reuse = String(existing?.model || "") === PLUGIN_MODEL;
        } catch { reuse = false; }
      }

      if (!reuse) {
        const fallbackTitle = lang === "zh" ? "接力任务" : "Handoff";
        const created = await apiFetch("/api/threads", "POST", {
          title: `Freehand · ${String(source?.title || fallbackTitle).slice(0, 28)}`,
          model: PLUGIN_MODEL,
          ...(workspaceId ? { workspaceId } : {}),
          headless: opts?.open === false ? true : undefined,
        });
        targetId = String(created.id);
        linkedThreads.set(sourceThreadId, targetId);
        await storageSet(mapKey, targetId);
      }

      await apiFetch(`/api/threads/${encodeURIComponent(targetId)}/send`, "POST", { text: taskText, model: PLUGIN_MODEL });

      if (opts?.open !== false) {
        const { cmd, args } = deepLinkCommand(process.platform, `alma://thread/${targetId}`);
        try {
          const opener = spawn(cmd, args, { stdio: "ignore", detached: true });
          opener.on("error", (err) => context.logger.warn("Deep link open failed:", err?.message || String(err)));
          opener.unref();
        } catch (err: any) {
          context.logger.warn("Deep link spawn error:", err?.message || String(err));
        }
      }
      context.logger.info("Handed thread", sourceThreadId, "off to Freehand thread", targetId);
      return { ok: true, threadId: targetId, sourceThreadId };
    } catch (err: any) {
      context.ui.showWarning(c.handoffFailed(err?.message || String(err)));
      return { ok: false, reason: String(err?.message || err) };
    }
  };

  const cmdDisposable = context.commands.register("run", async (opts?: { open?: boolean; sourceThreadId?: string }) => {
    let sourceThreadId = opts?.sourceThreadId ? String(opts.sourceThreadId) : "";
    if (!sourceThreadId) {
      const active = await context.chat.getActiveThread();
      sourceThreadId = active?.id ? String(active.id) : "";
    }
    if (!sourceThreadId) {
      context.ui.showNotification(COPY[await getLocale(context.settings)].noActiveThread, { type: "warning" });
      return { ok: false, reason: "no-active-thread" };
    }
    const running = pendingHandoffs.get(sourceThreadId);
    if (running) return running;
    const task = runHandoff(sourceThreadId, opts).finally(() => { pendingHandoffs.delete(sourceThreadId); });
    pendingHandoffs.set(sourceThreadId, task);
    return task;
  });
  registeredDisposables.push(cmdDisposable, { dispose: () => item.dispose?.() });

  return {
    async dispose() {
      // 热重载时保留正在运行的 Freehand 子进程，避免 Freehand 修改本插件后触发热重载而终止自身进程。
      for (const d of registeredDisposables.reverse()) {
        try { await d.dispose(); } catch {}
      }
    },
  };
}
