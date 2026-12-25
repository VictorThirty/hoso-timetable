/**
 * SQLite 连接与建表 DDL（node:sqlite DatabaseSync）。
 *
 * - dbPath 支持 ':memory:'；文件路径一律 path.resolve 并预建父目录。
 * - WAL / busy_timeout / synchronous=NORMAL / foreign_keys=ON 在事务外设置。
 * - 所有 CREATE TABLE/INDEX、follows_state 单行初始化与 user_version=1 放在同一 BEGIN IMMEDIATE 事务中。
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DDL_SQL = `
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS schedule_snapshot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  schema_version INTEGER NOT NULL DEFAULT 1,
  meta_json TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  has_catalog INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS schedule_items (
  airing_id INTEGER PRIMARY KEY,
  position INTEGER NOT NULL,
  media_id INTEGER NOT NULL,
  airing_at INTEGER NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_schedule_items_pos ON schedule_items(position);
CREATE INDEX IF NOT EXISTS idx_schedule_items_media ON schedule_items(media_id);
CREATE TABLE IF NOT EXISTS catalog_items (
  media_id INTEGER PRIMARY KEY,
  position INTEGER NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_catalog_items_pos ON catalog_items(position);
CREATE TABLE IF NOT EXISTS refresh_status (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  schema_version INTEGER NOT NULL DEFAULT 1,
  last_attempt_at TEXT,
  last_ok INTEGER,
  last_error_code TEXT,
  last_error_message TEXT,
  last_success_at TEXT,
  last_trigger TEXT,
  run_id TEXT,
  duration_ms INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  target_key TEXT,
  next_attempt_at TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS follows (
  media_id INTEGER PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS follows_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS refresh_lock (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  run_id TEXT NOT NULL,
  pid INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);
`;

export function openHosoDatabase({ dbPath, busyTimeoutMs = 5000 } = {}) {
  if (typeof dbPath !== 'string' || dbPath.trim() === '') {
    throw new TypeError('openHosoDatabase 需要非空的 dbPath');
  }

  const resolved = dbPath === ':memory:' ? ':memory:' : path.resolve(dbPath);
  if (resolved !== ':memory:') {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
  }

  const db = new DatabaseSync(resolved);
  try {
    const timeoutInt = Number.isFinite(Number(busyTimeoutMs))
      ? Math.max(0, Math.trunc(Number(busyTimeoutMs)))
      : 5000;

    // journal_mode 不能在事务内切换，必须在事务外执行。
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec(`PRAGMA busy_timeout = ${timeoutInt};`);
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA foreign_keys = ON;');

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(DDL_SQL);
      db.prepare(
        'INSERT OR IGNORE INTO follows_state (id, revision, updated_at) VALUES (1, 0, ?)',
      ).run(new Date().toISOString());
      db.exec('PRAGMA user_version = 1;');
      db.exec('COMMIT;');
    } catch (error) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // best-effort rollback
      }
      throw error;
    }

    return db;
  } catch (error) {
    try {
      db.close();
    } catch {
      // 忽略关闭失败
    }
    throw error;
  }
}
