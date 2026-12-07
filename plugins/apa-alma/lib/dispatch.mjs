/**
 * Alma's own ways of delegating, as data for the ledger (design §6.17); the counterpart of Hermes'
 * `tools/dispatch.py`. It derives a stable executor id from the way Alma delegates (the model names the mech
 * and its parameters, never the id), checks handles against Alma's own shapes before writing, and turns those
 * handles back into resume hints.
 */
import crypto from "node:crypto";
import os from "node:os";
import { HARNESS } from "./headless.mjs";

export const MECHS = ["alma_task", "herdr", "paseo"];

const NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/; // host, profile, provider, model, agent
const AGENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/; // paseo agent id
const PANE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const TARGET = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/; // paseo --host value

const seg = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "x";

export const localHost = () => seg(os.hostname().split(".")[0] || "local");

function executorId(...parts) {
  const id = parts.map((p, i) => (i < 2 ? p : seg(p))).join(".");
  return id.length <= 64 ? id : `${id.slice(0, 55)}.${crypto.createHash("sha1").update(id).digest("hex").slice(0, 8)}`;
}

/** { id, enrollment } for one way of delegating; the same mech and parameters always give the same id. */
export function executor(mech, params = {}) {
  const enroll = (kind, host, label, handle) => ({ kind, host, label, handle });
  if (mech === "alma_task") {
    const host = localHost();
    const agent = seg(params.agent || "subagent");
    return { id: executorId(HARNESS, "task", agent, host), enrollment: enroll("native-subagent", host, `Alma subagent ${agent} @ ${host}`, { mech, host, agent }) };
  }
  if (mech === "herdr") {
    const host = localHost();
    return { id: executorId(HARNESS, "herdr", host), enrollment: enroll("remote-agent", host, `Herdr @ ${host}`, { mech, host }) };
  }
  if (mech !== "paseo") throw new Error(`unknown mech '${mech}'; Alma knows ${MECHS.join(", ")}`);
  const target = params.host || "";
  if (target && !TARGET.test(target)) throw new Error("host must be a paseo host name or endpoint without spaces");
  const host = target ? seg(target.split("@").pop().split(/[:/]/)[0].split(".")[0]) : localHost();
  const { profile = "", provider = "", model = "" } = params;
  for (const [k, v] of Object.entries({ profile, provider, model })) {
    if (v && !NAME.test(v)) throw new Error(`${k} has characters a paseo ${k} cannot have`);
  }
  const handle = { mech, host, ...(target ? { target } : {}) };
  let variant = [];
  let what = "";
  if (profile) {
    handle.profile = profile;
    variant = [profile];
    what = profile;
  } else if (provider) {
    Object.assign(handle, { provider, ...(model ? { model } : {}) });
    variant = [provider, model].filter(Boolean);
    what = variant.join("/");
  }
  return {
    id: executorId(HARNESS, "paseo", host, ...variant),
    enrollment: enroll("remote-agent", host, what ? `Paseo · ${what} @ ${host}` : `Paseo @ ${host}`, handle),
  };
}

const SHAPES = {
  alma_task: ["mech", "host", "agent"],
  herdr: ["mech", "host", "pane"],
  paseo: ["mech", "host", "target", "agent_id", "profile", "provider", "model"],
};

/** Throw unless `h` is one of Alma's own handle shapes with well-formed values. */
export function checkHandle(h) {
  if (!h || typeof h !== "object" || !Object.hasOwn(SHAPES, h.mech)) throw new Error(`handle.mech must be one of ${MECHS.join(", ")}`);
  const extra = Object.keys(h).filter((k) => !SHAPES[h.mech].includes(k));
  if (extra.length) throw new Error(`handle has fields Alma does not use for ${h.mech}: ${extra.sort().join(", ")}`);
  for (const [k, v] of Object.entries(h)) {
    const shape = { agent_id: AGENT, pane: PANE, target: TARGET, mech: NAME }[k] || NAME;
    if (typeof v !== "string" || !shape.test(v)) throw new Error(`handle.${k} is malformed`);
  }
}

const quote = (s) => (/^[A-Za-z0-9._:@/-]+$/.test(s) ? s : `'${String(s).replaceAll("'", "'\\''")}'`);

/** How Alma could pick a history dispatch up again, or why it is reference only. */
export function resumeHint(entry) {
  const h = entry?.handle || {};
  const eh = entry?.executor?.handle || {};
  if (entry?.harness !== HARNESS) return { use: "reference only", why: `written by ${entry?.harness || "another host"}` };
  try {
    if (Object.keys(h).length) checkHandle(h);
    if (Object.keys(eh).length) checkHandle(eh);
  } catch (err) {
    return { use: "reference only", why: `handle does not match Alma's shapes: ${err.message}` };
  }
  const mech = h.mech || eh.mech;
  const target = h.target || eh.target;
  const host = target ? ` --host ${quote(target)}` : "";
  const item = entry.item || "<item>";
  const open = entry.resumable && entry.state !== "lost";
  if (mech === "paseo") {
    let fresh = null;
    if (eh.profile) fresh = `paseo-profile-run${host} ${quote(eh.profile)} "<task; name ${item}>"`;
    else if (eh.provider) fresh = `paseo run${host} --provider ${quote([eh.provider, eh.model].filter(Boolean).join("/"))} "<task; name ${item}>"`;
    if (open && h.agent_id) return { use: "Bash", resume: `paseo send${host} ${h.agent_id} "<message; name ${item}>"`, or_new: fresh };
    return { use: "Bash", new: fresh, why: "the session cannot be resumed" };
  }
  if (mech === "herdr") {
    const fresh = `alma herdr new "<task; name ${item}>"`;
    if (open && h.pane) return { use: "Bash", resume: `alma herdr send ${h.pane} "<message; name ${item}>"`, or_new: fresh };
    return { use: "Bash", new: fresh, why: "the session cannot be resumed" };
  }
  if (mech === "alma_task") {
    return { use: "Task", new: `Task with the item's context (name ${item} in the prompt)`, why: "sub-agents are not resumable" };
  }
  return { use: "reference only", why: "no handle" };
}
