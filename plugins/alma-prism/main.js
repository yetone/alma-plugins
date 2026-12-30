// gallery.ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import path from "node:path";
import fs from "node:fs/promises";
async function pickMedia() {
  const cmd = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);Add-Type -AssemblyName System.Windows.Forms;$d=New-Object Windows.Forms.OpenFileDialog;$d.Filter='Wallpaper|*.jpg;*.jpeg;*.png;*.webp;*.mp4;*.webm';$d.Multiselect=$false;try{if($d.ShowDialog() -eq 'OK'){[Console]::Write($d.FileName)}}finally{$d.Dispose()}";
  const { stdout } = await promisify(execFile)(path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-STA", "-Command", cmd], { windowsHide: true, timeout: 180000 });
  return stdout;
}
async function media(file) {
  if (!/^[a-z]:[\\/]/i.test(file) || !/\.(jpe?g|png|webp|mp4|webm)$/i.test(file))
    throw Error("请选择本机图片或视频");
  const full = await fs.realpath(file);
  if (!/^[a-z]:[\\/]/i.test(full) || path.extname(full).toLowerCase() !== path.extname(file).toLowerCase() || !(await fs.stat(full)).isFile())
    throw Error("本地文件不可用");
  const id = "local-" + createHash("sha256").update(full).digest("hex").slice(0, 24);
  const video = /\.(mp4|webm)$/i.test(full) ? full : undefined;
  return { id, title: path.basename(full), local: true, video, cover: video ? undefined : full, file: full };
}

// nativeStill.ts
import { execFile as execFile2 } from "node:child_process";
import { promisify as promisify2 } from "node:util";
import fs2 from "node:fs/promises";
import path2 from "node:path";
var run = promisify2(execFile2);
async function binary() {
  for (const dir of (process.env.PATH || "").split(path2.delimiter)) {
    if (!/^[A-Za-z]:[\\/]/.test(dir))
      continue;
    const file = path2.join(dir, "ffmpeg.exe");
    if ((await fs2.stat(file).catch(() => null))?.isFile())
      return file;
  }
  throw Error("未找到 FFmpeg，可使用项目封面或手动选择本地视频");
}
async function nativeStill(root, item, seconds) {
  if (!item || !(item.local ? /^local-[a-f0-9]{24}$/ : /^\d+$/).test(item.id) || !item.video || !Number.isFinite(seconds) || seconds < 0 || seconds > 86400)
    throw Error("请选择工坊视频，时间范围为 0 到 86400 秒");
  const folder = item.local ? path2.dirname(item.video) : path2.join(await fs2.realpath(root), item.id);
  const file = await fs2.realpath(item.video);
  if (path2.dirname(file) !== folder || !/[.](mp4|webm)$/i.test(file) || !(await fs2.stat(file)).isFile())
    throw Error("请选择工坊目录内的视频");
  const ffmpeg = await binary();
  try {
    const { stdout } = await run(ffmpeg, ["-nostdin", "-v", "error", "-protocol_whitelist", "file", "-f", file.toLowerCase().endsWith(".mp4") ? "mov" : "matroska", "-ss", seconds.toFixed(3), "-threads", "2", "-i", file, "-an", "-sn", "-dn", "-frames:v", "1", "-vf", "scale=1920:1200:force_original_aspect_ratio=decrease:force_divisible_by=2", "-q:v", "3", "-c:v", "mjpeg", "-f", "image2pipe", "pipe:1"], { windowsHide: true, encoding: "buffer", timeout: 15000, maxBuffer: 3200000 });
    if (stdout[0] === 255 && stdout[1] === 216 && stdout[stdout.length - 1] === 217)
      return stdout;
  } catch {}
  throw Error("截帧失败，请尝试更早的时间或使用项目封面");
}

// eco.ts
import { spawn } from "node:child_process";
import { createHash as createHash2, randomUUID } from "node:crypto";
import fs3 from "node:fs/promises";
import path3 from "node:path";
var MB = 1024 * 1024;
var single = 192 * MB;
var budget = 512 * MB;
var namePattern = /^[a-f0-9]{64}(\.[a-f0-9-]{36}\.part)?\.mp4$/;
async function binaries() {
  for (const part of (process.env.PATH || "").split(path3.delimiter)) {
    const dir = part.replace(/^"|"$/g, "");
    if (!/^[a-z]:[\\/]/i.test(dir))
      continue;
    const ff = path3.join(dir, "ffmpeg.exe"), probe = path3.join(dir, "ffprobe.exe");
    try {
      if ((await fs3.stat(ff)).isFile() && (await fs3.stat(probe)).isFile())
        return { ff, probe };
    } catch {}
  }
  throw Error("缺少 FFmpeg 或 ffprobe，请改用原画");
}
async function execute(bin, args, signal, progress) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true, shell: false });
    let out = "", failed = false;
    const cancel = () => {
      failed = true;
      p.kill();
    };
    const timer = setTimeout(cancel, progress ? 600000 : 15000);
    signal.addEventListener("abort", cancel, { once: true });
    p.stdout.on("data", (chunk) => {
      out = (out + chunk.toString()).slice(-8192);
      if (progress)
        progress(out);
    });
    p.on("error", () => {
      failed = true;
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      if (code || failed || signal.aborted)
        reject(Error("视频处理失败，可切换原画重试"));
      else
        resolve(out);
    });
  });
}
async function reserve(folder, keep) {
  const files = [];
  for (const entry of await fs3.readdir(folder, { withFileTypes: true })) {
    if (!entry.isFile() || !namePattern.test(entry.name))
      continue;
    const file = path3.join(folder, entry.name), stat = await fs3.lstat(file);
    if (!stat.isFile())
      continue;
    files.push({ file, stat });
  }
  let total = files.reduce((a, x) => a + x.stat.size, 0);
  for (const { file, stat } of files.sort((a, b) => a.stat.mtimeMs - b.stat.mtimeMs)) {
    const partial = file.endsWith(".part.mp4");
    if (file === keep || (partial ? Date.now() - stat.mtimeMs < 3600000 : total + single <= budget))
      continue;
    try {
      await fs3.unlink(file);
      total -= stat.size;
    } catch {}
  }
  const space = await fs3.statfs(folder);
  if (total + single > budget || space.bavail * space.bsize < single + 100 * MB)
    throw Error("缓存空间不足，请改用原画");
}
async function ecoVideo(root, id, input, storage, signal, progress, keep = "") {
  if (!(root ? /^\d+$/ : /^local-[a-f0-9]{24}$/).test(id) || !/\.(mp4|webm)$/i.test(input))
    throw Error("无效的工坊视频");
  const source = await fs3.realpath(input);
  const expected = root ? path3.join(await fs3.realpath(root), id, path3.basename(input)) : input;
  if (path3.relative(expected, source) !== "")
    throw Error("视频路径超出工坊目录");
  const stat = await fs3.stat(source);
  if (!stat.isFile())
    throw Error("无效的视频文件");
  const folder = path3.join(await fs3.realpath(storage), "eco-v1");
  await fs3.mkdir(folder, { recursive: true });
  if ((await fs3.lstat(folder)).isSymbolicLink() || path3.relative(folder, await fs3.realpath(folder)))
    throw Error("缓存目录不安全");
  const key = createHash2("sha256").update(JSON.stringify([source, stat.size, stat.mtimeMs])).digest("hex");
  const target = path3.join(folder, key + ".mp4");
  const temp = path3.join(folder, key + "." + randomUUID() + ".part.mp4");
  const { ff, probe } = await binaries();
  const common = ["-v", "error", "-protocol_whitelist", "file", "-f", "mov"];
  async function duration(file) {
    const value = Number(await execute(probe, [...common.slice(0, -1), /\.webm$/i.test(file) ? "matroska" : "mov", "-show_entries", "format=duration", "-of", "csv=p=0", file], signal));
    if (!Number.isFinite(value) || value <= 0 || value > 600)
      throw Error("低负载模式只支持时长明确且不超过 10 分钟的 MP4");
    return value;
  }
  const length = await duration(source);
  const cached = await fs3.lstat(target).catch(() => null);
  if (cached) {
    if (!cached.isFile())
      throw Error("缓存路径不可用");
    const sec = await duration(target).catch(() => 0);
    if (sec > 0 && Math.abs(sec - length) < 0.5) {
      await fs3.utimes(target, new Date, new Date).catch(() => {});
      return target;
    }
    signal.throwIfAborted();
    if (target === keep)
      throw Error("请先关闭动态层再重试");
    await fs3.unlink(target);
  }
  await reserve(folder, keep);
  let last = -1;
  try {
    await execute(ff, [
      "-nostdin",
      "-n",
      "-progress",
      "pipe:1",
      "-filter_threads",
      "2",
      ...common.slice(0, -1),
      /\.webm$/i.test(source) ? "matroska" : "mov",
      "-threads",
      "3",
      "-i",
      source,
      "-map",
      "0:v:0",
      "-an",
      "-sn",
      "-dn",
      "-map_metadata",
      "-1",
      "-vf",
      "fps='min(30,source_fps)',scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "21",
      "-threads",
      "4",
      "-pix_fmt",
      "yuv420p",
      "-fs",
      String(single - MB),
      temp
    ], signal, (out) => {
      const us = [...out.matchAll(/out_time_us=(\d+)/g)].pop();
      const pct = Math.min(99, Math.floor(Number(us?.[1] || 0) / 1e4 / length));
      if (pct > last) {
        last = pct;
        progress(pct);
      }
    });
    if ((await fs3.stat(temp)).size > single || Math.abs(await duration(temp) - length) >= 0.5)
      throw Error("视频过大或转码不完整，请改用原画");
    signal.throwIfAborted();
    await fs3.rename(temp, target);
    return target;
  } finally {
    await fs3.unlink(temp).catch(() => {});
  }
}

// layer.ts
import { spawn as spawn2 } from "node:child_process";
import path4 from "node:path";
import fs4 from "node:fs/promises";
async function layer(c, send, scan, items, api, root, sharp, dir) {
  const local = c.storage.local;
  let child = null, closed = false, index = 0;
  let pref = await local.get("layer2", { id: "", on: false, alpha: 11, soft: 0 });
  pref.background = pref.background !== false;
  pref.eco = pref.eco === true;
  let encoding, current = "", preparing = false;
  let layoutLine = "", confirmed = "", tracking = "";
  const layout = (g) => {
    layoutLine = "layout " + [g.paneEnabled ? 1 : 0, g.paneGap, g.paneOuter, g.paneCurve, g.paneLeft, g.paneRight].join(" ") + `
`;
    if (child?.stdin.writable)
      child.stdin.write(layoutLine);
  };
  const valid = (v) => Array.isArray(v) && v.length === 4 && v.every((x) => Number.isInteger(x) && x >= 0 && x <= 100);
  const savedLevels = await local.get("zones", null);
  let levels = valid(savedLevels) ? savedLevels : [100, 100, 100, 100], zoneAck = "";
  const writeZones = () => {
    if (child?.stdin.writable)
      child.stdin.write("zones " + levels.slice(0, 3).join(" ") + `
`);
  };
  let zoneQueue = Promise.resolve();
  function zones(v) {
    if (v === undefined)
      return Promise.resolve(levels);
    if (!valid(v))
      throw Error("区域强度必须在 0 到 100 之间");
    const job = zoneQueue.then(async () => {
      if (closed)
        return;
      const repaint = levels[3] !== v[3];
      await local.set("zones", v);
      levels = v.slice();
      writeZones();
      if (repaint && child && readMode) {
        const token = index;
        await refreshFrame();
        if (token === index && !closed && child && readMode)
          await wallpaper(true);
      }
      report();
    });
    zoneQueue = job.catch(() => {});
    return job.then(() => levels);
  }
  let status = "动态层已关闭";
  const report = (text = status) => {
    status = text;
    if (!closed)
      send({ kind: "layer", text, pref, preparing, confirmed, levels, zoneAck, reading: readMode, readAck, frame: !!frame, running: !!child });
  };
  const cancel = () => {
    encoding?.abort();
    encoding = undefined;
    preparing = false;
  };
  const stop = () => {
    index++;
    if (child) {
      const old = child;
      child = null;
      old.stdin.end(`stop
`);
      setTimeout(() => {
        if (old.exitCode === null)
          old.kill();
      }, 1800).unref();
    }
  };
  let pending = Promise.resolve();
  let readMode = await local.get("reading", false) === true, readAck = false, frame = "", revision = 0;
  const framePath = (n) => path4.join(c.storagePath, "reading-" + n + ".jpg");
  const day = (p) => p.replace(/\.jpg$/, "-day.jpg");
  const isFrame = (p) => [framePath(0), framePath(1), day(framePath(0)), day(framePath(1))].includes(p);
  let cached;
  const writeMode = () => {
    if (child?.stdin.writable)
      child.stdin.write("reading " + (readMode ? "1" : "0") + `
`);
  };
  async function refreshFrame() {
    const ticket = ++revision;
    frame = "";
    if (!readMode || !child || levels[3] === 0)
      return;
    try {
      const it = items.get(pref.id);
      const jpg = cached ?? await nativeStill(root, it, 0.5).catch(() => nativeStill(root, it, 0));
      if (ticket === revision && !closed && child)
        cached = jpg;
      if (ticket !== revision || closed || !child)
        return;
      const cfg = (await api("settings")).themeConfig;
      if (ticket !== revision || closed || !child)
        return;
      const dest = framePath(Object.values(cfg.styles || {}).some((x) => x.background === framePath(0) || x.background === day(framePath(0))) ? 1 : 0);
      const gain = levels[3] / 100;
      if (gain === 1)
        await fs4.writeFile(dest, jpg);
      else
        await Promise.all([[dest, 22], [day(dest), 245]].map(async ([file, base]) => {
          await sharp(jpg).linear(gain, Number(base) * (1 - gain)).jpeg({ quality: 92 }).toFile(file);
        }));
      if (ticket !== revision || closed || !child)
        return;
      frame = dest;
    } catch {
      if (ticket === revision)
        report("读取画面失败，聊天区保持纯色");
    }
  }
  async function reading(value) {
    if (!child)
      throw Error("请先播放视频");
    readMode = typeof value === "boolean" ? value : !readMode;
    writeMode();
    await local.set("reading", readMode);
    const token = index;
    await refreshFrame();
    if (token === index && child && !closed) {
      await wallpaper(true);
      report();
    }
    return { reading: readMode, frame: !!frame };
  }
  function wallpaper(hide) {
    const job = pending.then(async () => {
      const saved = await local.get("pausedWallpaper", {});
      if (!hide && !Object.keys(saved).length)
        return;
      const cfg = (await api("settings")).themeConfig;
      if (!cfg?.styles)
        throw Error("主题接口不可用");
      const styles = { ...cfg.styles }, changes = {};
      for (const key of ["custom:alma-prism-night", "custom:alma-prism-day"]) {
        const bg = styles[key]?.background;
        if (typeof bg !== "string")
          continue;
        const desired = readMode && frame ? levels[3] < 100 && key.endsWith("-day") ? day(frame) : frame : "";
        if (hide && bg !== desired) {
          if (!isFrame(bg) && (!(key in saved) || bg !== ""))
            saved[key] = bg;
          changes[key] = desired;
        }
        if (!hide && (bg === "" || isFrame(bg)) && key in saved)
          changes[key] = saved[key];
      }
      if (Object.keys(changes).length) {
        if (hide)
          await local.set("pausedWallpaper", saved);
        for (const key of Object.keys(changes))
          styles[key] = { ...styles[key], background: changes[key] };
        await api("settings", { themeConfig: { styles } });
        const check = (await api("settings")).themeConfig.styles;
        for (const key of Object.keys(changes))
          if (check[key]?.background !== changes[key])
            throw Error("背景切换失败");
      }
      if (!hide)
        await local.delete("pausedWallpaper");
    });
    pending = job.catch(() => {
      report("背景切换失败，请点击关闭动态层重试");
    });
    return job;
  }
  await wallpaper(false).catch(() => {});
  let request = 0;
  async function run2(id, eco = pref.eco === true) {
    cancel();
    const attempt = ++request;
    await fs4.access(path4.join(c.extensionPath, "PrismLayer.exe")).catch(() => {
      throw Error("播放器缺失，请重新解压完整插件包");
    });
    const version = (await fs4.readFile(path4.join(dir, "alma-server", "VERSION"), "utf8")).split(/\r?\n/)[0].trim();
    if (!/^alma-server 0\.4\.\d+$/.test(version)) {
      report("版本未验证，已保留静态主题");
      throw Error("当前版本尚未验证，暂用静态主题");
    }
    if (!id)
      id = pref.id;
    if (!items.has(id))
      await scan();
    const it = items.get(id);
    if (!it?.video || !/\.(mp4|webm)$/i.test(it.video))
      throw Error("请选择可用视频");
    if (/\.webm$/i.test(it.video))
      eco = true;
    await fs4.access(it.video);
    if (closed || attempt !== request)
      return;
    let video = it.video;
    if (eco) {
      const ac = encoding = new AbortController;
      preparing = true;
      report("正在检查低负载缓存…");
      try {
        video = await ecoVideo(it.local ? null : root, id, it.video, c.storagePath, ac.signal, (pct) => {
          if (!closed && attempt === request)
            report("正在生成低负载缓存 · " + pct + "%");
        }, current);
      } catch (error) {
        if (closed || attempt !== request)
          return;
        preparing = false;
        report(error.message || "无法生成缓存，请改用原画");
        throw error;
      } finally {
        if (encoding === ac) {
          preparing = false;
          encoding = undefined;
        }
      }
      if (closed || attempt !== request)
        return;
    }
    stop();
    const token = index;
    if (closed || token !== index)
      return;
    pref = { ...pref, id, on: true, eco };
    await local.set("layer2", pref);
    if (closed || token !== index)
      return;
    report("正在加载整窗视频…");
    revision++;
    cached = undefined;
    zoneAck = "";
    frame = "";
    readAck = false;
    confirmed = "";
    tracking = "";
    current = video;
    const p = child = spawn2(path4.join(c.extensionPath, "PrismLayer.exe"), [path4.join(dir, "Alma.exe"), video, String(pref.alpha), String(pref.soft), pref.background ? "1" : "0"], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    p.stdin.on("error", () => {});
    writeZones();
    writeMode();
    if (layoutLine)
      p.stdin.write(layoutLine);
    let buffer = "", failed = false, visible = false, opened = false;
    p.stdout.on("data", (data) => {
      if (token !== index)
        return;
      buffer += data.toString();
      let lines = buffer.split(/\r?\n/);
      buffer = lines.pop();
      for (const s of lines) {
        c.logger.info("Prism " + s);
        if (s.startsWith("zones ")) {
          zoneAck = s.slice(6);
          report();
        }
        if (s.startsWith("reading ")) {
          readAck = s === "reading 1";
          report();
        }
        if (s.startsWith("tracking "))
          tracking = s.slice(9);
        if (s.startsWith("layout ")) {
          confirmed = s;
          report();
        }
        if (s.startsWith("opened"))
          report("视频已加载 · " + s.slice(7));
        if (s.startsWith("playing"))
          report((eco ? "低负载" : "原画") + "播放中 · 窗口 " + s.split(" ")[1]);
        if (s === "hidden")
          report("窗口已隐藏或最小化");
        if (s === "frozen")
          report("失焦暂停 · 已保留画面");
        if (s === "resumed")
          report("已恢复播放");
        if (s === "visible")
          report("动态层已显示");
        if (s === "visible" || s.startsWith("opened")) {
          if (s === "visible")
            visible = true;
          else
            opened = true;
          if (visible && opened)
            (async () => {
              if (readMode && !frame)
                await refreshFrame();
              if (token === index && !closed) {
                await wallpaper(true);
                report();
              }
            })().catch(() => {
              if (token === index)
                off().catch(() => {});
            });
        }
        if (s === "hidden")
          visible = false;
        if (s.includes("error") || s.startsWith("failed")) {
          failed = true;
          report("无法播放，已回退静态主题");
        }
      }
    });
    p.on("error", () => {
      if (token === index)
        report("无法启动动态层");
    });
    p.on("close", () => {
      if (token === index) {
        child = null;
        current = "";
        wallpaper(false);
        if (!failed)
          report("动态层已退出，保留静态主题");
      }
    });
  }
  const off = async () => {
    request++;
    cancel();
    stop();
    current = "";
    pref.on = false;
    await wallpaper(false);
    await local.set("layer2", pref);
    report("动态层已关闭");
  };
  const tune = async (m) => {
    pref.alpha = Math.min(24, Math.max(1, Math.round(+m.alpha || 1)));
    pref.soft = Math.min(14, Math.max(0, Math.round(+m.soft || 0)));
    if (typeof m.background === "boolean")
      pref.background = m.background;
    child?.stdin.write(pref.alpha + " " + pref.soft + " " + (pref.background ? "1" : "0") + `
`);
    await local.set("layer2", pref);
  };
  if (pref.on)
    run2(pref.id).catch((e) => report(e.message || "动态层不可用，保留静态主题"));
  return { zones, reading, interrupt: () => {
    request++;
    cancel();
  }, layout, run: run2, off, tune, report, state: () => ({ status, tracking, confirmed, levels, zoneAck, reading: readMode, readAck: !!child && readAck, frame: !!child && !!frame, running: !!child, eco: pref.eco, preparing, background: pref.background }), close: async () => {
    closed = true;
    revision++;
    request++;
    cancel();
    stop();
    await zoneQueue;
    await wallpaper(false).catch(() => {});
  } };
}

// main.ts
import fs6 from "node:fs/promises";
import path6 from "node:path";

// runtime.ts
import path5 from "node:path";
import fs5 from "node:fs";
import { createRequire } from "node:module";
function runtime(extensionPath, exe = process.execPath, local = process.env.LOCALAPPDATA) {
  const bin = path5.dirname(exe);
  const candidates = [bin, path5.dirname(bin), path5.dirname(path5.dirname(bin))];
  if (local)
    candidates.push(path5.join(local, "Programs", "Alma"));
  const file = (name) => fs5.statSync(name, { throwIfNoEntry: false })?.isFile();
  const root = candidates.find((d) => path5.isAbsolute(d) && file(path5.join(d, "Alma.exe")) && file(path5.join(d, "alma-server", "VERSION")));
  if (!root)
    throw Error("未找到 Alma 安装目录，请从 Windows 桌面版加载棱镜。");
  const load = createRequire(path5.join(extensionPath, "main.js"));
  let image;
  const sharp = (...args) => {
    if (!image) {
      try {
        image = load(path5.join(root, "alma-server", "lib", "node_modules", "sharp"));
      } catch {
        throw Error("无法加载 Alma 的 sharp 图片组件，请检查桌面版安装。");
      }
    }
    return image(...args);
  };
  return { root, sharp };
}

// palette.ts
function normalizeSurfaces(input = {}) {
  const limit = (key, initial = 0, max = 100) => Math.max(0, Math.min(max, Number.isFinite(+input?.[key]) ? Math.round(+input[key]) : initial));
  return { side: limit("side"), entry: limit("entry"), card: limit("card"), edge: limit("edge"), depth: limit("depth", 50) };
}
function normalizeGlass(input = {}) {
  const limit = (key, initial, min, max) => Math.max(min, Math.min(max, Number.isFinite(+input?.[key]) ? Math.round(+input[key]) : initial));
  return {
    mist: limit("mist", 12, 0, 28),
    fill: limit("fill", 68, 42, 95),
    radius: limit("radius", 16, 0, 28),
    rim: limit("rim", 22, 0, 65),
    paneGap: limit("paneGap", 6, 0, 20),
    paneOuter: limit("paneOuter", 9, 0, 24),
    paneCurve: limit("paneCurve", 12, 0, 28),
    paneLeft: limit("paneLeft", 245, 0, 800),
    paneRight: limit("paneRight", 415, 0, 800),
    paneEnabled: input?.paneEnabled === true
  };
}
function palette(d, depth = 50, controls = {}) {
  const list = (d ? "f2f2f5 09090b 0e0e11 16161c 1c1c22 262732 323340 414452 868699 a4a7b7 c4c4ce 383a49 ff8496 ffbacf f698da 70dfc2 89edaf 669df6 8ab4f8 76dce9 51c7be ffda86 ffc469 f7a476 bca6fa 967de1" : "0f172a e9eff8 f4f7fb dbe6f6 eaf0fa e1e9f6 d9e4f4 c4cee0 63758b 46576e 566880 ccd8eb b72848 9a3760 9b3574 09695b 13643c 2563eb 255aab 06677a 05675e 825400 894500 a44114 673eb0 59389a").split(" ").map((v) => "#" + v);
  const b = Object.fromEntries("white darker_black black black2 one_bg one_bg2 one_bg3 grey grey_fg grey_fg2 light_grey line red baby_pink pink green vibrant_green blue nord_blue cyan teal yellow sun orange purple dark_purple".split(" ").map((k, i) => [k, list[i]]));
  function mix(x, y, t) {
    return "#" + [1, 3, 5].map((i) => Math.round(parseInt(x.slice(i, i + 2), 16) * (1 - t) + parseInt(y.slice(i, i + 2), 16) * t).toString(16).padStart(2, "0")).join("");
  }
  const s = normalizeSurfaces({ ...controls, depth });
  if (d) {
    b.darker_black = mix(b.darker_black, b.blue, s.side * 0.0011);
    b.black2 = mix(b.black2, b.blue, s.card * 0.0013);
    b.one_bg2 = mix(b.one_bg2, b.blue, s.entry * 0.0015);
    b.one_bg3 = mix(b.one_bg3, b.blue, s.entry * 0.0015);
    b.grey = mix(b.grey, b.nord_blue, s.edge * 0.003);
  } else {
    b.darker_black = mix(b.darker_black, b.blue, s.entry * 0.0007);
  }
  Object.assign(b, { statusline_bg: b.darker_black, lightbg: b.one_bg2, pmenu_bg: b.blue, folder_bg: b.blue, chat_bubble_bg: mix(d ? b.one_bg : b.black, b.blue, s.depth * 0.0028), chat_bubble_fg: b.white, inline_code_bg: b.black2, inline_code_fg: b.nord_blue });
  const base16 = Object.fromEntries([d ? b.black2 : b.black, b.one_bg2, b.one_bg3, b.grey_fg2, b.light_grey, b.white, b.white, b.white, b.red, b.orange, b.yellow, b.green, b.cyan, b.nord_blue, b.purple, b.pink].map((v, i) => ["base0" + i.toString(16).toUpperCase(), v]));
  return { name: d ? "alma-prism-night" : "alma-prism-day", displayName: d ? "棱镜 · 深空黑曜" : "棱镜 · 白昼冷晶", type: d ? "dark" : "light", base30: b, base16 };
}

// main.ts
import { execFileSync } from "node:child_process";
async function workshopRoot() {
  if (process.platform !== "win32")
    return null;
  const libraries = new Set;
  try {
    const reg = path6.join(process.env.SystemRoot, "System32", "reg.exe");
    const value = execFileSync(reg, ["query", "HKCU\\Software\\Valve\\Steam", "/v", "SteamPath"], { encoding: "utf8", windowsHide: true, timeout: 1500 });
    const home = value.match(/REG_SZ\s+(.+)/)?.[1].trim();
    if (home && /^[A-Za-z]:[\\/]/.test(home))
      libraries.add(path6.normalize(home));
  } catch {}
  for (const base of [process.env["ProgramFiles(x86)"], process.env.ProgramFiles]) {
    if (base)
      libraries.add(path6.join(base, "Steam"));
  }
  for (const steam of Array.from(libraries)) {
    const vdf = await fs6.readFile(path6.join(steam, "steamapps", "libraryfolders.vdf"), "utf8").catch(() => "");
    for (const m of vdf.matchAll(/"path"\s+"([A-Za-z]:[\\/][^"]+)"/gi))
      libraries.add(path6.normalize(m[1]));
  }
  for (const lib of libraries) {
    const dir = path6.join(lib, "steamapps", "workshop", "content", "431960");
    if ((await fs6.readdir(dir).catch(() => [])).some((id) => /^\d+$/.test(id)))
      return dir;
  }
  return null;
}
var icon = '<svg fill="none" stroke="currentColor" stroke-width="1.7" viewBox="0 0 24 24"><path d="M12 3 2 20h20L12 3Zm0 0v12m-10 5 10-5 10 5"/></svg>';
var api = async (url, data, method = "PUT") => {
  const port = process.env.ALMA_PORT || "23001";
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    throw Error("Alma 端口无效");
  const res = await fetch("http://127.0.0.1:" + port + "/api/" + url, { redirect: "error", signal: AbortSignal.timeout(12000), ...data ? { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {} });
  if (!res.ok)
    throw Error(url + " HTTP " + res.status);
  return res.json();
};
var clamp = (n, max = 100) => Math.max(0, Math.min(max, Math.round(+n || 0)));
async function activate(c) {
  if (process.platform !== "win32") {
    c.logger.info("Alma Prism requires Windows. No changes made.");
    return { dispose() {} };
  }
  const { root: installDir, sharp } = runtime(c.extensionPath);
  const root = await workshopRoot();
  const local = c.storage.local, folder = c.storagePath;
  await fs6.mkdir(folder, { recursive: true });
  const [studio, glass] = await Promise.all(["studio.html", "glass.html"].map((file) => fs6.readFile(path6.join(c.extensionPath, file), "utf8")));
  const panel = c.ui.createPanel({ id: "studio", icon, title: "棱镜", html: studio.replace("<!--glass-->", () => glass) });
  const send = (obj) => panel.postMessage(obj);
  const items = new Map;
  async function scan() {
    const fresh = new Map;
    fresh.set("aurora", { id: "aurora", title: "极光 · 内置背景" });
    for (const file of await local.get("gallery", [])) {
      try {
        const it = await media(file);
        fresh.set(it.id, it);
      } catch {}
    }
    const src = path6.join(folder, "source.jpg"), prior = path6.join(folder, "gallery-original.jpg");
    if (await fs6.stat(prior).catch(() => null))
      fresh.set("saved", { id: "saved", title: "原来的静态背景", cover: prior });
    else if (await fs6.stat(src).catch(() => null))
      fresh.set("saved", { id: "saved", title: "原来的静态背景", cover: src });
    if (root)
      for (const id of (await fs6.readdir(root).catch(() => [])).filter((x) => /^\d+$/.test(x))) {
        try {
          const dir = path6.join(root, id), p = JSON.parse((await fs6.readFile(path6.join(dir, "project.json"), "utf8")).replace(/^\uFEFF/, ""));
          p.type = String(p.type).toLowerCase();
          if (p.type !== "video" && p.type !== "image")
            continue;
          const files = await fs6.readdir(dir);
          const cover = files.find((x) => /^preview\.(jpg|png|gif|webp)$/i.test(x));
          const movie = p.type === "video" && files.find((x) => /\.(mp4|webm)$/i.test(x));
          if (cover && (movie || p.type === "image"))
            fresh.set(id, { id, title: String(p.title || id).slice(0, 100), type: p.type, cover: path6.join(dir, cover), video: movie && path6.join(dir, movie) });
        } catch {}
      }
    items.clear();
    for (const [id, it] of fresh)
      items.set(id, it);
    return [...items.values()].map(({ id, title, type, video }) => ({ id, title, type, play: !!video }));
  }
  const fx = await layer(c, send, scan, items, api, root, sharp, installDir);
  fx.layout(normalizeGlass(await local.get("studioGlass", {})));
  const ids = ["custom:alma-prism-night", "custom:alma-prism-day"];
  const defaults = { blur: 4, depth: 50, tone: 85, mode: "system" };
  async function colorsOnly(input) {
    const prevOpts = await local.get("options", defaults);
    const surfaces = normalizeSurfaces(input);
    const cfg = (await api("settings")).themeConfig;
    const themes = await api("custom-themes");
    const updates = ids.map((key, i) => {
      const theme = palette(i === 0, surfaces.depth, surfaces);
      const prev = themes.find((x) => x.name === theme.name);
      if (!prev?.id || cfg?.pluginThemeId || key !== (i === 0 ? cfg?.darkTheme : cfg?.lightTheme))
        throw Error("请先应用棱镜双主题，再单独调整配色");
      return { url: "custom-themes/" + prev.id, prev, theme };
    });
    const changed = [];
    try {
      for (const u of updates) {
        await api(u.url, u.theme);
        changed.push(u);
        const after = await api(u.url);
        if (Object.entries(u.theme.base30).some(([key, val]) => after.base30?.[key] !== val))
          throw Error("主题颜色回读失败");
      }
      await local.set("options", { ...prevOpts, ...surfaces });
    } catch (error) {
      const results = await Promise.allSettled(changed.map(({ url, prev }) => api(url, { base30: prev.base30, base16: prev.base16 })));
      if (results.some((v) => v.status === "rejected"))
        throw Error("配色保存与回滚未完成，请检查两套主题");
      throw error;
    }
  }
  async function saveAppearance(old) {
    const cfg = old.themeConfig || {};
    if (!await local.get("before", null))
      await local.set("before", { general: { theme: old.general?.theme || "system" }, themeConfig: { darkTheme: cfg.darkTheme ?? null, lightTheme: cfg.lightTheme ?? null, pluginThemeId: cfg.pluginThemeId ?? null, styles: Object.fromEntries(ids.map((k) => [k, cfg.styles?.[k] || { background: "" }])) } });
  }
  async function apply(opts = defaults, frame) {
    await fx.off();
    const old = await api("settings"), cfg = old.themeConfig || {};
    const mode = ["dark", "light", "system"].includes(opts.mode) ? opts.mode : "system";
    const blur = clamp(opts.blur, 30), depth = clamp(opts.depth), tone = clamp(opts.tone);
    const themes = await api("custom-themes"), styles = { ...cfg.styles };
    const ver = Date.now();
    const original = path6.join(folder, "source.jpg");
    if (frame)
      await sharp(frame, { limitInputPixels: 40000000 }).resize(2560, 1600, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 95 }).toFile(original);
    const src = opts.reset ? null : await fs6.readFile(original).catch(() => null);
    const records = [];
    for (const [i, key] of ids.entries()) {
      const d = i === 0, t = palette(d, depth, opts);
      const prev = themes.find((v) => v.name === t.name);
      const bg = path6.join(folder, "prism-" + ver + "-" + i + ".jpg");
      const svg = '<svg width="1920" height="1200" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="a" x2="1" y2="1"><stop stop-color="' + (d ? "#101633" : "#d9f6ff") + '"/><stop offset=".54" stop-color="' + (d ? "#4954a1" : "#99bcff") + '"/><stop offset="1" stop-color="' + (d ? "#16133b" : "#fff0fa") + '"/></linearGradient></defs><rect width="1920" height="1200" fill="url(#a)"/>' + Array.from({ length: 36 }, (_, j) => '<path d="M-50 ' + (520 + j * 24) + " Q620 " + (1450 - j * 30) + " 1130 " + (550 + j * 13) + " T2100 " + (350 - j * 15) + '" stroke="' + (j < 18 ? "#62ecff" : "#b798ff") + '" stroke-width="24" stroke-opacity=".18" fill="none"/>').join("") + "</svg>";
      let img = sharp(src || Buffer.from(svg)).resize(1920, 1200, { fit: "cover" });
      if (blur)
        img = img.blur(blur);
      await img.composite([{ input: { create: { width: 1920, height: 1200, channels: 4, background: d ? { r: 15, g: 15, b: 20, alpha: 1 - tone / 100 } : { r: 244, g: 247, b: 251, alpha: 1 - tone / 100 } } } }]).jpeg({ quality: 91 }).toFile(bg);
      styles[key] = { chrome: "", square: false, font: "", background: bg };
      records.push(await api("custom-themes" + (prev ? "/" + prev.id : ""), t, prev ? "PUT" : "POST"));
    }
    await saveAppearance(old);
    await api("settings", { general: { theme: mode }, themeConfig: { darkTheme: ids[0], lightTheme: ids[1], pluginThemeId: null, styles } });
    await local.set("options", { mode, blur, tone, reset: !!opts.reset, ...normalizeSurfaces({ ...opts, depth }) });
    const protectedFiles = new Set(Object.values((await local.get("before", null))?.themeConfig?.styles || {}).map((s) => s.background));
    for (const f of await fs6.readdir(folder))
      if (!protectedFiles.has(path6.join(folder, f)) && /^prism-\d+-[01]\.jpg$/.test(f) && !f.startsWith("prism-" + ver + "-"))
        await fs6.unlink(path6.join(folder, f)).catch(() => {});
    return { applied: true, mode, records: records.length };
  }
  async function restore() {
    const before = await local.get("before", null);
    if (!before)
      return { restored: false };
    const current = await api("settings");
    const styles = { ...current.themeConfig?.styles, ...before.themeConfig.styles };
    await api("settings", { ...before, themeConfig: { ...before.themeConfig, styles } });
    await local.delete("before");
    return { restored: true };
  }
  let busy = false;
  async function lock(fn) {
    if (busy)
      throw Error("请等当前操作完成");
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
    }
  }
  const actions = { zones: (v) => fx.zones(v), reading: (v) => lock(() => fx.reading(v)), panes: async (enabled) => {
    if (typeof enabled !== "boolean")
      enabled = !(await local.get("studioGlass", {})).paneEnabled;
    const g = normalizeGlass({ ...await local.get("studioGlass", {}), paneEnabled: enabled });
    await local.set("studioGlass", g);
    fx.layout(g);
    send({ kind: "paneSwitch", enabled });
    return g;
  }, startLayer: async (id, eco) => {
    await fx.run(id, typeof eco === "boolean" ? eco : undefined);
    return fx.state();
  }, stopLayer: fx.off, layerState: fx.state, open: () => {
    panel.show();
    return { open: true };
  }, apply: () => lock(async () => apply(await local.get("options", defaults))), restore: () => lock(async () => {
    await fx.off();
    return restore();
  }), check: async () => ({ count: (await scan()).length, sharp: !!sharp(), active: (await api("settings")).themeConfig?.darkTheme === ids[0] }) };
  let closed = false, picking = false, serial = 0, queue = Promise.resolve();
  const snapshot = () => [...items.values()].map(({ id, title, video, local: local2 }) => ({ id, title, play: !!video, local: !!local2 }));
  async function updateList() {
    send({ kind: "list", list: snapshot(), opts: { ...await local.get("options", defaults), mode: (await api("settings")).general.theme }, current: await local.get("currentPicture", "saved") });
  }
  async function remember(file) {
    const entry = await media(file);
    const files = await local.get("gallery", []);
    await local.set("gallery", [entry.file, ...files.filter((x) => x !== entry.file)]);
    await scan();
    await updateList();
    return entry;
  }
  function choose(m) {
    const job = ++serial;
    fx.interrupt();
    queue = queue.then(async () => {
      if (job !== serial)
        return;
      if (m.type === "restore") {
        const r = await actions.restore();
        send({ kind: "ok", text: r.restored ? "已还原原有外观" : "没有还原点" });
        return;
      }
      if (m.type === "reconnect") {
        await scan();
        await fx.run("");
        return;
      }
      if (m.type === "layerOff") {
        await fx.off();
        return;
      }
      let it = items.get(m.id);
      if (!it)
        throw Error("壁纸已失效，请刷新图库");
      if (m.type === "capture") {
        const jpg = await nativeStill(root, it, Number(m.seconds));
        if (job !== serial)
          return;
        const file = path6.join(folder, "Frame-" + Date.now() + ".jpg");
        await fs6.writeFile(file, jpg, { flag: "wx" });
        it = await remember(file);
      }
      if (job !== serial)
        return;
      if (it.video) {
        await fx.run(it.id, m.eco === true);
      } else {
        const saved = items.get("saved");
        if (saved?.cover === path6.join(folder, "source.jpg")) {
          const prior = path6.join(folder, "gallery-original.jpg");
          await fs6.copyFile(saved.cover, prior, 1);
          saved.cover = prior;
        }
        const frame = it.cover ? await sharp(it.cover, { limitInputPixels: 40000000 }).rotate().resize(2560, 1600, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 95 }).toBuffer() : undefined;
        if (job !== serial)
          return;
        const opts = await local.get("options", defaults);
        const mode = (await api("settings")).general.theme;
        await lock(() => apply({ ...opts, mode, tone: m.tone ?? opts.tone, blur: m.blur ?? opts.blur, reset: it.id === "aurora" }, frame));
        await local.set("currentPicture", it.id);
        if (job === serial)
          await updateList();
      }
      if (job === serial)
        send({ kind: "chosen", id: it.id, text: it.video ? "已切换视频" : "已应用聊天背景" });
    }).catch((e) => {
      if (job === serial)
        send({ kind: "error", text: e.message });
    });
    return queue;
  }
  async function nativePanel(op = "read", value) {
    const ui = (await api("settings")).ui || {};
    const old = ui.sidebarWidth;
    const valid = (n) => Number.isFinite(n) && n >= 100 && n <= 1600;
    const baseline = await local.get("originalSidebar", null);
    if (op === "set" || op === "undo") {
      const width = op === "undo" ? baseline : value;
      if (!valid(old) || !valid(width) || op === "set" && (!Number.isInteger(width) || Number(width) < 220 || Number(width) > 480))
        throw Error("栏宽不可用，请刷新后重试");
      if (!valid(baseline))
        await local.set("originalSidebar", old);
      await api("settings", { ui: { sidebarWidth: width } });
      if ((await api("settings")).ui?.sidebarWidth !== width)
        throw Error("Alma 未确认栏宽，请重新读取");
      if (op === "undo")
        await local.delete("originalSidebar");
      ui.sidebarWidth = width;
    }
    send({ kind: "nativePanel", left: valid(ui.sidebarWidth) ? ui.sidebarWidth : null, right: valid(ui.artifactPanelWidth) ? ui.artifactPanelWidth : null, undo: valid(await local.get("originalSidebar", null)), op });
  }
  const sub = panel.onMessage(async (m) => {
    try {
      const it = items.get(m.id);
      if (["choose", "capture", "layerOff", "restore", "reconnect"].includes(m.type))
        await choose(m);
      else if (m.type === "nativePanel") {
        try {
          await lock(() => nativePanel(m.op, m.width));
        } catch (e) {
          send({ kind: "nativeError", text: e.message });
        }
      } else if (m.type === "browse" && !picking) {
        picking = true;
        const before = serial;
        try {
          const file = await pickMedia();
          if (file && !closed) {
            const entry = await remember(file);
            if (!closed && before === serial)
              await choose({ ...m, type: "choose", id: entry.id });
          }
        } finally {
          picking = false;
          send({ kind: "browseEnd" });
        }
      } else if (m.type === "mode" && ["system", "dark", "light"].includes(m.mode)) {
        await lock(async () => {
          await saveAppearance(await api("settings"));
          await api("settings", { general: { theme: m.mode } });
        });
        await local.set("options", { ...await local.get("options", defaults), mode: m.mode });
      } else if (m.type === "refresh") {
        await scan();
        await updateList();
      } else if (m.type === "zones")
        await fx.zones(m.values);
      else if (m.type === "reading" && typeof m.value === "boolean")
        await actions.reading(m.value);
      else if (m.type === "tune")
        await fx.tune(m);
      else if (m.type === "glassSave") {
        const g = normalizeGlass(m.glass);
        fx.layout(g);
        await local.set("studioGlass", g);
      } else if (m.type === "colorsOnly") {
        await lock(() => colorsOnly(m.surfaces));
        send({ kind: "ok", text: "已更新棱镜双主题配色，壁纸保持不变" });
      } else if (m.type === "ready") {
        send({ kind: "glassInit", glass: normalizeGlass(await local.get("studioGlass", {})), surfaces: normalizeSurfaces(await local.get("options", defaults)) });
        fx.report();
        await nativePanel().catch(() => send({ kind: "nativeError", text: "无法读取原生栏宽" }));
        await scan();
        await updateList();
      } else if (m.type === "thumb" && it && it.id !== "aurora") {
        try {
          const src = it.cover || await nativeStill(root, it, 0);
          const data = await sharp(src, { limitInputPixels: 40000000 }).resize(240, 145).jpeg().toBuffer();
          send({ kind: "thumb", id: m.id, data: data.toString("base64") });
        } catch {}
      }
    } catch (e) {
      send({ kind: "error", text: e.message });
    }
  });
  const btn = c.ui.createToolbarButton({ id: "prism", icon, tooltip: "棱镜 · 壁纸与外观", onClick: () => panel.toggle() });
  const regs = Object.keys(actions).map((k) => c.commands.register(k, actions[k]));
  return { async dispose() {
    closed = true;
    serial++;
    fx.interrupt();
    await queue;
    await fx.close();
    for (const h of [sub, btn, panel, ...regs])
      h?.dispose();
  } };
}
export {
  activate
};
