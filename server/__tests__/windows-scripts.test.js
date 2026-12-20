/**
 * T12 Windows 后台常驻脚本契约测试（§6.2/§6.3）：
 * 只在 win32 上调用 powershell.exe -NoProfile -ExecutionPolicy Bypass；
 * 全部使用 -DryRun 或临时目录 + dot-source common.ps1，绝不注册/注销真实计划任务，
 * 也不启动真实服务、不执行 npm 构建、不联网。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SCRIPTS = path.join(ROOT, 'scripts');
const COMMON = path.join(SCRIPTS, 'lib', 'common.ps1');
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const SKIP = process.platform === 'win32' ? false : '仅 Windows 平台执行';

function makeTempDir(t, prefix = 'hoso-t12-空格 中文-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** PowerShell 单引号字符串字面量（' 双写）。 */
function q(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

async function powershell(args, timeout = 120000) {
  try {
    const { stdout, stderr } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args],
      { cwd: ROOT, timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
    );
    return { code: 0, stdout: String(stdout), stderr: String(stderr) };
  } catch (error) {
    return {
      code: typeof error.code === 'number' ? error.code : 1,
      stdout: String(error.stdout ?? ''),
      stderr: String(error.stderr ?? error.message ?? ''),
    };
  }
}

/** 把测试用 PS 脚本写成 UTF-8 BOM 文件后以 -File 执行。 */
async function runPs(t, text, args = [], timeout = 120000) {
  const file = path.join(makeTempDir(t, 'hoso-t12-ps-'), 'probe 脚本.ps1');
  fs.writeFileSync(file, Buffer.concat([UTF8_BOM, Buffer.from(text, 'utf8')]));
  return powershell(['-File', file, ...args], timeout);
}

async function runScript(rel, args = [], timeout = 120000) {
  return powershell(['-File', path.join(SCRIPTS, rel), ...args], timeout);
}

function jsonOut(result, label = 'PS 输出') {
  const lines = result.stdout.split(/\r?\n/);
  const line = [...lines].reverse().find((item) => /^\s*[\[{]/.test(item));
  assert.ok(line, `${label} 无 JSON 结果；stdout=${result.stdout}\nstderr=${result.stderr}`);
  return JSON.parse(line);
}

function planOut(result) {
  const line = result.stdout.split(/\r?\n/).find((item) => item.startsWith('PLAN: '));
  assert.ok(line, `缺少 PLAN: 行；stdout=${result.stdout}\nstderr=${result.stderr}`);
  return JSON.parse(line.slice('PLAN: '.length));
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

async function startHttpMock(t, body, { status = 200, raw = null } = {}) {
  const server = http.createServer((req, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(raw === null ? JSON.stringify(body) : raw);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(
    () =>
      new Promise((resolve) => {
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return `http://127.0.0.1:${server.address().port}/api/health`;
}

async function startHangingMock(t) {
  const server = http.createServer(() => {});
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(
    () =>
      new Promise((resolve) => {
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return `http://127.0.0.1:${server.address().port}/api/health`;
}

async function getFreeClosedPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function healthPayload(extra = {}) {
  return {
    app: 'hoso-timetable',
    version: '1.1.0',
    pid: 4321,
    port: 8787,
    host: '127.0.0.1',
    startedAt: new Date(Date.now() - 60000).toISOString(),
    dataDir: 'C:\\数据 目录\\HosoTimetable',
    cache: { state: 'ok', generatedAt: new Date().toISOString(), weekStartDate: '2026-12-14', isStale: false },
    refreshing: false,
    refreshStartedAt: null,
    nextRefreshAt: new Date(Date.now() + 3600000).toISOString(),
    lastAttempt: null,
    ...extra,
  };
}

const DOT_SOURCE = `$ErrorActionPreference = 'Stop'\n[Console]::OutputEncoding = [Text.UTF8Encoding]::new()\n. ${q(COMMON)}\n`;

test('VBS/PS 字符串转义与 UTF-16LE BOM 生成可通过含空格/中文/引号路径', { skip: SKIP }, async (t) => {
  const dir = makeTempDir(t);
  const vbsPath = path.join(dir, '空格 中文 目录', 'start-hidden.vbs');
  const psPath = path.join(dir, '空格 中文 目录', 'start-hidden.ps1');
  const result = await runPs(
    t,
    `${DOT_SOURCE}
$literal = ConvertTo-VbsStringLiteral 'C:\\A "B"\\中文'
$psLiteral = ConvertTo-PsSingleQuotedLiteral "C:\\A 'B'\\中文"
$vbs = 'Dim p' + [Environment]::NewLine + 'p = "' + $literal + '"' + [Environment]::NewLine + 'WScript.Echo p'
Write-Utf16LeBomFile ${q(vbsPath)} $vbs
Write-Utf8BomFile ${q(psPath)} ('$p = ' + "'" + $psLiteral + "'")
$bytes = [IO.File]::ReadAllBytes(${q(vbsPath)})
$text = [IO.File]::ReadAllText(${q(vbsPath)}, [Text.Encoding]::Unicode)
$psBytes = [IO.File]::ReadAllBytes(${q(psPath)})
@{ literal = $literal; psLiteral = $psLiteral; hash8 = (Get-NodeHash8 (Get-Command node -CommandType Application | Select-Object -First 1).Source); bom = ('{0:X2} {1:X2}' -f $bytes[0], $bytes[1]); psBom = ('{0:X2} {1:X2} {2:X2}' -f $psBytes[0], $psBytes[1], $psBytes[2]); vbsLine = ($text -split [Environment]::NewLine)[1]; echoLine = ($text -split [Environment]::NewLine)[2]; psText = [IO.File]::ReadAllText(${q(psPath)}, [Text.UTF8Encoding]::new(\$false)) } | ConvertTo-Json -Compress -Depth 5`,
  );
  assert.equal(result.code, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  const out = jsonOut(result);
  assert.equal(out.literal, 'C:\\A ""B""\\中文');
  assert.equal(out.psLiteral, "C:\\A ''B''\\中文");
  assert.match(out.hash8, /^[0-9a-f]{8}$/);
  assert.equal(out.bom, 'FF FE');
  assert.equal(out.psBom, 'EF BB BF');
  assert.equal(out.vbsLine, 'p = "C:\\A ""B""\\中文"');
  assert.match(out.echoLine, /^WScript\.Echo p$/);
  assert.match(out.psText, /C:\\A ''B''\\中文/);
});

test('dist.next 校验、交换与回滚在临时目录完整恢复旧 dist', { skip: SKIP }, async (t) => {
  const root = makeTempDir(t);
  const badRoot = makeTempDir(t);
  write(path.join(root, 'dist', 'index.html'), 'OLD-INDEX');
  write(path.join(root, 'dist', 'assets', 'old.js'), 'OLD-ASSET');
  write(path.join(root, 'dist.next', 'index.html'), 'NEW-INDEX');
  write(path.join(root, 'dist.next', 'assets', 'new.js'), 'NEW-ASSET');
  write(path.join(badRoot, 'dist', 'index.html'), 'OLD-INDEX');
  write(path.join(badRoot, 'dist.next', 'index.html'), 'NEW-INDEX'); // 缺 assets

  const result = await runPs(
    t,
    `${DOT_SOURCE}
$r1 = Invoke-DistSwap ${q(root)}
$afterSwap = [IO.File]::ReadAllText((Join-Path ${q(root)} 'dist/index.html'))
$prevSwap = [IO.File]::ReadAllText((Join-Path ${q(root)} 'dist.prev/index.html'))
$r2 = Restore-DistSwap ${q(root)}
$afterRestore = [IO.File]::ReadAllText((Join-Path ${q(root)} 'dist/index.html'))
$err = ''
try { Invoke-DistSwap ${q(badRoot)} } catch { $err = $_.Exception.Message }
$badDist = [IO.File]::ReadAllText((Join-Path ${q(badRoot)} 'dist/index.html'))
$badNext = Test-Path (Join-Path ${q(badRoot)} 'dist.next/index.html')
@{ swap = $r1; restore = $r2; afterSwap = $afterSwap; prevSwap = $prevSwap; afterRestore = $afterRestore; invalidError = $err; badDist = $badDist; badNextKept = $badNext } | ConvertTo-Json -Compress -Depth 5`,
  );
  assert.equal(result.code, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  const out = jsonOut(result);
  assert.equal(out.afterSwap, 'NEW-INDEX');
  assert.equal(out.prevSwap, 'OLD-INDEX');
  assert.equal(out.afterRestore, 'OLD-INDEX');
  assert.ok(read(path.join(root, 'dist', 'assets', 'old.js')) === 'OLD-ASSET', '旧 assets 必须完整恢复');
  assert.ok(out.invalidError.length > 0, '缺 assets 的 dist.next 必须抛错');
  assert.equal(out.badDist, 'OLD-INDEX', '校验失败不得触碰旧 dist');
  assert.equal(out.badNextKept, true);
});

test('Invoke-HosoUpgradeSwap 事务：新版本 health 失败时恢复旧 dist/launcher/install-state 并重启旧版本；成功路径提交新版本', { skip: SKIP }, async (t) => {
  function scenario(name, { withOld = true } = {}) {
    const root = path.join(makeTempDir(t), `项目 ${name} 空格`);
    const dataDir = path.join(root, '数据 目录');
    const oldState = JSON.stringify({ version: '1.0.0', dist: 'dist', runtime: 'runtime', nodeExe: 'node-1.0.0.exe', launcher: 'launcher', mode: 'scheduled-task', taskNames: ['HosoTimetable', 'HosoTimetable-Watchdog'], port: 8787, projectRoot: root, installedAt: '2026-01-01T00:00:00Z' });
    if (withOld) {
      write(path.join(root, 'dist', 'index.html'), 'OLD-DIST-BYTES');
      write(path.join(root, 'dist', 'assets', 'old.js'), 'OLD-ASSET');
      write(path.join(dataDir, 'launcher', 'start-hidden.vbs'), 'OLD-LAUNCHER-BYTES');
      write(path.join(dataDir, 'install-state.json'), oldState);
    }
    write(path.join(root, 'dist.next', 'index.html'), 'NEW-DIST-BYTES');
    write(path.join(root, 'dist.next', 'assets', 'new.js'), 'NEW-ASSET');
    write(path.join(dataDir, 'launcher.next', 'start-hidden.vbs'), 'NEW-LAUNCHER-BYTES');
    return { root, dataDir, oldState };
  }
  const ok = scenario('ok');
  const fail = scenario('fail');
  const abort = scenario('abort');
  const first = scenario('first', { withOld: false });

  const result = await runPs(
    t,
    `${DOT_SOURCE}
function New-Ctx([string]$root, [string]$dataDir, [string]$mode) {
  $script:currentVersion = if ('$mode' -eq 'none') { '' } else { '1.0.0' }
  $script:startCalls = 0
  $script:stopCalls = 0
  $script:target = $mode
  $newState = @{ version = '1.1.0'; dist = 'dist'; runtime = 'runtime'; nodeExe = 'node-20.19.0-abcd1234.exe'; launcher = 'launcher'; mode = 'scheduled-task'; taskNames = @('HosoTimetable','HosoTimetable-Watchdog'); port = 8787; projectRoot = $root; installedAt = '2026-12-20T00:00:00Z' }
  $stop = {
    $script:stopCalls++
    if ($script:target -eq 'abort') { throw 'StopService 失败' }
    $script:currentVersion = ''
    return $true
  }
  $start = {
    $script:startCalls++
    if ($script:target -eq 'ok') { $script:currentVersion = '1.1.0' }
    elseif ($script:target -eq 'fail') { if ($script:startCalls -eq 1) { $script:currentVersion = '1.1.0-broken' } else { $script:currentVersion = '1.0.0' } }
    else { $script:currentVersion = '1.1.0-broken' }
    return $true
  }
  $probe = { @{ Status = 'ok'; Health = @{ app = 'hoso-timetable'; version = $script:currentVersion; cache = @{ state = 'ok' } }; ElapsedMs = 1 } }
  return (Invoke-HosoUpgradeSwap -ProjectRoot $root -DataDir $dataDir -NewLauncherDir (Join-Path $dataDir 'launcher.next') -NewState $newState -StopService $stop -StartService $start -ProbeHealth $probe -HealthTimeoutSec 1)
}
function Snapshot([string]$root, [string]$dataDir) {
  $dist = Join-Path $root 'dist/index.html'
  $launcher = Join-Path $dataDir 'launcher/start-hidden.vbs'
  $state = Join-Path $dataDir 'install-state.json'
  @{
    dist = if (Test-Path $dist) { [IO.File]::ReadAllText($dist) } else { '' }
    launcher = if (Test-Path $launcher) { [IO.File]::ReadAllText($launcher) } else { '' }
    state = if (Test-Path $state) { [IO.File]::ReadAllText($state) } else { '' }
    finalVersion = if ($script:lastFinal -and $script:lastFinal.Health) { [string]$script:lastFinal.Health.version } else { '' }
  }
}
$out = @{}
foreach ($case in @(
  @{ name = 'ok'; root = ${q(ok.root)}; data = ${q(ok.dataDir)} },
  @{ name = 'fail'; root = ${q(fail.root)}; data = ${q(fail.dataDir)} },
  @{ name = 'abort'; root = ${q(abort.root)}; data = ${q(abort.dataDir)} },
  @{ name = 'first'; root = ${q(first.root)}; data = ${q(first.dataDir)} }
)) {
  $r = New-Ctx $case.root $case.data $case.name
  $script:lastFinal = $r.FinalHealth
  $out[$case.name] = @{ status = $r.Status; finalVersion = if ($r.FinalHealth -and $r.FinalHealth.Health) { [string]$r.FinalHealth.Health.version } else { '' }; files = (Snapshot $case.root $case.data); stopCalls = $script:stopCalls; startCalls = $script:startCalls }
}
$out | ConvertTo-Json -Compress -Depth 8`,
  );
  assert.equal(result.code, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  const out = jsonOut(result);

  assert.equal(out.ok.status, 'upgraded');
  assert.equal(out.ok.finalVersion, '1.1.0');
  assert.equal(out.ok.files.dist, 'NEW-DIST-BYTES');
  assert.equal(out.ok.files.launcher, 'NEW-LAUNCHER-BYTES');
  assert.equal(JSON.parse(out.ok.files.state).version, '1.1.0');

  assert.equal(out.fail.status, 'rolled-back');
  assert.equal(out.fail.files.dist, 'OLD-DIST-BYTES', '旧 dist 必须字节级恢复');
  assert.equal(out.fail.files.launcher, 'OLD-LAUNCHER-BYTES', '旧启动器必须字节级恢复');
  assert.equal(out.fail.files.state, fail.oldState, '旧 install-state.json 必须字节级恢复');
  assert.equal(out.fail.finalVersion, '1.0.0', '旧服务健康必须重新通过');
  assert.ok(read(path.join(fail.root, 'dist', 'assets', 'old.js')) === 'OLD-ASSET');

  assert.equal(out.abort.status, 'aborted');
  assert.equal(out.abort.files.dist, 'OLD-DIST-BYTES');
  assert.equal(out.abort.files.launcher, 'OLD-LAUNCHER-BYTES');
  assert.equal(out.abort.files.state, abort.oldState);

  assert.equal(out.first.status, 'first-install-failed');
  assert.equal(out.first.files.dist, '', '首次安装失败需移除本次新 dist');
  assert.equal(out.first.files.launcher, '');
  assert.equal(out.first.files.state, '');
});

test('install -DryRun 不创建数据目录/不注册任务/不调用构建，并输出任务名、参数与启动方式', { skip: SKIP }, async (t) => {
  const temp = makeTempDir(t);
  const projectRoot = path.join(temp, '项目 根');
  const dataDir = path.join(temp, '数据 目录', 'HosoTimetable');
  fs.mkdirSync(projectRoot, { recursive: true });
  const before = await powershell([
    '-Command',
    "[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); @(Get-ScheduledTask -TaskName 'HosoTimetable*' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty TaskName) | ConvertTo-Json -Compress",
  ]);
  const result = await runScript('install-windows.ps1', ['-DryRun', '-ProjectRoot', projectRoot, '-DataDir', dataDir]);
  assert.equal(result.code, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  assert.match(result.stdout, /HosoTimetable-Watchdog/);
  assert.match(result.stdout, /HosoTimetable/);
  assert.match(result.stdout, /\/\/B \/\/Nologo/);
  assert.match(result.stdout, /runtime/);
  assert.match(result.stdout, /node-/);
  assert.match(result.stdout, /项目 根/);
  assert.match(result.stdout, /PLAN: /);
  const plan = planOut(result);
  assert.ok(Array.isArray(plan.buildCommands) && plan.buildCommands.some((c) => c.includes('build:next')));
  assert.ok(!plan.buildCommands.some((c) => /run build(?!:next)/.test(c)));
  assert.equal(plan.taskNames.length, 2);
  assert.equal(fs.existsSync(dataDir), false, '-DryRun 不得创建数据目录');
  assert.equal(fs.existsSync(path.join(projectRoot, 'dist.next')), false, '-DryRun 不得构建');
  assert.equal(fs.existsSync(path.join(projectRoot, 'launcher.next')), false);
  const after = await powershell([
    '-Command',
    "[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); @(Get-ScheduledTask -TaskName 'HosoTimetable*' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty TaskName) | ConvertTo-Json -Compress",
  ]);
  assert.equal(after.stdout.trim(), before.stdout.trim(), '任务列表不得变化');
});

test('计划任务动作参数含 RestartCount=3/RestartInterval=1min、登录触发、Limited、AllowStartIfOnBatteries、ExecutionTimeLimit=Zero，以及看门狗 2 分钟重复', { skip: SKIP }, async (t) => {
  const temp = makeTempDir(t);
  const projectRoot = path.join(temp, '项目 根');
  const dataDir = path.join(temp, '数据 目录');
  fs.mkdirSync(projectRoot, { recursive: true });
  const result = await runScript('install-windows.ps1', ['-DryRun', '-ProjectRoot', projectRoot, '-DataDir', dataDir]);
  assert.equal(result.code, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  const plan = planOut(result);
  assert.deepEqual(plan.taskNames, ['HosoTimetable', 'HosoTimetable-Watchdog']);
  const main = plan.taskArgs.main;
  assert.equal(main.restartCount, 3);
  assert.equal(main.restartInterval, '1min');
  assert.equal(main.trigger, 'LogonTrigger -AtLogOn');
  assert.equal(main.runLevel, 'Limited');
  assert.equal(main.allowStartIfOnBatteries, true);
  assert.equal(main.dontStopIfGoingOnBatteries, true);
  assert.equal(main.startWhenAvailable, true);
  assert.equal(main.multipleInstances, 'IgnoreNew');
  assert.equal(main.executionTimeLimit, 'Zero');
  assert.match(main.arguments, /\/\/B \/\/Nologo/);
  assert.match(main.arguments, /start-hidden\.vbs/);
  assert.equal(main.workingDirectory, plan.projectRoot);
  assert.ok(main.workingDirectory.endsWith('项目 根'));
  const watchdog = plan.taskArgs.watchdog;
  assert.equal(watchdog.repetitionInterval, '2min');
  assert.equal(watchdog.repetitionDuration, 'unlimited');
  assert.equal(watchdog.executionTimeLimit, '1min');
  assert.equal(watchdog.multipleInstances, 'IgnoreNew');
  assert.match(watchdog.arguments, /health-repair\.vbs/);
  assert.ok(plan.taskArgs.main.action.toLowerCase().includes('wscript.exe'));
  assert.ok(plan.runtimePath.includes('runtime'));
  assert.ok(['vbs', 'powershell'].includes(plan.launcherMode));
  assert.equal(typeof plan.startupFallback.enabled, 'boolean');
  assert.ok(plan.portOwnership);
  assert.ok(plan.distSwap);
});

test('端口 health 判定：本服务 ok、连接拒绝 down、其他 app/坏 JSON foreign、refreshing + refreshStartedAt>90s 为 hang', { skip: SKIP }, async (t) => {
  const okUrl = await startHttpMock(t, healthPayload());
  const foreignUrl = await startHttpMock(t, { app: 'other-service', version: '9.9.9', dataDir: 'x' });
  const badJsonUrl = await startHttpMock(t, null, { raw: '{ this is not json' });
  const noIdentityUrl = await startHttpMock(t, { app: 'hoso-timetable', version: '1.1.0' });
  const hangUrl = await startHttpMock(
    t,
    healthPayload({
      refreshing: true,
      refreshStartedAt: new Date(Date.now() - 120000).toISOString(),
      lastAttempt: { at: new Date().toISOString(), ok: false, error: null },
    }),
  );
  const oldLastAttemptUrl = await startHttpMock(
    t,
    healthPayload({ lastAttempt: { at: new Date(Date.now() - 600000).toISOString(), ok: false, error: null } }),
  );
  const freshRefreshUrl = await startHttpMock(
    t,
    healthPayload({ refreshing: true, refreshStartedAt: new Date(Date.now() - 1000).toISOString() }),
  );
  const closedPort = await getFreeClosedPort();
  const hangingUrl = await startHangingMock(t);

  const result = await runPs(
    t,
    `${DOT_SOURCE}
$cases = [ordered]@{
  ok = ${q(okUrl)}
  down = ${q(`http://127.0.0.1:${closedPort}/api/health`)}
  foreign = ${q(foreignUrl)}
  badJson = ${q(badJsonUrl)}
  noIdentity = ${q(noIdentityUrl)}
  hang = ${q(hangUrl)}
  oldLastAttempt = ${q(oldLastAttemptUrl)}
  freshRefresh = ${q(freshRefreshUrl)}
  hanging = ${q(hangingUrl)}
}
$out = [ordered]@{}
foreach ($key in $cases.Keys) {
  $p = Get-HealthProbe $cases[$key] 3
  $out[$key] = @{ status = $p.Status; elapsedMs = $p.ElapsedMs; app = if ($p.Health) { [string]$p.Health.app } else { '' } }
}
$out | ConvertTo-Json -Compress -Depth 5`,
  );
  assert.equal(result.code, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  const out = jsonOut(result);
  assert.equal(out.ok.status, 'ok');
  assert.equal(out.ok.app, 'hoso-timetable');
  assert.equal(out.down.status, 'down', '连接拒绝且无监听才是 down');
  assert.equal(out.foreign.status, 'foreign');
  assert.equal(out.badJson.status, 'foreign');
  assert.equal(out.noIdentity.status, 'foreign', '缺少 dataDir 身份字段不得判 ok');
  assert.equal(out.hang.status, 'hang', '挂死只看 refreshing + refreshStartedAt');
  assert.equal(out.oldLastAttempt.status, 'ok', '不得用 lastAttempt.at 判挂死');
  assert.equal(out.freshRefresh.status, 'ok', '未超过 90s 的刷新不算挂死');
  assert.equal(out.hanging.status, 'foreign', '有监听但无有效 health 只记 foreign，不得判成无监听');
  for (const key of Object.keys(out)) {
    assert.ok(Number.isFinite(out[key].elapsedMs) && out[key].elapsedMs >= 0, `${key} 必须返回 ElapsedMs`);
  }
});

test('看门狗决策矩阵：宽限、连续 2 次 down 才拉起、foreign 不杀、hang 连续 2 次重启、2 分钟节流', { skip: SKIP }, async (t) => {
  const foreignUrl = await startHttpMock(t, { app: 'other-service', version: '9' });
  const result = await runPs(
    t,
    `${DOT_SOURCE}
$now = [datetime]::Parse('2026-12-20T12:00:00Z', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind)
$recent = $now.AddSeconds(-10)
$old = $now.AddHours(-2)
function Fmt([string]$name, $r) {
  return @{ name = $name; action = $r.Action; failures = $r.State.failures; hangs = $r.State.hangs; lastActionAt = if ($r.State.lastActionAt) { ([datetime]$r.State.lastActionAt).ToString('o') } else { '' } }
}
$rows = @()
$s = @{ failures = 0; hangs = 0; lastActionAt = $null }
$rows += Fmt 'grace' (Get-WatchdogAction 'down' $s $now $recent)
$r = Get-WatchdogAction 'down' @{ failures = 0; hangs = 0; lastActionAt = $null } $now $old
$rows += Fmt 'down-1' $r
$r2 = Get-WatchdogAction 'down' $r.State $now.AddSeconds(5) $old
$rows += Fmt 'down-2' $r2
$rows += Fmt 'throttle' (Get-WatchdogAction 'down' $r2.State $now.AddSeconds(6) $old)
$rows += Fmt 'foreign' (Get-WatchdogAction 'foreign' @{ failures = 2; hangs = 0; lastActionAt = $old } $now $old)
$rows += Fmt 'ok' (Get-WatchdogAction 'ok' @{ failures = 1; hangs = 1; lastActionAt = $old } $now $old)
$h1 = Get-WatchdogAction 'hang' @{ failures = 0; hangs = 0; lastActionAt = $null } $now $old
$rows += Fmt 'hang-1' $h1
$rows += Fmt 'hang-2' (Get-WatchdogAction 'hang' $h1.State $now.AddSeconds(5) $old)
$rows += Fmt 'hang-throttle' (Get-WatchdogAction 'hang' @{ failures = 0; hangs = 2; lastActionAt = $now.AddSeconds(-30) } $now $old)
$rows | ConvertTo-Json -Compress -Depth 6`,
  );
  assert.equal(result.code, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  const rows = jsonOut(result);
  const byName = Object.fromEntries(rows.map((row) => [row.name, row]));
  assert.equal(byName.grace.action, 'grace');
  assert.equal(byName.grace.failures, 0);
  assert.equal(byName['down-1'].action, 'none');
  assert.equal(byName['down-1'].failures, 1);
  assert.equal(byName['down-2'].action, 'start');
  assert.equal(byName['down-2'].failures, 2);
  assert.match(byName['down-2'].lastActionAt, /^2026-12-20T12:00:05/, '动作时间必须写入 State');
  assert.equal(byName.throttle.action, 'throttle');
  assert.equal(byName.foreign.action, 'log-foreign');
  assert.equal(byName.foreign.failures, 0);
  assert.equal(byName.foreign.hangs, 0);
  assert.equal(byName.ok.action, 'none');
  assert.equal(byName.ok.failures, 0);
  assert.equal(byName['hang-1'].action, 'none');
  assert.equal(byName['hang-1'].hangs, 1);
  assert.equal(byName['hang-2'].action, 'restart-hang');
  assert.equal(byName['hang-2'].hangs, 2);
  assert.equal(byName['hang-throttle'].action, 'throttle');

  // health-repair.ps1 复用同一决策函数：foreign 只记日志、不启动/杀进程
  const repairDir = path.join(makeTempDir(t), '数据 目录');
  fs.mkdirSync(repairDir, { recursive: true });
  const statePath = path.join(repairDir, 'watchdog.state.json');
  const repair = await runScript('health-repair.ps1', [
    '-DataDir', repairDir,
    '-HealthUrl', foreignUrl,
    '-Now', '2026-12-20T12:00:00Z',
    '-StatePath', statePath,
  ]);
  assert.equal(repair.code, 0, `stdout=${repair.stdout}\nstderr=${repair.stderr}`);
  assert.match(read(path.join(repairDir, 'logs', 'watchdog.log')), /foreign log-foreign/);
  assert.equal(JSON.parse(read(statePath)).failures, 0);
  assert.equal(fs.existsSync(path.join(repairDir, 'logs', 'watchdog.last')), false, 'foreign 不得写节流戳或执行动作');

  // 连续 2 次 down 触发 start：动作前写 watchdog.last，日志轮转路径可用
  write(statePath, JSON.stringify({ failures: 1, hangs: 0, lastActionAt: null }));
  const closed = await getFreeClosedPort();
  const down = await runScript('health-repair.ps1', [
    '-DataDir', repairDir,
    '-HealthUrl', `http://127.0.0.1:${closed}/api/health`,
    '-Now', '2026-12-20T12:30:00Z',
    '-StatePath', statePath,
  ]);
  assert.equal(down.code, 0, `stdout=${down.stdout}\nstderr=${down.stderr}`);
  assert.match(read(path.join(repairDir, 'logs', 'watchdog.log')), /fail start/);
  assert.equal(JSON.parse(read(statePath)).failures, 2);
  assert.match(read(path.join(repairDir, 'logs', 'watchdog.last')), /^2026-12-20T12:30:00/);
});

test('卸载默认保留数据；-DryRun 列出将删项；Remove-VerifiedDataDir 只删带 install-state 标记的指定临时目录', { skip: SKIP }, async (t) => {
  const temp = makeTempDir(t);
  const projectRoot = path.join(temp, '项目 根');
  const dataDir = path.join(temp, '数据 目录', 'HosoTimetable');
  fs.mkdirSync(projectRoot, { recursive: true });
  for (const sub of ['data', 'cache', 'logs', 'runtime', 'launcher']) fs.mkdirSync(path.join(dataDir, sub), { recursive: true });
  write(path.join(dataDir, 'install-state.json'), JSON.stringify({ version: '1.1.0', dataDir }));
  write(path.join(dataDir, 'data', 'schedule.json'), 'KEEP-ME');
  write(path.join(dataDir, 'launcher', 'start-hidden.vbs'), 'LAUNCHER');

  const dry = await runScript('uninstall-windows.ps1', ['-DryRun', '-ProjectRoot', projectRoot, '-DataDir', dataDir]);
  assert.equal(dry.code, 0, `stdout=${dry.stdout}\nstderr=${dry.stderr}`);
  assert.match(dry.stdout, /HosoTimetable-Watchdog/);
  assert.match(dry.stdout, /launcher/);
  assert.match(dry.stdout, /install-state\.json/);
  assert.match(dry.stdout, /保留/);
  assert.equal(read(path.join(dataDir, 'data', 'schedule.json')), 'KEEP-ME');
  assert.equal(read(path.join(dataDir, 'launcher', 'start-hidden.vbs')), 'LAUNCHER');

  const valid = path.join(temp, '有效 目录');
  const noMark = path.join(temp, '无标记 目录');
  const mismatch = path.join(temp, '标记不符 目录');
  const unknown = path.join(temp, '未知 目录');
  for (const dir of [valid, noMark, mismatch, unknown]) {
    fs.mkdirSync(dir, { recursive: true });
    write(path.join(dir, 'sentinel.txt'), 'KEEP');
  }
  write(path.join(valid, 'install-state.json'), JSON.stringify({ version: '1.1.0', dataDir: valid }));
  write(path.join(mismatch, 'install-state.json'), JSON.stringify({ version: '1.1.0', dataDir: path.join(temp, '别的目录') }));
  write(path.join(unknown, 'install-state.json'), JSON.stringify({ version: '1.1.0', dataDir: unknown }));
  const driveRoot = path.parse(temp).root;
  const userProfile = os.homedir();

  const result = await runPs(
    t,
    `${DOT_SOURCE}
function Try-Remove([string]$dir, [string]$defaultDir, [string]$configuredDir) {
  try { Remove-VerifiedDataDir $dir $defaultDir $configuredDir; return 'deleted' } catch { return ('error:' + $_.Exception.Message) }
}
$allowedConfigured = ${q(valid)}
$out = [ordered]@{}
$out.valid = Try-Remove ${q(valid)} ${q(valid)} $allowedConfigured
$out.noMark = Try-Remove ${q(noMark)} ${q(noMark)} ${q(noMark)}
$out.mismatch = Try-Remove ${q(mismatch)} ${q(mismatch)} ${q(mismatch)}
$out.unknown = Try-Remove ${q(unknown)} ${q(valid)} ${q(valid)}
$out.driveRoot = Try-Remove ${q(driveRoot)} ${q(driveRoot)} ${q(driveRoot)}
$out.userProfile = Try-Remove ${q(userProfile)} ${q(userProfile)} ${q(userProfile)}
$out.preserved = @{
  valid = Test-Path (Join-Path ${q(valid)} 'sentinel.txt')
  noMark = Test-Path (Join-Path ${q(noMark)} 'sentinel.txt')
  mismatch = Test-Path (Join-Path ${q(mismatch)} 'sentinel.txt')
  unknown = Test-Path (Join-Path ${q(unknown)} 'sentinel.txt')
}
$out | ConvertTo-Json -Compress -Depth 6`,
  );
  assert.equal(result.code, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  const out = jsonOut(result);
  assert.equal(out.valid, 'deleted');
  assert.equal(out.preserved.valid, false, '已验证目录必须递归删除');
  for (const key of ['noMark', 'mismatch', 'unknown', 'driveRoot', 'userProfile']) {
    assert.match(out[key], /^error:/, `${key} 必须抛错`);
  }
  assert.equal(out.preserved.noMark, true);
  assert.equal(out.preserved.mismatch, true);
  assert.equal(out.preserved.unknown, true);
  assert.equal(read(path.join(noMark, 'sentinel.txt')), 'KEEP');
});

test('脚本无管理员自提升；stop 只按 pid+路径+命令行匹配，不包含通配杀 node 的语句', { skip: SKIP }, async (t) => {
  function listPs1(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...listPs1(full));
      else if (entry.name.endsWith('.ps1')) out.push(full);
    }
    return out;
  }
  const files = listPs1(SCRIPTS);
  assert.ok(files.length >= 6, '缺少脚本文件');
  const texts = Object.fromEntries(files.map((file) => [path.relative(SCRIPTS, file), read(file)]));
  for (const [name, text] of Object.entries(texts)) {
    assert.equal(fs.readFileSync(path.join(SCRIPTS, name)).subarray(0, 3).toString('hex'), UTF8_BOM.toString('hex'), `${name} 必须 UTF-8 BOM`);
    assert.doesNotMatch(text, /-Verb\s+RunAs/i, `${name} 不得自提升`);
    assert.doesNotMatch(text, /Get-Process\s+(node|node\.exe)[^|]*\|\s*Stop-Process/i);
    assert.doesNotMatch(text, /Stop-Process\s+-Name\s+(node|node\.exe)/i);
    assert.match(text, /\[Console\]::OutputEncoding\s*=\s*\[Text\.UTF8Encoding\]::new\(\)/, `${name} 需设置 ES 输出编码`);
  }
  const common = texts[path.join('lib', 'common.ps1')];
  assert.match(common, /runtime/);
  assert.match(common, /server\/index\.js/);
  assert.match(common, /Get-CimInstance\s+-ClassName\s+Win32_Process/);
  assert.match(common, /ExecutablePath/);
  assert.match(common, /CommandLine/);
  assert.match(common, /Stop-Process\s+-Id/);
  assert.match(common, /function\s+Stop-OwnedService/);
  assert.match(common, /function\s+Start-OwnedService/);
  const parsed = await runPs(
    t,
    `$ErrorActionPreference = 'Stop'\n$count = 0\nforeach ($f in @(Get-ChildItem -LiteralPath ${q(SCRIPTS)} -Recurse -Filter '*.ps1')) {\n  $errs = $null\n  [System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$null, [ref]$errs) | Out-Null\n  $count += @($errs).Count\n}\n$count`,
  );
  assert.equal(parsed.code, 0, `stdout=${parsed.stdout}\nstderr=${parsed.stderr}`);
  assert.match(parsed.stdout.trim(), /^0$/, '所有脚本必须能被 PowerShell 5.1 解析');
  const install = texts['install-windows.ps1'];
  assert.doesNotMatch(install, /npm(\.cmd)?\s+run\s+build(?!:next)/);
  assert.match(install, /build:next/);
});
