/**
 * schedule.json 的 Ajv（JSON Schema 2020-12）校验与跨字段不变量。
 *
 * - validateScheduleDoc：只校验存储文档形状 `{schemaVersion:1, meta, items, catalog?}`；运行期字段
 *   （meta.isStale 等、顶层 serverNow）属于 API 响应信封，不属于存储契约，会被拒绝。
 * - assertScheduleInvariants：校验可回算规则（计数、排序/去重、周窗口、北京时间派生字段、
 *   周/季/ISO 周/周日期与标签的一致性）；返回错误信息数组，空数组表示通过。
 */

import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';

import {
  AUTO_REFRESH_TIME,
  BEIJING_TZ,
  getWeekInfo,
  secondsToBeijingSlot,
} from '../../shared/time.js';
import { sortItems } from '../../shared/airing.js';

const schema = JSON.parse(
  readFileSync(new URL('../../shared/schedule.schema.json', import.meta.url), 'utf8'),
);

const ajv = new Ajv2020({
  allErrors: true,
  validateFormats: false,
  strict: true,
  allowUnionTypes: true,
});
const validate = ajv.compile(schema);

function formatAjvError(error) {
  const path = error.instancePath || '/';
  let message = error.message || '不符合契约';
  if (error.keyword === 'additionalProperties' && error.params?.additionalProperty) {
    message += ` (${error.params.additionalProperty})`;
  }
  return `${path} ${message}`;
}

export function validateScheduleDoc(doc) {
  let ok = false;
  try {
    ok = Boolean(validate(doc));
  } catch (error) {
    return { ok: false, errors: [`/ ${error?.message ?? '校验异常'}`] };
  }
  if (ok) return { ok: true, errors: [] };
  const errors = (validate.errors ?? []).map(formatAjvError);
  return { ok: false, errors };
}

const WEEK_DAY_KEYS = ['weekday', 'en', 'zh', 'short', 'date', 'label'];
const DAY_MS = 24 * 60 * 60 * 1000;

function weekDaysEqual(actual, expected) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    const a = actual[i];
    const e = expected[i];
    if (!a || typeof a !== 'object') return false;
    for (const key of WEEK_DAY_KEYS) {
      if (a[key] !== e[key]) return false;
    }
  }
  return true;
}

function seasonsEqual(actual, expected) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    const a = actual[i];
    const e = expected[i];
    if (!a || typeof a !== 'object') return false;
    if (a.season !== e.season || a.seasonYear !== e.seasonYear) return false;
  }
  return true;
}

export function assertScheduleInvariants(doc) {
  const errors = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return ['文档必须是对象'];
  }
  const { meta, items } = doc;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    errors.push('缺少 meta 对象');
  }
  if (!Array.isArray(items)) {
    errors.push('缺少 items 数组');
  }
  if (errors.length > 0) return errors;

  // 计数基础字段
  for (const key of ['seasonTotal', 'weekTotal', 'weekMediaTotal']) {
    if (!Number.isInteger(meta[key]) || meta[key] < 0) {
      errors.push(`meta.${key} 必须为非负整数`);
    }
  }
  if (meta.refreshTimezone !== BEIJING_TZ) {
    errors.push(`meta.refreshTimezone 必须为 ${BEIJING_TZ}`);
  }
  if (meta.autoRefreshTime !== AUTO_REFRESH_TIME) {
    errors.push(`meta.autoRefreshTime 必须为 ${AUTO_REFRESH_TIME}`);
  }

  // 周窗口、周日期、周/季标签与 ISO 周从 weekStart 重算
  const weekStartMs = Date.parse(meta.weekStart);
  const weekEndMs = Date.parse(meta.weekEnd);
  let weekStartEpoch = Number.NaN;
  let weekEndEpoch = Number.NaN;
  if (!Number.isFinite(weekStartMs) || !Number.isFinite(weekEndMs)) {
    errors.push('meta.weekStart / meta.weekEnd 必须是有效时间');
  } else {
    if (weekEndMs - weekStartMs !== 7 * DAY_MS) {
      errors.push('meta.weekEnd 必须比 meta.weekStart 晚 7 天');
    }
    weekStartEpoch = Math.floor(weekStartMs / 1000);
    weekEndEpoch = Math.floor(weekEndMs / 1000);
    const expected = getWeekInfo(weekStartMs);
    if (expected.weekStartMs !== weekStartMs) {
      errors.push('meta.weekStart 必须对齐到北京时间周一 00:00');
    }
    if (expected.weekEndMs !== weekEndMs) {
      errors.push('meta.weekEnd 必须等于下周一 00:00（北京时间）');
    }
    if (meta.weekStartDate !== expected.weekStartDate) {
      errors.push('meta.weekStartDate 与 weekStart 不一致');
    }
    if (meta.weekEndDate !== expected.weekEndDate) {
      errors.push('meta.weekEndDate 与 weekEnd 不一致');
    }
    if (meta.isoWeekYear !== expected.isoWeekYear) {
      errors.push('meta.isoWeekYear 与 weekStartDate 的 ISO 周不一致');
    }
    if (meta.weekNumber !== expected.weekNumber) {
      errors.push('meta.weekNumber 与 weekStartDate 的 ISO 周不一致');
    }
    if (meta.seasonLabel !== expected.seasonLabel) {
      errors.push('meta.seasonLabel 与 weekStartDate/weekEndDate 重算结果不一致');
    }
    if (meta.seasonLabelEn !== expected.seasonLabelEn) {
      errors.push('meta.seasonLabelEn 与 weekStartDate/weekEndDate 重算结果不一致');
    }
    if (!Array.isArray(meta.seasons) || meta.seasons.length < 1 || meta.seasons.length > 2) {
      errors.push('meta.seasons 必须包含 1 或 2 项');
    } else if (!seasonsEqual(meta.seasons, expected.seasons)) {
      errors.push('meta.seasons 与 weekStartDate/weekEndDate 所在季度不一致');
    }
    if (!weekDaysEqual(meta.weekDays, expected.weekDays)) {
      errors.push('meta.weekDays 与 weekStart 重算的 7 天不一致');
    }
  }

  // dayCounts 形状
  let dayCountsValid = Array.isArray(meta.dayCounts) && meta.dayCounts.length === 7;
  if (!dayCountsValid) {
    errors.push('meta.dayCounts 必须为 7 项数组');
  } else {
    for (let i = 0; i < 7; i += 1) {
      if (!Number.isInteger(meta.dayCounts[i]) || meta.dayCounts[i] < 0) {
        errors.push(`meta.dayCounts[${i}] 必须为非负整数`);
        dayCountsValid = false;
      }
    }
    if (dayCountsValid) {
      const sum = meta.dayCounts.reduce((acc, n) => acc + n, 0);
      if (sum !== meta.weekTotal) {
        errors.push('meta.dayCounts 之和必须等于 meta.weekTotal');
      }
    }
  }

  if (meta.weekTotal !== items.length) {
    errors.push('meta.weekTotal 必须等于 items.length');
  }

  // 逐项检查
  const seenAiringIds = new Set();
  const mediaIds = new Set();
  const computedDayCounts = [0, 0, 0, 0, 0, 0, 0];

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`items[${i}] 必须是对象`);
      continue;
    }

    if (seenAiringIds.has(item.airingId)) {
      errors.push(`items[${i}].airingId 重复：${String(item.airingId)}`);
    } else {
      seenAiringIds.add(item.airingId);
    }

    if (Number.isInteger(item.mediaId)) mediaIds.add(item.mediaId);

    const airingAt = item.airingAt;
    const airingAtValid = Number.isInteger(airingAt);
    if (!airingAtValid) {
      errors.push(`items[${i}].airingAt 必须为整数秒`);
    }

    if (
      airingAtValid &&
      Number.isFinite(weekStartEpoch) &&
      Number.isFinite(weekEndEpoch) &&
      !(weekStartEpoch <= airingAt && airingAt < weekEndEpoch)
    ) {
      errors.push(`items[${i}].airingAt 超出本周窗口 [weekStartEpoch, weekEndEpoch)`);
    }

    if (airingAtValid) {
      const slot = secondsToBeijingSlot(airingAt);
      if (item.weekday !== slot.weekday) {
        errors.push(`items[${i}].weekday 与 airingAt 的北京时间星期不一致`);
      }
      if (item.date !== slot.date) {
        errors.push(`items[${i}].date 与 airingAt 的北京时间日期不一致`);
      }
      if (item.time !== slot.time) {
        errors.push(`items[${i}].time 与 airingAt 的北京时间时刻不一致`);
      }
      computedDayCounts[slot.weekday - 1] += 1;
    } else if (Number.isInteger(item.weekday) && item.weekday >= 1 && item.weekday <= 7) {
      computedDayCounts[item.weekday - 1] += 1;
    }
  }

  if (dayCountsValid) {
    for (let i = 0; i < 7; i += 1) {
      if (meta.dayCounts[i] !== computedDayCounts[i]) {
        errors.push(`meta.dayCounts[${i}] 与 items 逐项统计不一致`);
        break;
      }
    }
  }

  if (Number.isInteger(meta.weekMediaTotal) && meta.weekMediaTotal !== mediaIds.size) {
    errors.push('meta.weekMediaTotal 必须等于 items 中不同 mediaId 的数量');
  }

  // 当季目录（可选）：mediaId 唯一，条目数不超过 meta.seasonTotal
  if (Object.hasOwn(doc, 'catalog')) {
    if (!Array.isArray(doc.catalog)) {
      errors.push('catalog 必须为数组');
    } else {
      const catalogIds = new Set();
      for (let i = 0; i < doc.catalog.length; i += 1) {
        const entry = doc.catalog[i];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          errors.push(`catalog[${i}] 必须是对象`);
          continue;
        }
        if (catalogIds.has(entry.mediaId)) {
          errors.push(`catalog[${i}].mediaId 重复：${String(entry.mediaId)}`);
        } else {
          catalogIds.add(entry.mediaId);
        }
      }
      if (Number.isInteger(meta.seasonTotal) && doc.catalog.length > meta.seasonTotal) {
        errors.push('meta.seasonTotal 必须不小于 catalog.length');
      }
    }
  }

  // 稳定排序检查（airingAt → mediaId → episode(null 后) → airingId）
  if (items.every((item) => item && typeof item === 'object' && !Array.isArray(item))) {
    const sorted = sortItems(items);
    const outOfOrder = sorted.some((item, index) => item !== items[index]);
    if (outOfOrder) {
      errors.push('items 未按 airingAt → mediaId → episode(null 在后) → airingId 稳定排序');
    }
  }

  return errors;
}
