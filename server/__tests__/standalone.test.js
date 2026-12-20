/**
 * 单文件离线快照单测：数据标记替换、原子更新与刷新成功回调。
 * 全部使用临时目录，不触碰真实数据目录或项目根目录的成品 HTML。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createStorage } from '../lib/storage.js';
import { createRefreshManager } from '../refresh.js';
import {
  DATA_BEGIN,
  DATA_END,
  replaceEmbeddedData,
  serializeEmbeddedData,
  standaloneFilePath,
  updateStandaloneSnapshot,
} from '../lib/standalone.js';
import { makeScheduleDoc } from '../../test/fixtures/schedule-fixtures.js';

const T0 = Date.parse('2026-12-19T19:00:00+08:00');

function tempDir(t, prefix = 'hoso-standalone-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function template(doc) {
  return `<!doctype html><html data-standalone="true"><head><script>window.__HOSO_STANDALONE_DATA__ = ${serializeEmbeddedData(
    doc,
  )};</script></head><body></body></html>`;
}

test('serializeEmbeddedData 转义尖括号，避免 </script> 提前闭合', () => {
  const text = serializeEmbeddedData({ title: '</script><img src=x>', n: 1 });
  assert.ok(text.startsWith(DATA_BEGIN));
  assert.ok(text.endsWith(DATA_END));
  assert.ok(!text.includes('</script>'));
  assert.ok(text.includes('\\u003c/script>'));
});

test('replaceEmbeddedData 幂等替换标记之间的 JSON，缺失标记时报错', () => {
  const first = makeScheduleDoc({ name: 'ready' });
  const second = makeScheduleDoc({ name: 'empty-week' });
  const html = template(first);
  const updated = replaceEmbeddedData(html, second);
  assert.equal(replaceEmbeddedData(updated, second), updated);
  assert.ok(updated.includes(JSON.stringify(second).replace(/</g, '\\u003c')));
  assert.ok(!updated.includes(JSON.stringify(first).replace(/</g, '\\u003c')));
  assert.throws(() => replaceEmbeddedData('<html></html>', second), /缺少数据标记/);
});

test('updateStandaloneSnapshot 缺文件返回 missing，写入后可由成功回调自动刷新', async (t) => {
  const root = tempDir(t);
  const doc = makeScheduleDoc({ name: 'ready' });
  const file = standaloneFilePath(root);
  assert.deepEqual(await updateStandaloneSnapshot(doc, { root }), {
    updated: false,
    reason: 'missing',
    path: file,
  });

  fs.writeFileSync(file, template(doc), 'utf8');
  const next = makeScheduleDoc({ name: 'empty-week' });
  const result = await updateStandaloneSnapshot(next, { root });
  assert.deepEqual(result, { updated: true, reason: 'updated', path: file });
  // 写入时会补齐 serverNow（取 meta.generatedAt 保证幂等）
  assert.equal(
    fs.readFileSync(file, 'utf8'),
    template({ ...next, serverNow: next.meta.generatedAt }),
  );
  assert.deepEqual(await updateStandaloneSnapshot(next, { root }), {
    updated: false,
    reason: 'unchanged',
    path: file,
  });
});

test('刷新回调写入的原始缓存缺少 serverNow 时，快照必须补齐字段（否则离线页判定无数据）', async (t) => {
  const root = tempDir(t);
  const file = standaloneFilePath(root);
  // 构建时写入的快照带 serverNow（构建脚本会补）
  const built = makeScheduleDoc({ name: 'ready' });
  built.serverNow = '2026-12-20T18:00:00.000Z';
  fs.writeFileSync(file, template(built), 'utf8');

  // 刷新成功回调传入的是原始缓存 doc，不带 serverNow —— 这是真实故障路径
  const cacheDoc = makeScheduleDoc({ name: 'empty-week' });
  assert.equal(cacheDoc.serverNow, undefined);
  await updateStandaloneSnapshot(cacheDoc, { root });

  const html = fs.readFileSync(file, 'utf8');
  const raw = html.slice(
    html.indexOf(DATA_BEGIN) + DATA_BEGIN.length,
    html.indexOf(DATA_END),
  );
  const embedded = JSON.parse(raw);
  assert.equal(typeof embedded.serverNow, 'string');
  assert.ok(!Number.isNaN(Date.parse(embedded.serverNow)));
  assert.equal(embedded.items.length, cacheDoc.items.length);
});

test('刷新成功后调用 onSuccess，回调失败只记 warn 不影响刷新', async (t) => {
  const dataDir = tempDir(t);
  const doc = makeScheduleDoc({ name: 'ready' });
  const now = () => T0;
  const logger = { info() {}, warn(...args) { logger.warns.push(args); }, error() {}, warns: [] };
  const storage = createStorage({ dataDir, now, logger });
  const calls = [];
  const manager = createRefreshManager({
    storage,
    fetchSchedule: async () => ({ doc: structuredClone(doc), clockSkewMs: 0 }),
    logger,
    now,
    idFactory: () => 'run-hook',
    onSuccess: async (value, meta) => {
      calls.push({ value, meta });
      throw new Error('模拟快照写入失败');
    },
  });
  await manager.init();
  await manager.refresh({ trigger: 'auto', nowMs: T0 });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].value.meta.seasonLabel, doc.meta.seasonLabel);
  assert.equal(calls[0].meta.trigger, 'auto');
  assert.ok(logger.warns.some(([event]) => event === 'refresh_success_hook_failed'));
  assert.equal(manager.getSnapshot(T0).status, 200);
});
