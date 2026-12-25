/**
 * server/config.js 离线单测：CLI > env > <dataDir>/config.json > 默认 的优先级、
 * 平台默认数据目录、非法配置的中文 ConfigError、非回环无 token 退出码 2、
 * devApi 的 Host/Origin 例外与生产模式无例外。
 *
 * 不读取真实用户数据目录：所有涉及 config.json 的用例都用临时目录并通过 --data-dir / env 指向。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ConfigError, isLoopbackHost, loadConfig } from '../config.js';

function makeTempDir(t, prefix = 'hoso-config-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function writeConfig(dir, content) {
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content), 'utf8');
  return file;
}

test('优先级 CLI > env > <dataDir>/config.json > 默认；config.json 只读 host/port', (t) => {
  const dirA = makeTempDir(t);
  const dirB = makeTempDir(t);
  writeConfig(dirA, { host: 'localhost', port: 8790, adminToken: 'from-file', HOSO_ADMIN_TOKEN: 'from-file' });
  writeConfig(dirB, {
    host: 'localhost',
    port: 8791,
    adminToken: 'token-should-be-ignored',
    proxyUrl: 'http://user:pass@proxy.example:8080',
    HTTPS_PROXY: 'http://user:pass@proxy.example:8080',
  });

  // 1) CLI --port 覆盖 env HOSO_PORT 与 config.json；--data-dir 决定读取哪个 config.json
  const cliWins = loadConfig({
    argv: ['--data-dir', dirA, '--port', '9001', '--host', '127.0.0.2'],
    env: { HOSO_PORT: '9000', HOSO_HOST: '127.0.0.3' },
    platform: 'linux',
  });
  assert.equal(cliWins.port, 9001);
  assert.equal(cliWins.host, '127.0.0.2');
  assert.equal(cliWins.dataDir, dirA);

  // 2) env 覆盖 config.json
  const envWins = loadConfig({
    argv: ['--data-dir', dirA],
    env: { HOSO_PORT: '9000', HOSO_HOST: '127.0.0.4' },
    platform: 'linux',
  });
  assert.equal(envWins.port, 9000);
  assert.equal(envWins.host, '127.0.0.4');

  // 3) 仅 config.json：读取 host/port；token/代理字段绝不从 config.json 读取
  const fileOnly = loadConfig({ argv: ['--data-dir', dirB], env: {}, platform: 'linux' });
  assert.equal(fileOnly.port, 8791);
  assert.equal(fileOnly.host, 'localhost');
  assert.equal(fileOnly.adminToken, '');
  assert.equal(fileOnly.proxyUrl, '');
  assert.equal(fileOnly.authRequired, false);

  // 4) --data-dir 决定配置文件位置：dirB 的 8791 生效，dirA 的 8790 被忽略
  const switchedDir = loadConfig({ argv: ['--data-dir', dirB], env: {}, platform: 'linux' });
  assert.equal(switchedDir.port, 8791);

  // 5) CLI --data-dir 覆盖 env HOSO_DATA_DIR
  const dataDirCliWins = loadConfig({
    argv: ['--data-dir', dirB],
    env: { HOSO_DATA_DIR: dirA },
    platform: 'linux',
  });
  assert.equal(dataDirCliWins.dataDir, dirB);
  assert.equal(dataDirCliWins.port, 8791);

  // 6) 等号形式 --port=9002 也可解析
  const inlineForm = loadConfig({
    argv: ['--data-dir', dirB, '--port=9002', '--host=127.0.0.5'],
    env: {},
    platform: 'linux',
  });
  assert.equal(inlineForm.port, 9002);
  assert.equal(inlineForm.host, '127.0.0.5');

  // 7) 未提供任何来源时回落默认 127.0.0.1:8787（临时 dataDir 无 config.json）
  const emptyDir = makeTempDir(t);
  const defaults = loadConfig({ argv: ['--data-dir', emptyDir], env: {}, platform: 'linux' });
  assert.equal(defaults.host, '127.0.0.1');
  assert.equal(defaults.port, 8787);
});

test('config.json 的敏感/未知键给中文警告且绝不回显键值，凭据仍只来自环境变量', (t) => {
  const dir = makeTempDir(t);
  writeConfig(dir, {
    host: 'localhost',
    port: 8792,
    adminToken: 'SUPER-SECRET-NEVER-ECHO',
    proxyUrl: 'http://user:PASS-NEVER-ECHO@proxy.example:8080',
    HOSO_ADMIN_TOKEN: 'ANOTHER-SECRET',
    someFutureSetting: 'VALUE-NEVER-ECHO',
  });
  const warnings = [];
  const cfg = loadConfig({
    argv: ['--data-dir', dir],
    env: {},
    platform: 'linux',
    warn: (message) => warnings.push(message),
  });

  assert.equal(warnings.length, 1, '含额外键时只给一条中文警告');
  assert.match(warnings[0], /[\u4e00-\u9fff]/, '警告必须是中文');
  assert.match(warnings[0], /忽略|不.*生效|不会从文件读取/);
  for (const key of ['adminToken', 'proxyUrl', 'HOSO_ADMIN_TOKEN', 'someFutureSetting']) {
    assert.ok(warnings[0].includes(key), `警告应指出被忽略的键名 ${key}`);
  }
  for (const secret of ['SUPER-SECRET-NEVER-ECHO', 'PASS-NEVER-ECHO', 'ANOTHER-SECRET', 'VALUE-NEVER-ECHO']) {
    assert.ok(!warnings[0].includes(secret), '警告绝不回显键值');
  }
  // 忽略正确：token/代理仍为空、authRequired 仍为 false，仅 host/port 生效
  assert.equal(cfg.host, 'localhost');
  assert.equal(cfg.port, 8792);
  assert.equal(cfg.adminToken, '');
  assert.equal(cfg.proxyUrl, '');
  assert.equal(cfg.authRequired, false);
  assert.equal(loadConfig({ argv: ['--data-dir', dir], env: {}, platform: 'linux', warn: () => {} }).adminToken, '');

  // 只有 host/port 时不警告；纯未知键也警告（但用普通未知键措辞）
  const quiet = makeTempDir(t);
  writeConfig(quiet, { host: '127.0.0.1', port: 8788 });
  const quietWarnings = [];
  loadConfig({ argv: ['--data-dir', quiet], env: {}, platform: 'linux', warn: (m) => quietWarnings.push(m) });
  assert.deepEqual(quietWarnings, []);

  const plain = makeTempDir(t);
  writeConfig(plain, { host: '127.0.0.1', futureMode: 'VALUE-NEVER-ECHO' });
  const plainWarnings = [];
  loadConfig({ argv: ['--data-dir', plain], env: {}, platform: 'linux', warn: (m) => plainWarnings.push(m) });
  assert.equal(plainWarnings.length, 1);
  assert.match(plainWarnings[0], /未知键/);
  assert.ok(!plainWarnings[0].includes('VALUE-NEVER-ECHO'));
});

test('默认 127.0.0.1:8787 与平台默认数据目录', (t) => {
  const localAppData = makeTempDir(t, 'hoso-localappdata-');
  const win = loadConfig({ argv: [], env: { LOCALAPPDATA: localAppData }, platform: 'win32' });
  assert.equal(win.host, '127.0.0.1');
  assert.equal(win.port, 8787);
  assert.equal(win.dataDir, path.join(localAppData, 'HosoTimetable'));
  assert.equal(win.dbPath, path.join(localAppData, 'HosoTimetable', 'data', 'hoso.sqlite'));
  assert.equal(win.localSyncCorsEnabled, true);
  assert.equal(win.devApi, false);
  assert.equal(win.adminToken, '');
  assert.equal(win.proxyUrl, '');
  assert.equal(win.authRequired, false);
  assert.deepEqual(win.allowedHosts, ['127.0.0.1:8787', 'localhost:8787', '[::1]:8787']);
  assert.deepEqual(win.allowedOrigins, ['http://127.0.0.1:8787', 'http://localhost:8787']);
  assert.equal(win.requestTimeoutMs, 90000);
  assert.equal(win.headersTimeoutMs, 15000);
  assert.equal(win.keepAliveTimeoutMs, 5000);
  assert.equal(win.distDir, path.join(win.projectRoot, 'dist'));
  assert.ok(path.isAbsolute(win.projectRoot));
  assert.ok(fs.existsSync(path.join(win.projectRoot, 'package.json')));

  // Windows 缺少 LOCALAPPDATA 时回落到 <USERPROFILE>\AppData\Local\HosoTimetable
  const winProfile = makeTempDir(t, 'hoso-winprofile-');
  const winFallback = loadConfig({ argv: [], env: { USERPROFILE: winProfile }, platform: 'win32' });
  assert.equal(winFallback.dataDir, path.join(winProfile, 'AppData', 'Local', 'HosoTimetable'));

  // Linux：XDG_STATE_HOME/hoso-timetable
  const xdg = makeTempDir(t, 'hoso-xdg-');
  const linuxXdg = loadConfig({ argv: [], env: { XDG_STATE_HOME: xdg, HOME: '/home/ignored' }, platform: 'linux' });
  assert.equal(linuxXdg.dataDir, path.join(xdg, 'hoso-timetable'));

  // Linux：无 XDG_STATE_HOME 时回落 ~/.local/state/hoso-timetable
  const linuxHome = loadConfig({ argv: [], env: { HOME: '/home/tester' }, platform: 'linux' });
  assert.equal(linuxHome.dataDir, path.join('/home/tester', '.local', 'state', 'hoso-timetable'));

  // darwin 等非 win32/linux 平台也使用 XDG 规则
  const macHome = loadConfig({ argv: [], env: { HOME: '/Users/tester' }, platform: 'darwin' });
  assert.equal(macHome.dataDir, path.join('/Users/tester', '.local', 'state', 'hoso-timetable'));

  // 代理环境变量优先级 HOSO_HTTPS_PROXY > HTTPS_PROXY > https_proxy
  const proxy1 = loadConfig({
    argv: ['--data-dir', makeTempDir(t)],
    env: {
      HOSO_HTTPS_PROXY: 'http://hoso-proxy:8080',
      HTTPS_PROXY: 'http://upper-proxy:8080',
      https_proxy: 'http://lower-proxy:8080',
    },
    platform: 'linux',
  });
  assert.equal(proxy1.proxyUrl, 'http://hoso-proxy:8080');
  const proxy2 = loadConfig({
    argv: ['--data-dir', makeTempDir(t)],
    env: { HTTPS_PROXY: 'http://upper-proxy:8080', https_proxy: 'http://lower-proxy:8080' },
    platform: 'linux',
  });
  assert.equal(proxy2.proxyUrl, 'http://upper-proxy:8080');
  const proxy3 = loadConfig({
    argv: ['--data-dir', makeTempDir(t)],
    env: { https_proxy: 'http://lower-proxy:8080' },
    platform: 'linux',
  });
  assert.equal(proxy3.proxyUrl, 'http://lower-proxy:8080');
});

test('非法端口/config 抛 ConfigError；非回环无 token 退出码 2', (t) => {
  const dir = makeTempDir(t);
  const expectConfigError = (fn, { exitCode = 1, pattern = /[\u4e00-\u9fff]/ } = {}) => {
    assert.throws(fn, (error) => {
      assert.ok(error instanceof ConfigError, `应抛出 ConfigError，实际为 ${error && error.name}`);
      assert.equal(error.exitCode, exitCode);
      assert.match(error.message, pattern);
      return true;
    });
  };

  // 非法端口：80 低于 1024、70000 超出 65535、abc 非数字、负数、小数
  for (const badPort of ['80', '70000', 'abc', '-1', '9000.5', '']) {
    expectConfigError(() =>
      loadConfig({ argv: ['--data-dir', dir, '--port', badPort], env: {}, platform: 'linux' }),
    );
  }
  expectConfigError(() =>
    loadConfig({ argv: ['--data-dir', dir], env: { HOSO_PORT: '80' }, platform: 'linux' }),
  );
  expectConfigError(() =>
    loadConfig({ argv: ['--data-dir', dir], env: { HOSO_PORT: '70000' }, platform: 'linux' }),
  );
  expectConfigError(() =>
    loadConfig({ argv: ['--data-dir', dir], env: { HOSO_PORT: 'abc' }, platform: 'linux' }),
  );
  // 缺少取值
  expectConfigError(() => loadConfig({ argv: ['--data-dir', dir, '--port'], env: {}, platform: 'linux' }));
  expectConfigError(() => loadConfig({ argv: ['--data-dir', dir, '--host'], env: {}, platform: 'linux' }));

  // 非法 config.json：坏 JSON / 非对象 / 端口非法 / host 非法
  const badJsonDir = makeTempDir(t);
  writeConfig(badJsonDir, '{ "port": 8787, ');
  expectConfigError(() => loadConfig({ argv: ['--data-dir', badJsonDir], env: {}, platform: 'linux' }));

  const arrayDir = makeTempDir(t);
  writeConfig(arrayDir, '[]');
  expectConfigError(() => loadConfig({ argv: ['--data-dir', arrayDir], env: {}, platform: 'linux' }));

  const badPortDir = makeTempDir(t);
  writeConfig(badPortDir, { port: 80 });
  expectConfigError(() => loadConfig({ argv: ['--data-dir', badPortDir], env: {}, platform: 'linux' }));

  const badPortStrDir = makeTempDir(t);
  writeConfig(badPortStrDir, { port: 'abc' });
  expectConfigError(() => loadConfig({ argv: ['--data-dir', badPortStrDir], env: {}, platform: 'linux' }));

  const badHostDir = makeTempDir(t);
  writeConfig(badHostDir, { host: 123 });
  expectConfigError(() => loadConfig({ argv: ['--data-dir', badHostDir], env: {}, platform: 'linux' }));

  // 非回环且无 token → 退出码 2，中文说明提到 token
  expectConfigError(
    () => loadConfig({ argv: ['--data-dir', dir], env: { HOSO_HOST: '0.0.0.0' }, platform: 'linux' }),
    { exitCode: 2, pattern: /HOSO_ADMIN_TOKEN/ },
  );
  expectConfigError(
    () => loadConfig({ argv: ['--data-dir', dir], env: { HOSO_HOST: '192.168.1.10' }, platform: 'linux' }),
    { exitCode: 2, pattern: /HOSO_ADMIN_TOKEN/ },
  );
  // 空字符串 token 等同于未设置
  expectConfigError(
    () =>
      loadConfig({
        argv: ['--data-dir', dir],
        env: { HOSO_HOST: '0.0.0.0', HOSO_ADMIN_TOKEN: '   ' },
        platform: 'linux',
      }),
    { exitCode: 2, pattern: /HOSO_ADMIN_TOKEN/ },
  );

  // 非回环 + token → 启动成功，authRequired=true
  const exposed = loadConfig({
    argv: ['--data-dir', dir],
    env: { HOSO_HOST: '0.0.0.0', HOSO_ADMIN_TOKEN: 's3cret-token' },
    platform: 'linux',
  });
  assert.equal(exposed.host, '0.0.0.0');
  assert.equal(exposed.port, 8787);
  assert.equal(exposed.adminToken, 's3cret-token');
  assert.equal(exposed.authRequired, true);
  assert.deepEqual(exposed.allowedHosts, ['0.0.0.0:8787']);
  assert.deepEqual(exposed.allowedOrigins, [
    'http://0.0.0.0:8787',
    'http://127.0.0.1:8787',
    'http://localhost:8787',
  ]);

  // 回环地址 + token 同样 authRequired=true
  const loopbackToken = loadConfig({
    argv: ['--data-dir', dir],
    env: { HOSO_ADMIN_TOKEN: 'local-token' },
    platform: 'linux',
  });
  assert.equal(loopbackToken.authRequired, true);
  assert.equal(loopbackToken.adminToken, 'local-token');

  // 非回环通过 config.json 配置 host 也必须带 token
  const nonLoopbackFileDir = makeTempDir(t);
  writeConfig(nonLoopbackFileDir, { host: '0.0.0.0', port: 8788 });
  expectConfigError(
    () => loadConfig({ argv: ['--data-dir', nonLoopbackFileDir], env: {}, platform: 'linux' }),
    { exitCode: 2, pattern: /HOSO_ADMIN_TOKEN/ },
  );
  const nonLoopbackFileOk = loadConfig({
    argv: ['--data-dir', nonLoopbackFileDir],
    env: { HOSO_ADMIN_TOKEN: 'secret' },
    platform: 'linux',
  });
  assert.equal(nonLoopbackFileOk.host, '0.0.0.0');
  assert.equal(nonLoopbackFileOk.port, 8788);
  assert.equal(nonLoopbackFileOk.authRequired, true);
});

test('devApi 额外 Host 8788 与 Origin 5173；生产模式没有这些例外', (t) => {
  const dir = makeTempDir(t);

  // 生产模式（无 --dev-api）：没有 8788 / 5173 例外
  const prod = loadConfig({ argv: ['--data-dir', dir], env: {}, platform: 'linux' });
  assert.equal(prod.devApi, false);
  assert.deepEqual(prod.allowedHosts, ['127.0.0.1:8787', 'localhost:8787', '[::1]:8787']);
  assert.deepEqual(prod.allowedOrigins, ['http://127.0.0.1:8787', 'http://localhost:8787']);
  assert.ok(!prod.allowedHosts.some((h) => h.includes('8788')));
  assert.ok(!prod.allowedOrigins.some((o) => o.includes('5173')));

  // --dev-api：精确数组，追加 localhost:8788、127.0.0.1:8788 与 5173 两个 Origin
  const dev = loadConfig({ argv: ['--data-dir', dir, '--dev-api'], env: {}, platform: 'linux' });
  assert.equal(dev.devApi, true);
  assert.deepEqual(dev.allowedHosts, [
    '127.0.0.1:8787',
    'localhost:8787',
    '[::1]:8787',
    'localhost:8788',
    '127.0.0.1:8788',
  ]);
  assert.deepEqual(dev.allowedOrigins, [
    'http://127.0.0.1:8787',
    'http://localhost:8787',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ]);

  // 实际 dev 命令形态：--port 8788 --data-dir .dev-data --dev-api 不产生重复项
  const dev8788 = loadConfig({
    argv: ['--port', '8788', '--data-dir', dir, '--dev-api'],
    env: {},
    platform: 'linux',
  });
  assert.equal(dev8788.port, 8788);
  assert.deepEqual(dev8788.allowedHosts, ['127.0.0.1:8788', 'localhost:8788', '[::1]:8788']);
  assert.deepEqual(dev8788.allowedOrigins, [
    'http://127.0.0.1:8788',
    'http://localhost:8788',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ]);
});

test('isLoopbackHost 识别 127/8、::1、localhost', () => {
  for (const host of ['127.0.0.1', '127.0.0.2', '127.255.255.254', 'localhost', 'LOCALHOST', '::1', '[::1]', ' localhost ']) {
    assert.equal(isLoopbackHost(host), true, `应视为回环：${JSON.stringify(host)}`);
  }
  for (const host of ['0.0.0.0', '::', '192.168.1.2', '10.0.0.1', 'example.com', '127.0.0.256', '', null, undefined, 123]) {
    assert.equal(isLoopbackHost(host), false, `不应视为回环：${JSON.stringify(host)}`);
  }
});

test('云平台部署适配：PORT 回退与外部域名 Host 白名单', (t) => {
  const dir = makeTempDir(t);

  const portFallback = loadConfig({
    argv: ['--data-dir', dir],
    env: { PORT: '10000' },
    platform: 'linux',
  });
  assert.equal(portFallback.port, 10000);

  const hosoPortWins = loadConfig({
    argv: ['--data-dir', dir],
    env: { PORT: '10000', HOSO_PORT: '10001' },
    platform: 'linux',
  });
  assert.equal(hosoPortWins.port, 10001);

  const renderLike = loadConfig({
    argv: ['--data-dir', dir],
    env: {
      HOSO_HOST: '0.0.0.0',
      HOSO_ADMIN_TOKEN: 'tok',
      PORT: '10000',
      RENDER_EXTERNAL_HOSTNAME: 'Hoso-Timetable.onrender.com',
      HOSO_ALLOWED_HOSTS: 'example.com, foo.example.com:8443',
    },
    platform: 'linux',
  });
  assert.equal(renderLike.port, 10000);
  assert.ok(renderLike.allowedHosts.includes('hoso-timetable.onrender.com'));
  assert.ok(renderLike.allowedHosts.includes('hoso-timetable.onrender.com:10000'));
  assert.ok(renderLike.allowedHosts.includes('localhost:10000'));
  assert.ok(renderLike.allowedHosts.includes('example.com'));
  assert.ok(renderLike.allowedHosts.includes('foo.example.com:8443'));

  assert.throws(
    () =>
      loadConfig({
        argv: ['--data-dir', dir],
        env: { HOSO_ALLOWED_HOSTS: 'bad host value' },
        platform: 'linux',
      }),
    ConfigError,
  );
});

test('dbPath 配置优先级、default 特殊值与临时 dataDir 隔离', (t) => {
  const tmp = makeTempDir(t);
  const localAppData = makeTempDir(t, 'hoso-fake-lad-');
  const customDir = makeTempDir(t, 'hoso-custom-dir-');

  const byDefault = loadConfig({ argv: ['--data-dir', customDir], env: {}, warn: () => {} });
  assert.equal(byDefault.dbPath, path.resolve(customDir, 'data', 'hoso.sqlite'));

  const viaEnv = loadConfig({
    argv: ['--data-dir', customDir],
    env: { HOSO_DB_PATH: path.join(tmp, 'env.sqlite') },
    warn: () => {},
  });
  assert.equal(viaEnv.dbPath, path.join(tmp, 'env.sqlite'));

  const viaCli = loadConfig({
    argv: ['--data-dir', customDir, '--db-path', path.join(tmp, 'cli.sqlite')],
    env: { HOSO_DB_PATH: path.join(tmp, 'env.sqlite') },
    warn: () => {},
  });
  assert.equal(viaCli.dbPath, path.join(tmp, 'cli.sqlite'));

  const devShared = loadConfig({
    argv: ['--data-dir', path.join(tmp, '.dev-data'), '--db-path', 'default'],
    env: { LOCALAPPDATA: localAppData },
    platform: 'win32',
    warn: () => {},
  });
  assert.equal(
    devShared.dbPath,
    path.join(localAppData, 'HosoTimetable', 'data', 'hoso.sqlite'),
  );
  assert.equal(devShared.localSyncCorsEnabled, true);

  assert.throws(
    () => loadConfig({ argv: ['--db-path'], env: {}, warn: () => {} }),
    ConfigError,
  );

  const nonLoopback = loadConfig({
    argv: ['--data-dir', customDir, '--host', '0.0.0.0'],
    env: { HOSO_ADMIN_TOKEN: 'tok' },
    warn: () => {},
  });
  assert.equal(nonLoopback.localSyncCorsEnabled, false);

  const warnKeys = [];
  loadConfig({
    argv: ['--data-dir', customDir],
    env: {},
    fsImpl: {
      readFileSync() {
        return JSON.stringify({ dbPath: path.join(tmp, 'evil.sqlite') });
      },
    },
    warn: (m) => warnKeys.push(m),
  });
  assert.equal(warnKeys.length, 1);
});
