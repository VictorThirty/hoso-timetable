/**
 * 把 Vite 的 standalone 产物打包成一个可双击打开的 HTML 文件。
 *
 * 前置：npm run build:standalone-core（vite build --mode standalone）
 * 数据：读取 SQLite <data-dir>/data/hoso.sqlite（HOSO_DATA_DIR / HOSO_DB_PATH / --data-dir / --db-path 可覆盖）
 * 产物：项目根目录的 番剧时间表.html（JS/CSS/字体/图标全部内联，无外部依赖）
 */

import fs from 'node:fs/promises';

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { serializeEmbeddedData, standaloneFilePath } from '../server/lib/standalone.js';
import { createSqliteStorage } from '../server/lib/sqlite-storage.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD_DIR = path.join(ROOT, 'dist.standalone');
const ASSETS_DIR = path.join(BUILD_DIR, 'assets');

const MIME_BY_EXT = {
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function defaultDataDir() {
  if (process.env.HOSO_DATA_DIR) return path.resolve(process.env.HOSO_DATA_DIR);
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'HosoTimetable');
}

function resolveDbPath(dataDir, dbPath) {
  const raw = dbPath ?? process.env.HOSO_DB_PATH;
  if (raw === 'default') return path.join(defaultDataDir(), 'data', 'hoso.sqlite');
  if (typeof raw === 'string' && raw.trim() !== '') return path.resolve(raw);
  return path.join(dataDir, 'data', 'hoso.sqlite');
}

function parseCliArgs(argv) {
  const args = { dataDir: null, dbPath: null, output: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const eq = arg.indexOf('=');
    const name = eq !== -1 && arg.startsWith('--') ? arg.slice(0, eq) : arg;
    let value = eq !== -1 && arg.startsWith('--') ? arg.slice(eq + 1) : null;
    if (name === '--data-dir' || name === '--db-path' || name === '--output') {
      if (value === null) {
        value = argv[i + 1];
        i += 1;
      }
      if (!value || value.startsWith('--')) throw new Error(`参数 ${name} 需要一个路径`);
      args[name.slice(2).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = value;
      continue;
    }
    throw new Error(`未知参数：${arg}`);
  }
  return args;
}

async function toDataUri(relativeOrAbsolute, baseDir = ASSETS_DIR) {
  const clean = relativeOrAbsolute.split(/[?#]/)[0];
  const file = path.isAbsolute(clean) ? clean : path.resolve(baseDir, clean);
  const bytes = await fs.readFile(file);
  const mime = MIME_BY_EXT[path.extname(file).toLowerCase()] || 'application/octet-stream';
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

/** 把 CSS 里的本地 url() 换成 data URI，避免 file:// 下找不到 assets 目录。 */
async function inlineCssUrls(css) {
  const matches = [...css.matchAll(/url\((['"]?)([^)'"]+)\1\)/g)];
  const replacements = new Map();
  for (const match of matches) {
    const raw = match[2];
    if (!raw || raw.startsWith('data:') || raw.startsWith('#') || /^(https?:)?\/\//i.test(raw)) {
      continue;
    }
    replacements.set(raw, await toDataUri(raw));
  }
  return css.replace(/url\((['"]?)([^)'"]+)\1\)/g, (full, _quote, raw) => {
    const replacement = replacements.get(raw);
    return replacement ? `url("${replacement}")` : full;
  });
}

export async function readScheduleDoc({ dataDir, dbPath } = {}) {
  const resolvedDataDir = path.resolve(dataDir || defaultDataDir());
  const storage = createSqliteStorage({
    dataDir: resolvedDataDir,
    dbPath: resolveDbPath(resolvedDataDir, dbPath),
  });
  try {
    await storage.ensureDirs();
    const loaded = storage.loadCache();
    if (loaded.state !== 'ok' || !loaded.doc) {
      throw new Error(
        `SQLite 中尚无可用排期缓存（${storage.paths.dbPath}，状态 ${loaded.state}）。\n` +
          `请先运行 npm run refresh 生成数据（相同 HOSO_DATA_DIR / HOSO_DB_PATH）。`,
      );
    }
    const doc = structuredClone(loaded.doc);
    if (typeof doc.serverNow !== 'string') {
      doc.serverNow = new Date().toISOString();
    }
    return doc;
  } finally {
    storage.close();
  }
}

export async function renderStandaloneHtml({ doc, buildDir = BUILD_DIR, baseHtml } = {}) {
  let html = baseHtml ?? (await fs.readFile(path.join(buildDir, 'index.html'), 'utf8'));

  // 1) 样式表内联（字体与底纹转成 data URI）
  for (const match of html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g)) {
    const cssFile = path.resolve(buildDir, match[1].replace(/^\.\//, ''));
    const css = await inlineCssUrls(await fs.readFile(cssFile, 'utf8'));
    html = html.replace(match[0], () => `<style>${css}</style>`);
  }

  // 2) 脚本内联：theme-init 保持普通脚本，Vite 入口保持 module
  for (const match of html.matchAll(/<script([^>]*)src="([^"]+)"([^>]*)><\/script>/g)) {
    const srcFile = path.resolve(buildDir, match[2].replace(/^\.\//, ''));
    const code = await fs.readFile(srcFile, 'utf8');
    const isModule = /\btype="module"/.test(match[1] + match[3]);
    const safeCode = code.replace(/<\/script/gi, '<\\/script');
    // 必须用函数式替换：压缩后的 JS 里可能含 `$&`，字符串替换会把它展开成匹配到的脚本标签。
    html = html.replace(
      match[0],
      () => `<script${isModule ? ' type="module"' : ''}>${safeCode}</script>`,
    );
  }

  // 3) favicon 内联
  const iconMatch = html.match(/<link[^>]*rel="icon"[^>]*href="([^"]+)"[^>]*>/);
  if (iconMatch) {
    if (/^data:/.test(iconMatch[1])) {
      // 已经是 data URI，无需处理
    } else {
      const uri = await toDataUri(iconMatch[1].replace(/^\.\//, ''), buildDir);
      html = html.replace(iconMatch[1], () => uri);
    }
  }

  // 4) 标记快照模式并注入数据（必须早于入口脚本）
  html = html.replace('<html', '<html data-standalone="true"');
  const dataScript = `<script id="hoso-standalone-data">window.__HOSO_STANDALONE_DATA__ = ${serializeEmbeddedData(
    doc,
  )};</script>`;
  const moduleIndex = html.indexOf('<script type="module">');
  if (moduleIndex === -1) throw new Error('standalone 产物缺少入口脚本');
  html = html.slice(0, moduleIndex) + dataScript + '\n    ' + html.slice(moduleIndex);

  // 5) 兜底：不允许残留指向站点根的绝对资源路径
  const leftovers = [...html.matchAll(/(?:src|href)="(\/[^"/][^"]*)"/g)].map((m) => m[1]);
  if (leftovers.length > 0) {
    throw new Error(`仍有未内联的绝对资源路径：${leftovers.join(', ')}`);
  }

  return html;
}

export async function buildStandalone({ dataDir, dbPath, outputFile, buildDir = BUILD_DIR } = {}) {
  const doc = await readScheduleDoc({ dataDir, dbPath });
  const html = await renderStandaloneHtml({ doc, buildDir });
  const output = outputFile ? path.resolve(outputFile) : standaloneFilePath(ROOT);
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, html, 'utf8');
  const stat = await fs.stat(output);
  return { output, html, bytes: stat.size, count: doc.items.length };
}

async function main(argv) {
  const args = parseCliArgs(argv);
  const result = await buildStandalone({
    dataDir: args.dataDir ? path.resolve(args.dataDir) : undefined,
    dbPath: args.dbPath ?? undefined,
    outputFile: args.output ?? undefined,
  });
  console.log(
    `已生成：${result.output}\n条目：${result.count}\n大小：${(result.bytes / 1024 / 1024).toFixed(2)} MB`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
  });
}
