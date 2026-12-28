// Bun / Node 22+ 零依赖只读 SQLite 兼容层
// 优先使用 Alma 内置 Bun 运行时的 bun:sqlite，测试或 Node 环境下自动回退 node:sqlite。
import { createRequire } from 'node:module';
import { basename } from 'node:path';

let cachedDriver = undefined;

function isBlockedHostAlmaDb(dbPath) {
  if (process.env.OH_MY_ALMA_SQLITE_WORKER === '1') return false;
  if (basename(String(dbPath || '')).toLowerCase() !== 'chat_threads.db') return false;
  return (
    Array.isArray(process.argv) &&
    process.argv.some((arg) => /(?:^|[\\/])server\.mjs$/i.test(String(arg || '')))
  );
}

function resolveDriver() {
  if (cachedDriver !== undefined) return cachedDriver;
  const req = createRequire(import.meta.url);

  // 1. 优先尝试 bun:sqlite（Alma 插件运行时为 Bun）
  try {
    const mod = req('bun:sqlite');
    const Database = mod?.Database || mod?.default;
    if (Database) {
      cachedDriver = { kind: 'bun', Database };
      return cachedDriver;
    }
  } catch {
    // 非 Bun 环境，继续回退
  }

  // 2. 回退到 Node 22+ 原生 node:sqlite
  try {
    const mod = req('node:sqlite');
    const DatabaseSync = mod?.DatabaseSync;
    if (DatabaseSync) {
      cachedDriver = { kind: 'node', DatabaseSync };
      return cachedDriver;
    }
  } catch {
    // 不可用则降级为 null
  }

  cachedDriver = null;
  return null;
}

export function isSqliteAvailable() {
  return resolveDriver() !== null;
}

/**
 * 以只读方式打开 SQLite 数据库，绝不写入或创建锁文件。
 * 宿主 server.mjs 进程内禁止直接打开 chat_threads.db（防止清空 POSIX fcntl 锁导致 WAL/SHM 分裂）。
 * 返回统一最小接口：{ all(sql, ...params), get(sql, ...params), close() }，不可用或被拦截时返回 null。
 */
export function openReadOnlySqlite(dbPath, options = {}) {
  if (isBlockedHostAlmaDb(dbPath)) return null;
  const driver = resolveDriver();
  if (!driver || !dbPath) return null;
  const busyTimeoutMs = Math.max(0, Number(options?.busyTimeoutMs ?? 2000) || 0);

  try {
    if (driver.kind === 'bun') {
      const db = new driver.Database(dbPath, { readonly: true, create: false });
      try {
        db.exec(`PRAGMA query_only = ON; PRAGMA busy_timeout = ${busyTimeoutMs};`);
      } catch {}
      return {
        all(sql, ...params) {
          return db.query(sql).all(...params);
        },
        get(sql, ...params) {
          return db.query(sql).get(...params);
        },
        close() {
          try { db.close(); } catch {}
        },
      };
    }

    const db = new driver.DatabaseSync(dbPath, { open: true, readOnly: true });
    try {
      db.exec(`PRAGMA query_only = ON; PRAGMA busy_timeout = ${busyTimeoutMs};`);
    } catch {}
    return {
      all(sql, ...params) {
        return db.prepare(sql).all(...params);
      },
      get(sql, ...params) {
        return db.prepare(sql).get(...params);
      },
      close() {
        try { db.close(); } catch {}
      },
    };
  } catch {
    return null;
  }
}
