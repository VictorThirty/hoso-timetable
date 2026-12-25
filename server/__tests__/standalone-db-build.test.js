import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createSqliteStorage } from '../lib/sqlite-storage.js';
import {
  buildStandalone,
  readScheduleDoc,
  renderStandaloneHtml,
} from '../../scripts/build-standalone.mjs';
import { main as titlesMain } from '../../scripts/check-titles.mjs';
import { main as descriptionsMain } from '../../scripts/check-descriptions.mjs';
import { makeScheduleDoc } from '../../test/fixtures/schedule-fixtures.js';

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoso-standalone-db-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

test('readScheduleDoc 只从 SQLite 读取，存在干扰 schedule.json 也不读取', async (t) => {
  const dataDir = makeTempDir(t);
  const dbPath = path.join(dataDir, 'custom', 'db.sqlite');
  const doc = makeScheduleDoc({ name: 'ready' });
  const s1 = createSqliteStorage({ dataDir, dbPath });
  await s1.ensureDirs();
  await s1.saveSchedule(doc);
  s1.close();

  const decoy = path.join(dataDir, 'data', 'schedule.json');
  fs.mkdirSync(path.dirname(decoy), { recursive: true });
  fs.writeFileSync(decoy, JSON.stringify({ ...doc, items: [] }), 'utf8');

  const readBack = await readScheduleDoc({ dataDir, dbPath });
  assert.equal(readBack.items.length, doc.items.length);
  assert.equal(typeof readBack.serverNow, 'string');
});

test('空库 readScheduleDoc 报中文提示而不回退读旧 schedule.json', async (t) => {
  const dataDir = makeTempDir(t);
  const doc = makeScheduleDoc({ name: 'ready' });
  fs.mkdirSync(path.join(dataDir, 'data'), { recursive: true });
  // 首次 ensureDirs 才会迁移旧 JSON；此处 dbPath 放到非标准目录避免反推 legacyDataDir
  const legacy = createSqliteStorage({ dataDir: path.join(dataDir, 'other'), dbPath: path.join(dataDir, 'nonstd', 'custom.sqlite') });
  await legacy.ensureDirs();
  await legacy.saveSchedule(doc);
  legacy.close();

  const emptyDir = makeTempDir(t);
  await assert.rejects(() => readScheduleDoc({ dataDir: emptyDir }), /npm run refresh|hoso\.sqlite/);
});

test('renderStandaloneHtml 注入内嵌数据且拒绝绝对资源路径；buildStandalone 写指定输出不碰根产物', async (t) => {
  const tmp = makeTempDir(t);
  const dataDir = path.join(tmp, 'pages-data');
  const doc = makeScheduleDoc({ name: 'ready' });
  const s = createSqliteStorage({ dataDir });
  await s.ensureDirs();
  await s.saveSchedule(doc);
  s.close();
  // 确认整个目录没有 schedule.json
  assert.equal(fs.existsSync(path.join(dataDir, 'data', 'schedule.json')), false);

  const buildDir = path.join(tmp, 'dist.standalone');
  fs.mkdirSync(path.join(buildDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(buildDir, 'assets', 'app.css'), 'body { color: #111; }', 'utf8');
  fs.writeFileSync(path.join(buildDir, 'assets', 'app.js'), 'window.__TEST_OK__ = 1; // </script>', 'utf8');
  fs.writeFileSync(path.join(buildDir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8');
  fs.writeFileSync(
    path.join(buildDir, 'index.html'),
    '<!doctype html><html><head><link rel="stylesheet" href="./assets/app.css"><link rel="icon" href="./icon.svg"></head><body><script type="module" src="./assets/app.js"></script></body></html>',
    'utf8',
  );

  const outputFile = path.join(tmp, 'out', 'index.html');
  const result = await buildStandalone({ dataDir, outputFile, buildDir });
  assert.equal(result.output, path.resolve(outputFile));
  assert.equal(result.count, doc.items.length);
  assert.match(result.html, /data-standalone="true"/);
  assert.match(result.html, /window\.__HOSO_STANDALONE_DATA__/);
  assert.ok(!/<\/script><\/script>/i.test(result.html));
  assert.equal([...result.html.matchAll(/(?:src|href)="(\/[^"/][^"]*)"/g)].length, 0);

  await assert.rejects(
    () =>
      renderStandaloneHtml({
        doc,
        baseHtml: '<html><body><script type="module">0</script><img src="/assets/missing.png"></body></html>',
      }),
    /未内联的绝对资源路径/,
  );
});

test('覆盖率脚本默认从 SQLite 读取并支持 --data-dir/--db-path 与 --schedule 覆盖', async (t) => {
  const dataDir = makeTempDir(t);
  const customDb = path.join(dataDir, 'nested', 'only.sqlite');
  const doc = makeScheduleDoc({ name: 'ready' });
  const s = createSqliteStorage({ dataDir, dbPath: customDb });
  await s.ensureDirs();
  await s.saveSchedule(doc);
  s.close();

  const logs = [];
  const errs = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (line) => logs.push(String(line));
  console.error = (line) => errs.push(String(line));
  let codeTitles;
  let codeDesc;
  let codeLegacy;
  try {
    codeTitles = await titlesMain(['--data-dir', dataDir, '--db-path', customDb]);
    codeDesc = await descriptionsMain(['--data-dir', dataDir, '--db-path', customDb]);
    const legacyJson = path.join(dataDir, 'legacy.json');
    fs.writeFileSync(legacyJson, JSON.stringify(doc), 'utf8');
    codeLegacy = await titlesMain(['--schedule', legacyJson]);
  } finally {
    console.log = origLog;
    console.error = origErr;
  }

  assert.ok(codeTitles === 0 || codeTitles === 1, `titles 读取失败 stderr=${errs.join('\n')}`);
  assert.ok(codeDesc === 0 || codeDesc === 1, `descriptions 读取失败 stderr=${errs.join('\n')}`);
  assert.ok(codeLegacy === 0 || codeLegacy === 1);
  assert.equal(errs.length, 0, errs.join('\n'));
  assert.ok(logs.some((l) => l.startsWith('非中文标题覆盖：')));
  assert.ok(logs.some((l) => l.startsWith('中文简介覆盖：')));
});
