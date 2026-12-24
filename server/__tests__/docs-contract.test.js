/**
 * 文档合同（T13）：README / docs/runbook.md / THIRD-PARTY-NOTICES.md 必须覆盖
 * 规格 §8.2/§8.3 与 README 快速开始要求的精确命令、地址、章节与许可署名。
 * 纯离线、只读，不联网、不写盘。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const PROJECT_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const read = (relative) => fs.readFileSync(path.join(PROJECT_ROOT, relative), 'utf8');
const exists = (relative) => fs.existsSync(path.join(PROJECT_ROOT, relative));

const README_COMMANDS = [
  'npm install',
  'npm run dev',
  'npm run build',
  'npm start',
  'npm run refresh',
  'npm run test:e2e',
  'npm run test:live',
  'npm run service:install',
  'npm run service:status',
  'npm run service:uninstall',
];

// §8.3 症状表（含表头与分隔行共 14 行）的 12 条现象关键词
const SYMPTOMS = [
  '连接被拒',
  '暂时拿不到排期',
  '自动刷新暂未成功',
  '上周旧数据',
  '04:00 没自动更新',
  '缓存损坏',
  '端口 8787 被占用',
  '计划任务报错',
  '升级失败',
  '卸载后仍有进程',
  '中文名多为原名',
  '更新按钮一直忙碌',
];

const RUNBOOK_SECTIONS = [
  '现象',
  '排查',
  '处置',
  '验证',
  'server.start',
  'refresh.start',
  'refresh.retry',
  'refresh.success',
  'refresh.failure',
  'cache.corrupt',
  'refresh.backoff',
  'schedule.due',
  'http.error',
  'server.stop',
  'npm run doctor',
  'dist.prev',
  'data/schedule.json',
  '-PurgeData',
  'install-state.json',
];

const NOTICE_TERMS = [
  'React',
  'Vite',
  'TypeScript',
  'Express',
  'compression',
  'Ajv',
  'undici',
  'concurrently',
  'bangumi-data',
  'CC-BY-4.0',
  'Saira',
  'Noto Sans SC',
  'OFL-1.1',
  'Playwright',
  'Apache-2.0',
  'MIT',
  'endfield-ui',
  'PolyForm Noncommercial 1.0.0',
  'Node.js',
  'AniList',
  'Bangumi 社区',
  '非官方',
  '封面',
  'https://',
];

test('README/runbook/THIRD-PARTY-NOTICES 覆盖必需章节与精确命令', () => {
  for (const file of ['README.md', 'docs/runbook.md', 'THIRD-PARTY-NOTICES.md']) {
    assert.ok(exists(file), `缺少文档：${file}`);
  }
  const readme = read('README.md');
  const runbook = read('docs/runbook.md');
  const notices = read('THIRD-PARTY-NOTICES.md');

  for (const command of README_COMMANDS) {
    assert.ok(readme.includes(command), `README 缺少命令：${command}`);
  }
  for (const term of [
    'http://127.0.0.1:8787',
    '%LOCALAPPDATA%\\HosoTimetable',
    'HOSO_DATA_DIR',
    'config.json',
    'data/schedule.json',
    'docs/runbook.md',
    'THIRD-PARTY-NOTICES.md',
    'npm run doctor',
  ]) {
    assert.ok(readme.includes(term), `README 缺少：${term}`);
  }
  // 日志轮转口径必须与 server/logger.js、health-repair.ps1、install-windows.ps1 的实际行为一致：
  // server.log / watchdog.log 各 5MB 轮转 1 份；install.log 只增写、不轮转。
  const logRow = readme.split(/\r?\n/).find((line) => line.includes('| `logs/`'));
  assert.ok(logRow, 'README 缺少 logs/ 目录说明');
  assert.match(logRow, /5MB 轮转 1 份/);
  assert.match(logRow, /`install\.log`：只增写，不轮转/);
  assert.doesNotMatch(logRow, /`install\.log`[^\n]*5MB 轮转 1 份/);
  assert.match(runbook, /`logs\/install\.log`：只增写/);
  assert.match(runbook, /轮转：`server\.log` 与 `watchdog\.log` 各 5MB 轮转 1 份/);
  assert.match(readme, /配置优先级|优先级/, 'README 缺少配置优先级说明');
  assert.match(readme, /许可|署名/, 'README 缺少许可/署名章节');
  assert.match(readme, /目录结构/, 'README 缺少目录结构');
  assert.ok(!readme.includes('^19') && !readme.includes('^8') && !/\^[\d]/.test(readme), 'README 不得写浮动 ^ 版本范围');

  for (const symptom of SYMPTOMS) {
    assert.ok(runbook.includes(symptom), `runbook 缺少 §8.3 症状：${symptom}`);
  }
  for (const section of RUNBOOK_SECTIONS) {
    assert.ok(runbook.includes(section), `runbook 缺少必需内容：${section}`);
  }
  // 速查表的「卸载后仍有进程/自启」不得建议清除选项（会删除整个已校验数据目录）
  const residueRow = runbook.split(/\r?\n/).find((line) => line.startsWith('| 卸载后仍有进程'));
  assert.ok(residueRow, 'runbook 缺少卸载残留速查行');
  assert.ok(!residueRow.includes('PurgeData'), '速查表不得建议 -PurgeData 清理残留');
  assert.match(residueRow, /npm run service:uninstall/, '速查表须建议不带清除选项的卸载');
  assert.match(residueRow, /保留数据|不加任何清除选项/, '速查表须说明默认保留数据');
  assert.match(residueRow, /手动核对/, '速查表须指向手动残留核对流程');

  for (const term of NOTICE_TERMS) {
    assert.ok(notices.includes(term), `THIRD-PARTY-NOTICES 缺少：${term}`);
  }
});

test('许可资产存在且页脚/文档无禁用占位文案', () => {
  assert.ok(exists('src/vendor/endfield/LICENSE'), '缺少 endfield-ui 许可副本');
  const license = read('src/vendor/endfield/LICENSE');
  assert.match(license, /PolyForm Noncommercial/i, 'vendor LICENSE 应为 PolyForm Noncommercial 1.0.0');

  const footer = read('src/components/Footer.tsx');
  assert.ok(footer.includes('CC BY 4.0'), '页脚缺少 CC BY 4.0 署名');
  assert.ok(footer.includes('OFL 1.1'), '页脚缺少 OFL 1.1 字体声明');
  assert.ok(footer.includes('AniList') && footer.includes('bangumi-data'), '页脚缺少数据来源署名');
  assert.ok(/无隶属|非官方/.test(footer), '页脚缺少 AniList 非官方隶属声明');
  assert.ok(/版权归/.test(footer), '页脚缺少封面版权归属声明');

  for (const file of ['README.md', 'docs/runbook.md', 'THIRD-PARTY-NOTICES.md']) {
    const text = read(file);
    assert.ok(!/TBD|TODO/.test(text), `${file} 不得含 TBD/TODO 占位文案`);
  }
  const readme = read('README.md');
  const runbook = read('docs/runbook.md');
  assert.match(readme + runbook, /测试数据/, '文档须标注测试夹具为“测试数据”，不得把示例数据当真实数据');
  assert.ok(!/·/.test(readme + runbook), '文档不得使用禁用的间隔点 · 文案');
  const notices = read('THIRD-PARTY-NOTICES.md');
  assert.match(notices, /OFL-1\.1/, '许可清单须可见 OFL-1.1 声明');
  assert.match(notices, /src\/vendor\/endfield\/LICENSE/, '许可清单须指向随附的 endfield-ui LICENSE');
});
