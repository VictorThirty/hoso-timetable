/**
 * 本地中文标题库（server/data/titles-zh.json）的解析、加载与非中文标题收集。
 *
 * - parseTitleLibrary(raw)：校验 { version: 1, entries: { [mediaId]: { title, source, sourceUrl } } }；
 *   非法条目跳过并记录含 mediaId 与原因的 errors。
 *   - mediaId 键必须匹配 /^\d+$/；title 非空、含汉字且不得含日文假名（防日文原文）；
 *   - source 必须在 DESCRIPTION_SOURCES 中；
 *   - source === 'self' 时 sourceUrl 必须为 null/缺省并归一为 null；其余来源必须为合法 http(s) URL。
 * - loadTitleEntries(filePath)：每次调用重新读盘，永不抛错；文件缺失/损坏/版本不符返回 {}，
 *   部分非法条目被丢弃、合法条目照常返回。
 * - isNonChineseTitle(title)：title 不含汉字或含日文假名（含「日文汉字 + 假名」混排）时视为非中文。
 * - collectNonChineseTitles(doc, entries)：合并 doc.items 与 doc.catalog ?? []，按 mediaId 去重（items 优先）、升序，
 *   返回 isNonChineseTitle 为真且库中无合法条目的作品。
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { DESCRIPTION_SOURCES } from '../../shared/descriptions.js';

export const TITLE_LIBRARY_PATH = fileURLToPath(
  new URL('../data/titles-zh.json', import.meta.url),
);

const MEDIA_ID_RE = /^\d+$/;
const CJK_RE = /[\u4e00-\u9fff]/u;
const KANA_RE = /[\u3040-\u30ff]/u;
const HTTP_URL_RE = /^https?:\/\/[^\s/]\S+$/;

const SOURCE_SET = new Set(DESCRIPTION_SOURCES);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidHttpUrl(value) {
  if (typeof value !== 'string' || !HTTP_URL_RE.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * 解析并校验标题库原始 JSON 对象。
 * @returns {{ entries: Record<string, { title: string; source: string; sourceUrl: string | null }>, errors: string[] }}
 */
export function parseTitleLibrary(raw) {
  const errors = [];
  if (!isPlainObject(raw)) {
    return { entries: {}, errors: ['标题库必须是 JSON 对象'] };
  }
  if (raw.version !== 1) {
    errors.push(`version 必须为 1（实际：${JSON.stringify(raw.version)}）`);
  }
  if (!isPlainObject(raw.entries)) {
    errors.push('entries 必须是对象');
  }
  if (errors.length > 0) return { entries: {}, errors };

  const entries = {};
  for (const [mediaId, value] of Object.entries(raw.entries)) {
    const reasons = [];
    if (!MEDIA_ID_RE.test(mediaId)) {
      reasons.push('mediaId 必须为纯数字字符串');
    }
    if (!isPlainObject(value)) {
      reasons.push('条目必须是对象');
      errors.push(`${mediaId}: ${reasons.join('；')}`);
      continue;
    }

    let title = '';
    if (typeof value.title !== 'string' || value.title.trim() === '') {
      reasons.push('title 不能为空');
    } else {
      title = value.title.trim();
      if (!CJK_RE.test(title)) {
        reasons.push('title 必须包含中文');
      } else if (KANA_RE.test(title)) {
        reasons.push('title 不得包含日文假名');
      }
    }

    const source = value.source;
    const sourceValid = typeof source === 'string' && SOURCE_SET.has(source);
    if (!sourceValid) {
      reasons.push(`source 必须是 ${DESCRIPTION_SOURCES.join('/')} 之一`);
    }

    let sourceUrl = null;
    if (sourceValid && source === 'self') {
      if (value.sourceUrl !== undefined && value.sourceUrl !== null) {
        reasons.push('source 为 self 时 sourceUrl 必须为 null');
      } else {
        sourceUrl = null;
      }
    } else if (sourceValid) {
      if (isValidHttpUrl(value.sourceUrl)) {
        sourceUrl = value.sourceUrl;
      } else {
        reasons.push('sourceUrl 必须是合法的 http(s) URL');
      }
    } else if (value.sourceUrl !== undefined && value.sourceUrl !== null && !isValidHttpUrl(value.sourceUrl)) {
      // source 本身非法时顺带校验 URL，便于一次暴露全部问题
      reasons.push('sourceUrl 必须是合法的 http(s) URL');
    }

    if (reasons.length > 0) {
      errors.push(`${mediaId}: ${reasons.join('；')}`);
      continue;
    }
    entries[mediaId] = { title, source, sourceUrl };
  }

  return { entries, errors };
}

/**
 * 读取标题库文件并返回合法条目映射；任何异常（缺失、权限、坏 JSON、版本不符）都返回 {}。
 * 每次调用都会重新读盘，便于刷新时感知标题库更新。
 */
export function loadTitleEntries(filePath = TITLE_LIBRARY_PATH) {
  try {
    const text = readFileSync(filePath, 'utf8');
    const raw = JSON.parse(text.replace(/^\uFEFF/, ''));
    const { entries } = parseTitleLibrary(raw);
    return entries;
  } catch {
    return {};
  }
}

/**
 * 判断标题是否仍非中文：不含汉字，或含平假名/片假名（日文汉字与假名混排也算日文标题）。
 */
export function isNonChineseTitle(title) {
  return typeof title !== 'string' || !CJK_RE.test(title) || KANA_RE.test(title);
}

/**
 * 收集当季目录（items 与 catalog ?? []，按 mediaId 去重、items 优先）中仍是日文/非中文标题、
 * 且库中无合法条目的作品（待补译）。
 * 按 mediaId 升序；title / titleNative / titleRomaji / titleEnglish 原样带出供翻译参考。
 */
export function collectNonChineseTitles(doc, entries) {
  const items = isPlainObject(doc) && Array.isArray(doc.items) ? doc.items : [];
  const catalog = isPlainObject(doc) && Array.isArray(doc.catalog) ? doc.catalog : [];
  const library = isPlainObject(entries) ? entries : {};
  const seen = new Set();
  const missing = [];
  for (const item of [...items, ...catalog]) {
    if (!isPlainObject(item) || !Number.isInteger(item.mediaId) || item.mediaId <= 0) continue;
    const mediaId = item.mediaId;
    if (seen.has(mediaId)) continue;
    seen.add(mediaId);

    const title = typeof item.title === 'string' ? item.title : '';
    if (!isNonChineseTitle(title)) continue;
    const entry = library[String(mediaId)];
    const hasChineseTitle =
      isPlainObject(entry) &&
      typeof entry.title === 'string' &&
      !isNonChineseTitle(entry.title);
    if (hasChineseTitle) continue;

    missing.push({
      mediaId,
      title,
      titleNative: typeof item.titleNative === 'string' ? item.titleNative : '',
      titleRomaji: typeof item.titleRomaji === 'string' ? item.titleRomaji : '',
      titleEnglish: typeof item.titleEnglish === 'string' ? item.titleEnglish : '',
    });
  }
  missing.sort((a, b) => a.mediaId - b.mediaId);
  return missing;
}
