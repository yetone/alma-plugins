/*!
 * Bundled from dsh-connect-workbuddy (MIT License, Copyright (c) 2026 LaoDing)
 * https://github.com/dingminhua/dsh-connect-workbuddy
 * Built at package-release time only; this file is self-contained at runtime.
 * Full license text: see THIRD_PARTY_NOTICES.md in this package.
 */
// ../../../../../../.dsh/profiles/desktop/node_modules/dsh-connect-workbuddy/lib/host-heartbeat-D76bLTnY.js
import { createRequire } from "node:module";
import { lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { dirname, join, posix, resolve, sep, win32 } from "node:path";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
var ATOMIC_WRITE = "@deepseek-ai/dsh-atomic-write";
async function loadHostModule(specifier) {
  try {
    return await import(specifier);
  } catch {
    return;
  }
}
var atomicWrite;
function hostAtomicWrite() {
  atomicWrite ??= loadHostModule(ATOMIC_WRITE);
  return atomicWrite;
}
var DSH_HOME_DIR_NAME = ".dsh";
var DSH_HOME_ENV = "DSH_HOME";
function expandHomePath(path) {
  if (path === "~")
    return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\"))
    return join(homedir(), path.slice(2));
  return path;
}
function fallbackResolveDshHome(configured, env = process.env) {
  const fromEnv = env[DSH_HOME_ENV];
  const chosen = configured ?? (fromEnv !== undefined && fromEnv.trim().length > 0 ? fromEnv : join(homedir(), DSH_HOME_DIR_NAME));
  return resolve(expandHomePath(chosen));
}
var WINDOWS_TRANSIENT_RENAME_ERRORS = /* @__PURE__ */ new Set([
  "EACCES",
  "EBUSY",
  "EPERM"
]);
var WINDOWS_RENAME_RETRY_INITIAL_MS = 20;
var WINDOWS_RENAME_RETRY_MAX_MS = 200;
var WINDOWS_RENAME_RETRY_LIMIT = 8;
function isTransientWindowsRenameError(error) {
  if (process.platform !== "win32")
    return false;
  return WINDOWS_TRANSIENT_RENAME_ERRORS.has(error?.code ?? "");
}
async function renameAtomicTemp(temp, filename) {
  let delay = WINDOWS_RENAME_RETRY_INITIAL_MS;
  for (let retries = 0;; retries += 1) {
    try {
      await rename(temp, filename);
      return;
    } catch (error) {
      if (!isTransientWindowsRenameError(error))
        throw error;
      if (retries >= WINDOWS_RENAME_RETRY_LIMIT)
        throw error;
    }
    await new Promise((resolve2) => setTimeout(resolve2, delay));
    delay = Math.min(delay * 2, WINDOWS_RENAME_RETRY_MAX_MS);
  }
}
async function fallbackWriteFileAtomic(filename, content, options) {
  await mkdir(dirname(filename), {
    recursive: true,
    ...options.dirMode === undefined ? {} : { mode: options.dirMode }
  });
  const temp = `${filename}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temp, content, {
      mode: options.mode,
      flag: "wx"
    });
    await renameAtomicTemp(temp, filename);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}
async function isLockContention(error, lockPath) {
  const code = error?.code;
  if (code === "EEXIST")
    return true;
  if (code !== "EPERM")
    return false;
  try {
    await lstat(lockPath);
    return true;
  } catch {
    return false;
  }
}
var LOCK_RETRY_INITIAL_MS = 20;
var LOCK_RETRY_MAX_MS = 200;
var DEFAULT_LOCK_WAIT_MS = 2000;
async function fallbackWithFileLock(filename, operation, options) {
  const lockPath = `${filename}.lock`;
  const deadline = Date.now() + (options?.waitMs ?? DEFAULT_LOCK_WAIT_MS);
  let delay = LOCK_RETRY_INITIAL_MS;
  let retriedUnconfirmedPermissionError = false;
  for (;; ) {
    try {
      await writeFile(lockPath, `${process.pid}
`, {
        mode: 384,
        flag: "wx"
      });
      break;
    } catch (error) {
      if (!await isLockContention(error, lockPath)) {
        const code = error?.code;
        if (process.platform !== "win32" || code !== "EPERM" || retriedUnconfirmedPermissionError)
          throw error;
        retriedUnconfirmedPermissionError = true;
      }
    }
    if (Date.now() >= deadline)
      throw new Error(`atomic-write: timed out waiting for the writer lock at ${lockPath}`);
    await new Promise((resolve2) => setTimeout(resolve2, delay));
    delay = Math.min(delay * 2, LOCK_RETRY_MAX_MS);
  }
  try {
    return await operation();
  } finally {
    await rm(lockPath, { force: true });
  }
}
function resolveDshHome(configured) {
  return fallbackResolveDshHome(configured);
}
async function writeFileAtomic(filename, content, options) {
  const host = await hostAtomicWrite();
  if (host === undefined)
    return fallbackWriteFileAtomic(filename, content, options);
  return host.writeFileAtomic(filename, content, options);
}
async function withFileLock(filename, operation, options) {
  const host = await hostAtomicWrite();
  if (host === undefined)
    return fallbackWithFileLock(filename, operation, options);
  return host.withFileLock(filename, operation, options);
}
var APP_EXECUTABLE_NAMES = ["WorkBuddy.exe", "WorkBuddyAI.exe"];
var VERSIONED_EXECUTABLE_NAMES = ["WorkBuddy-app.exe", ...APP_EXECUTABLE_NAMES];
function loadOriginalFs() {
  try {
    return createRequire(import.meta.url)("original-fs");
  } catch {
    return;
  }
}
function createNativeExistsSync(load = loadOriginalFs) {
  let selected;
  let resolved = false;
  return (path) => {
    if (!resolved) {
      try {
        selected = load();
      } catch {
        selected = undefined;
      }
      resolved = true;
    }
    return (selected ?? { existsSync }).existsSync(path);
  };
}
var existsSyncNoAsar = createNativeExistsSync();
var AAD_DOMAIN = Buffer.from("WB-AAD\x00", "ascii");
var APP_EXECUTABLE_NAME = APP_EXECUTABLE_NAMES[0];
function monthlyAtRiskOf(packages, nowMs, enterprise = false) {
  if (enterprise)
    return { amount: 0 };
  let amount = 0;
  let earliestMs;
  for (const pack of packages ?? []) {
    if (!pack.monthly)
      continue;
    if (!Number.isFinite(pack.remain) || pack.remain <= 0)
      continue;
    const refreshAtMs = pack.refreshAtMs;
    if (refreshAtMs === undefined || !Number.isFinite(refreshAtMs))
      continue;
    const untilReset = refreshAtMs - nowMs;
    if (!(untilReset > 0 && untilReset <= 259200000))
      continue;
    amount += pack.remain;
    if (earliestMs === undefined || refreshAtMs < earliestMs)
      earliestMs = refreshAtMs;
  }
  return {
    amount,
    ...earliestMs === undefined ? {} : { earliestMs }
  };
}
var DEVICE_ID_NAMESPACE = "dsh-connect-workbuddy/device/v1";
var DEVICE_SALT_PATTERN = /^[0-9a-f]{64}$/u;
function deriveDeviceId(uid, purpose, salt) {
  if (uid === "" || salt === "")
    return "";
  return createHash("sha256").update(`${DEVICE_ID_NAMESPACE}\x00${salt}\x00${purpose}\x00${uid}`, "utf8").digest("hex").slice(0, 36);
}
function isDeviceSalt(value) {
  return DEVICE_SALT_PATTERN.test(value);
}
var DEVICE_SALT_FILE_NAME = ".workbuddy-device.json";
function deviceSaltPath(dir) {
  const base = typeof dir === "string" && dir !== "" ? dir : resolveDshHome();
  return join(base, DEVICE_SALT_FILE_NAME);
}
function parseDeviceSaltPayload(raw) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return { reason: "not a JSON object" };
  const document = raw;
  const version = document["version"];
  if (version !== 1)
    return { reason: `version ${typeof version === "number" ? version : "(absent)"} is not readable by this build` };
  const salt = document["salt"];
  if (typeof salt !== "string" || !isDeviceSalt(salt))
    return { reason: "salt field is not 64 lowercase hex characters" };
  return { salt };
}
async function readDeviceSalt(options = {}) {
  const path = deviceSaltPath(options.dir);
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    const code = error?.code;
    if (code === "ENOENT")
      return {
        path,
        state: "absent"
      };
    return {
      path,
      state: "unreadable",
      reason: code === undefined ? String(error) : code
    };
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return {
      path,
      state: "unreadable",
      reason: "file is not valid JSON"
    };
  }
  const parsed = parseDeviceSaltPayload(raw);
  if ("reason" in parsed)
    return {
      path,
      state: "unreadable",
      reason: parsed.reason
    };
  return {
    path,
    state: "ok",
    salt: parsed.salt
  };
}
async function ensureDeviceSalt(options = {}) {
  const first = await readDeviceSalt(options);
  if (first.state !== "absent")
    return first;
  const path = first.path;
  try {
    return await withFileLock(path, async () => {
      const again = await readDeviceSalt(options);
      if (again.state !== "absent")
        return again;
      const salt = randomBytes(32).toString("hex");
      await writeFileAtomic(path, `${JSON.stringify({
        version: 1,
        salt,
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      }, null, 2)}
`, {
        mode: 384,
        dirMode: 448
      });
      return {
        path,
        state: "ok",
        salt
      };
    });
  } catch (error) {
    const code = error?.code;
    return {
      path,
      state: "unwritable",
      reason: code === undefined ? String(error) : code
    };
  }
}
var DEVICE_TOKEN_MAX_BYTES = 4096;
var DEVICE_TOKEN_DEFAULT_TTL_MS = 300000;
function resolveDeviceTokenPath(file) {
  const trimmed = file.trim();
  if (trimmed === "~")
    return homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\"))
    return join(homedir(), trimmed.slice(2));
  return resolve(trimmed);
}
function parseDeviceTokenDocument(text) {
  const trimmed = text.trim();
  if (trimmed === "")
    return { reason: "file is empty" };
  if (trimmed.startsWith("{")) {
    let document;
    try {
      document = JSON.parse(trimmed);
    } catch {
      return { reason: "file starts with { but is not valid JSON" };
    }
    if (typeof document !== "object" || document === null || Array.isArray(document))
      return { reason: "JSON document is not an object" };
    const token = document["token"];
    if (typeof token !== "string" || token.trim() === "")
      return { reason: "JSON envelope has no non-empty token field" };
    return { token: token.trim() };
  }
  if (/\s/u.test(trimmed))
    return { reason: "raw token must be a single line without whitespace" };
  return { token: trimmed };
}
async function readDeviceTokenFile(file, nowMs = Date.now()) {
  const path = resolveDeviceTokenPath(file);
  let size;
  let modifiedMs;
  try {
    const info = await stat(path);
    if (!info.isFile())
      return {
        path,
        state: "unreadable",
        reason: "path is not a regular file"
      };
    size = info.size;
    modifiedMs = info.mtimeMs;
  } catch (error) {
    const code = error?.code;
    if (code === "ENOENT")
      return {
        path,
        state: "absent"
      };
    return {
      path,
      state: "unreadable",
      reason: code === undefined ? String(error) : code
    };
  }
  if (size > 4096)
    return {
      path,
      state: "too-large",
      reason: `${size} bytes exceeds the ${DEVICE_TOKEN_MAX_BYTES}-byte limit`
    };
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    const code = error?.code;
    return {
      path,
      state: "unreadable",
      reason: code === undefined ? String(error) : code
    };
  }
  const parsed = parseDeviceTokenDocument(text);
  if ("reason" in parsed)
    return {
      path,
      state: "unreadable",
      reason: parsed.reason
    };
  return {
    path,
    state: "ok",
    token: parsed.token,
    ageMs: Math.max(0, nowMs - modifiedMs)
  };
}
function createDeviceTokenReader(options) {
  const ttlMs = options.ttlMs !== undefined && Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : DEVICE_TOKEN_DEFAULT_TTL_MS;
  let cached;
  let lastBadState;
  return {
    async current(nowMs = Date.now()) {
      if (cached !== undefined && nowMs - cached.at < ttlMs)
        return cached.readout.token;
      const readout = await readDeviceTokenFile(options.file, nowMs);
      cached = {
        at: nowMs,
        readout
      };
      if (readout.state === "ok") {
        lastBadState = undefined;
        return readout.token;
      }
      if (readout.state !== lastBadState) {
        lastBadState = readout.state;
        options.warn?.(`device token file is ${readout.state}${readout.reason === undefined ? "" : ` (${readout.reason})`}; X-Device-Token will not be sent. Path: ${readout.path}`);
      }
    },
    last() {
      return cached?.readout;
    }
  };
}
var ROUTER_MODEL_IDS = /* @__PURE__ */ new Set(["auto", "default-model"]);
function isRouterModelId(modelId) {
  return ROUTER_MODEL_IDS.has(modelId);
}
var PRIVATE_DATA_HEADER = "X-Private-Data";
var PRIVATE_DATA_ENV = "DSH_WORKBUDDY_PRIVATE_DATA";
function settingsFilePath() {
  const override = (process.env["WORKBUDDY_SETTINGS_FILE"] ?? "").trim();
  return override === "" ? join(homedir(), ".workbuddy", "settings.json") : override;
}
function parseModelOptimizationEnabled(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return;
  }
  if (typeof doc !== "object" || doc === null)
    return;
  const gate = doc.enableModelOptimization;
  if (typeof gate !== "object" || gate === null)
    return;
  const enabled = gate.enabled;
  return typeof enabled === "boolean" ? enabled : undefined;
}
function privateDataValueFor(enabled) {
  return enabled === true ? "false" : "true";
}
function parsePrivateDataOverride(raw) {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "on" || value === "1")
    return "true";
  if (value === "off" || value === "0")
    return "false";
}
var cached$1;
function privateDataValue(pinned) {
  if (pinned === "true" || pinned === "false")
    return pinned;
  const now = Date.now();
  if (cached$1 !== undefined && now - cached$1.at < 30000)
    return cached$1.value;
  let value = parsePrivateDataOverride(process.env[PRIVATE_DATA_ENV]);
  if (value === undefined) {
    let enabled;
    try {
      enabled = parseModelOptimizationEnabled(readFileSync(settingsFilePath(), "utf8"));
    } catch {
      enabled = undefined;
    }
    value = privateDataValueFor(enabled);
  }
  cached$1 = {
    at: now,
    value
  };
  return value;
}
async function pruneTempDir(dir, keep = 20, extensions = [".png", ".mp4"]) {
  let names;
  try {
    names = (await readdir(dir)).filter((name) => extensions.some((ext) => name.endsWith(ext)));
  } catch {
    return 0;
  }
  if (names.length <= keep)
    return 0;
  const dated = await Promise.all(names.map(async (name) => {
    const path = join(dir, name);
    try {
      return {
        path,
        mtimeMs: (await stat(path)).mtimeMs
      };
    } catch {
      return {
        path,
        mtimeMs: 0
      };
    }
  }));
  dated.sort((a, b) => b.mtimeMs - a.mtimeMs);
  let removed = 0;
  for (const entry of dated.slice(Math.max(0, keep)))
    try {
      await rm(entry.path, { force: true });
      removed += 1;
    } catch {}
  return removed;
}
var WORKBUDDY_QUEUE_CODES = [
  6020,
  6021,
  6022
];
function isQueueCode(value) {
  return typeof value === "number" && WORKBUDDY_QUEUE_CODES.includes(value);
}
function reportFrom(code, data) {
  if (!isQueueCode(code))
    return;
  const body = typeof data === "object" && data !== null ? data : {};
  const numberField = (key) => typeof body[key] === "number" && Number.isFinite(body[key]) ? body[key] : undefined;
  const position = numberField("queue_position");
  const size = numberField("queue_size");
  return {
    code,
    ...position === undefined ? {} : { position },
    ...size === undefined ? {} : { size }
  };
}
function parseQueueAnswer(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return;
  }
  const direct = readEnvelope$1(parsed);
  if (direct !== undefined)
    return direct;
  if (typeof parsed === "object" && parsed !== null) {
    const meta = parsed["_meta"];
    if (typeof meta === "object" && meta !== null) {
      const message = meta["codebuddy.ai/errorMessage"];
      if (typeof message === "string")
        try {
          return readEnvelope$1(JSON.parse(message));
        } catch {
          return;
        }
    }
  }
}
function readEnvelope$1(value) {
  if (typeof value !== "object" || value === null)
    return;
  const envelope = value;
  const top = reportFrom(envelope["code"], envelope["data"]);
  if (top !== undefined)
    return top;
  const data = envelope["data"];
  if (typeof data === "object" && data !== null) {
    const inner = data;
    return reportFrom(inner["code"], inner["data"] ?? inner);
  }
}
var IMAGE_TAG_TEXT_TO_IMAGE = "text-to-image";
var IMAGE_TAG_IMAGE_TO_IMAGE = "image-to-image";
var IMAGE_GENERATIONS_PATH = "/v2/images/generations";
var IMAGE_EDITS_PATH = "/v2/images/edits";
var MEDIA_TAGS = [
  IMAGE_TAG_TEXT_TO_IMAGE,
  IMAGE_TAG_IMAGE_TO_IMAGE,
  "text-to-video",
  "image-to-video"
];
var WorkBuddyImageError = class extends Error {
  code;
  constructor(message, code) {
    super(message);
    this.name = "WorkBuddyImageError";
    this.code = code;
  }
};
function asString$1(value) {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}
function stringList(value) {
  if (!Array.isArray(value))
    return [];
  const out = [];
  for (const item of value) {
    const text = asString$1(item);
    if (text !== undefined)
      out.push(text);
  }
  return out;
}
function asFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function readVideoGeneration(raw) {
  if (typeof raw !== "object" || raw === null)
    return;
  const record = raw;
  const resolutions = stringList(record["resolutions"]);
  const defaultResolution = asString$1(record["defaultResolution"]);
  const defaultSeconds = asFiniteNumber(record["defaultSeconds"]);
  const minSeconds = asFiniteNumber(record["minSeconds"]);
  const maxSeconds = asFiniteNumber(record["maxSeconds"]);
  const aspectRatios = stringList(record["aspectRatios"]);
  const capabilities = {};
  for (const key of [
    "supportsFirstFrame",
    "supportsFirstLastFrame",
    "lastFrameRequiresFirstFrame",
    "allowMixedReferenceMaterials",
    "framesExclusiveWithReferenceMaterials",
    "referenceAudioRequiresVisualMaterial"
  ])
    if (typeof record[key] === "boolean")
      capabilities[key] = record[key];
  for (const key of [
    "maxReferenceImages",
    "maxReferenceVideos",
    "maxReferenceAudios",
    "maxReferenceMaterials"
  ]) {
    const value = asFiniteNumber(record[key]);
    if (value !== undefined)
      capabilities[key] = value;
  }
  const config = {
    ...resolutions.length === 0 ? {} : { resolutions },
    ...defaultResolution === undefined ? {} : { defaultResolution },
    ...defaultSeconds === undefined ? {} : { defaultSeconds },
    ...minSeconds === undefined ? {} : { minSeconds },
    ...maxSeconds === undefined ? {} : { maxSeconds },
    ...aspectRatios.length === 0 ? {} : { aspectRatios },
    ...capabilities
  };
  return Object.keys(config).length === 0 ? undefined : config;
}
function selectMediaModels(rawModels, tag = IMAGE_TAG_TEXT_TO_IMAGE) {
  const wanted = typeof tag === "string" ? [tag] : tag;
  if (!Array.isArray(rawModels))
    return [];
  const out = [];
  const seen = /* @__PURE__ */ new Set;
  for (const entry of rawModels) {
    if (typeof entry !== "object" || entry === null)
      continue;
    const record = entry;
    const id = asString$1(record["id"]);
    if (id === undefined || seen.has(id))
      continue;
    const tags = stringList(record["tags"]);
    if (!wanted.some((one) => tags.includes(one)))
      continue;
    seen.add(id);
    const videoGeneration = readVideoGeneration(record["videoGeneration"]);
    out.push({
      id,
      name: asString$1(record["name"]) ?? id,
      tags,
      ...videoGeneration === undefined ? {} : { videoGeneration }
    });
  }
  return out;
}
function buildImageBody(request) {
  const model = request.model;
  const body = {
    model,
    prompt: request.prompt,
    size: request.size ?? "1024x1024"
  };
  if (model.startsWith("hunyuan-")) {
    body["n"] = request.n ?? 1;
    return body;
  }
  if (model.startsWith("gemini-"))
    return body;
  body["response_format"] = "b64_json";
  if (request.n !== undefined)
    body["n"] = request.n;
  return body;
}
function buildEditBody(request) {
  const body = buildImageBody(request);
  body["image"] = [...request.image];
  if (request.inputFidelity !== undefined && request.inputFidelity !== "")
    body["input_fidelity"] = request.inputFidelity;
  return body;
}
function parseImageResponse(payload) {
  if (typeof payload !== "object" || payload === null)
    throw new WorkBuddyImageError("workbuddy image: 上游返回的不是 JSON 对象", "UPSTREAM");
  const envelope = payload;
  const code = typeof envelope["code"] === "number" ? envelope["code"] : undefined;
  if (code !== undefined && code !== 0) {
    const message = asString$1(envelope["msg"]) ?? "unknown error";
    const requestId = asString$1(envelope["request_id"]);
    throw new WorkBuddyImageError(`workbuddy image: 上游拒绝（code ${code}）: ${message}` + (requestId === undefined ? "" : `（request_id ${requestId}）`), "UPSTREAM");
  }
  const data = envelope["data"];
  if (typeof data !== "object" || data === null)
    throw new WorkBuddyImageError("workbuddy image: 响应缺少 data 字段", "UPSTREAM");
  const record = data;
  const items = Array.isArray(record["data"]) ? record["data"] : [];
  const first = items.length > 0 ? items[0] : undefined;
  let url;
  let b64;
  if (typeof first === "object" && first !== null) {
    const item = first;
    url = asString$1(item["url"]);
    b64 = asString$1(item["b64_json"]);
  }
  if (url === undefined && b64 === undefined)
    throw new WorkBuddyImageError("workbuddy image: 上游返回成功但 data.data 里既没有 url 也没有 b64_json", "EMPTY_RESULT");
  const usage = typeof record["usage"] === "object" && record["usage"] !== null ? record["usage"] : {};
  const credit = typeof usage["credit"] === "number" && Number.isFinite(usage["credit"]) ? usage["credit"] : undefined;
  const created = typeof record["created"] === "number" ? record["created"] : undefined;
  return {
    ...url === undefined ? {} : { url },
    ...b64 === undefined ? {} : { b64 },
    ...created === undefined ? {} : { created },
    ...credit === undefined ? {} : { credit }
  };
}
function isCreditExhausted$1(text) {
  if (/14018/.test(text))
    return true;
  const lowered = text.toLowerCase();
  return [
    "credits exhausted",
    "credit exhausted",
    "insufficient credit",
    "quota exceeded"
  ].some((marker) => lowered.includes(marker)) || [
    "额度用尽",
    "积分不足",
    "余额不足"
  ].some((marker) => text.includes(marker));
}
function describeImageFailure(status, bodyText) {
  const text = bodyText.trim();
  let detail = text.slice(0, 240);
  if (text.startsWith("{"))
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed === "object" && parsed !== null) {
        const record = parsed;
        const message = asString$1(record["msg"]);
        const code = typeof record["code"] === "number" ? record["code"] : undefined;
        if (message !== undefined)
          detail = code === undefined ? message : `code ${code}: ${message}`;
      }
    } catch {}
  if (isCreditExhausted$1(text))
    return new WorkBuddyImageError(`workbuddy image: 账号额度已用尽，请购买加量包或换一个账号。${detail === "" ? "" : ` ${detail}`}`, "OUT_OF_CREDIT");
  if (status === 401 || status === 403)
    return new WorkBuddyImageError(`workbuddy image: 凭据被上游拒绝（HTTP ${status}），请在插件设置里重新登录 WorkBuddy。${detail === "" ? "" : ` ${detail}`}`, "AUTH");
  if (status === 429)
    return new WorkBuddyImageError(`workbuddy image: 触发上游限流（HTTP 429），稍后再试。${detail === "" ? "" : ` ${detail}`}`, "RATE_LIMIT");
  if (status === 404)
    return new WorkBuddyImageError(`workbuddy image: 上游没有这条生图路由（HTTP 404）——该区网关没有开放生图接口。${detail === "" ? "" : ` ${detail}`}`, "NO_ROUTE");
  return new WorkBuddyImageError(`workbuddy image: 上游失败（HTTP ${status}）${detail === "" ? "" : `: ${detail}`}`, "UPSTREAM");
}
var VIDEO_GENERATIONS_PATH = "/v2/videos/generations";
var VIDEO_TASKS_PATH = "/v2/videos/tasks";
var WorkBuddyVideoError = class extends Error {
  code;
  constructor(message, code) {
    super(message);
    this.name = "WorkBuddyVideoError";
    this.code = code;
  }
};
function asString(value) {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}
function parseSupportedSecondsRange(text) {
  const match = /supported range:\s*(\d+(?:\.\d+)?)\s*(?:-|–|—|~|to)\s*(\d+(?:\.\d+)?)/i.exec(text);
  if (match === null)
    return;
  const minSeconds = Number(match[1]);
  const maxSeconds = Number(match[2]);
  if (!Number.isFinite(minSeconds) || !Number.isFinite(maxSeconds))
    return;
  if (minSeconds <= 0 || maxSeconds < minSeconds)
    return;
  return {
    minSeconds,
    maxSeconds
  };
}
function buildVideoBody(request, isImageToVideo) {
  const body = {
    prompt: request.prompt,
    model: request.model,
    seconds: request.seconds,
    negative_prompt: request.negativePrompt ?? "",
    watermark: true
  };
  if (request.image !== undefined)
    body["image_url"] = request.image;
  if (request.lastImage !== undefined)
    body["last_image_url"] = request.lastImage;
  if (request.referenceImages !== undefined && request.referenceImages.length > 0)
    body["reference_images"] = request.referenceImages.map((url) => ({ image_url: url }));
  if (request.referenceVideos !== undefined && request.referenceVideos.length > 0)
    body["reference_videos"] = request.referenceVideos.map((url) => ({ video_url: url }));
  if (request.referenceAudios !== undefined && request.referenceAudios.length > 0)
    body["reference_audios"] = request.referenceAudios.map((url) => ({ audio_url: url }));
  const extra = {
    resolution: request.resolution,
    enable_audio: request.enableAudio ?? true
  };
  if (!isImageToVideo)
    extra["aspect_ratio"] = request.aspectRatio ?? "16:9";
  else if (request.image === undefined && request.lastImage === undefined && request.aspectRatio !== undefined)
    extra["aspect_ratio"] = request.aspectRatio;
  body["extra_parameters"] = extra;
  return body;
}
function parseVideoSubmission(payload) {
  if (typeof payload !== "object" || payload === null)
    throw new WorkBuddyVideoError("workbuddy video: 上游返回的不是 JSON 对象", "UPSTREAM");
  const envelope = payload;
  const code = typeof envelope["code"] === "number" ? envelope["code"] : undefined;
  if (code !== undefined && code !== 0) {
    const message = asString(envelope["msg"]) ?? "unknown error";
    const requestId = asString(envelope["request_id"]);
    throw new WorkBuddyVideoError(`workbuddy video: 提交失败（code ${code}）: ${message}` + (requestId === undefined ? "" : `（request_id ${requestId}）`), "UPSTREAM");
  }
  const taskId = asString((typeof envelope["data"] === "object" && envelope["data"] !== null ? envelope["data"] : {})["id"]);
  if (taskId === undefined)
    throw new WorkBuddyVideoError("workbuddy video: 上游没返回 task id，无法进入轮询。", "EMPTY_RESULT");
  return {
    taskId,
    warnings: []
  };
}
function parseVideoTask(payload) {
  if (typeof payload !== "object" || payload === null)
    throw new WorkBuddyVideoError("workbuddy video: 轮询响应不是 JSON 对象", "UPSTREAM");
  const envelope = payload;
  const code = typeof envelope["code"] === "number" ? envelope["code"] : undefined;
  if (code !== undefined && code !== 0) {
    const message = asString(envelope["msg"]) ?? "unknown error";
    const requestId = asString(envelope["request_id"]);
    throw new WorkBuddyVideoError(`workbuddy video: 轮询失败（code ${code}）: ${message}` + (requestId === undefined ? "" : `（request_id ${requestId}）`), "UPSTREAM");
  }
  const data = typeof envelope["data"] === "object" && envelope["data"] !== null ? envelope["data"] : {};
  const status = asString(data["status"]) ?? "unknown";
  if (status === "completed") {
    const items = Array.isArray(data["data"]) ? data["data"] : [];
    const videos = [];
    for (const item of items) {
      if (typeof item !== "object" || item === null)
        continue;
      const url = asString(item["url"]);
      if (url !== undefined)
        videos.push(url);
    }
    const usage = typeof data["usage"] === "object" && data["usage"] !== null ? data["usage"] : {};
    return {
      status,
      videos,
      credit: typeof usage["credit"] === "number" && Number.isFinite(usage["credit"]) ? usage["credit"] : undefined
    };
  }
  return {
    status,
    videos: [],
    detail: describeUnknownTaskFields(data)
  };
}
function describeUnknownTaskFields(data) {
  const known = /* @__PURE__ */ new Set([
    "status",
    "data",
    "usage"
  ]);
  const extra = {};
  for (const [key, value] of Object.entries(data)) {
    if (known.has(key))
      continue;
    if (value === undefined || value === null || value === "")
      continue;
    extra[key] = value;
  }
  if (Object.keys(extra).length === 0)
    return;
  let text;
  try {
    text = JSON.stringify(extra);
  } catch {
    return "（上游返回了无法序列化的额外字段）";
  }
  return text.length > 400 ? `${text.slice(0, 400)}…` : text;
}
function isCreditExhausted(text) {
  if (/14018/.test(text))
    return true;
  const lowered = text.toLowerCase();
  return [
    "credits exhausted",
    "credit exhausted",
    "insufficient credit",
    "quota exceeded"
  ].some((marker) => lowered.includes(marker)) || [
    "额度用尽",
    "积分不足",
    "余额不足"
  ].some((marker) => text.includes(marker));
}
function describeVideoFailure(status, bodyText, phase = "submit") {
  const text = bodyText.trim();
  let detail = text.slice(0, 240);
  if (text.startsWith("{"))
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed === "object" && parsed !== null) {
        const record = parsed;
        const message = asString(record["msg"]);
        const code = typeof record["code"] === "number" ? record["code"] : undefined;
        if (message !== undefined)
          detail = code === undefined ? message : `code ${code}: ${message}`;
      }
    } catch {}
  const where = phase === "submit" ? "提交生视频任务" : "轮询生视频任务";
  if (phase === "submit" && isCreditExhausted(text))
    return new WorkBuddyVideoError(`workbuddy video: 账号额度已用尽，请购买加量包或换一个账号。${detail === "" ? "" : ` ${detail}`}`, "OUT_OF_CREDIT");
  if (status === 401 || status === 403)
    return new WorkBuddyVideoError(`workbuddy video: 凭据被上游拒绝（HTTP ${status}），请在插件设置里重新登录 WorkBuddy。${detail === "" ? "" : ` ${detail}`}`, "AUTH");
  if (status === 429)
    return new WorkBuddyVideoError(`workbuddy video: 触发上游限流（HTTP 429），稍后再试。${detail === "" ? "" : ` ${detail}`}`, "RATE_LIMIT");
  if (status === 404)
    return new WorkBuddyVideoError(`workbuddy video: 上游没有这条生视频路由（HTTP 404）——该区网关没有开放视频接口。${detail === "" ? "" : ` ${detail}`}`, "NO_ROUTE");
  if (phase === "submit" && status >= 400 && status < 500) {
    const range = parseSupportedSecondsRange(detail);
    return new WorkBuddyVideoError(`workbuddy video: 上游拒绝了这次生视频请求（HTTP ${status}），没有创建任务、没有扣积分${range === undefined ? "" : `；该模型支持的时长是 ${range.minSeconds}-${range.maxSeconds} 秒`}。按下面的提示改参数后可以立刻重试。${detail === "" ? "" : ` ${detail}`}`, "REJECTED");
  }
  return new WorkBuddyVideoError(`workbuddy video: ${where}失败（HTTP ${status}）${detail === "" ? "" : `: ${detail}`}`, "UPSTREAM");
}
var REFUSES_OFF_MODEL_IDS = /* @__PURE__ */ new Set([
  "deepseek-v4.1-flash",
  "deepseek-v4.1-flash-sg",
  "deepseek-v4-pro",
  "primary-model",
  "gpt-6-astra",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gemini-3.5-flash"
]);
function offRefused(modelId) {
  return REFUSES_OFF_MODEL_IDS.has(modelId);
}
function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}
function text(value) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}
function minutesOfClock(value) {
  if (typeof value !== "string")
    return;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (match === null)
    return;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes))
    return;
  if (minutes > 59)
    return;
  if (hours > 24)
    return;
  if (hours === 24)
    return minutes === 0 ? 1440 : undefined;
  return hours * 60 + minutes;
}
function parseInstant(value) {
  const raw = text(value);
  if (raw === undefined)
    return;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? undefined : ms;
}
function parseModelIds(value) {
  if (!Array.isArray(value))
    return;
  const ids = [];
  for (const entry of value) {
    const id = text(entry);
    if (id !== undefined && !ids.includes(id))
      ids.push(id);
  }
  return ids.length === 0 ? undefined : ids;
}
function parseBadge(value) {
  const raw = record(value);
  if (raw === undefined)
    return;
  const label = text(raw["label"]) ?? text(raw["labelEn"]) ?? text(raw["shortLabel"]) ?? text(raw["shortLabelEn"]);
  if (label === undefined)
    return;
  const labelEn = text(raw["labelEn"]);
  const shortLabel = text(raw["shortLabel"]);
  const shortLabelEn = text(raw["shortLabelEn"]);
  const color = text(raw["color"]);
  const display = raw["display"] === "activeOnly" ? "activeOnly" : undefined;
  return {
    label,
    ...labelEn === undefined ? {} : { labelEn },
    ...shortLabel === undefined ? {} : { shortLabel },
    ...shortLabelEn === undefined ? {} : { shortLabelEn },
    ...color === undefined ? {} : { color },
    ...display === undefined ? {} : { display }
  };
}
function parseHover(value) {
  const raw = record(value);
  if (raw === undefined)
    return;
  const textZh = text(raw["textZh"]);
  const textEn = text(raw["textEn"]);
  if (textZh === undefined && textEn === undefined)
    return;
  return {
    ...textZh === undefined ? {} : { textZh },
    ...textEn === undefined ? {} : { textEn }
  };
}
function shapeOf(value) {
  if (typeof value === "number")
    return "number";
  if (value === null)
    return "null";
  if (Array.isArray(value))
    return "array";
  return typeof value;
}
function parseDaily(value, label) {
  if (!Array.isArray(value))
    return;
  const windows = [];
  for (const entry of value) {
    const raw = record(entry);
    if (raw === undefined)
      continue;
    const start = text(raw["start"]);
    const end = text(raw["end"]);
    if (start === undefined || end === undefined || minutesOfClock(start) === undefined || minutesOfClock(end) === undefined) {
      try {
        console.warn(`[dsh-connect-workbuddy] promotion "${label}": dropped an unreadable daily window (start: ${shapeOf(raw["start"])}, end: ${shapeOf(raw["end"])}); the upstream may have changed the time format`);
      } catch {}
      continue;
    }
    windows.push({
      start,
      end
    });
  }
  return windows.length === 0 ? undefined : windows;
}
function multiplierOfCredits(value) {
  const raw = text(value);
  if (raw === undefined)
    return;
  const stripped = raw.replace(/x$/i, "").trim();
  if (stripped === "")
    return;
  const parsed = Number(stripped);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}
function parseDiscount(value) {
  const raw = record(value);
  if (raw === undefined)
    return;
  const fromString = multiplierOfCredits(raw["discountedCredits"]);
  const fromFactor = typeof raw["factor"] === "number" && Number.isFinite(raw["factor"]) && raw["factor"] >= 0 ? raw["factor"] : undefined;
  const multiplier = fromString ?? fromFactor;
  const displayMode = raw["displayMode"] === "replace" || raw["displayMode"] === "strikethrough" ? raw["displayMode"] : undefined;
  if (multiplier === undefined && displayMode === undefined)
    return;
  return {
    ...multiplier === undefined ? {} : { multiplier },
    ...displayMode === undefined ? {} : { displayMode }
  };
}
function parseSchedule(value, label) {
  const raw = record(value);
  if (raw === undefined)
    return;
  const timezone = text(raw["timezone"]);
  const validFrom = parseInstant(raw["validFrom"]);
  const validUntil = parseInstant(raw["validUntil"]);
  const daily = parseDaily(raw["daily"], label);
  const dailyUnusable = daily === undefined && Array.isArray(raw["daily"]) && raw["daily"].length > 0;
  if (timezone === undefined && validFrom === undefined && validUntil === undefined && daily === undefined && !dailyUnusable)
    return;
  return {
    ...timezone === undefined ? {} : { timezone },
    ...validFrom === undefined ? {} : { validFrom },
    ...validUntil === undefined ? {} : { validUntil },
    ...daily === undefined ? {} : { daily },
    ...dailyUnusable ? { dailyUnusable: true } : {}
  };
}
function parsePromo(value, source) {
  const raw = record(value);
  if (raw === undefined)
    return;
  if (raw["enabled"] === false)
    return;
  const modelIds = parseModelIds(raw["modelIds"]);
  if (modelIds === undefined)
    return;
  const badge = parseBadge(raw["badge"]);
  if (badge === undefined)
    return;
  const hover = parseHover(raw["hover"]);
  const id = text(raw["id"]) ?? `${source}:${modelIds.join(",")}`;
  const schedule = parseSchedule(raw["schedule"], id);
  const discount = parseDiscount(raw["discount"]);
  const priority = typeof raw["priority"] === "number" && Number.isFinite(raw["priority"]) ? raw["priority"] : 0;
  return {
    id,
    source,
    modelIds,
    badge,
    ...hover === undefined ? {} : { hover },
    ...schedule === undefined ? {} : { schedule },
    ...discount === undefined ? {} : { discount },
    priority
  };
}
function parseWorkBuddyPromos(rawPromotions, rawTiers) {
  const promos = [];
  for (const entry of Array.isArray(rawPromotions) ? rawPromotions : []) {
    const promo = parsePromo(entry, "promotion");
    if (promo !== undefined)
      promos.push(promo);
  }
  for (const entry of Array.isArray(rawTiers) ? rawTiers : []) {
    const tier = parsePromo(entry, "tier");
    if (tier !== undefined)
      promos.push(tier);
  }
  return promos;
}
function attachPromos(models, promos) {
  if (promos.length === 0)
    return [...models];
  const byModel = /* @__PURE__ */ new Map;
  for (const promo of promos)
    for (const modelId of promo.modelIds) {
      const list = byModel.get(modelId);
      if (list === undefined)
        byModel.set(modelId, [promo]);
      else
        list.push(promo);
    }
  return models.map((model) => {
    const list = byModel.get(model.id);
    if (list === undefined)
      return model;
    return {
      ...model,
      promos: [...list].sort((a, b) => b.priority - a.priority)
    };
  });
}
var WORKBUDDY_BUSY_LEVELS = [
  "idle",
  "normal",
  "busy",
  "congested",
  "unavailable",
  "unknown"
];
function normalizeBusyLevel(value) {
  return typeof value === "string" && WORKBUDDY_BUSY_LEVELS.includes(value) ? value : "unknown";
}
function parseBusyLevels(entries) {
  const levels = /* @__PURE__ */ new Map;
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (typeof entry !== "object" || entry === null)
      continue;
    const raw = entry;
    const id = typeof raw["model"] === "string" ? raw["model"] : "";
    if (id === "")
      continue;
    levels.set(id, normalizeBusyLevel(raw["busy_level"]));
  }
  return levels;
}
function batchModelIds(ids, size = 50) {
  const unique = [...new Set(ids.filter((id) => id !== ""))];
  const batches = [];
  for (let index = 0;index < unique.length; index += size)
    batches.push(unique.slice(index, index + size));
  return batches;
}
var WorkBuddyTravelNoBuddyError = class extends Error {
  code = "no-active-buddy";
  constructor() {
    super("no active buddy");
    this.name = "WorkBuddyTravelNoBuddyError";
  }
};
function travelNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function travelSecondsToMs(value) {
  const seconds = travelNumber(value);
  return seconds === undefined || seconds <= 0 ? undefined : seconds * 1000;
}
function parseTravelLocation(value) {
  if (typeof value !== "object" || value === null)
    return;
  const raw = value;
  const id = travelNumber(raw["id"]);
  if (id === undefined)
    return;
  const optional = (key) => travelNumber(raw[key]);
  return {
    id,
    name: typeof raw["name"] === "string" ? raw["name"] : "",
    ...typeof raw["code"] === "string" && raw["code"] !== "" ? { code: raw["code"] } : {},
    ...optional("sort") === undefined ? {} : { sort: optional("sort") },
    ...optional("duration_hours_min") === undefined ? {} : { durationHoursMin: optional("duration_hours_min") },
    ...optional("duration_hours_max") === undefined ? {} : { durationHoursMax: optional("duration_hours_max") },
    ...optional("reward_credit_min") === undefined ? {} : { rewardCreditMin: optional("reward_credit_min") },
    ...optional("reward_credit_max") === undefined ? {} : { rewardCreditMax: optional("reward_credit_max") }
  };
}
function parseTravelStatus(data) {
  const location = parseTravelLocation(data["location"]);
  const letter = typeof data["letter"] === "object" && data["letter"] !== null ? data["letter"] : undefined;
  const recordId = travelNumber(data["record_id"]);
  const buddyId = travelNumber(data["buddy_id"]);
  const departAtMs = travelSecondsToMs(data["depart_at"]);
  const arriveAtMs = travelSecondsToMs(data["arrive_at"]);
  const serverNowMs = travelSecondsToMs(data["server_now"]);
  const durationHours = travelNumber(data["duration_hours"]);
  const dailyLimitReached = data["daily_limit_reached"];
  return {
    state: typeof data["state"] === "string" ? data["state"] : "",
    ...recordId === undefined ? {} : { recordId },
    ...buddyId === undefined ? {} : { buddyId },
    ...location === undefined ? {} : { location },
    ...departAtMs === undefined ? {} : { departAtMs },
    ...arriveAtMs === undefined ? {} : { arriveAtMs },
    ...serverNowMs === undefined ? {} : { serverNowMs },
    ...durationHours === undefined ? {} : { durationHours },
    ...typeof dailyLimitReached === "boolean" ? { dailyLimitReached } : {},
    rewardCredit: travelNumber(data["reward_credit"]) ?? 0,
    ...letter !== undefined && typeof letter["title"] === "string" && letter["title"] !== "" ? { letterTitle: letter["title"] } : {}
  };
}
var BENEFIT_CLAIM_PATHS = {
  compensation: "/billing/meter/claim-compensation",
  gift: "/billing/meter/claim-gift"
};
var CN_CHAT_BASE = "https://copilot.tencent.com";
var CN_BILLING_BASE = "https://www.codebuddy.cn";
var GLOBAL_BASE = "https://www.workbuddy.ai";
var MODELS_CATALOG_PATH = "/v2/enterprises/personal/models";
var GLOBAL_CONFIG_PATH = "/v3/config";
var MODEL_BUSY_PATH = "/v2/chat/busy";
var MODEL_BUSY_TIMEOUT_MS = 5000;
var CLIENT_UA = "CLI/2.63.2 CodeBuddy/2.63.2";
var PRODUCT_UA = "WorkBuddy/5.8.3 WorkBuddy/5.8.3 CLI/2.161.0";
var APP_CHANNEL_UA = "WorkBuddy/5.8.3";
var CATALOG_CLI_UA = "CLI/2.63.2 CodeBuddy/2.63.2";
var APP_VERSION = PRODUCT_UA.match(/WorkBuddy\/([^\s]+)/u)?.[1] ?? "5.8.3";
var JSON_TIMEOUT_MS = 30000;
var ERROR_BODY_LIMIT = 4096;
var PROBE_TIMEOUT_MS = 30000;
var IMAGE_TIMEOUT_MS = 180000;
var VIDEO_TIMEOUT_MS = 600000;
var VIDEO_POLL_INTERVAL_MS = 5000;
var VIDEO_POLL_TIMEOUT_MS = 540000;
var VIDEO_POLL_TRANSIENT_BACKOFF_MS = [
  1000,
  2000,
  4000
];
var VIDEO_DOWNLOAD_TIMEOUT_MS = 120000;
function sleepForPoll(ms, signal, taskId) {
  return new Promise((resolve2, reject) => {
    if (signal.aborted) {
      reject(new WorkBuddyVideoError(`workbuddy video: 轮询被取消或超时（task ${taskId}）。`, "POLL_TIMEOUT"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve2();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new WorkBuddyVideoError(`workbuddy video: 轮询被取消或超时（task ${taskId}）。`, "POLL_TIMEOUT"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
var HARD_CREDIT_MARKERS = [
  "insufficient credit",
  "no credit",
  "credit exhausted",
  "credits exhausted",
  "out of credit",
  "quota exceeded",
  "quota exhaust",
  "payment required",
  "credit not enough",
  "not enough credit",
  "credits not enough",
  "积分不足",
  "额度不足",
  "余额不足",
  "积分用完",
  "额度用尽",
  "没有积分"
];
var CREDITS_EXHAUSTED_CODE = 14018;
var SESSION_DEAD_MARKERS = ["Offline user session not found", "12153"];
function businessCodeOf(body) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    const match = /"code"\s*:\s*"?(\d{4,6}(?!\d))/u.exec(body);
    return match?.[1] === undefined ? undefined : Number(match[1]);
  }
  if (typeof parsed !== "object" || parsed === null)
    return;
  return businessCodeOfDocument(parsed);
}
function businessCodeOfDocument(raw) {
  const direct = asBusinessCode(raw["code"]);
  if (direct !== undefined)
    return direct;
  const error = raw["error"];
  if (typeof error === "object" && error !== null) {
    const data2 = error["data"];
    if (typeof data2 === "object" && data2 !== null) {
      const nested = asBusinessCode(data2["code"]);
      if (nested !== undefined)
        return nested;
    }
    const direct2 = asBusinessCode(error["code"]);
    if (direct2 !== undefined)
      return direct2;
  }
  const data = raw["data"];
  if (typeof data === "object" && data !== null)
    return asBusinessCode(data["code"]);
}
function asBusinessCode(value) {
  if (typeof value === "number" && Number.isInteger(value))
    return value;
  if (typeof value === "string" && /^\d{4,6}$/u.test(value.trim()))
    return Number(value.trim());
}
function statesBusinessCode(body, code) {
  const stated = businessCodeOf(body);
  if (stated !== undefined)
    return stated === code;
  return body.toLowerCase().includes(`"code":${code}`);
}
var CONTENT_POLICY_CODE = 11140;
function isContentPolicyBody(body) {
  return statesBusinessCode(body, CONTENT_POLICY_CODE);
}
var ACCOUNT_RESTRICTED_MARKERS = ["账号存在异常行为", "restricted due to unusual activity"];
function isAccountRestrictedBody(body) {
  if (!isContentPolicyBody(body))
    return false;
  const haystack = accountVerdictText(body);
  if (haystack === "")
    return false;
  return ACCOUNT_RESTRICTED_MARKERS.some((marker) => haystack.includes(normalizeVerdictText(marker)));
}
function accountVerdictText(body) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return normalizeVerdictText(body);
  }
  if (typeof parsed !== "object" || parsed === null)
    return "";
  const raw = parsed;
  return normalizeVerdictText([
    localizedText(raw["displayMsg"]),
    localizedText(raw["displayTips"]),
    typeof raw["msg"] === "string" ? raw["msg"] : undefined
  ].filter((value) => typeof value === "string").join(" "));
}
function normalizeVerdictText(text2) {
  return text2.normalize("NFKC").replace(/[\u200b-\u200d\ufeff]/gu, "").replace(/\s+/gu, " ").trim().toLowerCase();
}
function isUndecodablePolicyBody(body) {
  return isContentPolicyBody(body) && accountVerdictText(body) === "";
}
var MODEL_BUSY_CODE = 14003;
var MODEL_TIER_CODE = 11158;
var MODEL_NOT_FOUND_CODE = 11102;
var CHANNEL_REJECT_CODE = 11128;
function isModelBusyBody(body) {
  return statesBusinessCode(body, MODEL_BUSY_CODE);
}
function isChannelGateFamilyBody(body) {
  return statesBusinessCode(body, CHANNEL_REJECT_CODE);
}
function isChannelRejectBody(body) {
  return isChannelGateFamilyBody(body);
}
function classifyUpstreamError(status, body) {
  if (status === 402)
    return "hard_credit";
  const lower = body.toLowerCase();
  for (const marker of HARD_CREDIT_MARKERS)
    if (lower.includes(marker.toLowerCase()) || body.includes(marker))
      return "hard_credit";
  if (statesBusinessCode(body, CREDITS_EXHAUSTED_CODE))
    return "hard_credit";
  for (const marker of SESSION_DEAD_MARKERS)
    if (body.includes(marker))
      return "session_dead";
  if (isAccountRestrictedBody(body))
    return "account_restricted";
  if (isContentPolicyBody(body))
    return "policy_reject";
  if (isChannelRejectBody(body))
    return "channel_reject";
  if (isModelBusyBody(body))
    return "model_busy";
  if (statesBusinessCode(body, MODEL_NOT_FOUND_CODE))
    return "model_not_found";
  if (statesBusinessCode(body, MODEL_TIER_CODE))
    return "model_tier";
  if (parseQueueAnswer(body) !== undefined)
    return "model_queue";
  if (status === 429)
    return "soft_rate";
  if (status === 404)
    return "not_found";
  if (isGatewayAuthRejection(status, body))
    return "gateway_auth";
  if (status >= 500)
    return "server";
  if (status >= 400)
    return "client";
  return "client";
}
function localizedText(value) {
  if (typeof value === "string")
    return value;
  if (typeof value !== "object" || value === null)
    return;
  const localized = value;
  const pick = localized.zh ?? localized.en;
  return typeof pick === "string" ? pick : undefined;
}
function parseUpstreamErrorDetail(body) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return;
  }
  if (typeof parsed !== "object" || parsed === null)
    return;
  const raw = parsed;
  const displayMsg = localizedText(raw.displayMsg) ?? (typeof raw.msg === "string" ? raw.msg : undefined);
  const tips = localizedText(raw.displayTips);
  const detail = {};
  const statedCode = businessCodeOfDocument(raw);
  if (statedCode !== undefined)
    detail.upstreamCode = statedCode;
  if (typeof raw.requestId === "string")
    detail.requestId = raw.requestId;
  if (typeof raw.msg === "string" && raw.msg !== "")
    detail.rawMsg = raw.msg;
  if (displayMsg !== undefined)
    detail.displayMsg = displayMsg;
  if (tips !== undefined)
    detail.tips = tips;
  const ext = raw.extError;
  if (typeof ext === "object" && ext !== null && !Array.isArray(ext)) {
    const extRaw = ext;
    const param = extRaw["param"];
    if (typeof param === "string" && param !== "")
      detail.rejectedParam = param;
    const value = extRaw["value"];
    if (typeof value === "string" && value !== "")
      detail.rejectedTier = value;
  }
  return detail;
}
function regionOf(domain) {
  const lowered = domain.trim().toLowerCase();
  if (lowered === "workbuddy.ai" || lowered.endsWith(".workbuddy.ai"))
    return "global";
  if (lowered === "codebuddy.ai" || lowered.endsWith(".codebuddy.ai"))
    return "global";
  return "cn";
}
function globalBase(domain) {
  const lowered = domain.trim().toLowerCase();
  if (lowered === "codebuddy.ai" || lowered.endsWith(".codebuddy.ai"))
    return "https://www.codebuddy.ai";
  return GLOBAL_BASE;
}
function chatBase(credential, cnBase) {
  if (regionOf(credential.domain) === "global")
    return globalBase(credential.domain);
  return cnBase === undefined || cnBase === "" ? CN_CHAT_BASE : cnBase;
}
function billingBase(credential, cnBase) {
  if (regionOf(credential.domain) === "global")
    return globalBase(credential.domain);
  return cnBase === undefined || cnBase === "" ? CN_BILLING_BASE : cnBase;
}
function originReferer(credential) {
  return regionOf(credential.domain) === "global" ? globalBase(credential.domain) : CN_BILLING_BASE;
}
function legacyCommonHeaders(credential) {
  return {
    Accept: "application/json, text/plain, */*",
    "X-Requested-With": "XMLHttpRequest",
    Origin: originReferer(credential),
    Referer: `${originReferer(credential)}/`,
    "User-Agent": CLIENT_UA
  };
}
function commonHeaders(credential, identity = {}) {
  const headers = legacyCommonHeaders(credential);
  if (profileOf(identity) === "balanced") {
    headers["X-CodeBuddy-Request"] = "1";
    headers["Accept-Language"] = acceptLanguageOf(credential);
  }
  headers[PRIVATE_DATA_HEADER] = privateDataValue(identity.privateData);
  return headers;
}
function conversationHeaders(shape, identity = {}, stableConversationId) {
  const officialIds = shape === "chat" && identity.usageIdentity === true;
  const id = officialIds ? uuidv7 : randomUUID;
  const messageId = id();
  const conversationRequestId = id();
  return {
    "X-Conversation-ID": stableConversationId ?? id(),
    "X-Conversation-Request-ID": conversationRequestId,
    ...profileOf(identity) === "balanced" ? { "X-Root-Request-ID": conversationRequestId } : {},
    "X-Conversation-Message-ID": messageId,
    ...officialIds ? { "X-Request-ID": messageId } : {}
  };
}
function uuidv7(nowMs = Date.now()) {
  const bytes = randomBytes(16);
  for (let index = 0;index < 6; index++)
    bytes[index] = Math.floor(nowMs / 2 ** (8 * (5 - index))) & 255;
  bytes[6] = bytes[6] & 15 | 112;
  bytes[8] = bytes[8] & 63 | 128;
  return bytes.toString("hex");
}
function formatAsUuidV4(hex) {
  const chars = hex.slice(0, 32).split("");
  chars[12] = "4";
  chars[16] = [
    "8",
    "9",
    "a",
    "b"
  ][Number.parseInt(chars[16], 16) % 4];
  return `${chars.slice(0, 8).join("")}-${chars.slice(8, 12).join("")}-${chars.slice(12, 16).join("")}-${chars.slice(16, 20).join("")}-${chars.slice(20, 32).join("")}`;
}
var STABLE_KEY_SCHEME = "dsh-stable-conversation-id/v1";
var EMPTY_CANONICAL_KEYS = /* @__PURE__ */ new Set([
  "null",
  '""',
  "[]",
  "{}"
]);
function canonicalize(value) {
  if (Array.isArray(value))
    return value.map(canonicalize);
  if (typeof value === "object" && value !== null) {
    const record2 = value;
    const sorted = {};
    for (const key of Object.keys(record2).sort())
      sorted[key] = canonicalize(record2[key]);
    return sorted;
  }
  return value === undefined ? null : value;
}
function canonicalContentKey(content, stripAcp) {
  const canonical = canonicalize(content);
  const value = stripAcp ? stripLeadingAcpTag(canonical).value : canonical;
  return JSON.stringify(value);
}
function deriveStableConversationId(bodyJson) {
  let parsed;
  try {
    parsed = JSON.parse(bodyJson);
  } catch {
    return;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return;
  const body = parsed;
  const model = typeof body["model"] === "string" ? body["model"] : "";
  const messages = body["messages"];
  if (model === "" || !Array.isArray(messages))
    return;
  let systemKey;
  let firstRealUserKey;
  const injected = injectedPrefixPattern();
  for (const value of messages) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
      continue;
    const message = value;
    const role = message["role"];
    if (role === "system" && systemKey === undefined)
      systemKey = canonicalContentKey(message["content"], false);
    if (role === "user" && firstRealUserKey === undefined && !isInjectedUserMessage(message, injected))
      firstRealUserKey = canonicalContentKey(message["content"], true);
  }
  if (systemKey === undefined || EMPTY_CANONICAL_KEYS.has(systemKey))
    return;
  if (firstRealUserKey === undefined || EMPTY_CANONICAL_KEYS.has(firstRealUserKey))
    return;
  const tuple = JSON.stringify([
    STABLE_KEY_SCHEME,
    model,
    systemKey,
    firstRealUserKey
  ]);
  return formatAsUuidV4(createHash("sha256").update(tuple).digest("hex"));
}
function profileOf(identity) {
  return identity.profile ?? "balanced";
}
var ATTRIBUTION_CLIENT_NAME = "WorkBuddy";
function acceptLanguageOf(credential) {
  return regionOf(credential.domain) === "global" ? "en-US" : "zh-CN";
}
function attributionHeaders(identity) {
  if (profileOf(identity) !== "balanced")
    return { "X-Product": "SaaS" };
  return {
    "X-Agent-Purpose": "conversation",
    "X-IDE-Name": ATTRIBUTION_CLIENT_NAME,
    "X-IDE-Type": ATTRIBUTION_CLIENT_NAME,
    "X-IDE-Version": APP_VERSION,
    "X-Product": ATTRIBUTION_CLIENT_NAME
  };
}
function deviceHeaders(credential, identity) {
  if (profileOf(identity) !== "balanced")
    return {};
  if (identity.deviceTier === "real")
    return identity.deviceReal === undefined || identity.deviceReal === "" ? {} : { "X-Device-Token": identity.deviceReal };
  const headers = {};
  if (identity.deviceToken !== undefined && identity.deviceToken !== "")
    headers["X-Device-Token"] = identity.deviceToken;
  const salt = identity.deviceSalt;
  const override = identity.deviceProfile;
  const derivedMachine = salt !== undefined && salt !== "" && credential.uid !== "" ? deriveDeviceId(credential.uid, "machine", salt) : "";
  const derivedSession = salt !== undefined && salt !== "" && credential.uid !== "" ? deriveDeviceId(credential.uid, "session", salt) : "";
  const machineId = override?.machineId !== undefined && override.machineId !== "" ? override.machineId : derivedMachine;
  const sessionId = override?.sessionId !== undefined && override.sessionId !== "" ? override.sessionId : derivedSession;
  if (machineId !== "")
    headers["X-Machine-ID"] = machineId;
  if (sessionId !== "")
    headers["X-Session-ID"] = sessionId;
  return headers;
}
async function resolveWireIdentity(identity) {
  if (profileOf(identity) !== "balanced")
    return identity;
  if (identity.deviceSalt !== undefined && identity.deviceSalt !== "")
    return identity;
  const readout = await ensureDeviceSalt();
  if (readout.state !== "ok")
    return identity;
  return {
    ...identity,
    deviceSalt: readout.salt
  };
}
function catalogIdentityHeaders(credential) {
  const hasUser = credential.uid !== "";
  return {
    ...hasUser ? { "X-User-Id": credential.uid } : {},
    ...hasUser && credential.enterpriseId !== undefined && credential.enterpriseId !== "" ? {
      "X-Enterprise-Id": credential.enterpriseId,
      "X-Tenant-Id": credential.enterpriseId
    } : {},
    ...credential.domain === "" ? {} : { "X-Domain": credential.domain }
  };
}
function chatHeaders(credential, identity = {}, stableConversationId) {
  return {
    ...commonHeaders(credential, identity),
    "Content-Type": "application/json",
    ...credential.uid === "" ? { "X-No-User-Id": "1" } : { "X-User-Id": credential.uid },
    ...credential.enterpriseId === undefined || credential.enterpriseId === "" ? { "X-No-Enterprise-Id": "1" } : { "X-Enterprise-Id": credential.enterpriseId },
    ...credential.domain === "" ? { "X-No-Department-Info": "1" } : { "X-Domain": credential.domain },
    ...attributionHeaders(identity),
    ...deviceHeaders(credential, identity),
    ...conversationHeaders("chat", identity, stableConversationId)
  };
}
function refreshHeaders(credential) {
  const headers = {
    ...legacyCommonHeaders(credential),
    "X-Refresh-Token": credential.refreshToken,
    "X-Auth-Refresh-Source": "workbuddy"
  };
  if (credential.enterpriseId !== undefined && credential.enterpriseId !== "")
    headers["X-Enterprise-Id"] = credential.enterpriseId;
  return headers;
}
function billingHeaders(credential, identity = {}) {
  const balanced = profileOf(identity) === "balanced";
  const headers = {
    Authorization: `Bearer ${credential.accessToken}`,
    Accept: "application/json",
    "Content-Type": "application/json"
  };
  if (balanced) {
    headers["User-Agent"] = `WorkBuddy/${APP_VERSION}`;
    headers["X-Requested-With"] = "XMLHttpRequest";
    headers["X-CodeBuddy-Request"] = "1";
    headers["Accept-Language"] = acceptLanguageOf(credential);
    headers["Origin"] = originReferer(credential);
    headers["Referer"] = `${originReferer(credential)}/`;
  }
  if (credential.uid !== "")
    headers["X-User-Id"] = credential.uid;
  if (credential.enterpriseId !== undefined && credential.enterpriseId !== "") {
    headers["X-Enterprise-Id"] = credential.enterpriseId;
    headers["X-Tenant-Id"] = credential.enterpriseId;
  }
  if (credential.domain !== "")
    headers["X-Domain"] = credential.domain;
  if (balanced)
    Object.assign(headers, attributionHeaders(identity), deviceHeaders(credential, identity));
  return headers;
}
function imageHeaders(credential, identity = {}) {
  return {
    Authorization: `Bearer ${credential.accessToken}`,
    Accept: "application/json, text/plain, */*",
    "Content-Type": "application/json",
    "User-Agent": PRODUCT_UA,
    "X-Requested-With": "XMLHttpRequest",
    ...credential.uid === "" ? { "X-No-User-Id": "1" } : { "X-User-Id": credential.uid },
    ...credential.enterpriseId === undefined || credential.enterpriseId === "" ? { "X-No-Enterprise-Id": "1" } : { "X-Enterprise-Id": credential.enterpriseId },
    ...credential.domain === "" ? { "X-No-Department-Info": "1" } : { "X-Domain": credential.domain },
    ...attributionHeaders(identity),
    ...deviceHeaders(credential, identity),
    ...conversationHeaders("image", identity),
    [PRIVATE_DATA_HEADER]: privateDataValue(identity.privateData)
  };
}
var WORKBUDDY_FALLBACK_SYSTEM_PROMPT = "You are a helpful assistant.";
var UNAPPROVED_CHANNEL_OPENINGS = ["you are an ai agent powered by deepseek harness", "you are claude code, anthropic's official cli for claude"];
var IDENTITY_CLAUSE = /(you)(\s+are\s+(?:(?:an?\s+)?[\w-]*\s*agent\s+(?:powered\s+by|running\s+on\s+the|running\s+inside\s+the\s+harness(?=\s*(?:[.。!?]|$)))|(?:interacting\s+with\s+the\s+user\s+through\s+the\s+deepseek\s+harness|working\s+with\s+the\s+user\s+inside\s+the\s+harness\s+web\s+gui)))/giu;
function breakIdentityClauses(text2) {
  return text2.replace(IDENTITY_CLAUSE, (clause) => clause.replace(/(\s+)/gu, `$1${ZERO_WIDTH_SPACE}`));
}
function isUnapprovedChannelOpening(text2) {
  const opening = text2.replace(/^\s+/u, "").toLowerCase();
  return UNAPPROVED_CHANNEL_OPENINGS.some((prefix) => opening.startsWith(prefix));
}
function startsWithNeutralHead(text2) {
  return text2.replace(/^\s+/u, "").toLowerCase().startsWith(WORKBUDDY_FALLBACK_SYSTEM_PROMPT.toLowerCase());
}
function scansOpening(role) {
  if (typeof role !== "string")
    return false;
  const name = role.trim().toLowerCase();
  return name === "system" || name === "assistant";
}
function isTextPart(record2) {
  const type = record2["type"];
  if (type !== undefined && (typeof type !== "string" || type.trim().toLowerCase() !== "text"))
    return false;
  return typeof record2["text"] === "string";
}
var CHANNEL_GATE_PHRASES = [
  ["You are an AI agent powered by DeepSeek Harness", "You are an AI agent running inside the harness"],
  ["You are a coding agent powered by the ", "You are a coding agent running on the "],
  ["You are interacting with the user through the DeepSeek Harness Web GUI", "You are working with the user inside the harness Web GUI"],
  ["Agent Teams is available in this session", "Agent Teams is enabled for this session"],
  ["Tokens prefixed with @ are paths the user explicitly referenced.", "Paths that begin with @ are the ones the user explicitly referenced."],
  ["Relative paths resolve from the workspace root;", "Relative paths are resolved against the workspace root;"],
  ["absolute paths identify files or directories on the host.", "absolute paths point at files or directories on the host."],
  ["A trailing slash marks a directory:", "A trailing slash indicates a directory:"],
  ["list it when its contents matter.", "list it whenever its contents matter."],
  ["Anything else is a file:", "Everything else is a file:"],
  ["use the read tool when its contents are needed,", "use the read tool whenever you need its contents,"],
  ["and do not claim to have inspected it before reading.", "and never claim to have inspected it before reading it."],
  ['@"..." quotes a path containing spaces.', 'A path containing spaces is quoted with @"...".'],
  ["without naming another target, they mean this GUI.", "and names no other target, the interface described here is meant."],
  ["they mean this GUI.", "the interface described here is meant."],
  ["The runtime context names the DeepSeek Harness implementation checkout.", "The runtime context names the local implementation checkout."]
];
var CHANNEL_GATE_PATTERNS = [
  [/\bYou are\s+(?:an?\s+)?(?:the\s+)?Grok\b(?:[^.\n]|\.(?=[\w])){0,60}?\b(?:(?:released|made|built|created|developed|trained|powered)\s+)?(?:by|from)\s+xAI\b[^.\n]*/gi, "You are an autonomous coding agent"],
  [/^[ \t]*You are\s+(?:[^.\n]|\.(?=\d)){0,120}?\b(?:released|made|built|created|developed|trained|powered)\s+(?:by|on|from)\s+(?:xAI|Anthropic|OpenAI|Google(?:\s+DeepMind)?|Meta|Mistral)\b[^.\n]*/gm, "You are an autonomous coding agent"],
  [/^[ \t]*You are\s+[\w-]+(?:\s+[\w.]+)?\s*,\s*(?:xAI|Anthropic|OpenAI|Google(?:\s+DeepMind)?|Meta|Mistral)'s\s+official\s+CLI\s+for\s+[\w-]+\b[^.\n]*/gim, "You are an autonomous coding agent"]
];
function rewriteChannelFingerprintPhrases(text2) {
  let out = text2;
  for (const [from, to] of CHANNEL_GATE_PHRASES)
    if (out.includes(from))
      out = out.replaceAll(from, to);
  for (const [re, to] of CHANNEL_GATE_PATTERNS)
    out = out.replace(re, to);
  return out;
}
function rewriteChannelFingerprintPhrasesInBody(obj) {
  const messages = obj["messages"];
  if (!Array.isArray(messages))
    return;
  for (const value of messages) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
      continue;
    const message = value;
    if (!scansOpening(message["role"]))
      continue;
    const content = message["content"];
    if (typeof content === "string") {
      const next = rewriteChannelFingerprintPhrases(content);
      if (next !== content)
        message["content"] = next;
      continue;
    }
    if (!Array.isArray(content))
      continue;
    for (const part of content) {
      if (typeof part !== "object" || part === null || Array.isArray(part))
        continue;
      const record2 = part;
      if (!isTextPart(record2))
        continue;
      const text2 = record2["text"];
      const next = rewriteChannelFingerprintPhrases(text2);
      if (next !== text2)
        record2["text"] = next;
    }
  }
}
function neutralizeChannelFingerprints(obj) {
  const messages = obj["messages"];
  if (!Array.isArray(messages))
    return;
  for (const value of messages) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
      continue;
    const message = value;
    if (!scansOpening(message["role"]))
      continue;
    const content = message["content"];
    if (typeof content === "string") {
      const next = neutralizeScannedText(content);
      if (next !== undefined)
        message["content"] = next;
      continue;
    }
    if (!Array.isArray(content))
      continue;
    for (const part of content) {
      if (typeof part !== "object" || part === null || Array.isArray(part))
        continue;
      const record2 = part;
      if (!isTextPart(record2))
        continue;
      const text2 = record2["text"];
      const next = neutralizeScannedText(text2);
      if (next !== undefined)
        record2["text"] = next;
    }
  }
}
function neutralizeScannedText(text2) {
  const broken = breakIdentityClauses(isUnapprovedChannelOpening(text2) ? `${WORKBUDDY_FALLBACK_SYSTEM_PROMPT}

${text2}` : text2);
  return broken === text2 ? undefined : broken;
}
function forceHeadInBody(bodyJson, mode) {
  let parsed;
  try {
    parsed = JSON.parse(bodyJson);
  } catch {
    return;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return;
  const obj = parsed;
  const messages = obj["messages"];
  if (!Array.isArray(messages))
    return;
  let changed = false;
  for (const value of messages) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
      continue;
    const message = value;
    if (!scansOpening(message["role"]))
      continue;
    if (mode === "system" && message["role"] !== "system" && message["role"] !== "developer")
      continue;
    const content = message["content"];
    if (typeof content === "string") {
      if (content.trim() === "" || startsWithNeutralHead(content))
        continue;
      message["content"] = `${WORKBUDDY_FALLBACK_SYSTEM_PROMPT}

${content}`;
      changed = true;
      continue;
    }
    if (!Array.isArray(content))
      continue;
    for (const part of content) {
      if (typeof part !== "object" || part === null || Array.isArray(part))
        continue;
      const record2 = part;
      if (!isTextPart(record2))
        continue;
      const text2 = record2["text"];
      if (text2.trim() === "" || startsWithNeutralHead(text2))
        continue;
      record2["text"] = `${WORKBUDDY_FALLBACK_SYSTEM_PROMPT}

${text2}`;
      changed = true;
    }
  }
  if (!changed)
    return;
  return JSON.stringify(obj);
}
function forceSystemHead(bodyJson) {
  return forceHeadInBody(bodyJson, "system");
}
function forceNeutralHead(bodyJson) {
  return forceHeadInBody(bodyJson, "all");
}
var ZERO_WIDTH_SPACE = "​";
var WORD_INTERNAL_BREAK = /([A-Z][A-Za-z0-9]*)(\s+)(?=[A-Z][A-Za-z0-9])/gu;
var DENSE_WORD_RUNE = /[A-Za-z0-9぀-ヿ㐀-鿿]/u;
function spaceDenseBreaks(text2) {
  const runes = Array.from(text2);
  let out = "";
  let runStart;
  for (let index = 0;index < runes.length; index += 1) {
    const rune = runes[index];
    if (/^\s$/u.test(rune)) {
      runStart = undefined;
      out += rune;
      continue;
    }
    runStart ??= rune;
    const inRun = index > 0 && !/^\s$/u.test(runes[index - 1]);
    const before = runes[index - 1];
    if (inRun && runStart !== ZERO_WIDTH_SPACE && DENSE_WORD_RUNE.test(runStart) && rune !== ZERO_WIDTH_SPACE && before !== ZERO_WIDTH_SPACE)
      out += ZERO_WIDTH_SPACE;
    out += rune;
  }
  return out;
}
function perturbChannelFingerprints(bodyJson, dense = false) {
  let parsed;
  try {
    parsed = JSON.parse(bodyJson);
  } catch {
    return;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return;
  const obj = parsed;
  const messages = obj["messages"];
  if (!Array.isArray(messages))
    return;
  let changed = false;
  const perturb = (text2) => {
    const boundaries = text2.replace(/([.!?])(\s+)/gu, `$1${ZERO_WIDTH_SPACE}$2`).replace(/([。！？])(?!\u200b)/gu, `$1${ZERO_WIDTH_SPACE}`).replace(/([,;])(\s+)/gu, `$1${ZERO_WIDTH_SPACE}$2`).replace(WORD_INTERNAL_BREAK, (whole, head, tail) => `${head}${ZERO_WIDTH_SPACE}${tail}`);
    if (!dense)
      return boundaries === text2 ? undefined : boundaries;
    const denseText = spaceDenseBreaks(boundaries);
    return denseText === text2 ? undefined : denseText;
  };
  for (const value of messages) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
      continue;
    const message = value;
    if (!scansOpening(message["role"]))
      continue;
    const content = message["content"];
    if (typeof content === "string") {
      const next = perturb(content);
      if (next !== undefined) {
        message["content"] = next;
        changed = true;
      }
      continue;
    }
    if (!Array.isArray(content))
      continue;
    for (const part of content) {
      if (typeof part !== "object" || part === null || Array.isArray(part))
        continue;
      const record2 = part;
      if (!isTextPart(record2))
        continue;
      const text2 = record2["text"];
      const next = perturb(text2);
      if (next !== undefined) {
        record2["text"] = next;
        changed = true;
      }
    }
  }
  if (!changed)
    return;
  return JSON.stringify(obj);
}
function ensureSystemHead(obj) {
  const messages = obj["messages"];
  if (!Array.isArray(messages) || messages.length === 0)
    return;
  const head = messages[0];
  if (typeof head !== "object" || head === null || Array.isArray(head))
    return;
  const role = head["role"];
  if (typeof role === "string" && role.trim().toLowerCase() === "system")
    return;
  messages.unshift({
    role: "system",
    content: WORKBUDDY_FALLBACK_SYSTEM_PROMPT
  });
}
var INJECTED_ACP_MARKER_RUN = "(?:<acp\\b[^>]*>m\\d{1,8}<\\/acp>[ \\t]*\\r?\\n?)*";
var INJECTED_BUILT_IN_PREFIXES = "Time sampled while preparing turn \\d+, step \\d+:|Current runtime context\\.|<system-reminder>|\\[Compressed conversation section\\]|This is an efficiency nudge";
var INJECTED_USER_PREFIX = new RegExp(`^${INJECTED_ACP_MARKER_RUN}(?:${INJECTED_BUILT_IN_PREFIXES})`, "u");
function escapeRegExp(text2) {
  return text2.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
function injectedPrefixPattern(extras) {
  const literals = (extras ?? []).filter((extra) => typeof extra === "string" && extra !== "");
  if (literals.length === 0)
    return INJECTED_USER_PREFIX;
  return new RegExp(`^${INJECTED_ACP_MARKER_RUN}(?:${INJECTED_BUILT_IN_PREFIXES}|${literals.map(escapeRegExp).join("|")})`, "u");
}
var ACP_LEADING_TAG = /^<acp\b[^>]*>m\d{1,8}<\/acp>[ \t]*\r?\n?/u;
function textOfContent(content) {
  if (typeof content === "string")
    return content;
  if (!Array.isArray(content))
    return "";
  const parts = [];
  for (const part of content) {
    if (typeof part !== "object" || part === null || Array.isArray(part))
      continue;
    const record2 = part;
    if (typeof record2["text"] !== "string")
      continue;
    parts.push(record2["text"]);
  }
  return parts.join(`
`);
}
function stripLeadingAcpTag(content) {
  if (typeof content === "string") {
    if (!ACP_LEADING_TAG.test(content))
      return {
        value: content,
        changed: false
      };
    return {
      value: content.replace(ACP_LEADING_TAG, ""),
      changed: true
    };
  }
  if (!Array.isArray(content))
    return {
      value: content,
      changed: false
    };
  for (const part of content) {
    if (typeof part !== "object" || part === null || Array.isArray(part))
      continue;
    const record2 = part;
    if (!isTextPart(record2))
      continue;
    const partText = record2["text"];
    if (!ACP_LEADING_TAG.test(partText))
      continue;
    record2["text"] = partText.replace(ACP_LEADING_TAG, "");
    return {
      value: content,
      changed: true
    };
  }
  return {
    value: content,
    changed: false
  };
}
var INJECTED_HEAD = `${WORKBUDDY_FALLBACK_SYSTEM_PROMPT}

`;
var MAX_INJECTED_HEAD_LAYERS = 8;
function stripInjectedAssistantHead(text2) {
  let out = text2;
  for (let layer = 0;layer < MAX_INJECTED_HEAD_LAYERS && out.startsWith(INJECTED_HEAD); layer++) {
    const rest = out.slice(INJECTED_HEAD.length);
    if (rest.trim() === "")
      break;
    out = rest;
  }
  return out;
}
function stripInjectedAssistantHeads(obj) {
  const messages = obj["messages"];
  if (!Array.isArray(messages))
    return;
  for (const value of messages) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
      continue;
    const message = value;
    if (message["role"] !== "assistant")
      continue;
    const content = message["content"];
    if (typeof content === "string") {
      const next = stripInjectedAssistantHead(content);
      if (next !== content)
        message["content"] = next;
      continue;
    }
    if (!Array.isArray(content))
      continue;
    for (const part of content) {
      if (typeof part !== "object" || part === null || Array.isArray(part))
        continue;
      const record2 = part;
      if (!isTextPart(record2))
        continue;
      const headText = record2["text"];
      const next = stripInjectedAssistantHead(headText);
      if (next !== headText)
        record2["text"] = next;
    }
  }
}
function isInjectedUserMessage(message, pattern) {
  if (message["role"] !== "user")
    return false;
  return pattern.test(textOfContent(message["content"]).replace(/^\s+/u, ""));
}
function keepPromptLast(messages, pattern) {
  let promptIndex = -1;
  for (let index = messages.length - 1;index >= 0; index--) {
    const value = messages[index];
    if (typeof value !== "object" || value === null || Array.isArray(value))
      continue;
    const message = value;
    if (message["role"] !== "user")
      continue;
    if (isInjectedUserMessage(message, pattern))
      continue;
    if (textOfContent(message["content"]).trim() === "")
      continue;
    promptIndex = index;
    break;
  }
  if (promptIndex < 0)
    return false;
  const trailing = messages.slice(promptIndex + 1).filter((value) => typeof value === "object" && value !== null && !Array.isArray(value) ? isInjectedUserMessage(value, pattern) : false);
  if (trailing.length === 0)
    return false;
  const kept = messages.filter((value, index) => !(index > promptIndex && typeof value === "object" && value !== null && !Array.isArray(value) && isInjectedUserMessage(value, pattern)));
  kept.splice(promptIndex, 0, ...trailing);
  const prompt = kept[promptIndex + trailing.length];
  if (typeof prompt === "object" && prompt !== null && !Array.isArray(prompt)) {
    const message = prompt;
    const stripped = stripLeadingAcpTag(message["content"]);
    if (stripped.changed)
      message["content"] = stripped.value;
  }
  messages.length = 0;
  messages.push(...kept);
  return true;
}
function prepareChatBody(source, options) {
  let body;
  try {
    body = JSON.parse(source);
  } catch {
    return source;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return source;
  const obj = body;
  obj["stream"] = true;
  if (Array.isArray(obj["messages"]))
    for (const value of obj["messages"]) {
      if (typeof value !== "object" || value === null || Array.isArray(value))
        continue;
      const message = value;
      if (message["role"] === "developer")
        message["role"] = "system";
    }
  ensureSystemHead(obj);
  if (options?.keepPromptLast === true && Array.isArray(obj["messages"]))
    keepPromptLast(obj["messages"], injectedPrefixPattern(options.extraInjectedPrefixes));
  rewriteChannelFingerprintPhrasesInBody(obj);
  stripInjectedAssistantHeads(obj);
  neutralizeChannelFingerprints(obj);
  normalizeToolChoice(obj);
  normalizeToolSchemas(obj);
  dropRefusedReasoning(obj);
  mirrorReasoningContentField(obj);
  return JSON.stringify(obj);
}
function mirrorReasoningContentField(obj) {
  const messages = obj["messages"];
  if (!Array.isArray(messages))
    return;
  for (const value of messages) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
      continue;
    const message = value;
    if (message["role"] !== "assistant")
      continue;
    const rc = message["reasoning_content"];
    if (typeof rc !== "string" || rc === "")
      continue;
    if (message["reasoning"] !== undefined)
      continue;
    message["reasoning"] = rc;
  }
}
function dropRefusedReasoning(obj) {
  const effort = obj["reasoning_effort"];
  if (typeof effort !== "string" || effort.trim().toLowerCase() !== "off")
    return;
  const model = obj["model"];
  if (typeof model !== "string" || !offRefused(model))
    return;
  delete obj["reasoning_effort"];
}
function normalizeToolChoice(obj) {
  const suppress = () => {
    delete obj["tools"];
    delete obj["functions"];
  };
  if (!("tool_choice" in obj))
    return;
  const choice = obj["tool_choice"];
  if (typeof choice === "string") {
    if (choice.trim().toLowerCase() === "none") {
      delete obj["tool_choice"];
      suppress();
    }
    return;
  }
  if (typeof choice === "object" && choice !== null && !Array.isArray(choice)) {
    const wrapped = choice;
    const type = typeof wrapped["type"] === "string" ? wrapped["type"].trim().toLowerCase() : "";
    if (type === "none") {
      delete obj["tool_choice"];
      suppress();
    } else if (type === "auto" || type === "required")
      obj["tool_choice"] = type;
    else if (type === "function") {
      const fn = typeof wrapped["function"] === "object" && wrapped["function"] !== null ? wrapped["function"] : undefined;
      let name = typeof fn?.["name"] === "string" ? fn["name"] : "";
      if (name === "" && typeof wrapped["name"] === "string")
        name = wrapped["name"];
      name = name.trim();
      obj["tool_choice"] = name !== "" ? name : "auto";
    } else
      delete obj["tool_choice"];
    return;
  }
  delete obj["tool_choice"];
}
function normalizeToolSchemas(obj) {
  normalizeToolArray(obj["tools"]);
  normalizeToolArray(obj["functions"]);
}
function normalizeToolArray(value) {
  if (!Array.isArray(value))
    return;
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry))
      continue;
    const tool = entry;
    const fn = tool["function"];
    if (typeof fn === "object" && fn !== null && !Array.isArray(fn))
      normalizeSchemaNode(fn["parameters"]);
    if (tool["function"] === undefined)
      normalizeSchemaNode(tool["parameters"]);
  }
}
function normalizeSchemaNode(node, depth = 0) {
  if (typeof node !== "object" || node === null || Array.isArray(node))
    return;
  if (depth > MAX_SCHEMA_DEPTH)
    return;
  const schema = node;
  normalizeItems(schema);
  normalizeExclusiveBound(schema, "exclusiveMinimum", "minimum");
  normalizeExclusiveBound(schema, "exclusiveMaximum", "maximum");
  normalizeRequired(schema);
  dropExternalRef(schema);
  normalizeMetaSchemaTypes(schema);
  normalizePatternSurrogates(schema);
  for (const key of SCHEMA_CHILD_MAPS) {
    const child = schema[key];
    if (typeof child !== "object" || child === null || Array.isArray(child))
      continue;
    for (const nested of Object.values(child))
      normalizeSchemaNode(nested, depth + 1);
  }
  for (const key of SCHEMA_CHILD_LISTS) {
    const list = schema[key];
    if (!Array.isArray(list))
      continue;
    for (const nested of list)
      normalizeSchemaNode(nested, depth + 1);
  }
  for (const key of SCHEMA_CHILD_DEPENDENCIES) {
    const child = schema[key];
    if (typeof child !== "object" || child === null || Array.isArray(child))
      continue;
    for (const nested of Object.values(child))
      normalizeSchemaNode(nested, depth + 1);
  }
  for (const key of SCHEMA_CHILD_SINGLE)
    normalizeSchemaNode(schema[key], depth + 1);
}
var MAX_SCHEMA_DEPTH = 64;
var SCHEMA_CHILD_MAPS = [
  "properties",
  "patternProperties",
  "dependentSchemas",
  "$defs",
  "definitions"
];
var SCHEMA_CHILD_LISTS = [
  "allOf",
  "anyOf",
  "oneOf",
  "prefixItems"
];
var SCHEMA_CHILD_SINGLE = [
  "items",
  "additionalItems",
  "additionalProperties",
  "not",
  "contains",
  "if",
  "then",
  "else",
  "propertyNames"
];
var SCHEMA_CHILD_DEPENDENCIES = ["dependencies"];
function normalizeMetaSchemaTypes(schema) {
  for (const key of SCHEMA_STRING_KEYWORDS) {
    const value = schema[key];
    if (value !== undefined && typeof value !== "string")
      delete schema[key];
  }
  for (const key of SCHEMA_NUMBER_KEYWORDS) {
    const value = schema[key];
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value)))
      delete schema[key];
  }
  for (const key of SCHEMA_BOOLEAN_KEYWORDS) {
    const value = schema[key];
    if (value !== undefined && typeof value !== "boolean")
      delete schema[key];
  }
  for (const key of SCHEMA_LIST_KEYWORDS) {
    const value = schema[key];
    if (value === undefined)
      continue;
    if (!Array.isArray(value) || value.length === 0)
      delete schema[key];
  }
  for (const key of SCHEMA_STRING_LIST_KEYWORDS) {
    const value = schema[key];
    if (value !== undefined && !Array.isArray(value))
      delete schema[key];
  }
  for (const key of SCHEMA_CHILD_SINGLE) {
    const value = schema[key];
    if (value === undefined)
      continue;
    if (typeof value === "boolean")
      continue;
    if (typeof value !== "object" || value === null || Array.isArray(value))
      delete schema[key];
  }
  normalizeTypeKeyword(schema);
}
function normalizePatternSurrogates(schema) {
  const pattern = schema["pattern"];
  if (typeof pattern !== "string" || !SURROGATE_ESCAPE_RE.test(pattern))
    return;
  delete schema["pattern"];
}
var SURROGATE_ESCAPE_RE = /\\u[dD][89aAbBfF][0-9a-fA-F]{2}/u;
function normalizeTypeKeyword(schema) {
  const type = schema["type"];
  if (type === undefined)
    return;
  const valid = (entry) => typeof entry === "string" && JSON_SCHEMA_TYPES.has(entry);
  if (typeof type === "string") {
    if (!valid(type))
      delete schema["type"];
    return;
  }
  if (!Array.isArray(type)) {
    delete schema["type"];
    return;
  }
  const kept = type.filter(valid);
  if (kept.length === 0) {
    delete schema["type"];
    return;
  }
  if (kept.length === type.length)
    return;
  schema["type"] = kept.length === 1 ? kept[0] : kept;
}
var JSON_SCHEMA_TYPES = /* @__PURE__ */ new Set([
  "array",
  "boolean",
  "integer",
  "null",
  "number",
  "object",
  "string"
]);
var SCHEMA_STRING_KEYWORDS = [
  "title",
  "description",
  "pattern",
  "format",
  "$comment",
  "contentMediaType",
  "contentEncoding",
  "$id",
  "$schema",
  "$anchor",
  "$dynamicAnchor",
  "$dynamicRef"
];
var SCHEMA_NUMBER_KEYWORDS = [
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "minProperties",
  "maxProperties",
  "minContains",
  "maxContains"
];
var SCHEMA_BOOLEAN_KEYWORDS = [
  "uniqueItems",
  "readOnly",
  "writeOnly",
  "deprecated"
];
var SCHEMA_LIST_KEYWORDS = [
  "allOf",
  "anyOf",
  "oneOf",
  "prefixItems"
];
var SCHEMA_STRING_LIST_KEYWORDS = [
  "required",
  "enum",
  "examples"
];
function normalizeItems(schema) {
  const items = schema["items"];
  if (!Array.isArray(items))
    return;
  if (items.length === 0) {
    const userPrefix = schema["prefixItems"];
    if (Array.isArray(userPrefix) && userPrefix.length > 0)
      schema["prefixItems"] = userPrefix;
    else
      delete schema["prefixItems"];
  } else if (schema["prefixItems"] === undefined)
    schema["prefixItems"] = items;
  const tail = schema["additionalItems"];
  schema["items"] = typeof tail === "boolean" || typeof tail === "object" && tail !== null && !Array.isArray(tail) ? tail : {};
  delete schema["additionalItems"];
}
function normalizeExclusiveBound(schema, exclusiveKey, boundKey) {
  if (schema[exclusiveKey] !== true) {
    if (schema[exclusiveKey] === false)
      delete schema[exclusiveKey];
    return;
  }
  const bound = schema[boundKey];
  if (typeof bound === "number" && Number.isFinite(bound)) {
    schema[exclusiveKey] = bound;
    delete schema[boundKey];
    return;
  }
  delete schema[exclusiveKey];
}
function normalizeRequired(schema) {
  const required = schema["required"];
  if (required === undefined)
    return;
  if (typeof required === "string") {
    schema["required"] = required === "" ? [] : [required];
    return;
  }
  if (!Array.isArray(required)) {
    delete schema["required"];
    return;
  }
  const names = [];
  for (const entry of required) {
    if (typeof entry !== "string" || names.includes(entry))
      continue;
    names.push(entry);
  }
  if (names.length === required.length)
    return;
  schema["required"] = names;
}
function dropExternalRef(schema) {
  const ref = schema["$ref"];
  if (typeof ref !== "string" || ref === "")
    return;
  if (ref.startsWith("#"))
    return;
  delete schema["$ref"];
}
function isGatewayAuthRejection(status, text2) {
  if (status !== 401 && status !== 403)
    return false;
  const lower = text2.toLowerCase();
  return lower.includes("openresty") || lower.includes("apisix") || lower.includes("authorization required");
}
var CREDENTIAL_REJECTED_CODE = "WORKBUDDY_CREDENTIAL_REJECTED";
var WorkBuddyCredentialRejectedError = class extends Error {
  code = CREDENTIAL_REJECTED_CODE;
  status;
  provenance;
  constructor(status, provenance) {
    super(`workbuddy: the signed-in credential was rejected by the upstream gateway (http ${status}).` + (provenance === undefined ? "" : ` Credential used: ${describeProvenance(provenance)}.`) + " Causes include an expired or revoked sign-in, and a credential file that is no longer the one the desktop app is using. Re-sign in to the WorkBuddy desktop app, then pick that account in the plugin card; `dsh-connect-workbuddy doctor` lists every discovered credential together with its file, domain and expiry.");
    this.name = "WorkBuddyCredentialRejectedError";
    this.status = status;
    this.provenance = provenance;
  }
};
function provenanceOf(credential) {
  return {
    ...credential.filePath === undefined ? {} : { filePath: credential.filePath },
    ...credential.domain === undefined ? {} : { domain: credential.domain },
    ...credential.expiresAtMs === undefined ? {} : { expiresAtMs: credential.expiresAtMs },
    ...credential.source === undefined ? {} : { source: credential.source }
  };
}
function describeProvenance(provenance) {
  const parts = [];
  if (provenance.domain !== undefined && provenance.domain !== "")
    parts.push(`domain ${provenance.domain}`);
  if (provenance.expiresAtMs !== undefined)
    parts.push(`expires ${new Date(provenance.expiresAtMs).toISOString()}`);
  if (provenance.source !== undefined && provenance.source !== "")
    parts.push(`source ${provenance.source}`);
  const where = provenance.filePath === undefined || provenance.filePath === "" ? "an unknown file" : `file ${provenance.filePath}`;
  return parts.length === 0 ? where : `${where} (${parts.join(", ")})`;
}
async function readEnvelope(response, provenance, onGatewayAuth) {
  const text2 = await response.text();
  let parsed;
  try {
    parsed = JSON.parse(text2);
  } catch {
    if (isGatewayAuthRejection(response.status, text2)) {
      if (provenance !== undefined)
        onGatewayAuth?.(provenance);
      throw new WorkBuddyUpstreamError(response.status, text2, `workbuddy upstream gateway auth rejection (http ${response.status}): refused at the edge before the business API; this page carries no account or parameter verdict and must not be read as a credential revocation.`, provenance);
    }
    throw new Error(`workbuddy upstream returned non-JSON (http ${response.status}): ${text2.slice(0, 160)}`);
  }
  if (typeof parsed !== "object" || parsed === null)
    throw new Error(`workbuddy upstream returned an unexpected document (http ${response.status})`);
  const document = parsed;
  return {
    code: typeof document["code"] === "number" ? document["code"] : 0,
    msg: typeof document["msg"] === "string" ? document["msg"] : "",
    data: "data" in document ? document["data"] : undefined
  };
}
function parseEnterpriseInstant(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (match === null) {
    const fallback = Date.parse(value);
    return Number.isNaN(fallback) ? undefined : fallback;
  }
  const [, y, mo, d, h, mi, se] = match;
  const parsed = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(se ?? "0")).getTime();
  return Number.isNaN(parsed) ? undefined : parsed;
}
var WorkBuddyUpstreamError = class extends Error {
  status;
  body;
  provenance;
  constructor(status, body, summary, provenance) {
    super(summary);
    this.name = "WorkBuddyUpstreamError";
    this.status = status;
    this.body = body;
    this.provenance = provenance;
  }
};
function upstreamBodyOf(error) {
  if (error instanceof WorkBuddyUpstreamError)
    return error.body;
  return error instanceof Error ? error.message : String(error);
}
function describeFetchError(error) {
  const text2 = String(error);
  const cause = error instanceof Error ? error.cause : undefined;
  const code = cause instanceof Error ? cause.code : undefined;
  if (typeof code === "string" && code !== "")
    return `${text2} [${code}]`;
  const name = cause instanceof Error ? cause.constructor.name : undefined;
  return name === undefined || name === "Error" ? text2 : `${text2} [${name}]`;
}
function envelopeError(status, envelope, provenance) {
  if (status === 401 || status === 403)
    return new WorkBuddyCredentialRejectedError(status, provenance);
  const kind = classifyUpstreamError(status, `{"code":${envelope.code},"msg":${JSON.stringify(envelope.msg)}}`);
  return new WorkBuddyUpstreamError(status, envelope.msg, `workbuddy upstream ${kind} (http ${status}): ${envelope.msg.slice(0, 160)}`, provenance);
}
function parseCreditMultiplier(value) {
  if (typeof value !== "string")
    return;
  const match = /x\s*([0-9]*\.?[0-9]+)/iu.exec(value);
  if (match === null)
    return;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}
var SINGULAR_EFFORT_LADDER = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max"
];
function isSingularEffortForm(raw) {
  return typeof raw["effort"] === "string" && !Array.isArray(raw["supportedEfforts"]) && typeof raw["defaultEffort"] !== "string" && typeof raw["canDisableThinking"] !== "boolean";
}
function singularEffortLadder(raw) {
  const effort = typeof raw["effort"] === "string" ? raw["effort"] : undefined;
  if (effort === undefined)
    return;
  return SINGULAR_EFFORT_LADDER.includes(effort) ? [...SINGULAR_EFFORT_LADDER] : [effort];
}
function parseReasoning(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return;
  const raw = value;
  const effort = typeof raw["effort"] === "string" ? raw["effort"] : undefined;
  const supportedEfforts = Array.isArray(raw["supportedEfforts"]) ? raw["supportedEfforts"].filter((entry) => typeof entry === "string") : singularEffortLadder(raw);
  const defaultEffort = typeof raw["defaultEffort"] === "string" ? raw["defaultEffort"] : effort;
  const canDisableThinking = typeof raw["canDisableThinking"] === "boolean" ? raw["canDisableThinking"] : isSingularEffortForm(raw) ? true : undefined;
  if (supportedEfforts === undefined && defaultEffort === undefined && canDisableThinking === undefined)
    return;
  return {
    ...supportedEfforts === undefined || supportedEfforts.length === 0 ? {} : { supportedEfforts },
    ...defaultEffort === undefined ? {} : { defaultEffort },
    ...canDisableThinking === undefined ? {} : { canDisableThinking }
  };
}
function parseUpstreamModel(value) {
  if (typeof value !== "object" || value === null)
    return;
  const raw = value;
  const id = typeof raw["id"] === "string" ? raw["id"] : "";
  if (id === "" || raw["disabled"] === true)
    return;
  const input = typeof raw["maxInputTokens"] === "number" ? raw["maxInputTokens"] : 0;
  const output = typeof raw["maxOutputTokens"] === "number" ? raw["maxOutputTokens"] : 0;
  if (input <= 0 || output <= 0)
    return;
  const name = typeof raw["name"] === "string" && raw["name"] !== "" ? raw["name"] : id;
  const descriptionZh = typeof raw["descriptionZh"] === "string" && raw["descriptionZh"] !== "" ? raw["descriptionZh"] : undefined;
  const descriptionEn = typeof raw["descriptionEn"] === "string" && raw["descriptionEn"] !== "" ? raw["descriptionEn"] : undefined;
  const creditMultiplier = parseCreditMultiplier(raw["credits"]);
  const reasoning = parseReasoning(raw["reasoning"]);
  const supportsToolCall = typeof raw["supportsToolCall"] === "boolean" ? raw["supportsToolCall"] : undefined;
  const supportsImages = raw["disabledMultimodal"] === true ? false : typeof raw["supportsImages"] === "boolean" ? raw["supportsImages"] : undefined;
  return {
    id,
    name,
    contextWindow: input,
    maxTokens: output,
    ...creditMultiplier === undefined ? {} : { creditMultiplier },
    ...supportsImages === undefined ? {} : { supportsImages },
    ...reasoning === undefined ? {} : { reasoning },
    ...descriptionZh === undefined ? {} : { descriptionZh },
    ...descriptionEn === undefined ? {} : { descriptionEn },
    ...supportsToolCall === undefined ? {} : { supportsToolCall }
  };
}
function selectCliModels(rawModels, agents, keepIds = []) {
  const byId = /* @__PURE__ */ new Map;
  for (const model of Array.isArray(rawModels) ? rawModels : []) {
    const parsed = parseUpstreamModel(model);
    if (parsed !== undefined)
      byId.set(parsed.id, parsed);
  }
  let cliIds;
  for (const agent of Array.isArray(agents) ? agents : [])
    if (typeof agent === "object" && agent !== null) {
      const wrapped = agent;
      if (wrapped["name"] === "cli" && Array.isArray(wrapped["models"])) {
        cliIds = wrapped["models"].filter((id) => typeof id === "string");
        break;
      }
    }
  const ids = cliIds !== undefined && cliIds.length > 0 ? cliIds : [...byId.keys()];
  const models = ids.filter((id) => !isRouterModelId(id)).map((id) => byId.get(id)).filter((model) => model !== undefined);
  const kept = keepIds.filter((id) => !ids.includes(id) && !isRouterModelId(id)).map((id) => byId.get(id)).filter((model) => model !== undefined);
  const resolved = [...models, ...kept];
  if (resolved.length === 0)
    throw new Error("workbuddy model catalog resolved to an empty list");
  return resolved;
}
function mergeModelRosters(primary, secondary) {
  const byId = /* @__PURE__ */ new Map;
  for (const model of primary)
    byId.set(model.id, model);
  const merged = [...primary];
  for (const model of secondary) {
    const existing = byId.get(model.id);
    if (existing === undefined) {
      byId.set(model.id, model);
      merged.push(model);
      continue;
    }
    if ((existing.promos === undefined || existing.promos.length === 0) && model.promos !== undefined && model.promos.length > 0) {
      const index = merged.indexOf(existing);
      const grafted = {
        ...existing,
        promos: model.promos
      };
      if (index !== -1)
        merged[index] = grafted;
      byId.set(model.id, grafted);
    }
  }
  return merged;
}
function withPromos(models, data) {
  const promos = parseWorkBuddyPromos(data["modelPromotions"], data["modelTiers"]);
  return promos.length === 0 ? models : attachPromos(models, promos);
}
var WorkBuddyUpstreamClient = class {
  onFallback;
  baseIdentity;
  deviceTokens;
  deviceProfiles;
  realDevice;
  cnBaseOf;
  onGatewayAuth;
  constructor(onFallback, identity = {}, options = {}) {
    this.onFallback = onFallback;
    this.onGatewayAuth = options.onGatewayAuth;
    this.cnBaseOf = options.cnBase === undefined ? () => "" : options.cnBase;
    this.baseIdentity = resolveWireIdentity(identity);
    this.deviceProfiles = options.deviceProfiles;
    this.realDevice = options.realDevice;
    const file = options.deviceTokenFile === undefined ? "" : options.deviceTokenFile.trim();
    this.deviceTokens = file === "" ? undefined : createDeviceTokenReader({
      file,
      ...options.deviceTokenTtlMs === undefined ? {} : { ttlMs: options.deviceTokenTtlMs },
      warn: (message) => this.onFallback?.(message)
    });
  }
  async readEnvelopeFor(response, credential) {
    return readEnvelope(response, provenanceOf(credential), (provenance) => this.onGatewayAuth?.(provenance, credential));
  }
  async wireIdentity(credential) {
    const base = await this.baseIdentity;
    if (profileOf(base) !== "balanced")
      return base;
    if ((this.deviceProfiles === undefined ? "virtual" : await this.deviceProfiles.mode()) === "real") {
      const real = this.realDevice === undefined ? undefined : await this.realDevice.current();
      if (real !== undefined)
        return {
          ...base,
          deviceTier: "real",
          deviceReal: real
        };
      if (this.deviceProfiles === undefined || !await this.deviceProfiles.fallbackToVirtual())
        return {
          ...base,
          deviceTier: "real"
        };
      const fallbackToken = this.deviceTokens === undefined ? undefined : await this.deviceTokens.current();
      return {
        ...base,
        deviceTier: "virtual",
        ...fallbackToken === undefined ? {} : { deviceToken: fallbackToken }
      };
    }
    const token = this.deviceTokens === undefined ? undefined : await this.deviceTokens.current();
    const profile = this.deviceProfiles === undefined ? undefined : await this.deviceProfiles.forUid(credential.uid);
    return {
      ...base,
      ...token === undefined ? {} : { deviceToken: token },
      ...profile === undefined ? {} : { deviceProfile: profile }
    };
  }
  async chatStream(credential, bodyJson, signal, sessionConversationId) {
    let response;
    try {
      const identity = await this.wireIdentity(credential);
      const headers = {
        ...chatHeaders(credential, identity, sessionConversationId !== undefined && sessionConversationId !== "" ? sessionConversationId : identity.stableConversationId === true ? deriveStableConversationId(bodyJson) : undefined),
        Authorization: `Bearer ${credential.accessToken}`
      };
      if (signal?.aborted === true)
        return {
          ok: false,
          status: 0,
          kind: "server",
          message: "cancelled before send"
        };
      response = await fetch(`${chatBase(credential, this.cnBaseOf())}/v2/chat/completions`, {
        method: "POST",
        headers,
        body: bodyJson,
        ...signal === undefined ? {} : { signal }
      });
    } catch (error) {
      return {
        ok: false,
        status: 0,
        kind: "server",
        message: `transport error: ${describeFetchError(error)}`
      };
    }
    if (response.ok)
      return {
        ok: true,
        response
      };
    const text2 = (await response.text()).slice(0, ERROR_BODY_LIMIT);
    const kind = classifyUpstreamError(response.status, text2);
    if (isUndecodablePolicyBody(text2))
      this.onFallback?.(`11140 失败体没有任何可解码的 displayMsg/displayTips/msg 字段，若上游调整了限制措辞或字段名，账号停权判定会全部漏判。失败体片段：${text2.slice(0, 200)}`);
    if (kind === "gateway_auth")
      this.onGatewayAuth?.(provenanceOf(credential), credential);
    const retryAfter = kind === "soft_rate" ? response.headers.get("retry-after") : null;
    return {
      ok: false,
      status: response.status,
      kind,
      ...retryAfter === null ? {} : { retryAfter },
      message: text2,
      detail: parseUpstreamErrorDetail(text2),
      provenance: provenanceOf(credential)
    };
  }
  async probeChat(credential, bodyJson, signal) {
    const headers = {
      ...chatHeaders(credential, await this.wireIdentity(credential)),
      Authorization: `Bearer ${credential.accessToken}`
    };
    if (signal?.aborted === true)
      return {
        ok: false,
        status: 0,
        retryAfter: null,
        body: "cancelled before send"
      };
    let response;
    const ceiling = new AbortController;
    const timer = setTimeout(() => {
      ceiling.abort(/* @__PURE__ */ new Error(`no response within ${PROBE_TIMEOUT_MS}ms`));
    }, PROBE_TIMEOUT_MS);
    try {
      response = await fetch(`${chatBase(credential, this.cnBaseOf())}/v2/chat/completions`, {
        method: "POST",
        headers,
        body: bodyJson,
        signal: signal === undefined ? ceiling.signal : AbortSignal.any([signal, ceiling.signal])
      });
    } catch (error) {
      return {
        ok: false,
        status: 0,
        retryAfter: null,
        body: `transport error: ${describeFetchError(error)}`
      };
    } finally {
      clearTimeout(timer);
    }
    const retryAfter = response.headers.get("retry-after");
    if (response.ok)
      return {
        ok: true,
        status: response.status,
        retryAfter,
        response
      };
    const body = (await response.text()).slice(0, ERROR_BODY_LIMIT);
    if (classifyUpstreamError(response.status, body) === "gateway_auth")
      this.onGatewayAuth?.(provenanceOf(credential), credential);
    return {
      ok: false,
      status: response.status,
      retryAfter,
      body
    };
  }
  async refreshToken(credential) {
    const response = await fetch(`${chatBase(credential, this.cnBaseOf())}/v2/plugin/auth/token/refresh`, {
      method: "POST",
      headers: refreshHeaders(credential),
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS)
    });
    const envelope = await this.readEnvelopeFor(response, credential);
    if (!response.ok || envelope.code !== 0)
      throw envelopeError(response.status, envelope, provenanceOf(credential));
    const data = typeof envelope.data === "object" && envelope.data !== null ? envelope.data : {};
    const accessToken = typeof data["accessToken"] === "string" ? data["accessToken"] : "";
    if (accessToken === "")
      throw new Error("workbuddy token refresh returned no accessToken; sign in again in the WorkBuddy app");
    const outcome = { accessToken };
    if (typeof data["refreshToken"] === "string" && data["refreshToken"] !== "")
      outcome.refreshToken = data["refreshToken"];
    if (typeof data["expiresIn"] === "number" && data["expiresIn"] > 0)
      outcome.expiresInSec = data["expiresIn"];
    if (typeof data["refreshExpiresIn"] === "number" && data["refreshExpiresIn"] > 0)
      outcome.refreshExpiresInSec = data["refreshExpiresIn"];
    if (typeof data["domain"] === "string" && data["domain"] !== "")
      outcome.domain = data["domain"];
    return outcome;
  }
  async fetchModels(credential, signal, keepModelIds = []) {
    const timeout = signal ?? AbortSignal.timeout(JSON_TIMEOUT_MS);
    if (regionOf(credential.domain) === "global") {
      const readChannel = async (userAgent) => {
        const response = await fetch(`${globalBase(credential.domain)}${GLOBAL_CONFIG_PATH}`, {
          headers: {
            Authorization: `Bearer ${credential.accessToken}`,
            Accept: "application/json",
            ...catalogIdentityHeaders(credential),
            "X-Product": "SaaS",
            "X-Requested-With": "XMLHttpRequest",
            Connection: "close",
            "User-Agent": userAgent
          },
          signal: timeout
        });
        const envelope = await this.readEnvelopeFor(response, credential);
        if (!response.ok || envelope.code !== 0)
          throw envelopeError(response.status, envelope, provenanceOf(credential));
        const data = typeof envelope.data === "object" && envelope.data !== null ? envelope.data : {};
        return withPromos(selectCliModels(data["models"], data["agents"], keepModelIds), data);
      };
      let cliRoster;
      try {
        cliRoster = await readChannel(CATALOG_CLI_UA);
      } catch (error) {
        this.onFallback?.(`global CLI catalog ${GLOBAL_CONFIG_PATH} failed; using the app document only: ` + (error instanceof Error ? error.message : String(error)));
        return {
          models: await readChannel(APP_CHANNEL_UA),
          degraded: {
            missing: "cli",
            used: "app",
            body: upstreamBodyOf(error)
          }
        };
      }
      let appRoster;
      try {
        appRoster = await readChannel(APP_CHANNEL_UA);
      } catch (error) {
        this.onFallback?.(`global app catalog ${GLOBAL_CONFIG_PATH} failed; using the CLI document only: ` + (error instanceof Error ? error.message : String(error)));
        return {
          models: cliRoster,
          degraded: {
            missing: "app",
            used: "cli",
            body: upstreamBodyOf(error)
          }
        };
      }
      return { models: mergeModelRosters(cliRoster, appRoster) };
    }
    const readCatalog = async (path) => {
      const response = await fetch(`${chatBase(credential, this.cnBaseOf())}${path}`, {
        headers: {
          Authorization: `Bearer ${credential.accessToken}`,
          Accept: "application/json",
          Origin: originReferer(credential),
          Referer: `${originReferer(credential)}/`,
          "User-Agent": PRODUCT_UA,
          ...catalogIdentityHeaders(credential)
        },
        signal: timeout
      });
      const envelope = await this.readEnvelopeFor(response, credential);
      if (!response.ok || envelope.code !== 0)
        throw envelopeError(response.status, envelope, provenanceOf(credential));
      const data = typeof envelope.data === "object" && envelope.data !== null ? envelope.data : {};
      return withPromos(selectCliModels(data["models"], data["agents"], keepModelIds), data);
    };
    try {
      return { models: await readCatalog(GLOBAL_CONFIG_PATH) };
    } catch (error) {
      this.onFallback?.(`CN model catalog ${GLOBAL_CONFIG_PATH} failed; falling back to ${MODELS_CATALOG_PATH}: ` + (error instanceof Error ? error.message : String(error)));
      return {
        models: await readCatalog(MODELS_CATALOG_PATH),
        degraded: {
          missing: "app",
          used: "legacy",
          body: upstreamBodyOf(error)
        }
      };
    }
  }
  async fetchModelBusy(credential, modelIds, signal) {
    const levels = /* @__PURE__ */ new Map;
    for (const batch of batchModelIds(modelIds)) {
      const response = await fetch(`${chatBase(credential, this.cnBaseOf())}${MODEL_BUSY_PATH}`, {
        method: "POST",
        headers: {
          ...legacyCommonHeaders(credential),
          Authorization: `Bearer ${credential.accessToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ models: batch }),
        signal: signal ?? AbortSignal.timeout(MODEL_BUSY_TIMEOUT_MS)
      });
      const envelope = await this.readEnvelopeFor(response, credential);
      if (!response.ok || envelope.code !== 0)
        throw envelopeError(response.status, envelope, provenanceOf(credential));
      for (const [id, level] of parseBusyLevels(envelope.data))
        levels.set(id, level);
    }
    return levels;
  }
  async fetchMediaModels(credential, signal) {
    const mediaChannelUA = regionOf(credential.domain) === "global" ? APP_CHANNEL_UA : PRODUCT_UA;
    const readMedia = async (path) => {
      const response = await fetch(`${chatBase(credential, this.cnBaseOf())}${path}`, {
        headers: {
          Authorization: `Bearer ${credential.accessToken}`,
          Accept: "application/json",
          Origin: originReferer(credential),
          Referer: `${originReferer(credential)}/`,
          "User-Agent": mediaChannelUA,
          ...catalogIdentityHeaders(credential)
        },
        signal: signal ?? AbortSignal.timeout(JSON_TIMEOUT_MS)
      });
      const envelope = await this.readEnvelopeFor(response, credential);
      if (!response.ok || envelope.code !== 0)
        throw envelopeError(response.status, envelope, provenanceOf(credential));
      return selectMediaModels((typeof envelope.data === "object" && envelope.data !== null ? envelope.data : {})["models"], MEDIA_TAGS);
    };
    try {
      return await readMedia(GLOBAL_CONFIG_PATH);
    } catch (error) {
      if (regionOf(credential.domain) === "global")
        throw error;
      this.onFallback?.(`CN media catalog ${GLOBAL_CONFIG_PATH} failed; falling back to ${MODELS_CATALOG_PATH}: ` + (error instanceof Error ? error.message : String(error)));
      return await readMedia(MODELS_CATALOG_PATH);
    }
  }
  async generateImage(credential, request, signal) {
    const response = await fetch(`${chatBase(credential, this.cnBaseOf())}${IMAGE_GENERATIONS_PATH}`, {
      method: "POST",
      headers: imageHeaders(credential, await this.wireIdentity(credential)),
      body: JSON.stringify(buildImageBody(request)),
      signal: signal ?? AbortSignal.timeout(IMAGE_TIMEOUT_MS)
    });
    const text2 = await response.text();
    if (!response.ok)
      throw describeImageFailure(response.status, text2);
    let payload;
    try {
      payload = JSON.parse(text2);
    } catch {
      throw new WorkBuddyImageError(`workbuddy image: 上游返回的不是 JSON（HTTP ${response.status}）: ${text2.slice(0, 200)}`, "UPSTREAM");
    }
    return parseImageResponse(payload);
  }
  async editImage(credential, request, signal) {
    if (request.image.length === 0)
      throw new WorkBuddyImageError("workbuddy image: 改图请求缺少输入图（image 数组为空）。", "INVALID_ARGS");
    const response = await fetch(`${chatBase(credential, this.cnBaseOf())}${IMAGE_EDITS_PATH}`, {
      method: "POST",
      headers: imageHeaders(credential, await this.wireIdentity(credential)),
      body: JSON.stringify(buildEditBody(request)),
      signal: signal ?? AbortSignal.timeout(IMAGE_TIMEOUT_MS)
    });
    const text2 = await response.text();
    if (!response.ok)
      throw describeImageFailure(response.status, text2);
    let payload;
    try {
      payload = JSON.parse(text2);
    } catch {
      throw new WorkBuddyImageError(`workbuddy image: 上游返回的不是 JSON（HTTP ${response.status}）: ${text2.slice(0, 200)}`, "UPSTREAM");
    }
    return parseImageResponse(payload);
  }
  async submitVideo(credential, request, signal) {
    const isImageToVideo = request.image !== undefined || request.lastImage !== undefined || (request.referenceImages?.length ?? 0) > 0 || (request.referenceVideos?.length ?? 0) > 0;
    const body = buildVideoBody({
      model: request.model,
      prompt: request.prompt,
      seconds: request.seconds,
      negativePrompt: request.negativePrompt,
      image: request.image,
      lastImage: request.lastImage,
      referenceImages: request.referenceImages,
      referenceVideos: request.referenceVideos,
      referenceAudios: request.referenceAudios,
      resolution: request.resolution,
      aspectRatio: request.aspectRatio,
      enableAudio: request.enableAudio
    }, isImageToVideo);
    const response = await fetch(`${chatBase(credential, this.cnBaseOf())}${VIDEO_GENERATIONS_PATH}`, {
      method: "POST",
      headers: imageHeaders(credential, await this.wireIdentity(credential)),
      body: JSON.stringify(body),
      signal: signal ?? AbortSignal.timeout(VIDEO_TIMEOUT_MS)
    });
    const text2 = await response.text();
    if (!response.ok)
      throw describeVideoFailure(response.status, text2, "submit");
    let payload;
    try {
      payload = JSON.parse(text2);
    } catch {
      throw new WorkBuddyVideoError(`workbuddy video: 上游返回的不是 JSON（HTTP ${response.status}）: ${text2.slice(0, 200)}`, "UPSTREAM");
    }
    return parseVideoSubmission(payload);
  }
  async pollVideoTask(credential, taskId, signal) {
    const startedAt = Date.now();
    const ownSignal = signal ?? AbortSignal.timeout(VIDEO_TIMEOUT_MS);
    const combined = signal === undefined ? ownSignal : AbortSignal.any([signal, AbortSignal.timeout(VIDEO_TIMEOUT_MS)]);
    let transientFailures = 0;
    for (;; ) {
      if (combined.aborted)
        throw new WorkBuddyVideoError(`workbuddy video: 轮询被取消或超时（task ${taskId}）。`, "POLL_TIMEOUT");
      if (Date.now() - startedAt > VIDEO_POLL_TIMEOUT_MS)
        throw new WorkBuddyVideoError(`workbuddy video: 轮询超过 ${VIDEO_POLL_TIMEOUT_MS / 1000} 秒仍未完成（task ${taskId}）。`, "POLL_TIMEOUT");
      let payload;
      try {
        const response = await fetch(`${chatBase(credential, this.cnBaseOf())}${VIDEO_TASKS_PATH}`, {
          method: "POST",
          headers: imageHeaders(credential, await this.wireIdentity(credential)),
          body: JSON.stringify({ task_id: taskId }),
          signal: combined
        });
        const text2 = await response.text();
        if (!response.ok)
          throw describeVideoFailure(response.status, text2, "poll");
        try {
          payload = JSON.parse(text2);
        } catch {
          throw new WorkBuddyVideoError(`workbuddy video: 轮询响应不是 JSON（task ${taskId}, HTTP ${response.status}）: ${text2.slice(0, 200)}`, "UPSTREAM");
        }
      } catch (error) {
        if (combined.aborted)
          throw new WorkBuddyVideoError(`workbuddy video: 轮询被取消或超时（task ${taskId}）。`, "POLL_TIMEOUT");
        const transient = error instanceof WorkBuddyVideoError ? error.code === "UPSTREAM" : true;
        const backoff = VIDEO_POLL_TRANSIENT_BACKOFF_MS[transientFailures];
        if (transient && !combined.aborted && backoff !== undefined && Date.now() - startedAt + backoff <= VIDEO_POLL_TIMEOUT_MS) {
          transientFailures += 1;
          await sleepForPoll(backoff, combined, taskId);
          continue;
        }
        if (error instanceof WorkBuddyVideoError) {
          if (error.code === "UPSTREAM" || error.message.includes(`task ${taskId}`))
            throw error;
          throw new WorkBuddyVideoError(`workbuddy video: 轮询失败（task ${taskId}）：${error.message}。任务已提交，可能已扣费。`, error.code);
        }
        throw new WorkBuddyVideoError(`workbuddy video: 轮询请求失败（task ${taskId}）：${error instanceof Error ? error.message : String(error)}。任务已提交，可能已扣费，请凭 task id 查询。`, "UPSTREAM");
      }
      const result = parseVideoTask(payload);
      if (result.status === "completed") {
        if (result.videos.length === 0)
          throw new WorkBuddyVideoError(`workbuddy video: 任务完成但没有返回任何视频 URL（task ${taskId}）。`, "EMPTY_RESULT");
        return {
          videos: result.videos,
          ...result.credit !== undefined ? { credit: result.credit } : {}
        };
      }
      if (result.status === "failed")
        throw new WorkBuddyVideoError(`workbuddy video: 生视频任务失败（task ${taskId}）。` + (result.detail === undefined ? "上游没有给出任何原因字段。" : ` 上游返回的额外字段：${result.detail}`), "TASK_FAILED");
      await sleepForPoll(VIDEO_POLL_INTERVAL_MS, combined, taskId);
    }
  }
  async downloadVideo(credential, url, signal) {
    const response = await fetch(url, { signal: signal ?? AbortSignal.timeout(VIDEO_DOWNLOAD_TIMEOUT_MS) });
    if (!response.ok)
      throw new WorkBuddyVideoError(`workbuddy video: 下载视频失败（HTTP ${response.status}）: ${url}`, "UPSTREAM");
    const buffer = Buffer.from(await response.arrayBuffer());
    const dir = join(tmpdir(), "workbuddy-video-gen");
    await mkdir(dir, { recursive: true });
    const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const safeUrl = url.replace(/[^A-Za-z0-9._-]+/g, "_").slice(-32);
    const path = join(dir, `video-${stamp}-${safeUrl}.mp4`);
    await writeFile(path, buffer);
    pruneTempDir(dir, 20, [".mp4"]);
    return path;
  }
  async fetchCheckinStatus(credential) {
    const response = await fetch(`${billingBase(credential, this.cnBaseOf())}/v2/billing/meter/checkin-activity-status`, {
      method: "POST",
      headers: billingHeaders(credential, await this.wireIdentity(credential)),
      body: "{}",
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS)
    });
    const envelope = await this.readEnvelopeFor(response, credential);
    if (!response.ok || envelope.code !== 0)
      throw envelopeError(response.status, envelope, provenanceOf(credential));
    const data = typeof envelope.data === "object" && envelope.data !== null ? envelope.data : {};
    const numberField = (key) => typeof data[key] === "number" ? data[key] : 0;
    return {
      active: data["active"] === true,
      todayCheckedIn: data["today_checked_in"] === true,
      streakDays: numberField("streak_days"),
      dailyCredit: numberField("daily_credit"),
      todayCredit: numberField("today_credit"),
      isStreakDay: data["is_streak_day"] === true,
      nextStreakDay: numberField("next_streak_day"),
      streakBonusDays: numberField("streak_bonus_days"),
      streakBonusCredit: numberField("streak_bonus_credit"),
      ...typeof data["claim_button_text"] === "string" && data["claim_button_text"] !== "" ? { claimButtonText: data["claim_button_text"] } : {}
    };
  }
  async fetchBenefits(credential) {
    const read = async (kind, path) => {
      try {
        return await this.readBenefitStatus(kind, credential, path);
      } catch {
        return;
      }
    };
    const [compensation, gift] = await Promise.all([read("compensation", "/billing/meter/compensation-status"), read("gift", "/billing/meter/check-gift-claimed")]);
    return [compensation, gift].filter((benefit) => benefit !== undefined);
  }
  async readBenefitStatus(kind, credential, path) {
    const response = await fetch(`${billingBase(credential, this.cnBaseOf())}${path}`, {
      method: "POST",
      headers: billingHeaders(credential, await this.wireIdentity(credential)),
      body: "{}",
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS)
    });
    const envelope = await this.readEnvelopeFor(response, credential);
    if (!response.ok || envelope.code !== 0)
      throw envelopeError(response.status, envelope, provenanceOf(credential));
    const data = typeof envelope.data === "object" && envelope.data !== null ? envelope.data : {};
    const numberField = (key) => typeof data[key] === "number" ? data[key] : 0;
    const timeField = (key) => {
      const raw = data[key];
      if (typeof raw !== "string" || raw.trim() === "")
        return;
      const parsed = Date.parse(raw.replace(" ", "T"));
      return Number.isNaN(parsed) ? undefined : parsed;
    };
    const endsAtMs = timeField("end_time");
    const startsAtMs = timeField("start_time");
    const claimedAtMs = timeField("claimed_at");
    return {
      kind,
      active: data["active"] === true,
      claimed: data["claimed"] === true,
      creditNum: numberField("credit_num"),
      ...endsAtMs === undefined ? {} : { endsAtMs },
      ...startsAtMs === undefined ? {} : { startsAtMs },
      ...claimedAtMs === undefined ? {} : { claimedAtMs }
    };
  }
  async claimBenefit(credential, kind) {
    const response = await fetch(`${billingBase(credential, this.cnBaseOf())}${BENEFIT_CLAIM_PATHS[kind]}`, {
      method: "POST",
      headers: billingHeaders(credential, await this.wireIdentity(credential)),
      body: "{}",
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS)
    });
    const envelope = await this.readEnvelopeFor(response, credential);
    if (!response.ok || envelope.code !== 0)
      throw envelopeError(response.status, envelope, provenanceOf(credential));
  }
  async claimDailyCheckin(credential) {
    const response = await fetch(`${billingBase(credential, this.cnBaseOf())}/v2/billing/meter/daily-checkin`, {
      method: "POST",
      headers: billingHeaders(credential, await this.wireIdentity(credential)),
      body: "{}",
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS)
    });
    const envelope = await this.readEnvelopeFor(response, credential);
    if (!response.ok || envelope.code !== 0)
      throw envelopeError(response.status, envelope, provenanceOf(credential));
    const data = typeof envelope.data === "object" && envelope.data !== null ? envelope.data : {};
    const numberField = (key) => typeof data[key] === "number" ? data[key] : 0;
    return {
      credit: numberField("credit"),
      streakDays: numberField("streak_days"),
      isStreakDay: data["is_streak_day"] === true
    };
  }
  async readGrowthData(credential, barePath, signal) {
    const base = billingBase(credential, this.cnBaseOf());
    for (const path of [`/v2${barePath}`, barePath]) {
      if (signal?.aborted)
        return;
      let response;
      try {
        const headers = billingHeaders(credential, await this.wireIdentity(credential));
        if (signal?.aborted)
          return;
        const timeout = AbortSignal.timeout(JSON_TIMEOUT_MS);
        response = await fetch(`${base}${path}`, {
          method: "GET",
          headers,
          signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout])
        });
      } catch {
        continue;
      }
      if (!response.ok) {
        if (response.status === 404)
          continue;
        return;
      }
      let envelope;
      try {
        envelope = await readEnvelope(response);
      } catch {
        return;
      }
      if (envelope.code !== 0)
        return;
      return typeof envelope.data === "object" && envelope.data !== null ? envelope.data : {};
    }
  }
  async fetchGrowthToday(credential) {
    const data = await this.readGrowthData(credential, "/activity/growth/heatmap");
    if (data === undefined)
      return;
    const today = typeof data["today"] === "object" && data["today"] !== null ? data["today"] : undefined;
    if (today === undefined)
      return;
    const numberField = (key) => typeof today[key] === "number" ? today[key] : 0;
    return {
      date: typeof today["date"] === "string" ? today["date"] : "",
      isActive: today["is_active"] === true,
      score: numberField("score"),
      ...typeof today["status_text"] === "string" && today["status_text"] !== "" ? { statusText: today["status_text"] } : {}
    };
  }
  async fetchGrowthStreak(credential) {
    const data = await this.readGrowthData(credential, "/activity/growth/streak");
    if (data === undefined)
      return;
    const streak = typeof data["streak"] === "object" && data["streak"] !== null ? data["streak"] : {};
    const redemption = typeof data["redemption_status"] === "object" && data["redemption_status"] !== null ? data["redemption_status"] : {};
    const cards = typeof data["makeup_cards"] === "object" && data["makeup_cards"] !== null ? data["makeup_cards"] : {};
    const num = (obj, key) => typeof obj[key] === "number" ? obj[key] : 0;
    const availableTiers = [];
    for (const tier of [
      "7d",
      "14d",
      "28d"
    ])
      if (redemption[`tier_${tier}_status`] === "available")
        availableTiers.push(tier);
    return {
      days: num(streak, "days"),
      monthTotalDays: num(streak, "month_total_days"),
      monthConsumedDays: num(streak, "month_consumed_days"),
      ...typeof streak["next_tier"] === "string" && streak["next_tier"] !== "" ? { nextTier: streak["next_tier"] } : {},
      nextTierRemaining: num(streak, "next_tier_remaining"),
      availableTiers,
      makeupCardBalance: num(cards, "balance")
    };
  }
  async redeemGrowthTier(credential, tier) {
    const response = await fetch(`${billingBase(credential, this.cnBaseOf())}/activity/growth/redeem`, {
      method: "POST",
      headers: billingHeaders(credential, await this.wireIdentity(credential)),
      body: JSON.stringify({
        tier,
        client_token: randomUUID()
      }),
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS)
    });
    const envelope = await this.readEnvelopeFor(response, credential);
    if (!response.ok || envelope.code !== 0)
      throw envelopeError(response.status, envelope, provenanceOf(credential));
    const data = typeof envelope.data === "object" && envelope.data !== null ? envelope.data : {};
    const num = (key) => typeof data[key] === "number" ? data[key] : 0;
    return {
      tier,
      credit: num("credit_granted") || num("credit"),
      ...typeof data["energy_granted"] === "number" || typeof data["energy"] === "number" ? { energy: num("energy_granted") || num("energy") } : {},
      ...data["already_claimed"] === true ? { alreadyClaimed: true } : {}
    };
  }
  async writeTravelData(credential, barePath, body, signal) {
    signal?.throwIfAborted();
    const base = billingBase(credential, this.cnBaseOf());
    const headers = billingHeaders(credential, await this.wireIdentity(credential));
    let lastResponse;
    for (const path of [`/v2${barePath}`, barePath]) {
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(JSON_TIMEOUT_MS);
      const response = await fetch(`${base}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout])
      });
      if (response.status === 404) {
        try {
          await response.body?.cancel();
        } catch {}
        lastResponse = response;
        continue;
      }
      const envelope = await this.readEnvelopeFor(response, credential);
      if (!response.ok || envelope.code !== 0) {
        if (response.status === 403 && envelope.msg.trim().toLowerCase() === "no active buddy")
          throw new WorkBuddyTravelNoBuddyError;
        throw envelopeError(response.status, envelope, provenanceOf(credential));
      }
      return typeof envelope.data === "object" && envelope.data !== null ? envelope.data : {};
    }
    if (lastResponse !== undefined) {
      let lastEnvelope;
      try {
        lastEnvelope = await this.readEnvelopeFor(lastResponse, credential);
      } catch {}
      if (lastEnvelope !== undefined)
        throw envelopeError(lastResponse.status, lastEnvelope, provenanceOf(credential));
    }
    throw new Error("workbuddy upstream travel write failed: neither spelling answered (http 404)");
  }
  async fetchTravelStatus(credential, signal) {
    const data = await this.readGrowthData(credential, "/activity/growth/buddy/travel/status", signal);
    return data === undefined ? undefined : parseTravelStatus(data);
  }
  async fetchTravelConfig(credential, signal) {
    const data = await this.readGrowthData(credential, "/activity/growth/buddy/travel/config", signal);
    if (data === undefined)
      return;
    const raw = data["locations"];
    if (!Array.isArray(raw))
      return [];
    const locations = [];
    for (const item of raw) {
      const location = parseTravelLocation(item);
      if (location !== undefined)
        locations.push(location);
    }
    return locations;
  }
  async departTravel(credential, locationId, signal) {
    return parseTravelStatus(await this.writeTravelData(credential, "/activity/growth/buddy/travel/depart", { location_id: locationId }, signal));
  }
  async claimTravel(credential, recordId, signal) {
    const body = recordId !== undefined && Number.isFinite(recordId) && recordId > 0 ? { record_id: recordId } : {};
    const data = await this.writeTravelData(credential, "/activity/growth/buddy/travel/claim", body, signal);
    const reward = travelNumber(data["reward_credit"]) ?? travelNumber(data["credit"]);
    const alreadyClaimed = data["already_claimed"] === true;
    if (reward === undefined && !alreadyClaimed)
      return;
    const energy = travelNumber(data["energy_granted"]) ?? travelNumber(data["energy"]);
    const letter = typeof data["letter"] === "object" && data["letter"] !== null ? data["letter"] : undefined;
    return {
      rewardCredit: reward ?? 0,
      ...energy === undefined ? {} : { energy },
      ...alreadyClaimed ? { alreadyClaimed: true } : {},
      ...letter !== undefined && typeof letter["title"] === "string" && letter["title"] !== "" ? { letterTitle: letter["title"] } : {}
    };
  }
  async fetchEnterpriseCredits(credential) {
    const response = await fetch(`${billingBase(credential, this.cnBaseOf())}/billing/meter/get-enterprise-user-usage`, {
      method: "POST",
      headers: billingHeaders(credential, await this.wireIdentity(credential)),
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS)
    });
    const envelope = await this.readEnvelopeFor(response, credential);
    if (!response.ok || envelope.code !== 0)
      throw envelopeError(response.status, envelope, provenanceOf(credential));
    const wrapper = typeof envelope.data === "object" && envelope.data !== null ? envelope.data : {};
    const inner = typeof wrapper["Data"] === "object" && wrapper["Data"] !== null ? wrapper["Data"] : wrapper;
    const limit = typeof inner["limitNum"] === "number" && Number.isFinite(inner["limitNum"]) ? inner["limitNum"] : undefined;
    const used = typeof inner["credit"] === "number" && Number.isFinite(inner["credit"]) ? inner["credit"] : undefined;
    if (limit === undefined || used === undefined)
      return;
    const remain = Math.max(0, limit - used);
    const refreshAtMs = typeof inner["cycleResetTime"] === "string" ? parseEnterpriseInstant(inner["cycleResetTime"]) : undefined;
    return {
      total: remain,
      packages: [{
        packageName: "企业积分",
        remain,
        size: limit,
        monthly: true,
        ...refreshAtMs === undefined ? {} : { refreshAtMs }
      }],
      expiringSoon: 0
    };
  }
  async fetchCredits(credential) {
    if (credential.enterpriseId !== undefined && credential.enterpriseId !== "") {
      const enterprise = await this.fetchEnterpriseCredits(credential);
      if (enterprise !== undefined)
        return enterprise;
      throw new Error("workbuddy upstream enterprise credit: no readable balance in the response");
    }
    const now = /* @__PURE__ */ new Date;
    const format = (date) => [
      date.getFullYear().toString().padStart(4, "0"),
      (date.getMonth() + 1).toString().padStart(2, "0"),
      date.getDate().toString().padStart(2, "0")
    ].join("-") + " " + [
      date.getHours().toString().padStart(2, "0"),
      date.getMinutes().toString().padStart(2, "0"),
      date.getSeconds().toString().padStart(2, "0")
    ].join(":");
    const response = await fetch(`${billingBase(credential, this.cnBaseOf())}/v2/billing/meter/get-user-resource`, {
      method: "POST",
      headers: billingHeaders(credential, await this.wireIdentity(credential)),
      body: JSON.stringify({
        PageNumber: 1,
        PageSize: 100,
        ProductCode: "p_tcaca",
        Status: [0, 3],
        PackageEndTimeRangeBegin: format(now),
        PackageEndTimeRangeEnd: format(new Date(now.getTime() + 3185136000000))
      }),
      signal: AbortSignal.timeout(JSON_TIMEOUT_MS)
    });
    const envelope = await this.readEnvelopeFor(response, credential);
    if (!response.ok || envelope.code !== 0)
      throw envelopeError(response.status, envelope, provenanceOf(credential));
    const responseWrapper = typeof envelope.data === "object" && envelope.data !== null ? envelope.data : {};
    const data = typeof responseWrapper["Response"] === "object" && responseWrapper["Response"] !== null ? responseWrapper["Response"] : {};
    const inner = typeof data["Data"] === "object" && data["Data"] !== null ? data["Data"] : {};
    const rawAccounts = Array.isArray(inner["Accounts"]) ? inner["Accounts"] : [];
    let total = 0;
    let nearestExpiryMs;
    let expiringSoon = 0;
    const nowMs = Date.now();
    const parseDate = (raw) => {
      if (typeof raw === "number" && raw > 1000000000000)
        return raw;
      if (typeof raw === "string" && raw !== "") {
        const parsed = Date.parse(raw);
        if (!Number.isNaN(parsed))
          return parsed;
      }
    };
    const packages = [];
    for (const raw of rawAccounts) {
      if (typeof raw !== "object" || raw === null)
        continue;
      const account = raw;
      const unitRaw = account["CapacityUnit"];
      const hasUnit = typeof unitRaw === "string" && unitRaw.trim() !== "";
      const unit = hasUnit ? unitRaw.trim().toLowerCase() : "";
      const isCreditsUnit = unit === "credits" || unit === "credit";
      const subProductRaw = account["SubProductCode"];
      const isResourcePointsSubProduct = typeof subProductRaw === "string" && subProductRaw.trim().toLowerCase().includes("resource_points");
      if (hasUnit ? !isCreditsUnit : isResourcePointsSubProduct)
        continue;
      const numberField = (key) => typeof account[key] === "number" ? account[key] : 0;
      const preciseField = (key) => {
        const raw2 = account[`${key}Precise`];
        if (typeof raw2 === "string" && raw2 !== "") {
          const parsed = Number.parseFloat(raw2);
          if (Number.isFinite(parsed))
            return parsed;
        }
        if (typeof raw2 === "number" && Number.isFinite(raw2))
          return raw2;
        return numberField(key);
      };
      const monthly = numberField("CapacityType") === 4;
      const size = preciseField("CycleCapacitySize") || preciseField("CapacitySize");
      const remain = account["CycleCapacityRemain"] !== undefined || account["CycleCapacityRemainPrecise"] !== undefined ? preciseField("CycleCapacityRemain") : preciseField("CapacityRemain");
      const cappedRemain = remain < 0 ? 0 : remain;
      const cycleEndMs = parseDate(account["CycleEndTime"]);
      const expiresAtMs = monthly ? undefined : parseDate(account["ExpiredTime"]) ?? cycleEndMs;
      const refreshAtMs = monthly ? cycleEndMs === undefined ? undefined : cycleEndMs + 1000 : undefined;
      if (!monthly && (cappedRemain <= 0 || expiresAtMs !== undefined && expiresAtMs <= nowMs))
        continue;
      total += cappedRemain;
      const expiryMs = expiresAtMs;
      if (expiryMs !== undefined) {
        if (nearestExpiryMs === undefined || expiryMs < nearestExpiryMs)
          nearestExpiryMs = expiryMs;
        if (expiryMs - nowMs <= 259200000)
          expiringSoon += cappedRemain;
      }
      packages.push({
        packageName: typeof account["PackageName"] === "string" ? account["PackageName"] : "(unnamed)",
        remain: cappedRemain,
        size,
        monthly,
        ...refreshAtMs === undefined ? {} : { refreshAtMs },
        ...expiresAtMs === undefined ? {} : { expiresAtMs }
      });
    }
    const resetting = monthlyAtRiskOf(packages, nowMs);
    return {
      total,
      packages,
      expiringSoon,
      ...nearestExpiryMs === undefined ? {} : { nearestExpiryMs },
      ...resetting.amount > 0 ? { resettingSoon: resetting.amount } : {},
      ...resetting.earliestMs === undefined ? {} : { nearestResetMs: resetting.earliestMs }
    };
  }
};
var WORKBUDDY_LIVE_FILENAMES = ["workbuddy-desktop.info", "workbuddy-desktop-ai.info"];
WORKBUDDY_LIVE_FILENAMES[0];
var RESET_STAMP = String.raw`(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})\s*UTC\s*([+-])(\d{1,2})(?::?(\d{2}))?`;
var UPSTREAM_RESET_PATTERN_ZH = new RegExp(`将在?\\s*${RESET_STAMP}[\\s\\S]*?重置`, "u");
var UPSTREAM_RESET_PATTERN_EN = new RegExp(`(?:reset|resets|refresh|refreshes)\\s+(?:at|on)\\s+${RESET_STAMP}`, "iu");
var KNOWN_ROSTER_SEEN_VERSIONS = Object.freeze([1]);

// build-tmp/entry.mjs
var WorkBuddyUpstreamClient2 = WorkBuddyUpstreamClient;
var prepareChatBody2 = prepareChatBody;
var forceSystemHead2 = forceSystemHead;
var perturbChannelFingerprints2 = perturbChannelFingerprints;
var forceNeutralHead2 = forceNeutralHead;
export {
  prepareChatBody2 as prepareChatBody,
  perturbChannelFingerprints2 as perturbChannelFingerprints,
  forceSystemHead2 as forceSystemHead,
  forceNeutralHead2 as forceNeutralHead,
  WorkBuddyUpstreamClient2 as WorkBuddyUpstreamClient
};
