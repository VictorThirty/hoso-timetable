/**
 * 基于 SQLite（node:sqlite DatabaseSync）的持久化实现，接口与 storage.js 对齐并扩展追番/版本方法。
 *
 * - 同步 SQL（DatabaseSync），写路径统一走 inImmediateTx（BEGIN IMMEDIATE → fn → COMMIT / ROLLBACK）。
 * - Node 22 兼容：不绑定 JS boolean，一律显式转换为 1/0 或 null；close 幂等并在关闭前尝试 wal_checkpoint(TRUNCATE)。
 * - loadCache 损坏时只返回 {state:'corrupt', reason, quarantined:null} 并记 warn，不 DELETE 行也不改名任何文件。
 * - 一次性旧 JSON 迁移在 ensureDirs 内执行：检查 app_meta 标记 + 导入 + 写标记同一事务完成，绝不改动旧文件。
 */

import fs from 'node:fs';
import path from 'node:path';

import { getBeijingParts } from '../../shared/time.js';
import { normalizeFollowBatchOps } from '../../shared/follows.js';
import { RefreshError } from './errors.js';
import { assertScheduleInvariants, validateScheduleDoc } from './schema.js';
import { openHosoDatabase } from './sqlite-db.js';

const LOCK_STALE_MS = 120_000;
const LOCK_POLL_MS = 100;
const LOCK_DEFAULT_WAIT_MS = 2_000;
const CLEAN_MAX_AGE_MS = 600_000;
const TMP_MARKER = '.tmp-';
const MIGRATION_KEY = 'legacy_json_migrated_v1';

function pad2(n) {
  return String(n).padStart(2, '0');
}

function beijingStamp(ms) {
  const p = getBeijingParts(ms);
  return `${p.year}${pad2(p.month)}${pad2(p.day)}-${pad2(p.hour)}${pad2(p.minute)}${pad2(p.second)}`;
}

function stripBom(text) {
  return typeof text === 'string' && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function safeLog(logger, level, event, fields) {
  if (!logger) return;
  try {
    const fn = logger[level];
    if (typeof fn === 'function') fn.call(logger, event, fields);
  } catch {
    // 日志失败不得影响持久化路径
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** pid 是否存活：ESRCH=死，EPERM=活（存在但无权限）。 */
function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function isPositiveId(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function normalizeStatus(raw) {
  const lastErrorRaw = raw.lastError;
  const lastError =
    lastErrorRaw &&
    typeof lastErrorRaw === 'object' &&
    !Array.isArray(lastErrorRaw) &&
    typeof lastErrorRaw.code === 'string' &&
    lastErrorRaw.code !== ''
      ? {
          code: lastErrorRaw.code,
          message: typeof lastErrorRaw.message === 'string' ? lastErrorRaw.message : '',
        }
      : null;
  return {
    schemaVersion: 1,
    lastAttemptAt: typeof raw.lastAttemptAt === 'string' ? raw.lastAttemptAt : null,
    lastOk: typeof raw.lastOk === 'boolean' ? raw.lastOk : null,
    lastError,
    lastSuccessAt: typeof raw.lastSuccessAt === 'string' ? raw.lastSuccessAt : null,
    trigger: typeof raw.trigger === 'string' ? raw.trigger : null,
    runId: typeof raw.runId === 'string' ? raw.runId : null,
    durationMs: Number.isFinite(raw.durationMs) ? raw.durationMs : null,
    attempts: Number.isInteger(raw.attempts) && raw.attempts >= 0 ? raw.attempts : 0,
    targetKey: typeof raw.targetKey === 'string' ? raw.targetKey : null,
    nextAttemptAt: typeof raw.nextAttemptAt === 'string' ? raw.nextAttemptAt : null,
  };
}

export function createSqliteStorage({
  dataDir,
  dbPath,
  legacyDataDir,
  now = Date.now,
  logger = null,
  sleepImpl,
  busyTimeoutMs = 5000,
} = {}) {
  if (typeof dataDir !== 'string' || dataDir.trim() === '') {
    throw new TypeError('createSqliteStorage 需要非空的 dataDir');
  }
  if (dbPath !== undefined && (typeof dbPath !== 'string' || dbPath.trim() === '')) {
    throw new TypeError('createSqliteStorage 的 dbPath 必须是非空字符串或省略');
  }

  const nowFn = typeof now === 'function' ? now : () => Number(now);
  const sleep = typeof sleepImpl === 'function' ? sleepImpl : defaultSleep;
  const dbAbs =
    dbPath === ':memory:'
      ? ':memory:'
      : path.resolve(dbPath ?? path.join(dataDir, 'data', 'hoso.sqlite'));

  if (dbAbs !== ':memory:') {
    fs.mkdirSync(path.dirname(dbAbs), { recursive: true });
  }
  const db = openHosoDatabase({ dbPath: dbAbs, busyTimeoutMs });

  let closed = false;
  let migrationAttempted = false;

  const dirs = {
    data: path.join(dataDir, 'data'),
    cache: path.join(dataDir, 'cache'),
    logs: path.join(dataDir, 'logs'),
  };
  const schedulePath = path.join(dirs.data, 'schedule.json');
  const statusPath = path.join(dirs.data, 'status.json');
  const lockPath = path.join(dirs.data, 'refresh.lock');

  const paths = Object.freeze({
    dataDir,
    data: dirs.data,
    cache: dirs.cache,
    logs: dirs.logs,
    schedule: schedulePath,
    status: statusPath,
    lock: lockPath,
    db: dbAbs,
    dbPath: dbAbs,
    corruptPath(ts) {
      const candidate = ts === undefined || ts === null ? nowFn() : ts;
      let ms;
      if (candidate instanceof Date) ms = candidate.getTime();
      else if (typeof candidate === 'number') ms = candidate;
      else ms = Date.parse(candidate);
      const usable = Number.isFinite(ms) ? ms : nowFn();
      return path.join(dirs.data, `schedule.corrupt-${beijingStamp(usable)}.json`);
    },
  });

  // ---------------------------------------------------------------------------
  // 事务辅助
  // ---------------------------------------------------------------------------

  function inImmediateTx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // best-effort rollback
      }
      throw error;
    }
  }

  function toCacheIoError(error) {
    return error instanceof RefreshError
      ? error
      : new RefreshError('cache_io', undefined, { cause: error });
  }

  // ---------------------------------------------------------------------------
  // 排期缓存内部读写
  // ---------------------------------------------------------------------------

  /**
   * 内部同步写库（必须在事务内调用）。
   * airing_id 主键：优先取契约主键 item.airingId（schema 已保证唯一整数）；
   * 防御性回退到 item.id，再回退到稳定的 position+1，保证不抛 UNIQUE 冲突。
   */
  function writeScheduleRows(doc, forcedRevision) {
    const existing = db.prepare('SELECT revision FROM schedule_snapshot WHERE id = 1').get();
    const revision =
      forcedRevision !== undefined
        ? forcedRevision
        : existing
          ? Number(existing.revision) + 1
          : 1;
    const nowIso = new Date(nowFn()).toISOString();
    const hasCatalog = Array.isArray(doc.catalog) ? 1 : 0;
    const generatedAt =
      doc.meta && typeof doc.meta.generatedAt === 'string' && doc.meta.generatedAt !== ''
        ? doc.meta.generatedAt
        : nowIso;

    db.prepare(
      `INSERT INTO schedule_snapshot
        (id, schema_version, meta_json, generated_at, has_catalog, revision, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
        schema_version = excluded.schema_version,
        meta_json = excluded.meta_json,
        generated_at = excluded.generated_at,
        has_catalog = excluded.has_catalog,
        revision = excluded.revision,
        updated_at = excluded.updated_at`,
    ).run(
      Number.isInteger(doc.schemaVersion) ? doc.schemaVersion : 1,
      JSON.stringify(doc.meta),
      generatedAt,
      hasCatalog,
      revision,
      nowIso,
    );

    db.prepare('DELETE FROM schedule_items').run();
    const insertItem = db.prepare(
      'INSERT INTO schedule_items (airing_id, position, media_id, airing_at, payload_json) VALUES (?, ?, ?, ?, ?)',
    );
    for (let i = 0; i < doc.items.length; i += 1) {
      const item = doc.items[i];
      const airingId = Number.isInteger(item.airingId)
        ? item.airingId
        : Number.isInteger(item.id)
          ? item.id
          : i + 1;
      insertItem.run(airingId, i, item.mediaId, item.airingAt, JSON.stringify(item));
    }

    db.prepare('DELETE FROM catalog_items').run();
    if (hasCatalog === 1) {
      const insertCatalog = db.prepare(
        'INSERT INTO catalog_items (media_id, position, payload_json) VALUES (?, ?, ?)',
      );
      for (let i = 0; i < doc.catalog.length; i += 1) {
        const entry = doc.catalog[i];
        insertCatalog.run(entry.mediaId, i, JSON.stringify(entry));
      }
    }
  }

  function writeStatusRow(status) {
    const nowIso = new Date(nowFn()).toISOString();
    const lastError =
      status &&
      status.lastError &&
      typeof status.lastError === 'object' &&
      !Array.isArray(status.lastError) &&
      typeof status.lastError.code === 'string' &&
      status.lastError.code !== ''
        ? status.lastError
        : null;
    const lastOk = status?.lastOk === true ? 1 : status?.lastOk === false ? 0 : null;

    db.prepare(
      `INSERT INTO refresh_status (
        id, schema_version, last_attempt_at, last_ok, last_error_code, last_error_message,
        last_success_at, last_trigger, run_id, duration_ms, attempts, target_key, next_attempt_at,
        revision, updated_at
      ) VALUES (1, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(id) DO UPDATE SET
        schema_version = 1,
        last_attempt_at = excluded.last_attempt_at,
        last_ok = excluded.last_ok,
        last_error_code = excluded.last_error_code,
        last_error_message = excluded.last_error_message,
        last_success_at = excluded.last_success_at,
        last_trigger = excluded.last_trigger,
        run_id = excluded.run_id,
        duration_ms = excluded.duration_ms,
        attempts = excluded.attempts,
        target_key = excluded.target_key,
        next_attempt_at = excluded.next_attempt_at,
        revision = COALESCE(refresh_status.revision, 0) + 1,
        updated_at = excluded.updated_at`,
    ).run(
      typeof status?.lastAttemptAt === 'string' ? status.lastAttemptAt : null,
      lastOk,
      lastError ? lastError.code : null,
      lastError ? (typeof lastError.message === 'string' ? lastError.message : '') : null,
      typeof status?.lastSuccessAt === 'string' ? status.lastSuccessAt : null,
      typeof status?.trigger === 'string' ? status.trigger : null,
      typeof status?.runId === 'string' ? status.runId : null,
      Number.isFinite(status?.durationMs) ? status.durationMs : null,
      Number.isInteger(status?.attempts) && status.attempts >= 0 ? status.attempts : 0,
      typeof status?.targetKey === 'string' ? status.targetKey : null,
      typeof status?.nextAttemptAt === 'string' ? status.nextAttemptAt : null,
      nowIso,
    );
  }

  // ---------------------------------------------------------------------------
  // 旧 JSON 一次性迁移
  // ---------------------------------------------------------------------------

  function migrateLegacyJsonOnce() {
    if (migrationAttempted) return;
    migrationAttempted = true;

    let legacyRoot;
    if (typeof legacyDataDir === 'string' && legacyDataDir.trim() !== '') {
      legacyRoot = legacyDataDir;
    } else if (dbAbs !== ':memory:' && path.basename(path.dirname(dbAbs)) === 'data') {
      // <X>/data/hoso.sqlite → 旧数据根目录为 <X>，而非可能指向 .dev-data 的 dataDir
      legacyRoot = path.dirname(path.dirname(dbAbs));
    } else {
      legacyRoot = dataDir;
    }

    const legacySchedulePath = path.join(legacyRoot, 'data', 'schedule.json');
    const legacyStatusPath = path.join(legacyRoot, 'data', 'status.json');

    inImmediateTx(() => {
      const marker = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(MIGRATION_KEY);
      if (marker) return;

      let importedSchedule = false;
      let importedStatus = false;

      // 1. schedule.json：只读不改，任何读取/解析/校验失败仅记 warn 并跳过
      let scheduleRaw = null;
      try {
        scheduleRaw = fs.readFileSync(legacySchedulePath, 'utf8');
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          safeLog(logger, 'warn', 'legacy_migration.skipped', {
            message: '旧 schedule.json 读取失败，已跳过。',
            data: { path: legacySchedulePath, code: error?.code ?? null },
          });
        }
      }
      if (scheduleRaw !== null) {
        let doc = null;
        let failureReason = null;
        try {
          doc = JSON.parse(stripBom(scheduleRaw));
        } catch (error) {
          failureReason = `JSON 解析失败：${error?.message ?? '未知错误'}`;
        }
        if (!failureReason) {
          if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
            failureReason = '文档不是对象';
          } else {
            const validation = validateScheduleDoc(doc);
            const invariants = validation.ok ? assertScheduleInvariants(doc) : [];
            if (!validation.ok) {
              failureReason = `schema 校验失败：${validation.errors.slice(0, 3).join('；')}`;
            } else if (invariants.length > 0) {
              failureReason = `不变量校验失败：${invariants.slice(0, 3).join('；')}`;
            }
          }
        }

        const hasSnapshot = db.prepare('SELECT id FROM schedule_snapshot WHERE id = 1').get();
        if (failureReason || hasSnapshot) {
          safeLog(logger, 'warn', 'legacy_migration.skipped', {
            message: failureReason
              ? `旧 schedule.json 未导入：${failureReason}`
              : '数据库已有排期快照，跳过旧 schedule.json 导入。',
            data: { path: legacySchedulePath },
          });
        } else {
          writeScheduleRows(doc, 1);
          importedSchedule = true;
        }
      }

      // 2. status.json：非数组对象且 schemaVersion 为 undefined 或 1
      let statusRaw = null;
      try {
        statusRaw = fs.readFileSync(legacyStatusPath, 'utf8');
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          safeLog(logger, 'warn', 'legacy_migration.skipped', {
            message: '旧 status.json 读取失败，已跳过。',
            data: { path: legacyStatusPath, code: error?.code ?? null },
          });
        }
      }
      if (statusRaw !== null) {
        let parsed = null;
        let failureReason = null;
        try {
          parsed = JSON.parse(stripBom(statusRaw));
        } catch (error) {
          failureReason = `JSON 解析失败：${error?.message ?? '未知错误'}`;
        }
        if (
          !failureReason &&
          (!parsed ||
            typeof parsed !== 'object' ||
            Array.isArray(parsed) ||
            (parsed.schemaVersion !== undefined && parsed.schemaVersion !== 1))
        ) {
          failureReason = '状态文件结构或 schemaVersion 不受支持';
        }

        const hasStatus = db.prepare('SELECT id FROM refresh_status WHERE id = 1').get();
        if (failureReason || hasStatus) {
          safeLog(logger, 'warn', 'legacy_migration.skipped', {
            message: failureReason
              ? `旧 status.json 未导入：${failureReason}`
              : '数据库已有刷新状态，跳过旧 status.json 导入。',
            data: { path: legacyStatusPath },
          });
        } else {
          writeStatusRow(normalizeStatus(parsed));
          importedStatus = true;
        }
      }

      db.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?)').run(
        MIGRATION_KEY,
        JSON.stringify({
          done: true,
          at: new Date(nowFn()).toISOString(),
          legacyDataDir: legacyRoot,
          importedSchedule,
          importedStatus,
        }),
      );
    });
  }

  // ---------------------------------------------------------------------------
  // 目录与临时文件清理
  // ---------------------------------------------------------------------------

  async function ensureDirs() {
    for (const dir of [dirs.data, dirs.cache, dirs.logs]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (dbAbs !== ':memory:') {
      fs.mkdirSync(path.dirname(dbAbs), { recursive: true });
    }
    migrateLegacyJsonOnce();
  }

  async function cleanStaleTemps(maxAgeMs = CLEAN_MAX_AGE_MS) {
    const limit = Number.isFinite(maxAgeMs) && maxAgeMs >= 0 ? maxAgeMs : CLEAN_MAX_AGE_MS;
    const removed = [];
    for (const dir of [dirs.data, dirs.cache]) {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (error) {
        if (error?.code === 'ENOENT') continue;
        safeLog(logger, 'warn', 'temp_cleanup_failed', {
          message: '清理临时文件时无法读取目录。',
          data: { path: dir },
        });
        continue;
      }
      for (const entry of entries) {
        const name = entry?.name;
        if (typeof name !== 'string' || !name.includes(TMP_MARKER)) continue;
        if (typeof entry.isFile === 'function' && !entry.isFile()) continue;
        // 绝不触碰 SQLite 主库 / WAL / SHM 文件
        if (name.endsWith('.sqlite') || name.endsWith('-wal') || name.endsWith('-shm')) continue;
        const fullPath = path.join(dir, name);
        try {
          const stat = fs.statSync(fullPath);
          if (!stat.isFile()) continue;
          if (Date.now() - stat.mtimeMs > limit) {
            fs.unlinkSync(fullPath);
            removed.push(fullPath);
          }
        } catch (error) {
          if (error?.code === 'ENOENT') continue;
          safeLog(logger, 'warn', 'temp_cleanup_failed', {
            message: '清理临时文件失败。',
            data: { path: fullPath },
          });
        }
      }
    }
    return removed;
  }

  // ---------------------------------------------------------------------------
  // 缓存读写
  // ---------------------------------------------------------------------------

  function loadCache() {
    const row = db.prepare('SELECT * FROM schedule_snapshot WHERE id = 1').get();
    if (!row) return { state: 'missing' };

    let doc;
    try {
      const itemRows = db
        .prepare('SELECT payload_json FROM schedule_items ORDER BY position ASC')
        .all();
      const meta = JSON.parse(row.meta_json);
      const items = itemRows.map((r) => JSON.parse(r.payload_json));
      doc = { schemaVersion: row.schema_version, meta, items };
      if (row.has_catalog === 1) {
        const catRows = db
          .prepare('SELECT payload_json FROM catalog_items ORDER BY position ASC')
          .all();
        doc.catalog = catRows.map((r) => JSON.parse(r.payload_json));
      }
    } catch (error) {
      const reason = `缓存反序列化失败：${error?.message ?? '未知错误'}`;
      safeLog(logger, 'warn', 'cache_corrupt', { message: reason, data: { reason } });
      return { state: 'corrupt', reason, quarantined: null };
    }

    const validation = validateScheduleDoc(doc);
    if (!validation.ok) {
      const reason = `缓存不符合数据契约：${validation.errors.slice(0, 3).join('；')}`;
      safeLog(logger, 'warn', 'cache_corrupt', { message: reason, data: { reason } });
      return { state: 'corrupt', reason, quarantined: null };
    }
    const invariantErrors = assertScheduleInvariants(doc);
    if (invariantErrors.length > 0) {
      const reason = `缓存不满足不变量：${invariantErrors.slice(0, 3).join('；')}`;
      safeLog(logger, 'warn', 'cache_corrupt', { message: reason, data: { reason } });
      return { state: 'corrupt', reason, quarantined: null };
    }
    return { state: 'ok', doc };
  }

  async function saveSchedule(doc) {
    const validation = validateScheduleDoc(doc);
    if (!validation.ok) {
      throw new RefreshError('bad_payload');
    }
    const invariantErrors = assertScheduleInvariants(doc);
    if (invariantErrors.length > 0) {
      throw new RefreshError('bad_payload');
    }
    try {
      inImmediateTx(() => {
        writeScheduleRows(doc);
      });
    } catch (error) {
      throw toCacheIoError(error);
    }
  }

  // ---------------------------------------------------------------------------
  // 状态读写
  // ---------------------------------------------------------------------------

  function loadStatus() {
    const row = db.prepare('SELECT * FROM refresh_status WHERE id = 1').get();
    if (!row) return null;
    return {
      schemaVersion: 1,
      lastAttemptAt: row.last_attempt_at ?? null,
      lastOk: row.last_ok === null ? null : row.last_ok === 1,
      lastError: row.last_error_code
        ? { code: row.last_error_code, message: row.last_error_message ?? '' }
        : null,
      lastSuccessAt: row.last_success_at ?? null,
      trigger: row.last_trigger ?? null,
      runId: row.run_id ?? null,
      durationMs: row.duration_ms ?? null,
      attempts: row.attempts ?? 0,
      targetKey: row.target_key ?? null,
      nextAttemptAt: row.next_attempt_at ?? null,
    };
  }

  async function saveStatus(status) {
    try {
      inImmediateTx(() => {
        writeStatusRow(status ?? {});
      });
    } catch (error) {
      throw toCacheIoError(error);
    }
  }

  function getStateVersion() {
    const s = db.prepare('SELECT revision FROM schedule_snapshot WHERE id = 1').get();
    const st = db.prepare('SELECT revision FROM refresh_status WHERE id = 1').get();
    return { schedule: s ? Number(s.revision) : 0, status: st ? Number(st.revision) : 0 };
  }

  // ---------------------------------------------------------------------------
  // 刷新锁
  // ---------------------------------------------------------------------------

  function readLock() {
    const row = db.prepare('SELECT * FROM refresh_lock WHERE id = 1').get();
    if (!row) return null;
    return { pid: Number(row.pid), createdAt: row.created_at, runId: row.run_id };
  }

  async function acquireLock({
    runId,
    pid = process.pid,
    nowMs,
    waitMs = LOCK_DEFAULT_WAIT_MS,
  } = {}) {
    if (typeof runId !== 'string' || runId === '') {
      throw new TypeError('acquireLock 需要非空的 runId');
    }
    const waitLimit =
      Number.isFinite(waitMs) && waitMs >= 0 ? waitMs : LOCK_DEFAULT_WAIT_MS;
    // 与 created_at_ms 使用同一时钟基准：未显式传 nowMs 时为 nowFn()（默认真实 Date.now）
    const currentNow = () => (nowMs === undefined || nowMs === null ? nowFn() : nowMs);
    const wallStart = Date.now();

    const makeHandle = () => {
      let released = false;
      return {
        async release() {
          if (released) return;
          released = true;
          db.prepare('DELETE FROM refresh_lock WHERE id=1 AND run_id=?').run(runId);
        },
      };
    };

    const waitForRetry = async () => {
      const elapsed = Date.now() - wallStart;
      if (elapsed >= waitLimit) throw new RefreshError('lock_busy');
      await sleep(Math.min(LOCK_POLL_MS, Math.max(0, waitLimit - elapsed)));
    };

    let attempts = 0;
    for (;;) {
      const elapsed = Date.now() - wallStart;
      if (attempts > 0 && elapsed >= waitLimit) throw new RefreshError('lock_busy');
      attempts += 1;

      const recordNow = currentNow();
      const recordNowIso = new Date(recordNow).toISOString();

      const handle = inImmediateTx(() => {
        const row = db.prepare('SELECT * FROM refresh_lock WHERE id = 1').get();
        if (!row) {
          db.prepare(
            'INSERT INTO refresh_lock (id, run_id, pid, created_at, created_at_ms) VALUES (1, ?, ?, ?, ?)',
          ).run(runId, pid, recordNowIso, recordNow);
          return makeHandle();
        }

        const createdMs = Number(row.created_at_ms);
        const parsedCreated = Date.parse(row.created_at);
        const isStale =
          !Number.isFinite(parsedCreated) ||
          !Number.isFinite(createdMs) ||
          recordNow - createdMs > LOCK_STALE_MS ||
          !isPidAlive(row.pid);

        if (isStale) {
          db.prepare(
            'UPDATE refresh_lock SET run_id = ?, pid = ?, created_at = ?, created_at_ms = ? WHERE id = 1',
          ).run(runId, pid, recordNowIso, recordNow);
          return makeHandle();
        }
        return null;
      });

      if (handle) return handle;
      await waitForRetry();
    }
  }

  // ---------------------------------------------------------------------------
  // 追番清单（同步执行 SQL 并直接返回结果对象）
  // ---------------------------------------------------------------------------

  function bumpFollowsRevision(nowIso) {
    db.prepare('UPDATE follows_state SET revision = revision + 1, updated_at = ? WHERE id = 1').run(
      nowIso,
    );
  }

  function setFollowRow(mediaId, followed, nowIso) {
    const info = followed
      ? db
          .prepare(
            'INSERT OR IGNORE INTO follows (media_id, created_at, updated_at) VALUES (?, ?, ?)',
          )
          .run(mediaId, nowIso, nowIso)
      : db.prepare('DELETE FROM follows WHERE media_id = ?').run(mediaId);
    return Number(info.changes) > 0;
  }

  function listFollows() {
    const rows = db.prepare('SELECT media_id FROM follows ORDER BY media_id ASC').all();
    const stateRow = db.prepare('SELECT revision FROM follows_state WHERE id = 1').get();
    return {
      mediaIds: rows.map((r) => Number(r.media_id)),
      revision: stateRow ? Number(stateRow.revision) : 0,
      serverNow: new Date(nowFn()).toISOString(),
    };
  }

  function setFollow(mediaId, followed) {
    if (!isPositiveId(mediaId) || typeof followed !== 'boolean') {
      throw new TypeError('setFollow 需要正安全整数 mediaId 与布尔 followed');
    }
    const nowIso = new Date(nowFn()).toISOString();
    inImmediateTx(() => {
      if (setFollowRow(mediaId, followed, nowIso)) {
        bumpFollowsRevision(nowIso);
      }
    });
    return listFollows();
  }

  function importFollows(mediaIds) {
    if (
      !Array.isArray(mediaIds) ||
      mediaIds.length > 500 ||
      !mediaIds.every(isPositiveId)
    ) {
      throw new TypeError('importFollows 需要不超过 500 个正安全整数组成的数组');
    }
    const nowIso = new Date(nowFn()).toISOString();
    inImmediateTx(() => {
      let totalChanges = 0;
      const stmt = db.prepare(
        'INSERT INTO follows (media_id, created_at, updated_at) VALUES (?, ?, ?) ON CONFLICT(media_id) DO NOTHING',
      );
      for (const id of mediaIds) {
        totalChanges += Number(stmt.run(id, nowIso, nowIso).changes);
      }
      if (totalChanges > 0) {
        bumpFollowsRevision(nowIso);
      }
    });
    return listFollows();
  }

  function applyFollowOps(ops) {
    const normalized = normalizeFollowBatchOps(ops, 100);
    if (normalized === null) {
      throw new TypeError('applyFollowOps 需要合法的追番批量操作数组（1-100 条）');
    }
    const nowIso = new Date(nowFn()).toISOString();
    inImmediateTx(() => {
      let anyChanged = false;
      for (const op of normalized) {
        if (setFollowRow(op.mediaId, op.followed, nowIso)) {
          anyChanged = true;
        }
      }
      if (anyChanged) {
        bumpFollowsRevision(nowIso);
      }
    });
    return listFollows();
  }

  // ---------------------------------------------------------------------------
  // 关闭（幂等）
  // ---------------------------------------------------------------------------

  function close() {
    if (closed) return;
    closed = true;
    try {
      if (dbAbs !== ':memory:') {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      }
    } catch {
      // checkpoint 失败不阻碍 close
    }
    try {
      db.close();
    } catch {
      // 忽略重复关闭等异常
    }
  }

  return {
    kind: 'sqlite',
    paths,
    ensureDirs,
    cleanStaleTemps,
    loadCache,
    saveSchedule,
    loadStatus,
    saveStatus,
    getStateVersion,
    acquireLock,
    readLock,
    listFollows,
    setFollow,
    importFollows,
    applyFollowOps,
    close,
  };
}
