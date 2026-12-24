/**
 * shared/follows.js 单元测试（离线）：追番 ID 解析/序列化/切换与追番视图派生。
 * 所有函数均为纯函数，不修改输入；时间判定复用 shared/airing.js 的 getAiringStatus。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FOLLOWS_STORAGE_KEY,
  parseFollowIds,
  serializeFollowIds,
  toggleFollowId,
  buildFollowView,
} from '../../shared/follows.js';

// 北京时间 2026-12-24 12:00:00（UTC+8）
const NOW_MS = Date.parse('2026-12-24T12:00:00+08:00');
const NOW_SEC = NOW_MS / 1000;

function item(mediaId, title, offsetSec, duration = 30) {
  return { mediaId, title, airingAt: NOW_SEC + offsetSec, duration };
}

test('FOLLOWS_STORAGE_KEY 固定为 hoso-follows', () => {
  assert.equal(FOLLOWS_STORAGE_KEY, 'hoso-follows');
});

test('parseFollowIds 对非法/损坏输入静默降级为空数组', () => {
  for (const raw of [null, undefined, '', '   ', '{bad', '{}', '123', 'null', 'true', '[1,']) {
    assert.deepEqual(parseFollowIds(raw), [], `raw=${String(raw)}`);
  }
});

test('parseFollowIds 只保留正整数并去重升序，排除字符串/布尔/NaN/Infinity/小数/非安全整数', () => {
  assert.deepEqual(parseFollowIds('[1,"2",-3,0,1.5,4,4]'), [1, 4]);
  assert.deepEqual(
    parseFollowIds('[true,false,null,"5",5,0,-1,1.5,2.0,1e400,9007199254740993,3,3,2]'),
    [2, 3, 5],
  );
  assert.deepEqual(parseFollowIds('[10,2,10,1]'), [1, 2, 10]);
  assert.deepEqual(parseFollowIds('[]'), []);
});

test('serializeFollowIds 规范化、去重升序并可与 parseFollowIds 往返', () => {
  assert.equal(serializeFollowIds([3, 1, 3]), '[1,3]');
  assert.equal(serializeFollowIds([]), '[]');
  assert.equal(serializeFollowIds([0, -2, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 4, 4]), '[4]');
  assert.equal(serializeFollowIds(null), '[]');
  assert.deepEqual(parseFollowIds(serializeFollowIds([9, 2, 9, 5])), [2, 5, 9]);
});

test('toggleFollowId 添加/移除且不修改输入', () => {
  const ids = [1, 4];
  assert.deepEqual(toggleFollowId(ids, 3), [1, 3, 4]);
  assert.deepEqual(toggleFollowId(ids, 4), [1]);
  assert.deepEqual(toggleFollowId(ids, 99), [1, 4, 99]);
  assert.deepEqual(toggleFollowId([1, 1, 3], 3), [1]);
  assert.deepEqual(toggleFollowId(ids, 0), [1, 4]);
  assert.deepEqual(toggleFollowId(ids, -1), [1, 4]);
  assert.deepEqual(toggleFollowId(ids, 1.5), [1, 4]);
  assert.deepEqual(toggleFollowId(ids, Number.NaN), [1, 4]);
  assert.deepEqual(ids, [1, 4]);
});

test('buildFollowView 对一周多播按 mediaId 去重并取最早未播条目', () => {
  const items = [
    item(10, '作品A', -7200),  // 全部已播
    item(10, '作品A', 86400),  // 最早未播（下一天）
    item(10, '作品A', 172800), // 更晚未播
    item(20, '作品B', 43200),  // 未追
  ];
  const view = buildFollowView(items, [10], NOW_MS);
  assert.equal(view.length, 1);
  assert.equal(view[0].mediaId, 10);
  assert.equal(view[0].title, '作品A');
  assert.equal(view[0].nextItem, items[1]);
});

test('buildFollowView 未播判定复用 getAiringStatus（含正在播出与时长边界）', () => {
  // 30 分钟前开播、时长 10 分钟 → 已播；正在播出的条目才应成为 nextItem
  const ended = item(7, '旧集', -1800, 10);
  const airing = item(7, '新集', -60, 30);
  const view = buildFollowView([airing, ended], [7], NOW_MS);
  assert.equal(view.length, 1);
  assert.equal(view[0].nextItem, airing);
});

test('buildFollowView 全部已播或无排期时 nextItem 为 null 且排在末尾', () => {
  const items = [
    item(30, '已播作品', -7200),
    item(40, '待播作品', 3600),
  ];
  const view = buildFollowView(items, [30, 50, 40, 60, 30], NOW_MS);
  assert.deepEqual(
    view.map((entry) => entry.mediaId),
    [40, 30, 50, 60],
  );
  assert.equal(view[0].title, '待播作品');
  assert.equal(view[0].nextItem, items[1]);
  assert.deepEqual(view[1], { mediaId: 30, title: '已播作品', nextItem: null });
  assert.deepEqual(view[2], { mediaId: 50, title: '', nextItem: null });
  assert.deepEqual(view[3], { mediaId: 60, title: '', nextItem: null });

  assert.deepEqual(buildFollowView(null, [8], NOW_MS), [{ mediaId: 8, title: '', nextItem: null }]);
  assert.deepEqual(buildFollowView(items, [], NOW_MS), []);
});

test('buildFollowView 有 nextItem 按 airingAt 再 mediaId 升序，无待播按 mediaId 升序排最后，排序稳定', () => {
  const items = [
    item(3, '作品3', 7200),
    item(2, '作品2', 7200),
    item(1, '作品1', 3600),
    item(9, '作品9', -3600),
    item(8, '作品8', -3600),
  ];
  const followed = [9, 8, 3, 2, 1, 7, 4];
  const snapshot = items.map((it) => ({ ...it }));
  const view = buildFollowView(items, followed, NOW_MS);

  assert.deepEqual(
    view.map((entry) => entry.mediaId),
    [1, 2, 3, 4, 7, 8, 9],
  );
  assert.deepEqual(items, snapshot);
});

test('buildFollowView 跳过非字符串/空串标题并采用同 mediaId 后续非空字符串标题', () => {
  const items = [
    { ...item(10, '', 3600), title: 12345 },
    item(10, '', 7200),
    { ...item(10, '', 10800), title: undefined },
    item(10, '作品A', 14400),
    item(10, '作品B', 18000),
    item(20, '', 3600),
    { ...item(20, '', 7200), title: null },
  ];
  const view = buildFollowView(items, [10, 20], NOW_MS);
  assert.equal(view[0].mediaId, 10);
  assert.equal(view[0].title, '作品A');
  assert.equal(view[0].nextItem, items[0]);
  assert.equal(view[1].mediaId, 20);
  assert.equal(view[1].title, '');
  assert.equal(view[1].nextItem, items[5]);
});

function catalogItem(mediaId, title) {
  return { mediaId, title, genres: ['奇幻'], status: 'FINISHED' };
}

test('buildFollowView：已追但本周无排期时从 catalog 补标题并带出 catalogItem', () => {
  const week = [
    item(10, '作品A', 3600),
    item(30, '已播作品', -7200),
    { ...item(70, '', 7200), title: '' },
  ];
  const catalog = [
    catalogItem(30, '目录不应覆盖本周标题'),
    catalogItem(50, '无排期目录作品'),
    catalogItem(70, '目录标题70'),
    catalogItem(80, ''),
  ];
  const view = buildFollowView(week, [50, 10, 30, 60, 70, 80], NOW_MS, catalog);
  const byId = new Map(view.map((entry) => [entry.mediaId, entry]));

  assert.deepEqual(
    view.map((entry) => entry.mediaId),
    [10, 70, 30, 50, 60, 80],
  );
  // 本周标题优先；有 nextItem 或本周 items 已有同 mediaId 时不带出 catalogItem
  assert.equal(byId.get(10).title, '作品A');
  assert.equal(byId.get(10).nextItem, week[0]);
  assert.equal('catalogItem' in byId.get(10), false);

  assert.equal(byId.get(30).title, '已播作品');
  assert.equal(byId.get(30).nextItem, null);
  assert.equal('catalogItem' in byId.get(30), false);

  assert.equal(byId.get(50).title, '无排期目录作品');
  assert.equal(byId.get(50).nextItem, null);
  assert.equal(byId.get(50).catalogItem, catalog[1]);

  // 有 nextItem 时目录只补标题，不带出 catalogItem（nextItem 仍只来自 items）
  assert.equal(byId.get(70).title, '目录标题70');
  assert.equal(byId.get(70).nextItem, week[2]);
  assert.equal('catalogItem' in byId.get(70), false);

  // 两者都无标题时保持空串，由面板兜底「作品 #<id>」
  assert.equal(byId.get(60).title, '');
  assert.equal(byId.get(60).nextItem, null);
  assert.equal('catalogItem' in byId.get(60), false);
  assert.equal(byId.get(80).title, '');
  assert.equal('catalogItem' in byId.get(80), false);

  // 省略 catalog / 传 null 保持旧行为
  assert.deepEqual(buildFollowView(week, [50, 60], NOW_MS), [
    { mediaId: 50, title: '', nextItem: null },
    { mediaId: 60, title: '', nextItem: null },
  ]);
  assert.deepEqual(buildFollowView(week, [50, 60], NOW_MS, null), [
    { mediaId: 50, title: '', nextItem: null },
    { mediaId: 60, title: '', nextItem: null },
  ]);
  // 纯函数：不修改输入
  assert.equal(catalog.length, 4);
});

test('buildFollowView：本周已播 items 与 catalog 同 mediaId 且已追时不带出 catalogItem', () => {
  const endedWeekItem = item(30, '本周已播中文标题', -7200);
  const catalog = [catalogItem(30, '目录标题不覆盖本周标题')];
  const view = buildFollowView([endedWeekItem], [30], NOW_MS, catalog);

  assert.equal(view.length, 1);
  assert.equal(view[0].mediaId, 30);
  assert.equal(view[0].title, '本周已播中文标题');
  assert.equal(view[0].nextItem, null);
  assert.equal('catalogItem' in view[0], false);

  // 本周 items 无该 mediaId 时仍可带出 catalogItem 以打开目录详情
  const pureCatalogView = buildFollowView([endedWeekItem], [30, 50], NOW_MS, [
    ...catalog,
    catalogItem(50, '仅目录作品'),
  ]);
  const byId = new Map(pureCatalogView.map((entry) => [entry.mediaId, entry]));
  assert.equal(byId.get(30).title, '本周已播中文标题');
  assert.equal('catalogItem' in byId.get(30), false);
  assert.equal(byId.get(50).title, '仅目录作品');
  assert.equal(byId.get(50).nextItem, null);
  assert.equal(byId.get(50).catalogItem.title, '仅目录作品');
});
