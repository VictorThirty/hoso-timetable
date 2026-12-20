/**
 * 单文件离线快照：把一份排期镶进可执行 HTML，双击即可查看。
 *
 * 生成脚本 scripts/build-standalone.mjs 会写入带标记的 data script；后台刷新成功后
 * 由 runtime 注入的回调调用 updateStandaloneSnapshot，只替换标记之间的 JSON，
 * 不重建整页，也不触碰正在运行的 dist/。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { atomicWriteFile } from './atomic-file.js';

export const STANDALONE_FILE_NAME = '番剧时间表.html';
export const DATA_BEGIN = '/*__HOSO_DATA_BEGIN__*/';
export const DATA_END = '/*__HOSO_DATA_END__*/';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** JSON 里的 `<` 必须转义，避免数据中出现 `</script>` 提前闭合脚本标签。 */
export function serializeEmbeddedData(doc) {
  const json = JSON.stringify(doc).replace(/</g, '\\u003c');
  return `${DATA_BEGIN}${json}${DATA_END}`;
}

/** 替换已有 HTML 中的数据块；找不到标记时抛错，绝不静默产出坏文件。 */
export function replaceEmbeddedData(html, doc) {
  if (typeof html !== 'string') throw new TypeError('replaceEmbeddedData 需要 HTML 字符串');
  const pattern = new RegExp(`${escapeRegExp(DATA_BEGIN)}[\\s\\S]*?${escapeRegExp(DATA_END)}`);
  if (!pattern.test(html)) {
    throw new Error('单文件 HTML 缺少数据标记，无法更新快照。');
  }
  return html.replace(pattern, serializeEmbeddedData(doc));
}

export function standaloneFilePath(root = PROJECT_ROOT) {
  return path.join(root, STANDALONE_FILE_NAME);
}

/**
 * 更新已生成的单文件快照。文件不存在时返回 missing（不报错），
 * 数据未变化时返回 unchanged，其它情况原子写入并返回 updated。
 */
export async function updateStandaloneSnapshot(doc, { root = PROJECT_ROOT } = {}) {
  const file = standaloneFilePath(root);
  let html;
  try {
    html = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { updated: false, reason: 'missing', path: file };
    throw error;
  }
  // 刷新回调传入的是原始缓存 doc（不带 serverNow）。前端把它当作 ScheduleResponse
  // 校验，缺 serverNow 会导致整份快照被判无效、离线页显示“没有数据”。
  // 用 meta.generatedAt 作为值，保证同一份缓存重复写入幂等。
  if (typeof doc.serverNow !== 'string') {
    doc = { ...doc, serverNow: doc?.meta?.generatedAt ?? new Date().toISOString() };
  }
  const next = replaceEmbeddedData(html, doc);
  if (next === html) return { updated: false, reason: 'unchanged', path: file };
  await atomicWriteFile(file, next);
  return { updated: true, reason: 'updated', path: file };
}
