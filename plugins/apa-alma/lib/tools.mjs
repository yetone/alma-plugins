/**
 * APA native tools and `tool.willExecute` access-tier gating for Alma.
 *
 * Registers the `apa_*` toolset via Alma's `context.tools.register(name, def)`: the CLI-backed tools in
 * `tool_defs.mjs`, the ones here that need their own handling (files, material commit, bulk proposals,
 * delegation and dispatch records) and `apa_declare_headless`. Same set as the Hermes plugins.
 *
 * Thread identity propagation:
 * Alma's plugin tool wrapper passes `threadId: ""` to `tool.execute(args, ctx)`,
 * whereas `tool.willExecute` receives the real `context.threadId` and may replace the
 * call's arguments (`output.args`, used by Alma for the execute call). Each `apa_*`
 * call gets a one-time random key in its own arguments that maps to the calling
 * thread; `execute` takes that key back and passes the thread as `apa --session`. Every call uses Alma's own key
 * (`apa --as <agentName>`); a call without a known key just carries no session.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CLI_TIMEOUT_MS, runApa } from "./apa.mjs";
import { MECHS, checkHandle, executor, resumeHint } from "./dispatch.mjs";
import { readMaterials } from "./materials.mjs";
import { PLUGIN_TOOL_PREFIX, checkToolAccess, runDirs } from "./headless.mjs";
import { CLI_TOOLS, EXIT23, REASON, flags, schema } from "./tool_defs.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const DECLARATION_PATH = path.join(PLUGIN_ROOT, "headless", "declaration.json");
const HEADLESS_BIN_PATH = path.join(PLUGIN_ROOT, "headless", "alma-headless-run");

const DEFAULT_PAGE_BYTES = 30000;
const MAX_PAGE_BYTES = 60000;
const LEGACY_MAX_BYTES = 200000;
const BATCH_MAX = 200;
const BATCH_DO = ["accept", "attach", "dismiss"];

// Argument key carrying the per-call key from `tool.willExecute` to `execute`.
export const CALL_KEY = "__apa_call";
// Keys of calls Alma cancelled after our hook (no execute, no didExecute) are dropped after this long.
const CALL_TTL_MS = 10 * 60 * 1000;

function isInside(candidate, root) {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function resolveConfinedPath(rawPath, runCtx) {
  const workDir = fs.realpathSync(runCtx.work_dir);
  const runDir = fs.realpathSync(runCtx.run_dir);
  const base = rawPath ? (path.isAbsolute(rawPath) ? rawPath : path.resolve(workDir, rawPath)) : workDir;
  const resolved = fs.realpathSync(base);
  if (!isInside(resolved, workDir) && !isInside(resolved, runDir)) {
    throw new Error(`path outside run_dir and work_dir is refused: ${rawPath}`);
  }
  return resolved;
}

/**
 * Slice a UTF-8 buffer starting at byte `offset` for at most `limit` bytes without
 * splitting a multi-byte UTF-8 character.
 */
function sliceUtf8Safe(buf, offset, limit) {
  const start = Math.max(0, Math.min(offset, buf.length));
  let end = Math.min(buf.length, start + limit);
  // Step back if `end` lands in the middle of a UTF-8 continuation byte (10xxxxxx).
  while (end > start && end < buf.length && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return {
    slice: buf.subarray(start, end),
    start,
    end,
    returned: end - start,
    hasMore: end < buf.length,
    nextOffset: end,
  };
}

export function readConfinedFile(threadId, { path: filePath, offset, limit, catalog, material, since, until, from, to } = {}, baseEnv = process.env) {
  if (!filePath) {
    return { ok: false, error: "path is required" };
  }
  let ctx;
  try {
    ctx = runDirs(threadId, baseEnv);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  let resolved;
  try {
    resolved = resolveConfinedPath(filePath, ctx);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    return { ok: false, error: `not a regular file: ${filePath}` };
  }
  const buf = fs.readFileSync(resolved);
  const clamp = (n) => Math.max(1, Math.min(MAX_PAGE_BYTES, Number(n) || DEFAULT_PAGE_BYTES));
  const note = Number(limit) > MAX_PAGE_BYTES ? { limit_note: `limit ${limit} is over the maximum; ${MAX_PAGE_BYTES} used` } : {};
  if (catalog || material) {
    try {
      const sel = { catalog, material, since, until, from, to, limit: clamp(limit), offset: Math.max(0, Number(offset) || 0) };
      return { ...readMaterials(buf, sel, pageBytes), ...note };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
  const paged = offset !== undefined || limit !== undefined;
  const result = pageBytes(buf, Math.max(0, Number(offset) || 0), paged ? clamp(limit) : LEGACY_MAX_BYTES);
  return { ...result, ...note };
}

function pageBytes(buf, startOffset, maxBytes) {
  const { slice, returned, hasMore, nextOffset } = sliceUtf8Safe(buf, startOffset, maxBytes);
  return {
    ok: true,
    total_bytes: buf.length,
    returned_bytes: returned,
    offset: startOffset,
    has_more: hasMore,
    next_offset: nextOffset,
    truncated: hasMore,
    ...(hasMore ? { notice: `${buf.length - nextOffset} bytes remaining; pass offset=${nextOffset} to continue` } : {}),
    content: slice.toString("utf8"),
  };
}

export function listConfinedDir(threadId, { path: dirPath = "." } = {}, baseEnv = process.env) {
  let ctx;
  try {
    ctx = runDirs(threadId, baseEnv);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  let resolved;
  try {
    resolved = resolveConfinedPath(dirPath, ctx);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  const entries = fs.readdirSync(resolved, { withFileTypes: true }).map((entry) => ({
    name: entry.name,
    type: entry.isDirectory() ? "dir" : entry.isFile() ? "file" : "other",
  }));
  return { ok: true, path: resolved, entries };
}

// Values the kernel accepts for an override (appendix A.2).
const OPTION_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:/@+\-]{0,199}$/;
const MODELS_TIMEOUT_MS = 2000;

function sortedChoices(values) {
  return [...new Set(values.map((v) => String(v).trim()).filter((v) => OPTION_VALUE.test(v)))].sort();
}

/**
 * Model choices for `overrides.model`: the `modelChoices` plugin setting (array or comma-separated) when set, else the enabled models of the enabled providers from Alma's
 * `/api/providers` as `<provider>:<model>`. Alma unreachable yields no choices (no override declared).
 */
export async function discoverModels({ baseEnv = process.env, config = null, fetchFn = globalThis.fetch } = {}) {
  const set = config?.modelChoices;
  if (set) {
    return sortedChoices(Array.isArray(set) ? set : String(set).split(","));
  }
  const apiBase = String(baseEnv.ALMA_API_URL || "http://127.0.0.1:23001").replace(/\/+$/, "");
  try {
    const res = await fetchFn(`${apiBase}/api/providers`, { signal: AbortSignal.timeout(MODELS_TIMEOUT_MS) });
    if (!res.ok) return [];
    const providers = await res.json();
    const out = [];
    for (const p of Array.isArray(providers) ? providers : []) {
      if (!p?.id || p.enabled === false || !Array.isArray(p.models)) continue;
      for (const m of p.models) {
        const id = typeof m === "string" ? m : m?.enabled === false ? "" : m?.id;
        if (id) out.push(`${p.id}:${id}`);
      }
    }
    return sortedChoices(out);
  } catch {
    return [];
  }
}

// The headless runner through Alma's plugin link (apa-alma/headless is a link to the installed version), so the
// declared command stays the same across upgrades; falls back to this copy's own path when that link points elsewhere.
function headlessBin(almaConfigDir) {
  const stable = path.join(almaConfigDir, "plugins", "apa-alma", "headless", "alma-headless-run");
  try {
    if (fs.realpathSync(stable) === fs.realpathSync(HEADLESS_BIN_PATH)) return stable;
  } catch {}
  return HEADLESS_BIN_PATH;
}

export function buildDeclaration({
  wakeReady = false,
  wakeMissing = [],
  modelChoices = [],
  almaConfigDir = process.env.ALMA_CONFIG_DIR || path.join(process.env.HOME || "", ".config", "alma"),
} = {}) {
  const body = JSON.parse(fs.readFileSync(DECLARATION_PATH, "utf8"));
  const bin = headlessBin(almaConfigDir);
  if (Array.isArray(body?.headless?.command) && body.headless.command[0] === "alma-headless-run") {
    body.headless.command = [bin, ...body.headless.command.slice(1)];
  }
  if (Array.isArray(body?.headless?.cancel?.command) && body.headless.cancel.command[0] === "alma-headless-run") {
    body.headless.cancel.command = [bin, ...body.headless.cancel.command.slice(1)];
  }
  if (modelChoices.length > 0) {
    body.overrides = {
      model: { label: { zh: "模型", en: "Model" }, args: ["--model", "{model}"], choices: modelChoices, role: "model" },
    };
  }
  body.main_session = wakeReady ? { wake: true } : wakeMissing.length > 0 ? { wake_missing: wakeMissing } : {};
  return body;
}

export function createToolbox({ runApaFn = runApa, baseEnv = process.env, config = null, getWakeStatus = null } = {}) {
  // One-time call key -> { threadId, at }, written by `tool.willExecute`, taken by `execute`.
  const calls = new Map();

  function issueCall(threadId) {
    const now = Date.now();
    for (const [key, entry] of calls) {
      if (now - entry.at > CALL_TTL_MS) calls.delete(key);
    }
    const key = crypto.randomUUID();
    calls.set(key, { threadId, at: now });
    return key;
  }

  /** The thread that made this call, from the call's own key; "" when unknown (callers then refuse). */
  function callerThread(args, ctx) {
    const key = args?.[CALL_KEY];
    const entry = typeof key === "string" ? calls.get(key) : undefined;
    if (entry) calls.delete(key);
    if (entry) return entry.threadId;
    return ctx?.threadId ? String(ctx.threadId) : "";
  }

  /** Hook: `tool.didExecute` / `tool.onError` — drop a key that execute never took. */
  function forgetCall(args) {
    const key = args?.[CALL_KEY];
    if (typeof key === "string") calls.delete(key);
  }

  /**
   * Hook: `tool.willExecute`
   * 1. Enforces per-thread read/edit/full access tier for bound APA runs.
   * 2. Gives each `apa_*` call a one-time key naming its calling thread.
   */
  async function onToolWillExecute(input, output) {
    const toolName = String(input?.tool || "");
    const threadId = String(input?.context?.threadId || "");

    const verdict = checkToolAccess(threadId, toolName, baseEnv);
    if (!verdict.allowed) {
      output.cancel = true;
      output.reason = verdict.reason;
      return;
    }

    if (toolName.startsWith(PLUGIN_TOOL_PREFIX)) {
      // Drop any key the model wrote itself; only a key issued here names a caller.
      const { [CALL_KEY]: _ignored, ...args } = input?.args && typeof input.args === "object" ? input.args : {};
      output.args = threadId ? { ...args, [CALL_KEY]: issueCall(threadId) } : args;
    }
  }

  async function runCli(args, ctx, { stdin = null } = {}) {
    const threadId = ctx?.threadId ? String(ctx.threadId) : "";
    return runApaFn(args, { threadId, stdin, timeoutMs: CLI_TIMEOUT_MS, config, baseEnv });
  }

  const execCli = async (args, ctx, opts) => JSON.stringify(await runCli(args, ctx, opts));
  const refuse = (error) => JSON.stringify({ ok: false, error });

  function materialCommit(a, ctx) {
    if (!a.content) return refuse("content is required");
    if (!a.reason) return refuse("reason is required");
    if (!a.id && !(a.kind && a.title)) return refuse("a new material needs kind and title");
    const argv = ["material", "commit", ...(a.id ? [String(a.id)] : []), "--from", "-", ...flags(a, "reason", "kind", "title", "project", "based_on", "tag")];
    return execCli(argv, ctx, { stdin: String(a.content) });
  }

  /** `apa proposals apply`: --recommended, or a disposal list on stdin (--file -), never a temp file. */
  function proposalsApply(a, ctx) {
    const { actions } = a;
    if (Boolean(a.recommended) === Boolean(actions?.length)) return refuse("give exactly one of recommended=true and actions");
    if (a.recommended) return execCli(["proposals", "apply", "--recommended", ...flags(a, "source", "project")], ctx);
    if (a.source || a.project) return refuse("source and project only narrow recommended");
    if (!Array.isArray(actions) || actions.length > BATCH_MAX) return refuse(`actions must be a list of at most ${BATCH_MAX}`);
    if (actions.some((x) => !x?.id || !BATCH_DO.includes(x.do) || (x.do === "attach") !== Boolean(x.to))) {
      return refuse("each action needs id and do (accept|attach|dismiss); to goes with attach only");
    }
    return execCli(["proposals", "apply", "--file", "-"], ctx, { stdin: JSON.stringify({ actions }) });
  }

  /** `apa delegate`: with mech the executor id is derived here; without it, assignee is given. */
  function delegate(a, ctx) {
    if (!a.parent) return refuse("parent is required");
    let argv;
    let stdin = null;
    if (a.mech) {
      let derived;
      try {
        derived = executor(a.mech, a);
      } catch (err) {
        return refuse(err.message);
      }
      argv = ["delegate", "--assignee", derived.id, "--executor", "-"];
      stdin = JSON.stringify(derived.enrollment);
    } else if (a.assignee) {
      argv = ["delegate", "--assignee", String(a.assignee)];
    } else {
      return refuse("give mech (and its parameters) for an agent, or assignee for a person");
    }
    if (a.start) {
      argv.push("--start");
      // start_model, start_thinking: "model" alone is the paseo model of a mech
      for (const k of ["model", "thinking"]) if (a[`start_${k}`]) argv.push(`--${k}`, String(a[`start_${k}`]));
    }
    const rest = flags(a, "parent", "title", "summary", "body", "priority", "project", "reason", "idempotency_key");
    return execCli([...argv, ...rest], ctx, { stdin });
  }

  /** `apa dispatch add|update|attach|untrack` for ways of delegating the plugin does not capture by itself. */
  function dispatch(a, ctx) {
    const action = a.action || "add";
    if (["update", "attach", "untrack"].includes(action) && !a.dispatch) return refuse(`dispatch is required to ${action}`);
    if (action === "update") {
      const resumable = typeof a.resumable === "boolean" ? ["--resumable", String(a.resumable)] : [];
      return execCli(["dispatch", "update", a.dispatch, ...flags(a, "state"), ...resumable], ctx);
    }
    if (action === "attach") {
      if (!a.parent) return refuse("parent is required to attach");
      return execCli(["dispatch", "attach", a.dispatch, ...flags(a, "parent", "title", "reason")], ctx);
    }
    if (action === "untrack") return execCli(["dispatch", "untrack", a.dispatch], ctx);
    if (!a.item) return refuse("item is required");
    const argv = ["dispatch", "add", a.item, ...flags(a, "session", "resumable", "cwd", "repo", "continues")];
    if (a.handle === undefined || a.handle === null) return execCli(argv, ctx);
    try {
      checkHandle(a.handle);
    } catch (err) {
      return refuse(err.message);
    }
    return execCli([...argv, "--handle", "-"], ctx, { stdin: JSON.stringify(a.handle) });
  }

  /** `apa context --scope item`, with an `alma` resume hint per dispatch. */
  async function itemHistory(a, ctx) {
    if (!a.item) return refuse("item is required");
    const res = await runCli(["context", "--scope", "item", "--item", String(a.item)], ctx);
    try {
      const out = JSON.parse(res.stdout);
      for (const h of out.history || []) for (const d of h.dispatches || []) d.alma = resumeHint(d);
      return JSON.stringify({ ...res, stdout: out });
    } catch {
      return JSON.stringify(res);
    }
  }

  function toolDefs() {
    const str = (description) => ({ type: "string", description });
    const bool = (description) => ({ type: "boolean", description });
    const int = (description) => ({ type: "integer", description });
    const tool = (description, properties, required, execute) => ({ description, parameters: schema(properties, required), execute });
    const defs = {
      apa_read_file: tool(
        "Read a text file under the run directory (e.g. the {materials_path} file) or the working directory. Read-only. " +
          "Every result says total_bytes, returned_bytes, offset, has_more and next_offset; when has_more is true you have NOT " +
          "read the whole file: continue with offset=next_offset. Page with offset/limit (bytes, limit up to 60000, default 30000). " +
          "For a materials file, catalog=true lists each material (entries, time range, bytes, fields, a sample); then " +
          "material=<name> returns that material only, optionally since/until (time window on its time_fields, since inclusive, " +
          "until exclusive) or from/to (entry numbers, to exclusive); continue with from=next_from while has_more. " +
          "Read one page per call, not many in parallel.",
        {
          path: str("File path"),
          offset: int("Byte offset to start at (default 0)"),
          limit: int("Bytes to return (default 30000, at most 60000)"),
          catalog: bool("Materials file: list the materials instead of reading"),
          material: str("Materials file: return this material only"),
          since: str("With material: entries at or after this date or RFC3339 time"),
          until: str("With material: entries before this date or RFC3339 time"),
          from: int("With material: first entry number (0-based)"),
          to: int("With material: stop before this entry number"),
        },
        ["path"],
        async (args, ctx) => JSON.stringify(readConfinedFile(ctx?.threadId, args, baseEnv)),
      ),
      apa_list_dir: tool(
        "List a directory under the run directory or the working directory. Read-only.",
        { path: str("Directory, default '.'") },
        [],
        async (args, ctx) => JSON.stringify(listConfinedDir(ctx?.threadId, args, baseEnv)),
      ),
      apa_material_commit: tool(
        "Commit a draft as a pending revision the owner must confirm (apa material commit --from -). The text goes in content, " +
          "never in a shell. New material: kind and title (e.g. kind=guideline); revision: id.",
        {
          content: str("Full text of the draft"),
          reason: REASON,
          id: str("Existing material id (revision)"),
          kind: str("Material kind, e.g. guideline"),
          title: str("Title of a new material"),
          project: str("Project id"),
          based_on: str("Revision this is based on"),
          tag: { type: "array", items: { type: "string" }, description: "Tags" },
        },
        ["content", "reason"],
        materialCommit,
      ),
      apa_proposals_apply: tool(
        "Handle proposals in bulk on the owner's behalf (apa proposals apply): recommended=true takes each proposal's recommendation " +
          "(narrow with source or project), or actions lists one disposal per proposal ('item 3 dismiss, the rest as recommended' = list the rest explicitly). " +
          "The result is per proposal; tell the owner each outcome. " + EXIT23,
        {
          recommended: bool("Apply every recommendation in scope"),
          actions: {
            type: "array",
            description: "Explicit disposals, up to 200",
            items: schema(
              { id: str("Proposal id"), do: { type: "string", enum: BATCH_DO }, to: str("attach: the existing item id"), reason: str("Reason") },
              ["id", "do"],
            ),
          },
          source: str("recommended only: narrow to a source"),
          project: str("recommended only: narrow to a project id"),
        },
        [],
        proposalsApply,
      ),
      apa_delegate: tool(
        "Create a child item and put the parent in waiting (apa delegate). For an executor APA can start itself (apa executors " +
          "marks it startable) give assignee and start=true: APA runs it and the report lands on the item; model and thinking " +
          "(start_model, start_thinking) override the executor's default with a value apa executors lists. Otherwise run it BEFORE handing work over, then " +
          "delegate with your own tools and put the child item id in the task: give mech (alma_task, herdr, or paseo with host and " +
          "profile, or provider and model) and the plugin names the executor. For a person give assignee. Exit 21 = not allowed in this project.",
        {
          parent: str("Parent item id"),
          mech: { type: "string", enum: MECHS, description: "How you will delegate" },
          agent: str("alma_task: sub-agent type"),
          host: str("paseo: the --host you will pass (machine or daemon); empty for this machine"),
          profile: str("paseo: agent profile"),
          provider: str("paseo: provider, when not using a profile"),
          model: str("paseo: model"),
          assignee: str("An executor apa executors lists (with start), or a person's id"),
          start: bool("APA starts the executor (only executors apa executors marks startable)"),
          start_model: str("start: model override, one of the values apa executors lists"),
          start_thinking: str("start: thinking override, one of the values apa executors lists"),
          title: str("Child title"),
          summary: str("Summary"),
          body: str("Body"),
          priority: str("Priority"),
          project: str("Project id"),
          reason: REASON,
          idempotency_key: str("Idempotency key"),
        },
        ["parent"],
        delegate,
      ),
      apa_dispatch: tool(
        "Record a dispatch the plugin could not capture by itself (apa dispatch add), mark one ended or lost (update), attach " +
          "one recorded without an item to its parent item (attach), or mark it not worth tracking (untrack). Dispatches through " +
          "Task, paseo and alma herdr commands are recorded automatically: on the child item they name, otherwise unattached.",
        {
          action: { type: "string", enum: ["add", "update", "attach", "untrack"], description: "add (default), update, attach or untrack" },
          parent: str("attach: the parent item"),
          title: str("attach: child title"),
          reason: REASON,
          item: str("Child item id (add)"),
          session: str("Session or agent id (add)"),
          resumable: bool("Whether that session can be resumed later"),
          cwd: str("Working directory (add)"),
          repo: str("Repository (add)"),
          continues: str("Dispatch id this continues (add)"),
          handle: {
            type: "object",
            description: "Alma's handle: {mech: alma_task|herdr|paseo, host?, agent?, pane?, target?, agent_id?, profile?, provider?, model?}. No commands, prompts or secrets.",
          },
          dispatch: str("Dispatch id (update)"),
          state: { type: "string", enum: ["ended", "lost"], description: "update: ended or lost" },
        },
        [],
        dispatch,
      ),
      apa_item_history: tool(
        "Read an item with its earlier dispatches (apa context --scope item). Each dispatch carries an 'alma' hint: resume that " +
          "session, start a new one the same way, or reference only (written by another host or not in Alma's shapes). You decide.",
        { item: str("Item id") },
        ["item"],
        itemHistory,
      ),
      apa_declare_headless: tool(
        "Submit this host's headless-run declaration to the ledger (apa declare); it takes effect after the owner confirms in Web.",
        {},
        [],
        async (_args, ctx) => {
          const status = getWakeStatus ? getWakeStatus() : { ready: false, missing: [] };
          const modelChoices = await discoverModels({ baseEnv, config });
          const body = buildDeclaration({ wakeReady: status.ready, wakeMissing: status.missing, modelChoices });
          return execCli(["declare", "-"], ctx, { stdin: JSON.stringify(body) });
        },
      ),
    };
    for (const [name, [description, properties, required, argv]] of Object.entries(CLI_TOOLS)) {
      defs[name] = tool(description, properties, required, (args, ctx) => execCli(argv(args), ctx));
    }
    // Every execute sees the calling thread in ctx.threadId, resolved from its own call key.
    for (const def of Object.values(defs)) {
      const run = def.execute;
      def.execute = (args, ctx) => {
        const threadId = callerThread(args, ctx);
        const { [CALL_KEY]: _key, ...rest } = args && typeof args === "object" ? args : {};
        return run(rest, { ...ctx, threadId });
      };
    }
    return defs;
  }

  function registerAll(context) {
    const disposables = [];
    for (const [name, def] of Object.entries(toolDefs())) {
      disposables.push(context.tools.register(name, def));
    }
    return disposables;
  }

  return {
    onToolWillExecute,
    forgetCall,
    toolDefs,
    registerAll,
  };
}
