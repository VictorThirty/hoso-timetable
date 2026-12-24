/**
 * 中文简介覆盖率检查：对比当季目录缓存与本地简介库，输出覆盖率、缺失列表、来源分布与库校验错误。
 *
 * 用法：
 *   node scripts/check-descriptions.mjs [--schedule <schedule.json>] [--library <descriptions-zh.json>]
 *   （或 npm run descriptions:check）
 *
 * 默认路径：
 * - schedule：<HOSO_DATA_DIR 或 %LOCALAPPDATA%/HosoTimetable>/data/schedule.json（与 build-standalone.mjs 一致）
 * - library：server/data/descriptions-zh.json
 *
 * 覆盖率语义（N / M）：分母 M = 当季目录（items + catalog ?? []，按 mediaId 去重）的 distinct 作品数；
 * 分子 N = 其中简介库已有合法中文简介的数量。
 *
 * 退出码：无缺失且无库校验错误为 0，否则为 1。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DESCRIPTION_SOURCES } from '../shared/descriptions.js';
import {
  DESCRIPTION_LIBRARY_PATH,
  collectMissingDescriptions,
  parseDescriptionLibrary,
} from '../server/lib/descriptions.js';

const DESCRIPTION_PREVIEW_LIMIT = 60;

function defaultDataDir() {
  if (process.env.HOSO_DATA_DIR) return path.resolve(process.env.HOSO_DATA_DIR);
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'HosoTimetable');
}

function usage() {
  return [
    '用法：node scripts/check-descriptions.mjs [--schedule <path>] [--library <path>]',
    '  --schedule  排期缓存路径（默认 <dataDir>/data/schedule.json）',
    '  --library   中文简介库路径（默认 server/data/descriptions-zh.json）',
  ].join('\n');
}

function parseArgs(argv) {
  const args = { schedule: null, library: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      args.help = true;
      continue;
    }
    if (arg === '--schedule' || arg === '--library') {
      const value = argv[i + 1];
      if (typeof value !== 'string' || value === '' || value.startsWith('--')) {
        throw new Error(`参数 ${arg} 需要一个路径`);
      }
      args[arg.slice(2)] = value;
      i += 1;
      continue;
    }
    if (arg.startsWith('--schedule=')) {
      args.schedule = arg.slice('--schedule='.length);
      continue;
    }
    if (arg.startsWith('--library=')) {
      args.library = arg.slice('--library='.length);
      continue;
    }
    throw new Error(`未知参数：${arg}\n${usage()}`);
  }
  return args;
}

function readJsonFile(filePath, label) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    const reason = error && error.code ? error.code : error instanceof Error ? error.message : String(error);
    throw new Error(`无法读取${label}：${filePath}（${reason}）`);
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`解析${label} JSON 失败：${filePath}（${error.message}）`);
  }
}

function truncate(text, limit = DESCRIPTION_PREVIEW_LIMIT) {
  const chars = Array.from(text);
  return chars.length > limit ? `${chars.slice(0, limit).join('')}...` : text;
}

function summarizeSourceDistribution(mediaIds, entries) {
  const counts = new Map();
  for (const mediaId of mediaIds) {
    const entry = entries[String(mediaId)];
    if (!entry || typeof entry.zh !== 'string' || entry.zh.trim() === '') continue;
    if (typeof entry.source !== 'string') continue;
    counts.set(entry.source, (counts.get(entry.source) ?? 0) + 1);
  }
  if (counts.size === 0) return '';
  const order = new Map(DESCRIPTION_SOURCES.map((source, index) => [source, index]));
  const parts = [...counts.entries()]
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return (order.get(a[0]) ?? 99) - (order.get(b[0]) ?? 99);
    })
    .map(([source, count]) => `${source} ${count}`);
  return `来源分布：${parts.join(' / ')}`;
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(usage());
    return 0;
  }

  const schedulePath = args.schedule
    ? path.resolve(args.schedule)
    : path.join(defaultDataDir(), 'data', 'schedule.json');
  const libraryPath = args.library ? path.resolve(args.library) : DESCRIPTION_LIBRARY_PATH;

  // 1) 排期缓存（items + catalog ?? []，按 mediaId 去重）
  let doc;
  try {
    doc = readJsonFile(schedulePath, '排期缓存');
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.items)) {
      throw new Error(`排期缓存缺少 items 数组：${schedulePath}`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  // 2) 简介库（文件缺失/损坏不崩溃，计入库校验错误并视为全缺失）
  let entries = {};
  let errors = [];
  try {
    const rawLibrary = readJsonFile(libraryPath, '简介库');
    ({ entries, errors } = parseDescriptionLibrary(rawLibrary));
  } catch (error) {
    errors = [error instanceof Error ? error.message : String(error)];
    entries = {};
  }

  // 3) 覆盖率（当季目录 items + catalog ?? []，按 mediaId 去重）
  const catalog = Array.isArray(doc.catalog) ? doc.catalog : [];
  const mediaIds = new Set();
  for (const item of [...doc.items, ...catalog]) {
    if (item && typeof item === 'object' && Number.isInteger(item.mediaId) && item.mediaId > 0) {
      mediaIds.add(item.mediaId);
    }
  }
  const total = mediaIds.size;
  const missing = collectMissingDescriptions(doc, entries);
  const covered = total - missing.length;

  const lines = [];
  lines.push(`中文简介覆盖：${covered} / ${total}`);
  if (missing.length > 0) {
    lines.push(`缺失 ${missing.length} 部：`);
    for (const item of missing) {
      const displayTitle = item.titleNative || item.title || '（无标题）';
      const summary = item.description ? truncate(item.description) : '（无英文简介）';
      lines.push(`${item.mediaId} | ${displayTitle} | ${summary}`);
    }
  } else {
    lines.push('缺失 0 部');
  }

  const distribution = summarizeSourceDistribution(mediaIds, entries);
  if (distribution) lines.push(distribution);

  if (errors.length > 0) {
    lines.push(`库校验错误 ${errors.length} 条：`);
    for (const error of errors) lines.push(`- ${error}`);
  } else {
    lines.push('库校验错误 0 条');
  }

  console.log(lines.join('\n'));
  return missing.length === 0 && errors.length === 0 ? 0 : 1;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
