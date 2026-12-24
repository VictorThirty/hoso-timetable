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
  function scenario(name, { withOld = true, oldLauncher = 'start-hidden.vbs', oldMode = 'scheduled-task' } = {}) {
    const root = path.join(makeTempDir(t), `项目 ${name} 空格`);
    const dataDir = path.join(root, '数据 目录');
    const oldState = JSON.stringify({ version: '1.0.0', dist: 'dist', runtime: 'runtime', nodeExe: 'node-1.0.0.exe', launcher: 'launcher', mode: oldMode, taskNames: oldMode === 'scheduled-task' ? ['HosoTimetable', 'HosoTimetable-Watchdog'] : [], port: 8787, projectRoot: root, dataDir, installedAt: '2026-01-01T00:00:00Z' });
    if (withOld) {
      write(path.join(root, 'dist', 'index.html'), 'OLD-DIST-BYTES');
      write(path.join(root, 'dist', 'assets', 'old.js'), 'OLD-ASSET');
      write(path.join(dataDir, 'launcher', oldLauncher), 'OLD-LAUNCHER-BYTES');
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
  // 旧安装是 powershell 启动器 + 启动文件夹模式；新安装是 vbs + 计划任务模式
  const mode = scenario('mode', { oldLauncher: 'start-hidden.ps1', oldMode: 'startup-folder' });

  const result = await runPs(
    t,
    `${DOT_SOURCE}
function New-Ctx([string]$root, [string]$dataDir, [string]$target) {
  $script:currentVersion = '1.0.0'
  $script:startCalls = 0
  $script:stopCalls = 0
  $script:target = $target
  $script:ctxData = $dataDir
  $script:startObserved = @()
  $newState = @{ version = '1.1.0'; dist = 'dist'; runtime = 'runtime'; nodeExe = 'node-20.19.0-abcd1234.exe'; launcher = 'launcher'; mode = 'scheduled-task'; taskNames = @('HosoTimetable','HosoTimetable-Watchdog'); port = 8787; projectRoot = $root; dataDir = $dataDir; installedAt = '2026-12-20T00:00:00Z' }
  $stop = {
    $script:stopCalls++
    if ($script:target -eq 'abort') { throw 'StopService 失败' }
    $script:currentVersion = ''
    return $true
  }
  $start = {
    $script:startCalls++
    # 与安装器 -StartService 相同：每次启动都从当前落盘状态与 launcher 实际文件推导
    $state = Get-HosoInstallState $script:ctxData
    $action = Get-HosoLauncherAction $script:ctxData
    $script:startObserved += ('{0}|{1}' -f [string](Get-HosoProp $state 'mode'), $action.LauncherMode)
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
  $launcherDir = Join-Path $dataDir 'launcher'
  $launcher = if (Test-Path -LiteralPath $launcherDir) { @(Get-ChildItem -LiteralPath $launcherDir -File -Force | Select-Object -First 1) } else { @() }
  $state = Join-Path $dataDir 'install-state.json'
  @{
    dist = if (Test-Path $dist) { [IO.File]::ReadAllText($dist) } else { '' }
    launcher = if ($launcher.Count -gt 0) { [IO.File]::ReadAllText($launcher[0].FullName) } else { '' }
    state = if (Test-Path $state) { [IO.File]::ReadAllText($state) } else { '' }
    finalVersion = if ($script:lastFinal -and $script:lastFinal.Health) { [string]$script:lastFinal.Health.version } else { '' }
  }
}
$out = @{}
foreach ($case in @(
  @{ name = 'ok'; root = ${q(ok.root)}; data = ${q(ok.dataDir)} },
  @{ name = 'fail'; root = ${q(fail.root)}; data = ${q(fail.dataDir)} },
  @{ name = 'abort'; root = ${q(abort.root)}; data = ${q(abort.dataDir)} },
  @{ name = 'first'; root = ${q(first.root)}; data = ${q(first.dataDir)} },
  @{ name = 'mode'; root = ${q(mode.root)}; data = ${q(mode.dataDir)}; behavior = 'fail' }
)) {
  $behavior = $case.name
  if ($case.ContainsKey('behavior')) { $behavior = $case.behavior }
  $r = New-Ctx $case.root $case.data $behavior
  $script:lastFinal = $r.FinalHealth
  $out[$case.name] = @{ status = $r.Status; finalVersion = if ($r.FinalHealth -and $r.FinalHealth.Health) { [string]$r.FinalHealth.Health.version } else { '' }; files = (Snapshot $case.root $case.data); stopCalls = $script:stopCalls; startCalls = $script:startCalls; startObserved = $script:startObserved }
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

  // 回滚后 -StartService 必须看到旧状态/旧启动器，而不是新版本的 mode/launcherMode
  assert.equal(out.mode.status, 'rolled-back');
  assert.equal(out.mode.files.state, mode.oldState);
  assert.equal(out.mode.files.dist, 'OLD-DIST-BYTES');
  assert.equal(out.mode.files.launcher, 'OLD-LAUNCHER-BYTES');
  assert.deepEqual(out.mode.startObserved, ['scheduled-task|vbs', 'startup-folder|powershell']);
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
  assert.equal(watchdog.repetitionIntervalIso, 'PT2M');
  assert.equal(watchdog.repetitionDuration, 'P3650D', 'PLAN 必须与真实注册的 P3650D 一致');
  // DryRun PLAN 的触发形状必须与真实注册同构：登录触发 + +1min 起的时间触发（双触发数组）
  assert.equal(watchdog.trigger, 'LogonTrigger -AtLogOn', '登录触发必须保留');
  assert.deepEqual(watchdog.triggers.map((t) => t.class), ['MSFT_TaskLogonTrigger', 'MSFT_TaskTimeTrigger']);
  assert.equal(watchdog.triggers[0].repetition, null);
  assert.equal(watchdog.triggers[1].trigger, 'OnceTrigger +1min');
  assert.equal(watchdog.triggers[1].repetitionInterval, 'PT2M');
  assert.equal(watchdog.triggers[1].repetitionDuration, 'P3650D');
  assert.equal(watchdog.fallback.class, 'MSFT_TaskLogonTrigger');
  assert.equal(watchdog.fallback.repetitionDuration, 'P3650D', '降级路径也必须保留 P3650D');
  assert.match(watchdog.fallback.warning, /降级为登录触发上的重复/);
  assert.equal(watchdog.executionTimeLimit, '1min');
  assert.equal(watchdog.multipleInstances, 'IgnoreNew');
  assert.match(watchdog.arguments, /health-repair\.vbs/);
  assert.ok(plan.taskArgs.main.action.toLowerCase().includes('wscript.exe'));
  assert.ok(plan.runtimePath.includes('runtime'));
  assert.ok(['vbs', 'powershell'].includes(plan.launcherMode));
  assert.equal(typeof plan.startupFallback.enabled, 'boolean');
  assert.ok(plan.portOwnership);
  assert.ok(plan.distSwap);
  assert.equal(watchdog.trigger, 'LogonTrigger -AtLogOn');

  // 看门狗重复失败时只降级 Repetition，不替换登录触发器、不触发启动文件夹回退
  const installText = read(path.join(SCRIPTS, 'install-windows.ps1'));
  assert.doesNotMatch(installText, /\[TimeSpan\]::MaxValue/);
  // DryRun PLAN 必须与实际注册同构：双触发数组 + P3650D，不得再出现 unlimited 的 PLAN 值
  assert.match(installText, /triggers = @\(/);
  assert.match(installText, /repetitionDuration = 'P3650D'/);
  assert.doesNotMatch(installText, /repetitionDuration = 'unlimited'/);
  assert.doesNotMatch(installText, /\$watchdogTrigger = New-ScheduledTaskTrigger -Once/);
  assert.match(installText, /\$watchdogTrigger = New-ScheduledTaskTrigger -AtLogOn -User \$currentUser/);
  assert.match(installText, /-RepetitionInterval \(New-TimeSpan -Minutes 2\)/);
  assert.match(installText, /-RepetitionDuration \(New-TimeSpan -Days 3650\)/);
  // 上面的 doesNotMatch 只防旧写法，不能发现第二触发被整体删除：补正向断言
  assert.match(installText, /\$watchdogRepeatTrigger = New-ScheduledTaskTrigger -Once -At \(Get-Date\)\.AddMinutes\(1\) -RepetitionInterval \(New-TimeSpan -Minutes 2\) -RepetitionDuration \(New-TimeSpan -Days 3650\)/, '必须注册 +1min 起、PT2M/P3650D 的时间触发');
  assert.match(installText, /\$watchdogTriggers = if \(\$null -ne \$watchdogRepeatTrigger\) \{ @\(\$watchdogTrigger, \$watchdogRepeatTrigger\) \} else \{ @\(\$watchdogTrigger\) \}/, '看门狗触发数组必须含登录触发与时间触发，并保留单触发降级');
  assert.match(installText, /Register-ScheduledTask -TaskName \$WATCHDOG_TASK -Action \$watchdogAction -Trigger \$watchdogTriggers/, '注册必须传双触发数组');
  assert.match(installText, /\$watchdogTrigger\.Repetition = \$repetition/, '降级路径必须把重复挂回登录触发');
  assert.match(installText, /警告：无法建立立即重复的触发，已降级为登录触发上的重复/, '降级路径必须给出中文警告');
  assert.match(installText, /警告：看门狗任务注册失败/);
  assert.match(installText, /主任务已注册；将由启动流程重试/);
});

test('看门狗双触发与降级路径：-DryRun + 静态/只读触发对象断言，不注册真实任务', { skip: SKIP }, async (t) => {
  const temp = makeTempDir(t);
  const projectRoot = path.join(temp, '项目 根');
  const dataDir = path.join(temp, '数据 目录');
  fs.mkdirSync(projectRoot, { recursive: true });
  const listTasks = () => powershell([
    '-Command',
    "[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); @(Get-ScheduledTask -TaskName 'HosoTimetable*' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty TaskName) | ConvertTo-Json -Compress",
  ]);
  const before = await listTasks();
  const dry = await runScript('install-windows.ps1', ['-DryRun', '-ProjectRoot', projectRoot, '-DataDir', dataDir]);
  assert.equal(dry.code, 0, `stdout=${dry.stdout}\nstderr=${dry.stderr}`);
  const plan = planOut(dry);
  assert.deepEqual(plan.taskNames, ['HosoTimetable', 'HosoTimetable-Watchdog']);
  assert.equal(plan.taskArgs.watchdog.trigger, 'LogonTrigger -AtLogOn', '登录触发必须保留');
  assert.equal(plan.taskArgs.watchdog.repetitionInterval, '2min');
  assert.equal(plan.taskArgs.watchdog.repetitionDuration, 'P3650D', 'PLAN 不得再写 unlimited');
  assert.equal(plan.taskArgs.watchdog.repetitionIntervalIso, 'PT2M');
  assert.deepEqual(plan.taskArgs.watchdog.triggers.map((t) => t.class), ['MSFT_TaskLogonTrigger', 'MSFT_TaskTimeTrigger']);
  assert.equal(plan.taskArgs.watchdog.triggers[1].repetitionDuration, 'P3650D');
  assert.equal(plan.taskArgs.watchdog.fallback.repetitionDuration, 'P3650D');
  assert.equal(fs.existsSync(dataDir), false, '-DryRun 不得创建数据目录');

  const installText = read(path.join(SCRIPTS, 'install-windows.ps1'));
  // 第二触发：+1min 起的 Once 时间触发（PT2M/P3650D），与登录触发组成数组传给 -Trigger
  assert.match(installText, /\$watchdogRepeatTrigger = New-ScheduledTaskTrigger -Once -At \(Get-Date\)\.AddMinutes\(1\) -RepetitionInterval \(New-TimeSpan -Minutes 2\) -RepetitionDuration \(New-TimeSpan -Days 3650\)/, '必须注册 +1min 起的时间触发');
  assert.match(installText, /\$watchdogTriggers = if \(\$null -ne \$watchdogRepeatTrigger\) \{ @\(\$watchdogTrigger, \$watchdogRepeatTrigger\) \} else \{ @\(\$watchdogTrigger\) \}/, '双触发数组与单触发降级必须同时存在');
  assert.match(installText, /Register-ScheduledTask -TaskName \$WATCHDOG_TASK -Action \$watchdogAction -Trigger \$watchdogTriggers/, '看门狗注册必须传双触发数组');
  // 降级路径：构造失败时把重复挂回登录触发，并给出警告
  assert.match(installText, /\$repetition = \(New-ScheduledTaskTrigger -Once -At \(Get-Date\) -RepetitionInterval \(New-TimeSpan -Minutes 2\) -RepetitionDuration \(New-TimeSpan -Days 3650\)\)\.Repetition/);
  assert.match(installText, /\$watchdogTrigger\.Repetition = \$repetition/);
  assert.match(installText, /警告：无法建立立即重复的触发，已降级为登录触发上的重复/);

  // 只读构造同样的触发对象，验证 PT2M/P3650D/+1min 与降级后的 Repetition 契约；
  // 全程不调用 Register-ScheduledTask，不注册任何真实任务。
  const probe = await runPs(
    t,
    `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$logon = New-ScheduledTaskTrigger -AtLogOn -User $user
$repeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 2) -RepetitionDuration (New-TimeSpan -Days 3650)
$both = @($logon, $repeat)
$fallback = New-ScheduledTaskTrigger -AtLogOn -User $user
$fallback.Repetition = (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 2) -RepetitionDuration (New-TimeSpan -Days 3650)).Repetition
@{ count = $both.Count; classes = @($both | ForEach-Object { [string]$_.CimClass.CimSystemProperties.ClassName }); interval = [string]$repeat.Repetition.Interval; duration = [string]$repeat.Repetition.Duration; startOffsetSec = [math]::Round((([datetime]::Parse([string]$repeat.StartBoundary, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind)).ToUniversalTime() - [datetime]::UtcNow).TotalSeconds); fallbackClass = [string]$fallback.CimClass.CimSystemProperties.ClassName; fallbackInterval = [string]$fallback.Repetition.Interval; fallbackDuration = [string]$fallback.Repetition.Duration } | ConvertTo-Json -Compress -Depth 5`,
  );
  assert.equal(probe.code, 0, `stdout=${probe.stdout}\nstderr=${probe.stderr}`);
  const out = jsonOut(probe);
  assert.equal(out.count, 2, '双触发数组必须含登录触发与时间触发');
  assert.deepEqual(out.classes, ['MSFT_TaskLogonTrigger', 'MSFT_TaskTimeTrigger']);
  assert.equal(out.interval, 'PT2M');
  assert.equal(out.duration, 'P3650D');
  assert.ok(Math.abs(out.startOffsetSec - 60) < 30, `时间触发须从约 +1min 开始，实际 ${out.startOffsetSec}s`);
  assert.equal(out.fallbackClass, 'MSFT_TaskLogonTrigger');
  assert.equal(out.fallbackInterval, 'PT2M', '降级后重复间隔仍须为 2 分钟');
  assert.equal(out.fallbackDuration, 'P3650D');

  const after = await listTasks();
  assert.equal(after.stdout.trim(), before.stdout.trim(), '计划任务列表不得变化（未注册真实任务）');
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

  // 不传 -Now 时 [datetime] 参数可能绑定为 $null：必须回落到 UtcNow 且日志/状态正常写入
  const noNowDir = path.join(makeTempDir(t), '数据 目录');
  fs.mkdirSync(noNowDir, { recursive: true });
  const noNowState = path.join(noNowDir, 'watchdog.state.json');
  const noNow = await runScript('health-repair.ps1', [
    '-DataDir', noNowDir,
    '-HealthUrl', foreignUrl,
    '-StatePath', noNowState,
  ]);
  assert.equal(noNow.code, 0, `stdout=${noNow.stdout}\nstderr=${noNow.stderr}`);
  assert.match(read(path.join(noNowDir, 'logs', 'watchdog.log')), /foreign log-foreign/);
  assert.equal(JSON.parse(read(noNowState)).failures, 0);
});

test('空闲自动停机标记存在时看门狗跳过拉起并重置失败计数', { skip: SKIP }, async (t) => {
  const repairDir = path.join(makeTempDir(t), '数据 目录');
  fs.mkdirSync(repairDir, { recursive: true });
  const statePath = path.join(repairDir, 'watchdog.state.json');
  // 预置 failures=1：若无标记，下一次 down 探测就会触发 start
  write(statePath, JSON.stringify({ failures: 1, hangs: 0, lastActionAt: null }));
  write(
    path.join(repairDir, 'idle-stop.flag'),
    JSON.stringify({ at: '2026-12-20T12:00:00.000Z', pid: 1234, reason: 'idle' }),
  );
  const closed = await getFreeClosedPort();
  const res = await runScript('health-repair.ps1', [
    '-DataDir', repairDir,
    '-HealthUrl', `http://127.0.0.1:${closed}/api/health`,
    '-Now', '2026-12-20T12:30:00Z',
    '-StatePath', statePath,
  ]);
  assert.equal(res.code, 0, `stdout=${res.stdout}\nstderr=${res.stderr}`);
  assert.match(read(path.join(repairDir, 'logs', 'watchdog.log')), /idle skip/);
  assert.equal(JSON.parse(read(statePath)).failures, 0, '标记存在时应重置失败计数');
  assert.equal(fs.existsSync(path.join(repairDir, 'logs', 'watchdog.last')), false, '标记存在时不得执行拉起动作');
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
  // 安装状态唯一构造入口 + dataDir 标记（-PurgeData 前置条件）
  assert.match(install, /function\s+New-HosoInstallState/);
  assert.match(install, /dataDir = \$DataDir/);
  assert.match(install, /\$newState = New-HosoInstallState \$mode \$runtimePath/);
  assert.match(install, /installState = \$plannedState/);
  // -StartService 从当前落盘状态/launcher 推导，回滚时不会复用新版本 mode/launcherMode
  assert.match(install, /Get-HosoCurrentMode/);
  assert.match(install, /Get-HosoLauncherAction \$DataDir/);
  assert.match(common, /function\s+Get-HosoInstallState/);
  assert.match(common, /function\s+Get-HosoLauncherAction/);
  // 首次 cli-refresh 使用同一 HOSO_DATA_DIR 且 finally 恢复环境
  assert.match(install, /\$env:HOSO_DATA_DIR = \$DataDir/);
  assert.match(install, /\$previousDataDirEnv = \$env:HOSO_DATA_DIR/);
  assert.match(install, /\$env:HOSO_DATA_DIR = \$previousDataDirEnv/);
});

test('安装状态的真实形状含 dataDir，可通过 Remove-VerifiedDataDir 校验（真实 -PurgeData 前置条件）', { skip: SKIP }, async (t) => {
  const temp = makeTempDir(t);
  const projectRoot = path.join(temp, '项目 根');
  const planDataDir = path.join(temp, '计划 数据 目录');
  fs.mkdirSync(projectRoot, { recursive: true });
  const dry = await runScript('install-windows.ps1', ['-DryRun', '-ProjectRoot', projectRoot, '-DataDir', planDataDir]);
  assert.equal(dry.code, 0, `stdout=${dry.stdout}\nstderr=${dry.stderr}`);
  const plan = planOut(dry);
  for (const key of ['version', 'dist', 'runtime', 'nodeExe', 'launcher', 'mode', 'taskNames', 'port', 'projectRoot', 'dataDir', 'installedAt']) {
    assert.ok(Object.hasOwn(plan.installState, key), `安装状态缺少 ${key}`);
  }
  assert.equal(plan.installState.dataDir, plan.dataDir, '状态的 dataDir 必须与实际数据目录一致');

  // 用安装器产出的状态形状（仅把 dataDir 换成待删临时目录）走 -PurgeData 的同一道校验
  const target = path.join(temp, '真实 数据 目录');
  fs.mkdirSync(target, { recursive: true });
  write(path.join(target, 'install-state.json'), JSON.stringify({ ...plan.installState, dataDir: target }));
  write(path.join(target, 'data', 'schedule.json'), 'KEEP');
  const result = await runPs(
    t,
    `${DOT_SOURCE}
try { Remove-VerifiedDataDir ${q(target)} ${q(target)} ${q(target)}; 'deleted' } catch { 'error:' + $_.Exception.Message }`,
  );
  assert.equal(result.code, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  assert.equal(result.stdout.trim().split(/\r?\n/).pop(), 'deleted', '真实状态形状必须允许校验删除');
  assert.equal(fs.existsSync(target), false);
});

test('service-status 计划任务缺失时给中文修复提示并非 0', { skip: SKIP }, async (t) => {
  const existing = await powershell([
    '-Command',
    "[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); @(Get-ScheduledTask -TaskName 'HosoTimetable*' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty TaskName) | ConvertTo-Json -Compress",
  ]);
  if (/HosoTimetable/.test(existing.stdout)) {
    t.skip('本机已注册真实任务，跳过只读状态检查');
    return;
  }
  const dir = path.join(makeTempDir(t), '数据 目录');
  fs.mkdirSync(dir, { recursive: true });
  write(path.join(dir, 'install-state.json'), JSON.stringify({
    version: '1.1.0', mode: 'scheduled-task', port: 8787, dataDir: dir,
    taskNames: ['HosoTimetable', 'HosoTimetable-Watchdog'],
  }));
  const status = await runScript('service-status.ps1', ['-DataDir', dir]);
  assert.notEqual(status.code, 0, `stdout=${status.stdout}\nstderr=${status.stderr}`);
  assert.match(status.stdout, /任务 HosoTimetable：不存在/);
  assert.match(status.stdout, /任务 HosoTimetable-Watchdog：不存在/);
  assert.match(status.stdout, /请重新运行 npm run service:install 恢复任务/);
  assert.doesNotMatch(status.stdout, /doctor：/, '任务缺失时不得继续跑联网 doctor');
});
