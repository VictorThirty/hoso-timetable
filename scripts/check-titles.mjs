/**
 * 非中文标题覆盖率检查：对比当季目录缓存与本地中文标题库，输出覆盖率、缺失列表、来源分布与库校验错误。
 *
 * 用法：
 *   node scripts/check-titles.mjs [--schedule <schedule.json>] [--library <titles-zh.json>]
 *   （或 npm run titles:check）
 *
 * 默认路径：
 * - schedule：<HOSO_DATA_DIR 或 %LOCALAPPDATA%/HosoTimetable>/data/schedule.json（与 build-standalone.mjs 一致）
 * - library：server/data/titles-zh.json
 *
 * 覆盖率语义（N / M）：分母 M = 当季目录（items + catalog ?? []，按 mediaId 去重）
 * 中 title 仍非中文（不含汉字或含日文假名）的 distinct 作品数；
 * 分子 N = 其中标题库已有合法条目的数量。刷新后 title 全部为中文时 M=0、N=0，视为通过。
 *
 * 退出码：无缺失且无库校验错误为 0，否则为 1。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DESCRIPTION_SOURCE_LABELS } from '../shared/descriptions.js';
import {
  TITLE_LIBRARY_PATH,
  collectNonChineseTitles,
  isNonChineseTitle,
  parseTitleLibrary,
} from '../server/lib/titles.js';

function defaultDataDir() {
  if (process.env.HOSO_DATA_DIR) return path.resolve(process.env.HOSO_DATA_DIR);
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'HosoTimetable');
}

function usage() {
  return [
    '用法：node scripts/check-titles.mjs [--schedule <path>] [--library <path>]',
    '  --schedule  排期缓存路径（默认 <dataDir>/data/schedule.json）',
    '  --library   中文标题库路径（默认 server/data/titles-zh.json）',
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

function summarizeSourceDistribution(coveredMediaIds, entries) {
  const counts = new Map();
  for (const mediaId of coveredMediaIds) {
    const entry = entries[String(mediaId)];
    if (!entry || typeof entry.title !== 'string' || isNonChineseTitle(entry.title)) continue;
    if (typeof entry.source !== 'string') continue;
    counts.set(entry.source, (counts.get(entry.source) ?? 0) + 1);
  }
  if (counts.size === 0) return '';
  const order = new Map(Object.keys(DESCRIPTION_SOURCE_LABELS).map((source, index) => [source, index]));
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
  const libraryPath = args.library ? path.resolve(args.library) : TITLE_LIBRARY_PATH;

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

  // 2) 标题库（文件缺失/损坏不崩溃，计入库校验错误并视为全缺失）
  let entries = {};
  let errors = [];
  try {
    const rawLibrary = readJsonFile(libraryPath, '标题库');
    ({ entries, errors } = parseTitleLibrary(rawLibrary));
  } catch (error) {
    errors = [error instanceof Error ? error.message : String(error)];
    entries = {};
  }

  // 3) 覆盖率：分母 = 当季目录（items + catalog ?? []，按 mediaId 首次出现去重）中 title 仍非中文的 distinct 作品；
  //    collectNonChineseTitles 返回其中库未收录的作品，分子 = 分母 - 缺失数。
  const catalog = Array.isArray(doc.catalog) ? doc.catalog : [];
  const firstByMediaId = new Map();
  for (const item of [...doc.items, ...catalog]) {
    if (!item || typeof item !== 'object' || !Number.isInteger(item.mediaId) || item.mediaId <= 0) continue;
    if (!firstByMediaId.has(item.mediaId)) firstByMediaId.set(item.mediaId, item);
  }
  const nonChineseMediaIds = [];
  for (const [mediaId, item] of firstByMediaId) {
    if (isNonChineseTitle(item.title)) nonChineseMediaIds.push(mediaId);
  }
  const total = nonChineseMediaIds.length;
  const missing = collectNonChineseTitles(doc, entries);
  const covered = total - missing.length;

  const lines = [];
  lines.push(`非中文标题覆盖：${covered} / ${total}`);
  if (missing.length > 0) {
    lines.push(`缺失 ${missing.length} 部：`);
    for (const item of missing) {
      const displayTitle = item.titleNative || item.title || '（无标题）';
      const romaji = item.titleRomaji || '（无罗马字）';
      lines.push(`${item.mediaId} | ${displayTitle} | ${romaji}`);
    }
  } else {
    lines.push('缺失 0 部');
  }

  const missingIds = new Set(missing.map((item) => item.mediaId));
  const distribution = summarizeSourceDistribution(
    nonChineseMediaIds.filter((mediaId) => !missingIds.has(mediaId)),
    entries,
  );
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
