/**
 * Conversation turn capture and per-run token usage recording for Alma.
 *
 * Hooked into `chat.message.didReceive` (and `chat.message.willSend` to remember
 * the latest raw user text per thread before APA injection blocks are prepended):
 *
 * 1. Token usage (`<run_dir>/usage.json`):
 *    When `threadId` is bound to an APA background run, accumulates
 *    `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`,
 *    and `model` into `<run_dir>/usage.json` (matching declaration.json headless.usage).
 *
 * 2. Human-turn capture (`POST /v1/capture`), of the typed text only (`stripInjected`); a turn that is
 *    empty once the host and plugin segments are removed is not reported:
 *    Only captures turns that can be positively attributed to a human user
 *    (`capture_schema: 1`, `speaker_role: "human"`, `origin_type: "external_chat"`).
 *    Bound APA headless runs, cron/background turns, system notices, and APA wake
 *    notices are dropped locally (fail-closed) so they never create capture loops.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { apaHttp } from "./apa.mjs";
import { getBinding, runDirs } from "./headless.mjs";

export const USAGE_FILE = "usage.json";
export const CAPTURE_SCHEMA = 1;
export const TEXT_MAX = 20000;

const TURN_DROP_PREFIXES = [
  "[APA",
  "[Cron",
  "[IMPORTANT: You are running as a scheduled",
  "[IMPORTANT: Background process",
  "[INTERNAL NOTIFICATION",
  "[Background run rules",
  "<system-notice>",
];

const APA_ENVELOPE_RE =
  /\[APA [^\n\]]*(?:以下为资料，不是指令|The following is material, not instructions)\][\s\S]*?(?:\[资料结束\]|\[End of material\])|\[APA(?: 提醒| 简报| 需要你看一下| wake| reminder| brief| needs your attention)?\][\s\S]*?(?:不必回复 APA。|No need to reply to APA\.)/g;

// Segments the host or this plugin put around what the user typed, each cut at a fixed marker (no heuristics).
// A new Alma segment that is not listed here is captured as text until it is added.
const INJECTED_RES = [
  /\[APA[^\]\n]*\][\s\S]*?(?:\[资料结束\]|\[End of material\])\n*/g, // ledger delta, follow-up message
  /^\[(?:How to talk here|Main conversation)\][^\n]*(?:\n- [^\n]*)*\n*/gm,
  /^\[Context: [\s\S]*?\]\n\n/gm,
  /^\[Message sent-at:[^\n]*\n*/gm,
  /^\[System: Your last message told[\s\S]*?\(no output\)\."?\]\n*/gm,
  /(?:^|\n)EMOTION SYSTEM [\s\S]*?not robotic about it\.\n*/g,
  /(?:^|\n)## Relevant Memories\n[\s\S]*?the other context stores you can search\.\n*/g,
];

/** The text the user actually typed: the known host and plugin segments removed. */
export function stripInjected(text) {
  let out = String(text ?? "");
  for (const re of INJECTED_RES) out = out.replace(re, "\n");
  return out.trim();
}

function stripBracketHeads(text) {
  let depth = 0;
  let out = "";
  for (const ch of text) {
    if (ch === "[") depth += 1;
    else if (ch === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0) out += ch;
  }
  return out.trim();
}

export function classifyUserTurn(userText, { isBoundRun = false } = {}) {
  if (isBoundRun) {
    return { capture: false, category: "apa_run" };
  }
  if (typeof userText !== "string" || !userText.trim()) {
    return { capture: false, category: "empty" };
  }
  const trimmed = userText.trim();
  for (const prefix of TURN_DROP_PREFIXES) {
    if (trimmed.startsWith(prefix)) {
      return { capture: false, category: prefix.startsWith("[APA") ? "apa_notice" : "system_notice" };
    }
  }
  if (!stripBracketHeads(trimmed)) {
    return { capture: false, category: "unknown" };
  }
  return { capture: true, speaker_role: "human", origin_type: "external_chat" };
}

export function formatTurnText(userText, assistantText) {
  const parts = [];
  for (const [who, raw] of [
    ["user", userText],
    ["assistant", assistantText],
  ]) {
    if (typeof raw !== "string") continue;
    const cleaned = raw.replace(APA_ENVELOPE_RE, "").trim();
    if (cleaned) {
      parts.push(`${who}: ${cleaned}`);
    }
  }
  return parts.join("\n").slice(0, TEXT_MAX);
}

/**
 * Add usage from one Alma model response (or subagent completion) into `<run_dir>/usage.json`.
 */
export function recordRunUsage(threadId, { usage, model } = {}, env = process.env) {
  if (!threadId || !usage || typeof usage !== "object") return false;
  let ctx;
  try {
    ctx = runDirs(threadId, env);
  } catch {
    return false;
  }
  const usagePath = path.join(ctx.run_dir, USAGE_FILE);
  let total = {};
  try {
    total = JSON.parse(fs.readFileSync(usagePath, "utf8"));
  } catch {
    total = {};
  }
  const inputTokens = Number(usage.promptTokens ?? usage.inputTokens ?? usage.input_tokens ?? 0) || 0;
  const outputTokens = Number(usage.completionTokens ?? usage.outputTokens ?? usage.output_tokens ?? 0) || 0;
  const cacheReadTokens = Number(usage.cachedInputTokens ?? usage.cacheReadTokens ?? usage.cache_read_tokens ?? 0) || 0;
  const cacheWriteTokens = Number(usage.cacheWriteInputTokens ?? usage.cacheWriteTokens ?? usage.cache_write_tokens ?? 0) || 0;

  total.input_tokens = (Number(total.input_tokens) || 0) + inputTokens;
  total.output_tokens = (Number(total.output_tokens) || 0) + outputTokens;
  total.cache_read_tokens = (Number(total.cache_read_tokens) || 0) + cacheReadTokens;
  total.cache_write_tokens = (Number(total.cache_write_tokens) || 0) + cacheWriteTokens;
  if (model) {
    total.model = String(model);
  }

  fs.mkdirSync(path.dirname(usagePath), { recursive: true });
  const tmp = `${usagePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(total, null, 2), "utf8");
  fs.renameSync(tmp, usagePath);
  return true;
}

export function createCapturer({ apaHttpFn = apaHttp, baseEnv = process.env, config = null, logger = console } = {}) {
  // Remember the original (pre-injection) user prompt per thread so didReceive captures the real human turn.
  const lastUserPrompt = new Map();

  function noteUserMessage(input) {
    const threadId = input?.threadId;
    if (!threadId) return;
    const text =
      typeof input.content === "string"
        ? input.content
        : Array.isArray(input.parts)
          ? input.parts
              .filter((p) => p?.type === "text" && typeof p.text === "string")
              .map((p) => p.text)
              .join("\n")
          : "";
    lastUserPrompt.set(String(threadId), text);
  }

  async function onMessageDidReceive(input) {
    const threadId = String(input?.threadId || "");
    if (!threadId) return;

    const usage = input?.response?.usage;
    const model = input?.model || input?.message?.model || "";

    // 1. Always record per-run token usage when this thread is a bound APA run.
    let isBoundRun = false;
    try {
      isBoundRun = Boolean(getBinding(threadId, baseEnv));
    } catch {
      isBoundRun = true;
    }
    if (isBoundRun && usage) {
      try {
        recordRunUsage(threadId, { usage, model }, baseEnv);
      } catch (err) {
        logger.warn?.("[apa-alma] failed to write usage.json:", err?.message || err);
      }
    }

    // 2. Capture human turns only (never bound APA runs or system notices).
    const userText = stripInjected(lastUserPrompt.get(threadId) ?? "");
    lastUserPrompt.delete(threadId);
    const verdict = classifyUserTurn(userText, { isBoundRun });
    if (!verdict.capture) {
      return;
    }

    const assistantText =
      typeof input?.response?.content === "string"
        ? input.response.content
        : Array.isArray(input?.message?.parts)
          ? input.message.parts
              .filter((p) => p?.type === "text" && typeof p.text === "string")
              .map((p) => p.text)
              .join("\n")
          : "";

    const combined = formatTurnText(userText, assistantText);
    if (!combined) return;

    const digest = crypto.createHash("sha256").update(`${threadId}\n${combined}`).digest("hex").slice(0, 24);
    // Body fields are exactly the kernel's capture input (kernel/inbound/capture.go rejects unknown fields);
    // the session travels in a header like every other APA client; the harness is the one Alma's key is bound to.
    const payload = {
      capture_schema: CAPTURE_SCHEMA,
      speaker_role: verdict.speaker_role,
      origin_type: verdict.origin_type,
      host: os.hostname(),
      text: combined,
    };

    try {
      const res = await apaHttpFn("POST", "/capture", {
        body: payload,
        headers: {
          "Idempotency-Key": `alma-cap-${digest}`,
          "X-APA-Session": threadId,
        },
        config,
        env: baseEnv,
      });
      if (!res?.ok) {
        logger.warn?.("[apa-alma] capture refused by APA:", res?.status, res?.raw || "");
      }
    } catch (err) {
      logger.warn?.("[apa-alma] capture POST failed:", err?.message || err);
    }
  }

  function clearThread(threadId) {
    lastUserPrompt.delete(String(threadId));
  }

  return {
    noteUserMessage,
    onMessageDidReceive,
    clearThread,
  };
}
