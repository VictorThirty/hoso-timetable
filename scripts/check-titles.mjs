/**
 * 非中文标题覆盖率检查：对比当季目录缓存与本地中文标题库，输出覆盖率、缺失列表、来源分布与库校验错误。
 *
 * 用法：
 *   node scripts/check-titles.mjs [--data-dir <dir>] [--db-path <hoso.sqlite>] [--library <titles-zh.json>]
 *   （或 npm run titles:check；旧 JSON 调试可加 --schedule <schedule.json>）
 *
 * 默认路径：
 * - schedule：SQLite <HOSO_DATA_DIR 或 %LOCALAPPDATA%/HosoTimetable>/data/hoso.sqlite
 * - library：server/data/titles-zh.json
 *
 * 覆盖率语义（N / M）：分母 M = 当季目录（items + catalog ?? []，按 mediaId 去重）
 * 中 title 仍非中文（不含汉字或含日文假名）的 distinct 作品数；
 * 分子 N = 其中标题库已有合法条目的数量。刷新后 title 全部为中文时 M=0、N=0，视为通过。
 *
 * 退出码：无缺失且无库校验错误为 0，否则为 1。
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { DESCRIPTION_SOURCE_LABELS } from '../shared/descriptions.js';
import { mergeSeasonEntries } from '../server/lib/season-entries.js';
import {
  TITLE_LIBRARY_PATH,
  collectNonChineseTitles,
  isNonChineseTitle,
  parseTitleLibrary,
} from '../server/lib/titles.js';
import { readScheduleDoc } from './build-standalone.mjs';

function usage() {
  return [
    '用法：node scripts/check-titles.mjs [--data-dir <dir>] [--db-path <hoso.sqlite>] [--schedule <path>] [--library <path>]',
    '  --data-dir   数据目录（默认 HOSO_DATA_DIR 或 %LOCALAPPDATA%/HosoTimetable）',
    '  --db-path    SQLite 数据库路径（默认 <dataDir>/data/hoso.sqlite）',
    '  --schedule   旧版 JSON 排期文件（显式指定时跳过 SQLite，仅供调试）',
    '  --library    中文标题库路径（默认 server/data/titles-zh.json）',
  ].join('\n');
}

function parseArgs(argv) {
  const args = { schedule: null, library: null, dataDir: null, dbPath: null, help: false };
  const flags = ['--schedule', '--library', '--data-dir', '--db-path'];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      args.help = true;
      continue;
    }
    const eq = arg.indexOf('=');
    const name = eq !== -1 && arg.startsWith('--') ? arg.slice(0, eq) : arg;
    if (flags.includes(name)) {
      let value = eq !== -1 ? arg.slice(eq + 1) : argv[i + 1];
      if (eq === -1) i += 1;
      if (typeof value !== 'string' || value === '' || value.startsWith('--')) {
        throw new Error(`参数 ${name} 需要一个路径`);
      }
      const key = name.slice(2).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      args[key] = value;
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

export async function main(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(usage());
    return 0;
  }

  const libraryPath = args.library ? path.resolve(args.library) : TITLE_LIBRARY_PATH;

  // 1) 排期缓存：默认读 SQLite，--schedule 显式指定时读旧 JSON
  let doc;
  try {
    if (args.schedule) {
      const schedulePath = path.resolve(args.schedule);
      doc = readJsonFile(schedulePath, '排期缓存');
      if (!doc || typeof doc !== 'object' || !Array.isArray(doc.items)) {
        throw new Error(`排期缓存缺少 items 数组：${schedulePath}`);
      }
    } else {
      doc = await readScheduleDoc({
        dataDir: args.dataDir ? path.resolve(args.dataDir) : undefined,
        dbPath: args.dbPath ?? undefined,
      });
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

  // 3) 覆盖率：分母与 collectNonChineseTitles 共用 mergeSeasonEntries(doc) 的去重口径；
  //    分母 = 其中 title 仍非中文的 distinct 作品，分子 = 分母 - 缺失数。
  const nonChineseMediaIds = mergeSeasonEntries(doc)
    .filter((item) => isNonChineseTitle(item.title))
    .map((item) => item.mediaId);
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
}
