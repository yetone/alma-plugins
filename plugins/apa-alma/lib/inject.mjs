/**
 * Per-turn ledger injection and the standing instructions (`chat.message.willSend`) for Alma.
 *
 * Conventions (Appendix A.1), aligned with the Hermes `core` and `inject` plugins:
 * - Context comes verbatim from `apa context --session <key> --scope cwd --format inject` (<= 2s timeout).
 * - The first turn of a thread in this process (new thread or Alma restart) and the first turn after a
 *   compaction use a new kernel cursor (`<threadId>~<ms>`), so the full workbench is injected again, with
 *   `--instruction <version>` (the kernel adds a notice when stale) and `apa agents check` (output unused).
 *   The first turn in this process also passes `--in-flight`.
 * - Standing instructions live in USER.md (`standing.mjs`). Without that, they ride on a thread's first
 *   message once; which threads had them is recorded on disk, so a restart does not repeat them.
 * - Compaction is detected by Alma's archive files, an internal directory: anything unexpected there means
 *   "no compaction".
 * - Any failure or timeout passes through silently and never blocks the user turn; only a missing key or a
 *   missing `apa` is said out loud.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { INJECT_TIMEOUT_MS, runApa } from "./apa.mjs";
import { DELEGATE_GUIDANCE, isPreferDelegateEnabled } from "./prefer_delegate.mjs";
import { stateDir } from "./headless.mjs";

// Version of the standing instructions this plugin ships; the kernel compares (headless/declaration_test.go).
export const INSTRUCTION_VERSION = 9;
export const SETUP_HINT =
  "Issue a key for Alma in APA Web (Settings › Agents) and save it with `apa login --as alma --url <url> --token -` (plugin README, step 1).";

/**
 * The sentence to show when `apa --as <name> whoami` says the key saved under the plugin's name belongs to another Agent,
 * else "". Alma's writes would then be recorded as that Agent, which is easy to miss without being told.
 */
export function keyOwnerProblem(res, name) {
  if (!res?.ok) return "";
  let who;
  try {
    who = JSON.parse(res.stdout);
  } catch {
    return "";
  }
  // A key of another declaration of Alma (harness "alma") is fine; so is one whose Agent is the name it was saved under.
  if (!who?.agent || who.agent === name || who.harness === "alma") return "";
  return `The APA key saved as "${name}" belongs to Agent "${who.agent}", so Alma's writes are recorded as "${who.agent}". Issue a key for Alma in APA Web (Settings › Agents) and save it with \`apa login --as ${name} --url <url> --token -\`.`;
}

/** The sentence to show when an `apa` result means the plugin is not set up, else "". */
export function setupProblem(res) {
  if (res?.exit_code === 3) return `APA refused the call: the key is missing, revoked or expired. ${SETUP_HINT}`;
  // The CLI refuses to run in an environment that still carries the old address/key variables; its error names them.
  if (res?.exit_code === 2 && res.stderr) return `The apa CLI refused to run: ${String(res.stderr).slice(0, 300)}`;
  if (res?.exit_code === -1 && String(res.stderr).startsWith("cannot run apa:")) {
    return `The apa CLI cannot be run (${res.stderr}). Put apa on Alma's PATH or set the apaBin plugin setting.`;
  }
  return "";
}

const safeThread = (id) => String(id).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120) || "unknown";

/** Highest sequence number among Alma's compaction archives of a thread; 0 when there is none or the layout changed. */
export function latestCompaction(threadId, env = process.env) {
  const root = env.ALMA_CONFIG_DIR || path.join(env.HOME || os.homedir(), ".config", "alma");
  try {
    let max = 0;
    for (const name of fs.readdirSync(path.join(root, "compaction-archive", safeThread(threadId)))) {
      const m = /^(\d+)-.*\.md$/.exec(name);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return max;
  } catch {
    return 0;
  }
}

export function createInjector({ runApaFn = runApa, timeoutMs = INJECT_TIMEOUT_MS, baseEnv = process.env, config = null, standing = null, logger = console, instructionVersion = INSTRUCTION_VERSION } = {}) {
  const keys = new Map(); // threadId -> kernel cursor key this process continues
  const warned = new Set();
  let lastStamp = 0;

  const statePath = (threadId) => path.join(stateDir(baseEnv), "threads", `${safeThread(threadId)}.json`);

  function loadState(threadId) {
    try {
      return JSON.parse(fs.readFileSync(statePath(threadId), "utf8")) || {};
    } catch {
      return {};
    }
  }

  function saveState(threadId, state) {
    try {
      const target = statePath(threadId);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${target}.${process.pid}.tmp`, JSON.stringify(state), { mode: 0o600 });
      fs.renameSync(`${target}.${process.pid}.tmp`, target);
    } catch (err) {
      logger.warn?.("[apa-alma] cannot record the thread state:", err?.message || err);
    }
  }

  async function fetchGuide(threadId) {
    const res = await runApaFn(["guide", "--template"], { threadId, timeoutMs, config, baseEnv });
    return res.ok && res.stdout ? res.stdout : "";
  }

  /** Hook: `chat.message.willSend`. Prepends APA blocks to the outgoing user message. */
  async function onMessageWillSend(input, output) {
    try {
      const threadId = input?.threadId ? String(input.threadId) : "";
      if (!threadId) return;

      const state = loadState(threadId);
      const before = JSON.stringify(state);
      const watch = config?.reinjectAfterCompaction !== false;
      const archive = watch ? latestCompaction(threadId, baseEnv) : 0;
      const compacted = watch && archive > (state.archive ?? archive);
      const firstHere = !keys.has(threadId);
      const fresh = firstHere || compacted;
      let key = keys.get(threadId);
      if (fresh) {
        lastStamp = Math.max(Date.now(), lastStamp + 1);
        key = `${threadId}~${lastStamp}`;
      }

      const args = ["context", "--session", key, "--scope", "cwd", "--format", "inject"];
      if (firstHere) args.push("--in-flight");
      if (fresh) args.push("--instruction", String(instructionVersion));
      const call = (a) => runApaFn(a, { threadId, timeoutMs, config, baseEnv });

      const [inSystemPrompt, ctxRes] = await Promise.all([
        standing ? standing.sync() : false,
        call(args),
        fresh ? call(["agents", "check"]) : null,
      ]);

      const blocks = [];
      const problem = setupProblem(ctxRes);
      if (problem && !warned.has(threadId)) {
        warned.add(threadId);
        blocks.push(`[APA plugin] APA is not connected. Tell the user: ${problem}`);
      }

      if (!inSystemPrompt && (!state.standing || compacted)) {
        const inline = [];
        if (isPreferDelegateEnabled(config)) inline.push(DELEGATE_GUIDANCE);
        const guide = problem ? "" : await fetchGuide(threadId);
        if (guide) inline.push(guide);
        if (inline.length) state.standing = true;
        blocks.push(...inline);
      }

      // A failed fresh pull is retried as fresh next turn: neither the cursor nor the archive is recorded.
      if (ctxRes.ok) {
        keys.set(threadId, key);
        if (watch) state.archive = archive;
        if (ctxRes.stdout) blocks.push(ctxRes.stdout);
      }
      if (JSON.stringify(state) !== before) saveState(threadId, state);

      if (blocks.length === 0) return;
      const prefix = blocks.join("\n\n");
      const currentContent = output?.content ?? input?.content ?? "";
      if (currentContent) {
        output.content = `${prefix}\n\n${currentContent}`;
      } else if (Array.isArray(input?.parts)) {
        output.parts = [{ type: "text", text: prefix }, ...input.parts];
      }
    } catch (err) {
      logger.warn?.("[apa-alma] chat.message.willSend skipped:", err?.message || err);
    }
  }

  function clearThread(threadId) {
    keys.delete(threadId);
    warned.delete(threadId);
    try {
      fs.rmSync(statePath(threadId), { force: true });
    } catch {}
  }

  return { onMessageWillSend, clearThread, fetchGuide };
}
