/**
 * Thin APA CLI and HTTP client helpers for the Alma plugin.
 *
 * Follows Appendix A.1 conventions:
 * - No decision logic or user-facing rule prose in the plugin; all injected text
 *   is rendered by the kernel (`apa guide --template`, `apa context --format inject`).
 * - Bounded timeouts so hooks never stall Alma conversations.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const INJECT_TIMEOUT_MS = 2000;
export const CLI_TIMEOUT_MS = 30000;
export const HTTP_TIMEOUT_MS = 10000;

const KEY_NAME = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;

/** The APA key this plugin uses (`apa --as <name>`): the `agentName` plugin setting, default "alma". */
export function agentName(config = null) {
  return String(config?.agentName ?? "").trim() || "alma";
}

/** The apa executable: the `apaBin` plugin setting, default `apa` on PATH. */
export function apaBin(config = null) {
  return String(config?.apaBin ?? "").trim() || "apa";
}

/** `<APA_HOME>/keys/<agentName>.json`, the file `apa login --as <agentName>` writes. */
export function keyFile(config = null, env = process.env) {
  const home = env.APA_HOME && path.isAbsolute(env.APA_HOME) ? env.APA_HOME : path.join(env.HOME || os.homedir(), ".apa");
  return path.join(home, "keys", `${agentName(config)}.json`);
}

/** The key the plugin's HTTP calls use, read the same way the CLI reads `--as`; throws when missing or unusable. */
export function loadKey(config = null, env = process.env) {
  const name = agentName(config);
  if (!KEY_NAME.test(name)) throw new Error(`agentName "${name}" is not a valid key name`);
  const file = keyFile(config, env);
  let key;
  try {
    key = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`cannot read the APA key ${file} (${err.code || err.name}); run \`apa login --as ${name} --url <url> --token -\``);
  }
  if (!key?.url || !key?.token) throw new Error(`the APA key ${file} has no url or token; run \`apa login --as ${name}\` again`);
  return { url: String(key.url), token: String(key.token), file };
}

/** "" when the plugin's key is usable, else what is wrong and how to fix it. */
export function keyProblem(config = null, env = process.env) {
  try {
    loadKey(config, env);
    return "";
  } catch (err) {
    return err.message;
  }
}

/**
 * Execute `apa --as <agentName> [--session <threadId>] <args...>`: the key is always named explicitly and the
 * session is the calling Alma thread when known. Returns { exit_code, ok, stdout, stderr, timed_out }.
 */
export function runApa(args, { threadId = "", stdin = null, timeoutMs = CLI_TIMEOUT_MS, config = null, baseEnv = process.env, cwd = undefined } = {}) {
  const argv = ["--as", agentName(config), ...(threadId ? ["--session", String(threadId)] : []), ...args];
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;

    const child = spawn(apaBin(config), argv, {
      env: baseEnv,
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            try {
              child.kill("SIGTERM");
            } catch {}
            setTimeout(() => {
              try {
                child.kill("SIGKILL");
              } catch {}
            }, 500).unref();
          }, timeoutMs)
        : null;

    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        exit_code: -1,
        ok: false,
        stdout: stdout.trim(),
        stderr: `cannot run apa: ${err.message}`,
        timed_out: false,
      });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        exit_code: code ?? 1,
        ok: code === 0 && !timedOut,
        stdout: stdout.trim(),
        stderr: timedOut ? `apa timed out after ${timeoutMs}ms` : stderr.trim(),
        timed_out: timedOut,
      });
    });

    if (stdin !== null && stdin !== undefined) {
      child.stdin?.write(String(stdin));
    }
    child.stdin?.end();
  });
}

/**
 * Direct HTTP JSON call to APA kernel `/v1<path>` with the plugin's own key (`loadKey`), for the routes the CLI
 * has no command for (wake deliveries, capture).
 */
export async function apaHttp(method, apiPath, { body = undefined, timeoutMs = HTTP_TIMEOUT_MS, headers = {}, config = null, env = process.env } = {}) {
  const key = loadKey(config, env);
  const baseUrl = key.url.replace(/\/+$/, "");
  const token = key.token;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${baseUrl}/v1${apiPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const raw = await resp.text();
    let json = null;
    if (raw) {
      try {
        json = JSON.parse(raw);
      } catch {
        json = raw;
      }
    }
    return { status: resp.status, ok: resp.ok, body: json, raw };
  } finally {
    clearTimeout(timer);
  }
}
