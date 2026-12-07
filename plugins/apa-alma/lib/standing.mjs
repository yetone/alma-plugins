/**
 * Standing instructions in `<alma config>/USER.md`.
 *
 * Alma gives plugins no `chat.system.transform`, but puts USER.md into the system prompt, so the plugin keeps
 * `apa guide --template` there inside one managed block. Only the lines between the two markers are ever written;
 * everything else stays byte for byte. With unbalanced markers nothing is touched.
 *
 * Cleanup by hand (after disabling the plugin): `node <plugin dir>/lib/standing.mjs --remove`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runApa } from "./apa.mjs";
import { DELEGATE_GUIDANCE, isPreferDelegateEnabled } from "./prefer_delegate.mjs";

export const BEGIN = "<!-- apa-alma:begin -->";
export const END = "<!-- apa-alma:end -->";
const NOTE = "<!-- Managed by the APA plugin: edits between these markers are overwritten. -->";
// A marker counts only as a whole line, so prose that mentions it is never taken for a block.
const BLOCK_RE = /^<!-- apa-alma:begin -->[ \t]*\r?\n[\s\S]*?^<!-- apa-alma:end -->[ \t]*(?:\r?\n|$)/gm;
const MARKER_RE = /^<!-- apa-alma:(?:begin|end) -->[ \t]*\r?$/gm;
// The kernel appends the caller's card only when it accepted the key; without it the text is the offline fallback.
const CARD_RE = /^Your card:/m;

export function userMdPath(env = process.env) {
  return path.join(env.ALMA_CONFIG_DIR || path.join(env.HOME || os.homedir(), ".config", "alma"), "USER.md");
}

/** The blocks in `text`, or null when the markers do not pair up. */
function findBlocks(text) {
  const blocks = [...text.matchAll(BLOCK_RE)];
  const markers = text.match(MARKER_RE)?.length || 0;
  const clean = blocks.every((m) => (m[0].match(MARKER_RE)?.length || 0) === 2);
  return clean && markers === blocks.length * 2 ? blocks : null;
}

/** `text` with the managed block holding `body` (removed when `body` is null); null when it must not be touched. */
export function editBlock(text, body) {
  const blocks = findBlocks(text);
  if (!blocks) return null;
  const block = body === null ? "" : `${BEGIN}\n${NOTE}\n${body.trim()}\n${END}\n`;
  if (blocks.length === 0) {
    if (!block) return text;
    const gap = !text ? "" : text.endsWith("\n") ? "\n" : "\n\n";
    return text + gap + block;
  }
  let out = "";
  let at = 0;
  blocks.forEach((m, i) => {
    let before = text.slice(at, m.index);
    const keep = i === 0 ? block : "";
    // Removing also takes back the blank line added in front of the block.
    if (!keep) before = before.replace(/(\r?\n)\r?\n$/, "$1");
    out += before + keep;
    at = m.index + m[0].length;
  });
  return out + text.slice(at);
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
}

/** Write the block (or remove it with `body: null`) by atomic replacement. Returns "written" | "unchanged" | "refused". */
export function applyBlock(file, body) {
  if (body !== null && body.match(MARKER_RE)) return "refused";
  // A symlinked USER.md (dotfiles) is rewritten at its target, so the link survives.
  const exists = fs.existsSync(file);
  const target = exists ? fs.realpathSync(file) : file;
  const old = readText(target);
  if (old === null && body === null) return "unchanged";
  const next = editBlock(old ?? "", body);
  if (next === null) return "refused";
  if (next === old) return "unchanged";
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.apa-${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, next, { mode: 0o600 });
    if (old !== null) fs.chmodSync(tmp, fs.statSync(target).mode & 0o777);
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return "written";
}

export function hasBlock(file) {
  const text = readText(file);
  return text !== null && (findBlocks(text)?.length || 0) > 0;
}

export function createStanding({ runApaFn = runApa, baseEnv = process.env, config = null, timeoutMs = 2000, logger = console } = {}) {
  const enabled = () => config?.standingInUserMd !== false;

  /**
   * Bring USER.md up to date (or remove the block when the setting is off).
   * True when the system prompt carries the standing instructions, so no message needs to.
   */
  async function sync() {
    try {
      const file = userMdPath(baseEnv);
      if (!enabled()) {
        applyBlock(file, null);
        return false;
      }
      const res = await runApaFn(["guide", "--template"], { timeoutMs, config, baseEnv });
      // Kernel unreachable or key refused: keep the block we have instead of writing the fallback over it.
      if (res.ok && CARD_RE.test(res.stdout || "") && enabled()) {
        const extra = isPreferDelegateEnabled(config) ? `\n\n${DELEGATE_GUIDANCE}` : "";
        if (applyBlock(file, res.stdout + extra) === "refused") {
          logger.warn?.(`[apa-alma] ${file}: unpaired apa-alma markers, left untouched`);
          return false;
        }
      }
      return hasBlock(file);
    } catch (err) {
      logger.warn?.("[apa-alma] USER.md sync skipped:", err?.message || err);
      return false;
    }
  }

  return { sync };
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv[2] !== "--remove") {
    console.error("usage: node standing.mjs --remove");
    process.exit(2);
  }
  const file = userMdPath();
  const result = applyBlock(file, null);
  console.log(`${file}: ${result === "written" ? "APA block removed" : result === "unchanged" ? "no APA block" : "unpaired markers, edit by hand"}`);
  process.exit(result === "refused" ? 1 : 0);
}
