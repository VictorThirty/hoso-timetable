import test from 'node:test';
import assert from 'node:assert/strict';

import * as sharedTime from '../../shared/time.js';
import * as serverTime from '../lib/time.js';
import {
  BEIJING_TZ,
  AUTO_REFRESH_TIME,
  MAX_AUTO_ATTEMPTS,
  getBeijingParts,
  getWeekStartDate,
  getBeijingWeekday,
  getWeekInfo,
  getLatestBoundaryMs,
  getNextRefreshAt,
  isBoundarySatisfied,
  computeIsStale,
  getTargetKey,
  secondsToBeijingSlot,
  formatBeijingDateTime,
  getAutoBackoffAt,
} from '../../shared/time.js';

test('常量固定为北京时间与 04:00，自动退避上限 5', () => {
  assert.equal(BEIJING_TZ, 'Asia/Shanghai');
  assert.equal(AUTO_REFRESH_TIME, '04:00');
  assert.equal(MAX_AUTO_ATTEMPTS, 5);
});

test('getBeijingParts 只按 UTC+8 计算，不受本机时区影响', () => {
  const parts = getBeijingParts(Date.parse('2026-12-19T19:30:45.123+08:00'));
  assert.equal(parts.year, 2026);
  assert.equal(parts.month, 12);
  assert.equal(parts.day, 19);
  assert.equal(parts.hour, 19);
  assert.equal(parts.minute, 30);
  assert.equal(parts.second, 45);
  assert.equal(parts.millisecond, 123);
  assert.equal(parts.weekday, 6);
  assert.equal(parts.date, '2026-12-19');
  assert.equal(parts.time, '19:30');
  assert.equal(parts.timeWithSeconds, '19:30:45');

  // UTC 2026-12-20T16:00:00Z 在北京时间已是周一 00:00
  const monday = getBeijingParts(Date.parse('2026-12-20T16:00:00.000Z'));
  assert.deepEqual(
    [monday.date, monday.time, monday.timeWithSeconds, monday.weekday],
    ['2026-12-21', '00:00', '00:00:00', 1],
  );

  // 纽约时间周六 23:30 = UTC 周日 04:30 = 北京时间周日 12:30
  const nyEvening = getBeijingParts(Date.parse('2026-12-19T23:30:00-05:00'));
  assert.deepEqual([nyEvening.date, nyEvening.time, nyEvening.weekday], ['2026-12-20', '12:30', 7]);

  // 跨年瞬间
  const newYear = getBeijingParts(Date.parse('2026-12-31T16:00:00.000Z'));
  assert.deepEqual([newYear.date, newYear.time, newYear.weekday], ['2027-01-01', '00:00', 5]);
});

test('getWeekStartDate / getBeijingWeekday 覆盖一整周与边界', () => {
  const expectWeekdays = [1, 2, 3, 4, 5, 6, 7];
  const expectDates = [
    '2026-12-14',
    '2026-12-15',
    '2026-12-16',
    '2026-12-17',
    '2026-12-18',
    '2026-12-19',
    '2026-12-20',
  ];
  expectWeekdays.forEach((weekday, index) => {
    const noon = Date.parse(`${expectDates[index]}T12:00:00+08:00`);
    assert.equal(getBeijingWeekday(noon), weekday);
    assert.equal(getWeekStartDate(noon), '2026-12-14');
  });

  // 周日 23:59:59.999 仍属于上一周；周一 00:00:00.000 立即切到新周
  assert.equal(getWeekStartDate(Date.parse('2026-12-20T23:59:59.999+08:00')), '2026-12-14');
  assert.equal(getWeekStartDate(Date.parse('2026-12-21T00:00:00.000+08:00')), '2026-12-21');
  assert.equal(getBeijingWeekday(Date.parse('2026-12-21T00:00:00.000+08:00')), 1);
});

test('周日 23:59 → 周一 03:59 边界满足但周不一致即 stale', () => {
  const sun = Date.parse('2026-12-20T23:59:00+08:00');
  const sunWeek = getWeekInfo(sun);
  assert.equal(sunWeek.weekStartDate, '2026-12-14');
  assert.equal(sunWeek.weekEndDate, '2026-12-20');
  assert.equal(getLatestBoundaryMs(sun), Date.parse('2026-12-20T04:00:00+08:00'));
  assert.equal(getNextRefreshAt(sun), Date.parse('2026-12-21T04:00:00+08:00'));
  const sunCache = { weekStartDate: '2026-12-14', generatedAt: '2026-12-19T20:00:00.000Z' };
  assert.equal(computeIsStale(sunCache, sun), false);
  assert.equal(isBoundarySatisfied(Date.parse(sunCache.generatedAt), sun), true);
  assert.equal(getTargetKey(sunCache, sun), '2026-12-14|boundary:2026-12-19T20:00:00.000Z');

  const mon = Date.parse('2026-12-21T03:59:00+08:00');
  assert.equal(getWeekInfo(mon).weekStartDate, '2026-12-21');
  assert.equal(computeIsStale({weekStartDate:'2026-12-14',generatedAt:'2026-12-20T04:00:00+08:00'}, mon), true);
});

test('周一 00:00 边界满足但缓存仍是旧周：stale=true、targetKey 为 week-switch', () => {
  const monMidnight = Date.parse('2026-12-21T00:00:00.000+08:00');
  const week = getWeekInfo(monMidnight);
  assert.equal(week.weekStartDate, '2026-12-21');
  assert.equal(week.weekEndDate, '2026-12-27');
  const oldCache = { weekStartDate: '2026-12-14', generatedAt: '2026-12-19T20:00:00.000Z' };
  assert.equal(getLatestBoundaryMs(monMidnight), Date.parse('2026-12-20T04:00:00+08:00'));
  assert.equal(getNextRefreshAt(monMidnight), Date.parse('2026-12-21T04:00:00+08:00'));
  assert.equal(isBoundarySatisfied(Date.parse(oldCache.generatedAt), monMidnight), true);
  assert.equal(computeIsStale(oldCache, monMidnight), true);
  assert.equal(getTargetKey(oldCache, monMidnight), '2026-12-21|week-switch');

  // 周一 04:00 成功生成的新周缓存：不再 stale，且 04:00 边界已满足
  const newCache = { weekStartDate: '2026-12-21', generatedAt: '2026-12-20T20:00:00.000Z' };
  assert.equal(computeIsStale(newCache, monMidnight), false);
  assert.equal(getTargetKey(newCache, monMidnight), '2026-12-21|boundary:2026-12-19T20:00:00.000Z');
});

test('getWeekInfo 结构完整：epoch/ms、weekDays、ISO 周与单季标签', () => {
  const now = Date.parse('2026-12-19T19:00:00+08:00');
  const w = getWeekInfo(now);
  assert.equal(w.weekStartDate, '2026-12-14');
  assert.equal(w.weekEndDate, '2026-12-20');
  assert.equal(w.weekStartMs, Date.parse('2026-12-14T00:00:00+08:00'));
  assert.equal(w.weekEndMs, Date.parse('2026-12-21T00:00:00+08:00'));
  assert.equal(w.weekStartEpoch, Date.parse('2026-12-14T00:00:00+08:00') / 1000);
  assert.equal(w.weekEndEpoch, Date.parse('2026-12-21T00:00:00+08:00') / 1000);
  assert.equal(w.weekEndEpoch - w.weekStartEpoch, 7 * 86400);
  assert.equal(w.weekEndMs - w.weekStartMs, 7 * 86400000);
  assert.ok(Number.isInteger(w.weekStartEpoch) && Number.isInteger(w.weekEndEpoch));
  assert.equal(w.isoWeekYear, 2026);
  assert.equal(w.weekNumber, 51);
  assert.deepEqual(w.seasons, [{ season: 'FALL', seasonYear: 2026 }]);
  assert.equal(w.seasonLabel, '2026 秋');
  assert.equal(w.seasonLabelEn, 'FALL 2026');

  assert.equal(w.weekDays.length, 7);
  assert.deepEqual(w.weekDays[0], {
    weekday: 1,
    en: 'MON',
    zh: '周一',
    short: '一',
    date: '2026-12-14',
    label: '12.14',
  });
  assert.deepEqual(w.weekDays[5], {
    weekday: 6,
    en: 'SAT',
    zh: '周六',
    short: '六',
    date: '2026-12-19',
    label: '12.19',
  });
  assert.deepEqual(w.weekDays[6], {
    weekday: 7,
    en: 'SUN',
    zh: '周日',
    short: '日',
    date: '2026-12-20',
    label: '12.20',
  });
  assert.deepEqual(w.weekDays.map((d) => d.weekday), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(w.weekDays.map((d) => d.en), ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']);
  assert.deepEqual(w.weekDays.map((d) => d.zh), [
    '周一',
    '周二',
    '周三',
    '周四',
    '周五',
    '周六',
    '周日',
  ]);
  assert.deepEqual(w.weekDays.map((d) => d.short), ['一', '二', '三', '四', '五', '六', '日']);
  assert.deepEqual(w.weekDays.map((d) => d.date), [
    '2026-12-14',
    '2026-12-15',
    '2026-12-16',
    '2026-12-17',
    '2026-12-18',
    '2026-12-19',
    '2026-12-20',
  ]);
  assert.deepEqual(w.weekDays.map((d) => d.label), [
    '12.14',
    '12.15',
    '12.16',
    '12.17',
    '12.18',
    '12.19',
    '12.20',
  ]);
});

test('周四 23:59:59.999 至周五 00:00 同一周，仍为 2026-W53 与两季', () => {
  for (const iso of ['2026-12-31T23:59:59.999+08:00', '2027-01-01T00:00:00+08:00']) {
    const w = getWeekInfo(Date.parse(iso));
    assert.equal(w.weekStartDate, '2026-12-28');
    assert.equal(w.weekEndDate, '2027-01-03');
    assert.equal(w.isoWeekYear, 2026);
    assert.equal(w.weekNumber, 53);
    assert.deepEqual(w.seasons, [
      { season: 'FALL', seasonYear: 2026 },
      { season: 'WINTER', seasonYear: 2027 },
    ]);
    assert.equal(w.seasonLabel, '2026 秋 → 2027 冬');
    assert.equal(w.seasonLabelEn, 'FALL 2026 → WINTER 2027');
    assert.equal(w.weekStartMs, Date.parse('2026-12-28T00:00:00+08:00'));
    assert.equal(w.weekEndMs, Date.parse('2027-01-04T00:00:00+08:00'));
    assert.equal(w.weekStartEpoch, Date.parse('2026-12-28T00:00:00+08:00') / 1000);
    assert.equal(w.weekEndEpoch, Date.parse('2027-01-04T00:00:00+08:00') / 1000);
    assert.equal(w.weekDays[0].date, '2026-12-28');
    assert.equal(w.weekDays[6].date, '2027-01-03');
    assert.deepEqual(w.weekDays.map((d) => d.label), [
      '12.28',
      '12.29',
      '12.30',
      '12.31',
      '01.01',
      '01.02',
      '01.03',
    ]);
  }
  // 12.31 是周四、01.01 是周五；跨午夜不触发周切换
  assert.equal(getBeijingWeekday(Date.parse('2026-12-31T23:59:59.999+08:00')), 4);
  assert.equal(getBeijingWeekday(Date.parse('2027-01-01T00:00:00+08:00')), 5);
  assert.equal(
    getTargetKey(
      { weekStartDate: '2026-12-28', generatedAt: '2026-12-30T20:00:00.000Z' },
      Date.parse('2026-12-31T23:59:59.999+08:00'),
    ),
    '2026-12-28|boundary:2026-12-30T20:00:00.000Z',
  );
  assert.equal(
    getTargetKey(
      { weekStartDate: '2026-12-28', generatedAt: '2026-12-30T20:00:00.000Z' },
      Date.parse('2027-01-01T00:00:00+08:00'),
    ),
    '2026-12-28|boundary:2026-12-30T20:00:00.000Z',
  );
});

test('2027-01-04 周一 00:00 为 2027-W01 / WINTER 2027', () => {
  const w = getWeekInfo(Date.parse('2027-01-04T00:00:00+08:00'));
  assert.equal(w.weekStartDate, '2027-01-04');
  assert.equal(w.weekEndDate, '2027-01-10');
  assert.equal(w.isoWeekYear, 2027);
  assert.equal(w.weekNumber, 1);
  assert.deepEqual(w.seasons, [{ season: 'WINTER', seasonYear: 2027 }]);
  assert.equal(w.seasonLabel, '2027 冬');
  assert.equal(w.seasonLabelEn, 'WINTER 2027');
  assert.equal(w.weekStartMs, Date.parse('2027-01-03T16:00:00.000Z'));

  const sunday = getWeekInfo(Date.parse('2027-01-10T23:59:59.999+08:00'));
  assert.equal(sunday.weekStartDate, '2027-01-04');
  assert.equal(sunday.isoWeekYear, 2027);
  assert.equal(sunday.weekNumber, 1);

  // 跨 3/4 季度边界的周：WINTER → SPRING
  const springBridge = getWeekInfo(Date.parse('2027-03-31T12:00:00+08:00'));
  assert.equal(springBridge.weekStartDate, '2027-03-29');
  assert.deepEqual(springBridge.seasons, [
    { season: 'WINTER', seasonYear: 2027 },
    { season: 'SPRING', seasonYear: 2027 },
  ]);
  assert.equal(springBridge.seasonLabel, '2027 冬 → 2027 春');
  assert.equal(springBridge.seasonLabelEn, 'WINTER 2027 → SPRING 2027');

  const springOnly = getWeekInfo(Date.parse('2027-04-05T00:00:00+08:00'));
  assert.deepEqual(springOnly.seasons, [{ season: 'SPRING', seasonYear: 2027 }]);
  assert.equal(springOnly.seasonLabel, '2027 春');
  assert.equal(springOnly.weekNumber, 14);
});

test('04:00 整点与 23:59:59.999 的 nextRefreshAt 严格晚于 now', () => {
  assert.equal(new Date(getNextRefreshAt(Date.parse('2026-12-21T04:00:00.000+08:00'))).toISOString(), '2026-12-21T20:00:00.000Z');
  assert.equal(new Date(getNextRefreshAt(Date.parse('2026-12-21T03:59:59.999+08:00'))).toISOString(), '2026-12-20T20:00:00.000Z');
  assert.equal(isBoundarySatisfied(Date.parse('2026-12-21T04:00:00+08:00'), Date.parse('2026-12-21T04:00:00+08:00')), true);

  const justAfterBoundary = Date.parse('2026-12-21T04:00:00.001+08:00');
  assert.equal(new Date(getNextRefreshAt(justAfterBoundary)).toISOString(), '2026-12-21T20:00:00.000Z');
  assert.equal(getLatestBoundaryMs(justAfterBoundary), Date.parse('2026-12-21T04:00:00.000+08:00'));

  const lateNight = Date.parse('2026-12-21T23:59:59.999+08:00');
  assert.equal(new Date(getNextRefreshAt(lateNight)).toISOString(), '2026-12-21T20:00:00.000Z');
  assert.equal(getLatestBoundaryMs(lateNight), Date.parse('2026-12-21T04:00:00.000+08:00'));

  const samples = [
    '2026-12-20T03:59:59.999+08:00',
    '2026-12-20T04:00:00.000+08:00',
    '2026-12-20T04:00:00.001+08:00',
    '2026-12-20T15:59:59.999+08:00',
    '2026-12-20T16:00:00.000+08:00',
    '2026-12-21T00:00:00.000+08:00',
    '2026-12-31T23:59:59.999+08:00',
    '2027-01-01T00:00:00.000+08:00',
  ];
  for (const iso of samples) {
    const now = Date.parse(iso);
    const next = getNextRefreshAt(now);
    assert.ok(next > now, `nextRefreshAt 必须严格晚于 ${iso}`);
    assert.ok(next - now <= 24 * 3600 * 1000, `nextRefreshAt 不超过 24h：${iso}`);
    assert.equal(getBeijingParts(next).time, '04:00');
    assert.equal(getBeijingParts(next).minute, 0);
    assert.equal(getBeijingParts(next).second, 0);
    assert.ok(getLatestBoundaryMs(now) <= now);
    assert.equal(getNextRefreshAt(getNextRefreshAt(now)), next + 24 * 3600 * 1000);
  }

  // 恰好 04:00 时缓存视为满足边界；提前 1ms 生成的缓存不满足
  const at0400 = Date.parse('2026-12-21T04:00:00.000+08:00');
  assert.equal(isBoundarySatisfied(at0400 - 1, at0400), false);
  assert.equal(isBoundarySatisfied(at0400, at0400), true);
  assert.equal(isBoundarySatisfied(Number.NaN, at0400), false);

  // 04:00 之后旧缓存不再满足边界（同周内也需要刷新）
  const at0401 = Date.parse('2026-12-21T04:00:00.001+08:00');
  assert.equal(isBoundarySatisfied(at0400 - 1, at0401), false);
});

test('边界时刻矩阵：各输入对应的周、最近 04:00 边界、nextRefreshAt 与判定', () => {
  const rows = [
    {
      iso: '2026-12-20T23:59:00+08:00',
      weekStart: '2026-12-14',
      boundary: '2026-12-20T04:00:00+08:00',
      next: '2026-12-21T04:00:00+08:00',
    },
    {
      iso: '2026-12-21T00:00:00+08:00',
      weekStart: '2026-12-21',
      boundary: '2026-12-20T04:00:00+08:00',
      next: '2026-12-21T04:00:00+08:00',
    },
    {
      iso: '2026-12-21T03:59:00+08:00',
      weekStart: '2026-12-21',
      boundary: '2026-12-20T04:00:00+08:00',
      next: '2026-12-21T04:00:00+08:00',
    },
    {
      iso: '2026-12-21T04:00:00+08:00',
      weekStart: '2026-12-21',
      boundary: '2026-12-21T04:00:00+08:00',
      next: '2026-12-22T04:00:00+08:00',
    },
    {
      iso: '2026-12-31T23:59:00+08:00',
      weekStart: '2026-12-28',
      boundary: '2026-12-31T04:00:00+08:00',
      next: '2027-01-01T04:00:00+08:00',
    },
    {
      iso: '2027-01-01T00:00:00+08:00',
      weekStart: '2026-12-28',
      boundary: '2026-12-31T04:00:00+08:00',
      next: '2027-01-01T04:00:00+08:00',
    },
    {
      iso: '2027-01-04T00:00:00+08:00',
      weekStart: '2027-01-04',
      boundary: '2027-01-03T04:00:00+08:00',
      next: '2027-01-04T04:00:00+08:00',
    },
  ];
  for (const row of rows) {
    const now = Date.parse(row.iso);
    assert.equal(getWeekInfo(now).weekStartDate, row.weekStart, row.iso);
    assert.equal(getLatestBoundaryMs(now), Date.parse(row.boundary), row.iso);
    assert.equal(getNextRefreshAt(now), Date.parse(row.next), row.iso);
  }
});

test('isBoundarySatisfied / computeIsStale 的边界与缺失输入', () => {
  const now = Date.parse('2026-12-21T12:00:00+08:00'); // 最近边界 12-21 04:00
  const boundary = Date.parse('2026-12-21T04:00:00+08:00');
  assert.equal(isBoundarySatisfied(boundary, now), true);
  assert.equal(isBoundarySatisfied(boundary + 1, now), true);
  assert.equal(isBoundarySatisfied(boundary - 1, now), false);
  assert.equal(isBoundarySatisfied(null, now), false);
  assert.equal(isBoundarySatisfied(undefined, now), false);

  assert.equal(computeIsStale(null, now), true);
  assert.equal(computeIsStale(undefined, now), true);
  assert.equal(computeIsStale({}, now), true);
  assert.equal(computeIsStale({ weekStartDate: null, generatedAt: null }, now), true);
  assert.equal(computeIsStale({ weekStartDate: '2026-12-21' }, now), false);
  assert.equal(computeIsStale({ weekStartDate: '2026-12-20' }, now), true);
  // 同周内旧边界不算 stale（由 isBoundarySatisfied 另行判定）
  assert.equal(
    computeIsStale({ weekStartDate: '2026-12-21', generatedAt: '2026-12-20T04:00:00+08:00' }, now),
    false,
  );
});

test('targetKey 区分周切换、04:00 边界与缓存就绪', () => {
  assert.equal(getTargetKey(null, Date.parse('2026-12-21T04:00:00+08:00')), '2026-12-21|week-switch');
  assert.equal(getTargetKey({weekStartDate:'2026-12-21',generatedAt:'2026-12-20T04:00:00+08:00'}, Date.parse('2026-12-21T04:00:00+08:00')), '2026-12-21|boundary:2026-12-20T20:00:00.000Z');

  const now = Date.parse('2026-12-21T04:00:00+08:00');
  assert.equal(getTargetKey(undefined, now), '2026-12-21|week-switch');
  assert.equal(
    getTargetKey({ weekStartDate: '2026-12-14', generatedAt: '2026-12-20T04:00:00+08:00' }, now),
    '2026-12-21|week-switch',
  );
  // 同一周内，跨过 04:00 后最近的边界变化 → targetKey 变化
  const meta = { weekStartDate: '2026-12-21', generatedAt: '2026-12-20T20:00:00.000Z' };
  const before = getTargetKey(meta, Date.parse('2026-12-22T03:59:59.999+08:00'));
  const after = getTargetKey(meta, Date.parse('2026-12-22T04:00:00.000+08:00'));
  assert.equal(before, '2026-12-21|boundary:2026-12-20T20:00:00.000Z');
  assert.equal(after, '2026-12-21|boundary:2026-12-21T20:00:00.000Z');
  assert.notEqual(before, after);
  // 同一周同一 04:00 区间内稳定
  assert.equal(
    getTargetKey(meta, Date.parse('2026-12-21T04:00:00.000+08:00')),
    getTargetKey(meta, Date.parse('2026-12-21T23:59:59.999+08:00')),
  );
});

test('自动退避 5 次表', () => {
  const now = Date.parse('2026-12-21T04:00:00+08:00');
  assert.equal(getAutoBackoffAt(1, now), now + 2 * 60_000);
  assert.equal(getAutoBackoffAt(2, now), now + 15 * 60_000);
  assert.equal(getAutoBackoffAt(3, now), now + 60 * 60_000);
  assert.equal(getAutoBackoffAt(4, now), now + 4 * 60 * 60_000);
  assert.equal(getAutoBackoffAt(5, now), null);
  assert.equal(getAutoBackoffAt(0, now), null);
  assert.equal(getAutoBackoffAt(6, now), null);
  assert.equal(getAutoBackoffAt(-1, now), null);
  assert.equal(getAutoBackoffAt(null, now), null);
  assert.equal(getAutoBackoffAt(2.5, now), null);
  assert.equal(getAutoBackoffAt('1', now), null);
});

test('secondsToBeijingSlot 与 formatBeijingDateTime 按北京时间输出', () => {
  const epochSec = Date.parse('2026-12-19T19:30:00+08:00') / 1000;
  assert.deepEqual(secondsToBeijingSlot(epochSec), {
    weekday: 6,
    date: '2026-12-19',
    time: '19:30',
    label: '周六 12.19',
  });

  // UTC 2026-12-20T16:00:00Z → 周一 2026-12-21 00:00
  assert.deepEqual(secondsToBeijingSlot(Date.parse('2026-12-20T16:00:00.000Z') / 1000), {
    weekday: 1,
    date: '2026-12-21',
    time: '00:00',
    label: '周一 12.21',
  });
  // 23:59:59 不向下一秒取整
  assert.equal(
    secondsToBeijingSlot(Date.parse('2026-12-20T23:59:59+08:00') / 1000).time,
    '23:59',
  );
  // 周日 23:59:59 → 周一 00:00 跨周
  assert.equal(secondsToBeijingSlot(Date.parse('2026-12-20T23:59:59+08:00') / 1000).weekday, 7);
  assert.equal(secondsToBeijingSlot(Date.parse('2026-12-21T00:00:00+08:00') / 1000).weekday, 1);

  assert.equal(formatBeijingDateTime(Date.parse('2026-12-19T19:30:00+08:00')), '2026.12.19 19:30');
  assert.equal(formatBeijingDateTime('2026-12-19T11:30:00.000Z'), '2026.12.19 19:30');
  assert.equal(formatBeijingDateTime('2026-12-19T16:05:00.000Z'), '2026.12.20 00:05');
  assert.equal(formatBeijingDateTime(Date.parse('2026-12-19T09:05:00+08:00')), '2026.12.19 09:05');
  assert.equal(formatBeijingDateTime('not-a-date'), '');
  assert.equal(formatBeijingDateTime(null), '');
});

test('server/lib/time.js 仅重导出 shared/time.js 的全部接口', () => {
  assert.deepEqual(Object.keys(serverTime).sort(), Object.keys(sharedTime).sort());
  assert.equal(serverTime.getWeekInfo, sharedTime.getWeekInfo);
  assert.equal(serverTime.BEIJING_TZ, 'Asia/Shanghai');
  assert.equal(serverTime.AUTO_REFRESH_TIME, '04:00');
  assert.equal(serverTime.MAX_AUTO_ATTEMPTS, 5);
  assert.deepEqual(
    serverTime.getWeekInfo(Date.parse('2026-12-19T19:00:00+08:00')),
    getWeekInfo(Date.parse('2026-12-19T19:00:00+08:00')),
  );
});
