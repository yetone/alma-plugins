import fs from 'node:fs';
import path from 'node:path';
import { openReadOnlySqlite } from './sqlite-compat.mjs';

// 零依赖读取 Antigravity SQLite 会话库中的步骤耗时与工作目录，node:sqlite 不可用时优雅降级。
function readVarint(buf, pos) {
  let res = 0n;
  let shift = 0n;
  while (pos < buf.length) {
    const b = buf[pos++];
    res |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [Number(res), pos];
    shift += 7n;
  }
  return [Number(res), pos];
}

function asTimestampMs(buf) {
  let pos = 0;
  let sec = 0;
  let nanos = 0;
  while (pos < buf.length) {
    const [tag, p1] = readVarint(buf, pos);
    pos = p1;
    const fn = tag >>> 3;
    const wt = tag & 7;
    if (wt === 0) {
      const [v, p2] = readVarint(buf, pos);
      pos = p2;
      if (fn === 1) sec = v;
      else if (fn === 2) nanos = v;
    } else break;
  }
  return sec > 1e9 && sec < 3e9 ? Math.round(sec * 1000 + nanos / 1e6) : undefined;
}

function parseStepMetadata(buf) {
  let pos = 0;
  const tsMap = new Map();
  while (pos < buf.length) {
    const [tag, p1] = readVarint(buf, pos);
    pos = p1;
    const fn = tag >>> 3;
    const wt = tag & 7;
    if (wt === 0) [, pos] = readVarint(buf, pos);
    else if (wt === 2) {
      const [len, p2] = readVarint(buf, pos);
      pos = p2;
      const sub = buf.subarray(pos, pos + len);
      pos += len;
      if (fn === 1 || fn === 6 || fn === 7 || fn === 8) {
        const ms = asTimestampMs(sub);
        if (ms) tsMap.set(fn, ms);
      }
    } else if (wt === 1) pos += 8;
    else if (wt === 5) pos += 4;
    else break;
  }
  const startMs = tsMap.get(1);
  const firstMs = tsMap.get(6);
  const endMs = tsMap.get(7) || tsMap.get(8);
  return {
    startMs,
    ttftMs: startMs && firstMs && firstMs >= startMs ? firstMs - startMs : undefined,
    durMs: startMs && endMs && endMs >= startMs ? endMs - startMs : undefined
  };
}

const WAL_HOT_MS = 1500;
const DB_MEMO_MAX = 512;
const dbMemo = new Map();

function statBigIntSafe(p) {
  try {
    const st = fs.statSync(p, { bigint: true });
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

export function statAntigravityDbFile(dbPath, now = Date.now()) {
  const dbStat = statBigIntSafe(dbPath);
  if (!dbStat) return { exists: false, sig: '', hotWal: false, sortKey: 0, totalSize: 0 };
  const walStat = statBigIntSafe(`${dbPath}-wal`);
  const dbMtimeMs = Number(dbStat.mtimeNs) / 1e6;
  const walMtimeMs = walStat ? Number(walStat.mtimeNs) / 1e6 : 0;
  const walMtimeNs = walStat ? walStat.mtimeNs : 0n;
  const walSize = walStat ? walStat.size : 0n;
  const hotWal = walMtimeMs > 0 && now - walMtimeMs < WAL_HOT_MS;
  const sig = `${dbStat.mtimeNs}:${dbStat.size}:${walMtimeNs}:${walSize}`;
  return {
    exists: true,
    sig,
    hotWal,
    sortKey: Math.max(dbMtimeMs, walMtimeMs),
    totalSize: Number(dbStat.size + walSize)
  };
}

export function readAntigravityDbFile(dbPath, now = Date.now()) {
  const timings = new Map();
  const state = statAntigravityDbFile(dbPath, now);
  if (!state.exists) {
    dbMemo.delete(dbPath);
    return { timings, exists: false };
  }
  if (state.hotWal) {
    const prev = dbMemo.get(dbPath)?.info;
    return prev ? { ...prev, exists: true, hotWal: true } : { timings, exists: true, hotWal: true };
  }
  const hit = dbMemo.get(dbPath);
  if (hit && hit.sig === state.sig) return hit.info;

  const db = openReadOnlySqlite(dbPath);
  if (!db) return { timings, exists: true, hotWal: false };

  try {
    let cwd;
    try {
      const meta = db.get("SELECT data FROM trajectory_metadata_blob WHERE id='main'");
      if (meta?.data) {
        const str = Buffer.from(meta.data).toString('utf8');
        const m = str.match(/file:\/\/(\/[A-Za-z0-9_./ -]+)/);
        if (m) cwd = m[1].trim();
      }
      const rows = db.all('SELECT idx, metadata FROM steps');
      for (const r of rows) {
        if (r.metadata) timings.set(Number(r.idx), parseStepMetadata(r.metadata));
      }
    } finally {
      db.close();
    }
    const info = { cwd, timings, exists: true, hotWal: false, sig: state.sig };
    if (dbMemo.size >= DB_MEMO_MAX && !dbMemo.has(dbPath)) dbMemo.clear();
    dbMemo.set(dbPath, { sig: state.sig, info });
    return info;
  } catch {
    return { timings, exists: true, hotWal: false };
  }
}

export function readAntigravityDb(transcriptPath, convId) {
  const dbPath = path.resolve(path.dirname(transcriptPath), '../../../../conversations', `${convId}.db`);
  return readAntigravityDbFile(dbPath);
}
