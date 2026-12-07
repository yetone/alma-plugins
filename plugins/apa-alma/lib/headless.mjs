/**
 * Plugin-local marker of the headless Alma threads `alma-headless-run` started for APA background runs.
 *
 * Alma runs every thread inside one long-lived local server process (localhost:23001), so the plugin hooks only
 * learn which thread they serve from `threadId`. `alma-headless-run` writes `<stateDir>/bindings/<threadId>.json`
 * before it sends the prompt and removes it on exit:
 *   { threadId, runId, runDir, workDir, accessTier, pid, createdAt }
 * It carries no credential: every write goes with Alma's own key (`apa --as <agentName>`). The marker is used for
 * three things only: the tool allowlist of the access tier (read/edit/full), the directories the read-only file
 * tools may read, and not capturing the headless threads as human conversation.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const HARNESS = "alma";
export const VALID_TIERS = new Set(["read", "edit", "full"]);

// Tool names as Alma sees them: plugin tools are registered as `plugin--<pluginId>--<name>`.
export const PLUGIN_TOOL_PREFIX = "plugin--apa-alma--";

// APA tools a bound background run may call in every tier (mirrors the Hermes `apa` toolset). The host-level tool
// `apa_declare_headless` is never available to a bound run.
export const RUN_APA_TOOLS = new Set([
  "apa_propose",
  "apa_ask",
  "apa_decide",
  "apa_accept",
  "apa_dismiss",
  "apa_executors",
  "apa_delegate",
  "apa_report",
  "apa_attach",
  "apa_proposals_apply",
  "apa_item_comment",
  "apa_item_thread",
  "apa_dispatch",
  "apa_item_history",
  "apa_read_file",
  "apa_list_dir",
  "apa_item_update",
  "apa_material_commit",
  "apa_item_transition",
  "apa_reminder_list",
  "apa_reminder_read",
  "apa_item_list",
  "apa_item_show",
  "apa_project_list",
  "apa_project_show",
  "apa_material_list",
  "apa_material_show",
  "apa_source_event",
  "apa_search",
  "apa_source_propose",
  "apa_source_ignore",
  "apa_source_remind",
  "apa_source_attach",
]);

// Alma built-ins every tier keeps: AttemptCompletion only returns the final answer text.
const ANY_TIER_TOOLS = new Set(["AttemptCompletion"]);
// `edit` and `full` add files and terminal (Hermes `-t apa,file,terminal,no_mcp`). Everything else (MCP, browser,
// send_file, Skill, Task, other plugins, ...) stays refused in every tier.
const FILE_TOOLS = ["Read", "Write", "Edit", "MultiEdit", "EditHashline", "NotebookEdit", "Glob", "Grep"];
const TERMINAL_TOOLS = ["Bash", "BashOutput", "KillShell", "run_script"];
export const TIER_BUILTIN_TOOLS = {
  read: ANY_TIER_TOOLS,
  edit: new Set([...ANY_TIER_TOOLS, ...FILE_TOOLS, ...TERMINAL_TOOLS]),
  full: new Set([...ANY_TIER_TOOLS, ...FILE_TOOLS, ...TERMINAL_TOOLS]),
};

export class BindingError extends Error {
  constructor(message) {
    super(message);
    this.name = "BindingError";
  }
}

/** `<ALMA_CONFIG_DIR or ~/.config/alma>/apa-state`; HOME from `env` so tests never reach the real Alma directory. */
export function stateDir(env = process.env) {
  const configRoot = env.ALMA_CONFIG_DIR || path.join(env.HOME || os.homedir(), ".config", "alma");
  return path.join(configRoot, "apa-state");
}

export function bindingsDir(env = process.env) {
  return path.join(stateDir(env), "bindings");
}

function safeId(threadId) {
  return String(threadId || "").replace(/[^a-zA-Z0-9._-]/g, "_");
}

export function bindingPath(threadId, env = process.env) {
  if (!threadId) {
    throw new BindingError("threadId is required");
  }
  return path.join(bindingsDir(env), `${safeId(threadId)}.json`);
}

/**
 * Mark an Alma thread as a headless APA run with its directories and access tier.
 * Atomic write + 0600 so concurrent readers never observe partial JSON.
 */
export function bindThread(threadId, { runId = "", runDir = "", workDir = "", accessTier = "read", pid = process.pid } = {}, env = process.env) {
  const tier = VALID_TIERS.has(accessTier) ? accessTier : "read";
  const dir = bindingsDir(env);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = bindingPath(threadId, env);
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  const payload = {
    threadId: String(threadId),
    runId: runId ? String(runId) : "",
    runDir: runDir ? String(runDir) : "",
    workDir: workDir ? String(workDir) : "",
    accessTier: tier,
    pid,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, target);
  return payload;
}

export function unbindThread(threadId, env = process.env) {
  if (!threadId) return;
  const target = bindingPath(threadId, env);
  try {
    fs.unlinkSync(target);
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
}

export function getBinding(threadId, env = process.env) {
  if (!threadId) return null;
  const target = bindingPath(threadId, env);
  try {
    const raw = fs.readFileSync(target, "utf8");
    const data = JSON.parse(raw);
    return data && typeof data === "object" ? data : null;
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw new BindingError(`cannot read thread binding for ${threadId}: ${err.message}`);
  }
}

/** The run and working directories of a headless run thread; throws BindingError for any other thread. */
export function runDirs(threadId, env = process.env) {
  const binding = getBinding(threadId, env);
  if (!binding) {
    throw new BindingError("this Alma thread is not an APA background run");
  }
  if (!binding.runDir || !binding.workDir) {
    throw new BindingError("this APA run binding names no directories");
  }
  return { run_dir: binding.runDir, work_dir: binding.workDir, accessTier: binding.accessTier || "read" };
}

function hasBindings(env) {
  try {
    return fs.readdirSync(bindingsDir(env)).some((name) => name.endsWith(".json"));
  } catch (err) {
    if (err?.code === "ENOENT") return false;
    throw err;
  }
}

/**
 * Check whether a tool call is allowed under the thread's access tier.
 * Bound runs get an allowlist per tier; anything not listed is refused. Returns { allowed: true } or
 * { allowed: false, reason: string } (Alma does not show the reason to the model, only that a hook cancelled it).
 */
export function checkToolAccess(threadId, toolName, env = process.env) {
  const name = String(toolName || "");
  if (!threadId) {
    // An unknown caller may be a bound run: refuse while any run is bound.
    return hasBindings(env)
      ? { allowed: false, reason: `Tool "${name}" refused: the calling Alma thread is unknown while APA runs are active.` }
      : { allowed: true };
  }
  const binding = getBinding(threadId, env);
  if (!binding) return { allowed: true }; // Ordinary user chat

  const tier = VALID_TIERS.has(binding.accessTier) ? binding.accessTier : "read";
  const apaTool = name.startsWith(PLUGIN_TOOL_PREFIX) ? name.slice(PLUGIN_TOOL_PREFIX.length) : "";
  if (apaTool ? RUN_APA_TOOLS.has(apaTool) : TIER_BUILTIN_TOOLS[tier].has(name)) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: `Tool "${name}" is not available in an APA ${tier}-tier run.`,
  };
}
