/**
 * 把 Vite 的 standalone 产物打包成一个可双击打开的 HTML 文件。
 *
 * 前置：npm run build:standalone-core（vite build --mode standalone）
 * 数据：读取 <data-dir>/data/schedule.json（HOSO_DATA_DIR 可覆盖）
 * 产物：项目根目录的 番剧时间表.html（JS/CSS/字体/图标全部内联，无外部依赖）
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { serializeEmbeddedData, standaloneFilePath } from '../server/lib/standalone.js';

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

async function readScheduleDoc() {
  const dataDir = defaultDataDir();
  const file = path.join(dataDir, 'data', 'schedule.json');
  let doc;
  try {
    doc = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    throw new Error(
      `读取排期缓存失败：${file}\n` +
        `请先运行 npm run refresh 生成缓存，或设置 HOSO_DATA_DIR 指向正确的数据目录。\n` +
        `原始错误：${error.message}`,
    );
  }
  if (!doc || !doc.meta || !Array.isArray(doc.items)) {
    throw new Error(`排期缓存格式不正确：${file}`);
  }
  // 缓存文档本身不含 serverNow，由服务端组装响应时补；快照也需要这个字段通过前端校验。
  if (typeof doc.serverNow !== 'string') {
    doc.serverNow = new Date().toISOString();
  }
  return doc;
}

async function main() {
  const doc = await readScheduleDoc();
  let html = await fs.readFile(path.join(BUILD_DIR, 'index.html'), 'utf8');

  // 1) 样式表内联（字体与底纹转成 data URI）
  for (const match of html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g)) {
    const cssFile = path.resolve(BUILD_DIR, match[1].replace(/^\.\//, ''));
    const css = await inlineCssUrls(await fs.readFile(cssFile, 'utf8'));
    html = html.replace(match[0], () => `<style>${css}</style>`);
  }

  // 2) 脚本内联：theme-init 保持普通脚本，Vite 入口保持 module
  for (const match of html.matchAll(/<script([^>]*)src="([^"]+)"([^>]*)><\/script>/g)) {
    const srcFile = path.resolve(BUILD_DIR, match[2].replace(/^\.\//, ''));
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
      const uri = await toDataUri(iconMatch[1].replace(/^\.\//, ''), BUILD_DIR);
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

  const output = standaloneFilePath(ROOT);
  await fs.writeFile(output, html, 'utf8');
  const stat = await fs.stat(output);
  console.log(
    `已生成：${output}\n条目：${doc.items.length}\n大小：${(stat.size / 1024 / 1024).toFixed(2)} MB`,
  );
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
