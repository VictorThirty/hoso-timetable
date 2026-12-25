<#
  install-windows.ps1 — §6.2 免管理员安装/升级/回滚（登录常驻 + 隐藏启动）。
  UTF-8 with BOM；-DryRun 只读输出 PLAN: JSON，不写盘、不构建、不注册任务。
#>
param(
  [switch]$DryRun,
  [string]$ProjectRoot,
  [string]$DataDir
)

[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib/common.ps1')

$MAIN_TASK = 'HosoTimetable'
$WATCHDOG_TASK = 'HosoTimetable-Watchdog'
$MIN_NODE = @(22, 13)

if ([string]::IsNullOrWhiteSpace($ProjectRoot)) { $ProjectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..')) }
$ProjectRoot = Get-HosoFullPath $ProjectRoot
$defaultDataDir = Join-Path $env:LOCALAPPDATA 'HosoTimetable'
$configuredDataDir = if ([string]::IsNullOrWhiteSpace($env:HOSO_DATA_DIR)) { $defaultDataDir } else { $env:HOSO_DATA_DIR }
if ([string]::IsNullOrWhiteSpace($DataDir)) { $DataDir = $configuredDataDir }
$DataDir = Get-HosoFullPath $DataDir
$port = Get-HosoServicePort $DataDir
$healthUrl = "http://127.0.0.1:$port/api/health"
$currentUser = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$wscript = Join-Path $env:WINDIR 'System32/wscript.exe'
$startupFolder = Join-Path $env:APPDATA 'Microsoft/Windows/Start Menu/Programs/Startup'
$startupShortcut = Join-Path $startupFolder 'HosoTimetable.lnk'

function Get-HosoAppVersion {
  try {
    $pkg = (Get-Content -LiteralPath (Join-Path $ProjectRoot 'package.json') -Raw -Encoding UTF8) | ConvertFrom-Json
    $v = [string](Get-HosoProp $pkg 'version')
    if ($v -ne '') { return $v }
  } catch { }
  return '0.0.0'
}

function Get-HosoNodeInfo {
  $cmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -eq $cmd -or [string]::IsNullOrWhiteSpace([string]$cmd.Source)) { throw '未找到 node.exe（请安装 Node.js >= 22.13）。' }
  $exe = [string]$cmd.Source
  $raw = [string](& $exe '--version' 2>$null)
  $match = [regex]::Match($raw, 'v?(\d+)\.(\d+)\.(\d+)')
  if (-not $match.Success) { throw "无法读取 Node 实际版本：$raw" }
  $parts = @([int]$match.Groups[1].Value, [int]$match.Groups[2].Value, [int]$match.Groups[3].Value)
  if ($parts[0] -lt $MIN_NODE[0] -or ($parts[0] -eq $MIN_NODE[0] -and $parts[1] -lt $MIN_NODE[1])) {
    throw "Node.js 版本过低（$raw），要求 >= 22.13。"
  }
  return @{ Exe = $exe; Version = ('{0}.{1}.{2}' -f $parts[0], $parts[1], $parts[2]); Hash8 = (Get-NodeHash8 $exe) }
}

function Get-HosoPortOwnership {
  $probe = Get-HealthProbe $healthUrl 2
  $listener = Get-HosoPortListener $port
  $info = @{ status = 'free'; app = 'hoso-timetable'; dataDirMatches = $false; pid = $listener; processName = ''; upgrade = $false }
  if ($probe.Status -eq 'ok' -or $probe.Status -eq 'hang') {
    $marked = [string](Get-HosoProp $probe.Health 'dataDir')
    $dataDirMatches = $false
    if ($marked -ne '') {
      try { $dataDirMatches = ((Get-HosoFullPath $marked) -ieq $DataDir) } catch { }
    }
    $info.status = if ($dataDirMatches) { 'owned' } else { 'foreign' }
    $info.dataDirMatches = $dataDirMatches
    $info.upgrade = $dataDirMatches
    if (-not $dataDirMatches) { $info.app = 'other-data-dir' }
  } elseif ($probe.Status -eq 'foreign') {
    $info.status = 'foreign'
    $info.app = 'unknown'
  } elseif ($listener -gt 0) {
    $info.status = 'foreign'
    $info.app = 'unknown'
  }
  if ($listener -gt 0 -and $info.processName -eq '') {
    try { $info.processName = [string](Get-Process -Id $listener -ErrorAction SilentlyContinue).ProcessName } catch { }
  }
  return $info
}

# 安装状态的唯一构造入口：DryRun 的 PLAN 与真实安装共用同一形状，
# 必须包含 dataDir，否则 -PurgeData 的 Remove-VerifiedDataDir 标记校验永远失败。
function New-HosoInstallState {
  param([string]$Mode, [string]$ResolvedRuntimePath)
  return @{
    version = $appVersion
    dist = 'dist'
    runtime = 'runtime'
    nodeExe = $ResolvedRuntimePath
    launcher = 'launcher'
    mode = $Mode
    taskNames = if ($Mode -eq 'scheduled-task') { @($MAIN_TASK, $WATCHDOG_TASK) } else { @() }
    port = $port
    projectRoot = $ProjectRoot
    dataDir = $DataDir
    installedAt = (Get-Date).ToUniversalTime().ToString('o')
  }
}

# 读取当前落盘的安装状态（回滚后即为旧状态），供 StopService/StartService 决策
function Get-HosoCurrentMode {
  $current = Get-HosoInstallState $DataDir
  if ($null -ne $current) {
    $m = [string](Get-HosoProp $current 'mode')
    if ($m -ne '') { return $m }
  }
  return 'startup-folder'
}

function Get-HosoTaskArgs {
  param([string]$LauncherMode, [string]$RuntimePath, [string]$AppVersion, [string]$NodeVersion)
  $launcherDir = Join-Path $DataDir 'launcher'
  $startName = if ($LauncherMode -eq 'vbs') { 'start-hidden.vbs' } else { 'start-hidden.ps1' }
  $startPath = Join-Path $launcherDir $startName
  $watchdogPath = Join-Path $launcherDir 'health-repair.vbs'
  $startExe = if ($LauncherMode -eq 'vbs') { $wscript } else { (Join-Path $env:WINDIR 'System32/WindowsPowerShell/v1.0/powershell.exe') }
  $startArgs = if ($LauncherMode -eq 'vbs') {
    '//B //Nologo "' + $startPath + '"'
  } else {
    '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $startPath + '"'
  }
  return [ordered]@{
    appVersion = $AppVersion
    nodeVersion = $NodeVersion
    runtimePath = $RuntimePath
    workingDirectory = $ProjectRoot
    main = [ordered]@{
      taskName = $MAIN_TASK
      action = $startExe
      arguments = $startArgs
      workingDirectory = $ProjectRoot
      trigger = 'LogonTrigger -AtLogOn'
      user = $currentUser
      runLevel = 'Limited'
      logonType = 'Interactive'
      restartCount = 3
      restartInterval = '1min'
      allowStartIfOnBatteries = $true
      dontStopIfGoingOnBatteries = $true
      startWhenAvailable = $true
      multipleInstances = 'IgnoreNew'
      executionTimeLimit = 'Zero'
    }
    watchdog = [ordered]@{
      taskName = $WATCHDOG_TASK
      action = $wscript
      arguments = '//B //Nologo "' + $watchdogPath + '"'
      workingDirectory = $ProjectRoot
      trigger = 'LogonTrigger -AtLogOn'
      # 与 Register-HosoTasks 的双触发注册一一对应：登录触发 + +1min 起的 Once 时间触发（PT2M/P3650D）。
      # P3650D（3650 天）是「unlimited」的文档近似值，真实注册必须用有限时长。
      triggers = @(
        [ordered]@{ class = 'MSFT_TaskLogonTrigger'; trigger = 'LogonTrigger -AtLogOn'; repetition = $null }
        [ordered]@{ class = 'MSFT_TaskTimeTrigger'; trigger = 'OnceTrigger +1min'; startBoundary = '+1min'; repetitionInterval = 'PT2M'; repetitionDuration = 'P3650D' }
      )
      repetitionInterval = '2min'
      repetitionIntervalIso = 'PT2M'
      repetitionDuration = 'P3650D'
      # 时间触发构造失败时的降级：重复挂回登录触发，仍是 PT2M/P3650D。
      fallback = [ordered]@{ class = 'MSFT_TaskLogonTrigger'; trigger = 'LogonTrigger -AtLogOn with Repetition'; repetitionInterval = 'PT2M'; repetitionDuration = 'P3650D'; warning = '警告：无法建立立即重复的触发，已降级为登录触发上的重复。' }
      executionTimeLimit = '1min'
      multipleInstances = 'IgnoreNew'
    }
  }
}

function New-HosoLauncherFiles {
  param([string]$TargetDir, [string]$RuntimePath, [string]$LauncherMode)
  if (Test-Path -LiteralPath $TargetDir) { Remove-Item -LiteralPath $TargetDir -Recurse -Force }
  New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
  $projectLit = ConvertTo-VbsStringLiteral $ProjectRoot
  $dataLit = ConvertTo-VbsStringLiteral $DataDir
  $nodeLit = ConvertTo-VbsStringLiteral $RuntimePath
  $entryLit = ConvertTo-VbsStringLiteral (Join-Path $ProjectRoot 'server/index.js')
  $dbPathEnv = if ([string]::IsNullOrWhiteSpace($env:HOSO_DB_PATH)) { '' } else { $env:HOSO_DB_PATH }
  if ($LauncherMode -eq 'vbs') {
    $dbLine = ''
    if ($dbPathEnv -ne '') { $dbLine = 'shell.Environment("Process")("HOSO_DB_PATH") = "' + (ConvertTo-VbsStringLiteral $dbPathEnv) + '"' + [Environment]::NewLine }
    $runLine = 'shell.Run """" & "' + $nodeLit + '" & """ --disable-warning=ExperimentalWarning """ & "' + $entryLit + '" & """", 0, False'
    $vbs = @"
Option Explicit
Dim shell
Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = "$projectLit"
shell.Environment("Process")("HOSO_DATA_DIR") = "$dataLit"
$dbLine$runLine
"@
    Write-Utf16LeBomFile (Join-Path $TargetDir 'start-hidden.vbs') $vbs
  } else {
    $psLit = ConvertTo-PsSingleQuotedLiteral $DataDir
    $nodePs = ConvertTo-PsSingleQuotedLiteral $RuntimePath
    $projectPs = ConvertTo-PsSingleQuotedLiteral $ProjectRoot
    $entryPs = ConvertTo-PsSingleQuotedLiteral (Join-Path $ProjectRoot 'server/index.js')
    $dbEnvLine = ''
    if ($dbPathEnv -ne '') { $dbEnvLine = "`$env:HOSO_DB_PATH = '" + (ConvertTo-PsSingleQuotedLiteral $dbPathEnv) + "'" + [Environment]::NewLine }
    $text = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new()" + [Environment]::NewLine +
      "`$env:HOSO_DATA_DIR = '$psLit'" + [Environment]::NewLine +
      $dbEnvLine +
      "Set-Location -LiteralPath '$projectPs'" + [Environment]::NewLine +
      "Start-Process -FilePath '$nodePs' -ArgumentList @('--disable-warning=ExperimentalWarning', '$entryPs') -WindowStyle Hidden -WorkingDirectory '$projectPs'" + [Environment]::NewLine
    Write-Utf8BomFile (Join-Path $TargetDir 'start-hidden.ps1') $text
  }
  $repairPs = ConvertTo-VbsStringLiteral (Join-Path $ProjectRoot 'scripts/health-repair.ps1')
  $repairData = ConvertTo-VbsStringLiteral $DataDir
  $repairVbs = @"
Option Explicit
Dim shell
Set shell = CreateObject("WScript.Shell")
shell.Environment("Process")("HOSO_DATA_DIR") = "$repairData"
shell.Run "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""$repairPs"" -DataDir ""$repairData""", 0, False
"@
  Write-Utf16LeBomFile (Join-Path $TargetDir 'health-repair.vbs') $repairVbs
}

function Test-HosoHiddenLauncherProbe {
  if (-not (Test-Path -LiteralPath $wscript -PathType Leaf)) { return $false }
  $probeDir = Join-Path $env:TEMP "hoso-launcher-probe-$PID-$(Get-Random)"
  try {
    New-Item -ItemType Directory -Path $probeDir -Force | Out-Null
    $marker = Join-Path $probeDir 'marker.txt'
    $lit = ConvertTo-VbsStringLiteral $marker
    $text = 'Dim fso : Set fso = CreateObject("Scripting.FileSystemObject")' + [Environment]::NewLine +
      'fso.CreateTextFile("' + $lit + '", True, False).Write "ok"'
    Write-Utf16LeBomFile (Join-Path $probeDir 'probe.vbs') $text
    & $wscript '//B' '//Nologo' (Join-Path $probeDir 'probe.vbs')
    for ($i = 0; $i -lt 20; $i++) {
      if (Test-Path -LiteralPath $marker -PathType Leaf) { return $true }
      Start-Sleep -Milliseconds 250
    }
    return $false
  } catch {
    return $false
  } finally {
    if (Test-Path -LiteralPath $probeDir) { Remove-Item -LiteralPath $probeDir -Recurse -Force -ErrorAction SilentlyContinue }
  }
}

function Invoke-HosoGate {
  param([string[]]$Commands)
  Push-Location $ProjectRoot
  try {
    foreach ($command in $Commands) {
      $parts = @($command -split ' ')
      Write-Output "门禁：$command"
      $exe = $parts[0]
      $argList = @($parts | Select-Object -Skip 1)
      & $exe @argList
      if ($LASTEXITCODE -ne 0) { throw "门禁失败（退出码 $LASTEXITCODE）：$command" }
    }
  } finally {
    Pop-Location
  }
  Test-HosoDistNext $ProjectRoot | Out-Null
}

function Register-HosoTasks {
  param([string]$LauncherMode, [string]$StartExe, [string]$StartArgs)
  $action = New-ScheduledTaskAction -Execute $StartExe -Argument $StartArgs -WorkingDirectory $ProjectRoot
  $logon = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
  $principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName $MAIN_TASK -Action $action -Trigger $logon -Principal $principal -Settings $settings -Force -ErrorAction Stop | Out-Null

  $watchdogAction = New-ScheduledTaskAction -Execute $wscript -Argument ('//B //Nologo "' + (Join-Path $DataDir 'launcher/health-repair.vbs') + '"') -WorkingDirectory $ProjectRoot
  # 登录触发始终保留；另注册一个从当前时刻起的重复触发，保证安装后立即每 2 分钟巡检。
  # LogonTrigger 上的 Repetition 只在下次登录时才开始，单独用它会导致安装后到下次登录前完全没有看门狗。
  $watchdogTrigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
  $watchdogRepeatTrigger = $null
  try {
    $watchdogRepeatTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 2) -RepetitionDuration (New-TimeSpan -Days 3650)
  } catch {
    # 降级：把重复附加到登录触发器，至少保证登录后有巡检
    try {
      $repetition = (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 2) -RepetitionDuration (New-TimeSpan -Days 3650)).Repetition
      if ($null -ne $repetition) { $watchdogTrigger.Repetition = $repetition }
    } catch { }
    Write-Output '警告：无法建立立即重复的触发，已降级为登录触发上的重复。'
  }
  $watchdogTriggers = if ($null -ne $watchdogRepeatTrigger) { @($watchdogTrigger, $watchdogRepeatTrigger) } else { @($watchdogTrigger) }
  $watchdogSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 1)
  $watchdogRegistered = $false
  try {
    Register-ScheduledTask -TaskName $WATCHDOG_TASK -Action $watchdogAction -Trigger $watchdogTriggers -Principal $principal -Settings $watchdogSettings -Force -ErrorAction Stop | Out-Null
    $watchdogRegistered = $true
  } catch {
    # 主任务注册成功时，看门狗注册失败不得触发启动文件夹回退（那会彻底禁用自动巡检）
    Write-Output "警告：看门狗任务注册失败（$($_.Exception.Message)），主任务已注册；将由启动流程重试。"
  }
  return @{ mode = 'scheduled-task'; watchdog = $watchdogRegistered }
}

function New-HosoStartupShortcut {
  param([string]$StartExe, [string]$StartArgs)
  $shell = New-Object -ComObject WScript.Shell
  $link = $shell.CreateShortcut($startupShortcut)
  $link.TargetPath = $StartExe
  $link.Arguments = $StartArgs
  $link.WorkingDirectory = $ProjectRoot
  $link.Save()
  if (-not (Test-Path -LiteralPath $startupShortcut -PathType Leaf)) { throw "启动文件夹快捷方式创建失败：$startupShortcut" }
  return 'startup-folder'
}

function Test-HosoRootHtml {
  param([int]$Port)
  try {
    $request = [Net.HttpWebRequest]::Create("http://127.0.0.1:$Port/")
    $request.Timeout = 3000
    $request.Proxy = $null
    $response = $request.GetResponse()
    try {
      $reader = [IO.StreamReader]::new($response.GetResponseStream(), [Text.UTF8Encoding]::new($false))
      try { $html = $reader.ReadToEnd() } finally { $reader.Dispose() }
      return ($html -match '<html')
    } finally { $response.Dispose() }
  } catch { return $false }
}

function Write-HosoInstallLog {
  param([string]$Message)
  try {
    $logDir = Join-Path $DataDir 'logs'
    if (-not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
    $line = (Get-Date).ToString('o') + ' ' + $Message
    [IO.File]::AppendAllText((Join-Path $logDir 'install.log'), $line + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
  } catch { }
}

# ---------------------------------------------------------------------------
# 预检（DryRun 与真实安装共用只读部分）
# ---------------------------------------------------------------------------
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { throw '仅支持 Windows。' }
$appVersion = Get-HosoAppVersion
$node = Get-HosoNodeInfo
$runtimePath = Join-Path $DataDir "runtime/node-$($node.Version)-$($node.Hash8).exe"
$ownership = Get-HosoPortOwnership
if ($ownership.status -eq 'foreign' -and -not $DryRun) {
  Write-Output "端口 $port 被其他应用占用（pid $($ownership.pid)，进程 $($ownership.processName)），不覆盖别的服务。"
  Write-Output "请修改 $DataDir/config.json 中的 port 后重试。"
  exit 1
}
$launcherMode = if ((Test-Path -LiteralPath $wscript -PathType Leaf)) { 'vbs' } else { 'powershell' }
$taskArgs = Get-HosoTaskArgs $launcherMode $runtimePath $appVersion $node.Version
$buildCommands = @('npm.cmd run typecheck', 'npm.cmd test', 'npm.cmd run build:next')
$plannedState = New-HosoInstallState 'scheduled-task' $runtimePath
$plan = [ordered]@{
  dryRun = [bool]$DryRun
  projectRoot = $ProjectRoot
  dataDir = $DataDir
  port = $port
  appVersion = $appVersion
  nodeExe = $node.Exe
  buildCommands = $buildCommands
  distSwap = [ordered]@{ from = (Join-Path $ProjectRoot 'dist.next'); to = (Join-Path $ProjectRoot 'dist'); backup = (Join-Path $ProjectRoot 'dist.prev'); buildCommand = 'npm.cmd run build:next' }
  taskNames = @($MAIN_TASK, $WATCHDOG_TASK)
  taskArgs = $taskArgs
  runtimePath = $runtimePath
  launcherMode = $launcherMode
  startupFallback = [ordered]@{ enabled = $false; shortcut = $startupShortcut; mode = 'scheduled-task'; message = '已回退到启动文件夹，自动巡检未启用；任务计划可用后重新安装启用' }
  portOwnership = $ownership
  dataDirConfig = (Join-Path $DataDir 'config.json')
  statePath = (Join-Path $DataDir 'install-state.json')
  installState = $plannedState
}

Write-Output ('PLAN: ' + ($plan | ConvertTo-Json -Compress -Depth 8))
Write-Output "启动方式：$launcherMode；任务：$MAIN_TASK / $WATCHDOG_TASK"
Write-Output ("任务动作：$($taskArgs.main.action) $($taskArgs.main.arguments)")
Write-Output ("看门狗动作：$($taskArgs.watchdog.action) $($taskArgs.watchdog.arguments)")
Write-Output "工作目录：$ProjectRoot"
Write-Output "运行时：$runtimePath"

if ($DryRun) {
  Write-Output "-DryRun：只读计划，未写盘、未构建、未注册任务。"
  exit 0
}

# ---------------------------------------------------------------------------
# 真实安装/升级
# ---------------------------------------------------------------------------
try {
  # 数据目录可写 + 剩余 >=250MB
  if (-not (Test-Path -LiteralPath $DataDir)) { New-Item -ItemType Directory -Path $DataDir -Force | Out-Null }
  $probeFile = Join-Path $DataDir ".write-probe-$PID"
  [IO.File]::WriteAllText($probeFile, 'ok', [Text.UTF8Encoding]::new($false))
  Remove-Item -LiteralPath $probeFile -Force
  try {
    $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($DataDir))
    if ($drive.AvailableFreeSpace -lt (250 * 1024 * 1024)) { throw "数据目录剩余空间不足 250MB：$DataDir" }
  } catch [ArgumentException] { }

  $configPath = Join-Path $DataDir 'config.json'
  if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
    Write-HosoUtf8File $configPath ('{ "port": ' + $port + ' }')
  }

  $launcherMode = if (Test-HosoHiddenLauncherProbe) { 'vbs' } else { 'powershell' }
  if ($launcherMode -ne 'vbs') { Write-Output '警告：隐藏启动器探测失败，改用 PowerShell 隐藏启动器（可能有一次短暂窗口）。' }
  Invoke-HosoGate $buildCommands
  $runtimePath = Copy-RuntimeNode $DataDir $node.Exe $node.Version
  $taskArgs = Get-HosoTaskArgs $launcherMode $runtimePath $appVersion $node.Version
  $launcherNext = Join-Path $DataDir 'launcher.next'
  New-HosoLauncherFiles $launcherNext $runtimePath $launcherMode

  # 主任务优先；失败回退到启动文件夹
  $mode = 'scheduled-task'
  $startExe = [string]$taskArgs.main.action
  $startArgs = [string]$taskArgs.main.arguments
  try {
    $registration = Register-HosoTasks $launcherMode $startExe $startArgs
    $mode = $registration.mode
  } catch {
    Write-Output "主任务注册失败（$($_.Exception.Message)），尝试启动文件夹回退。"
    try {
      $mode = New-HosoStartupShortcut $startExe $startArgs
      Write-Output '已回退到启动文件夹，自动巡检未启用；任务计划可用后重新安装启用'
    } catch {
      Write-Output '回退快捷方式也失败，清理已写入项。'
      if (Test-Path -LiteralPath $launcherNext) { Remove-Item -LiteralPath $launcherNext -Recurse -Force }
      exit 1
    }
  }
  if ($mode -eq 'startup-folder') {
    try { Unregister-ScheduledTask -TaskName $WATCHDOG_TASK -Confirm:$false -ErrorAction SilentlyContinue } catch { }
  }

  $newState = New-HosoInstallState $mode $runtimePath
  $useTask = ($mode -eq 'scheduled-task')
  $stopService = {
    # 只要看门狗任务存在就先停用（含"旧安装是启动文件夹、本次预注册了任务"的升级场景）
    $wd = Get-ScheduledTask -TaskName $WATCHDOG_TASK -ErrorAction SilentlyContinue
    if ($null -ne $wd) {
      try { Stop-ScheduledTask -TaskName $WATCHDOG_TASK -ErrorAction SilentlyContinue } catch { }
      try { Disable-ScheduledTask -TaskName $WATCHDOG_TASK -ErrorAction SilentlyContinue | Out-Null } catch { }
    }
    if (-not (Stop-OwnedService $ProjectRoot $DataDir)) { throw "无法停止旧服务或端口 $port 未释放。" }
    return $true
  }
  # 每次启动都从「当前落盘的状态 + 当前 launcher/ 里的实际文件」推导动作：
  # 回滚后读到的是旧状态/旧启动器，任务注册或启动项随之一起恢复。
  $startService = {
    # 显式启动/升级：清除「关闭网页自动停机」标记，避免看门狗继续跳过守护
    $idleMarker = Join-Path $DataDir 'idle-stop.flag'
    if (Test-Path -LiteralPath $idleMarker -PathType Leaf) {
      try { Remove-Item -LiteralPath $idleMarker -Force -ErrorAction SilentlyContinue } catch { }
    }
    $currentMode = Get-HosoCurrentMode
    $launcherAction = Get-HosoLauncherAction $DataDir
    if ($currentMode -eq 'scheduled-task' -and $null -ne $launcherAction) {
      $reg = Register-HosoTasks $launcherAction.LauncherMode $launcherAction.Exe $launcherAction.Args
      if (-not $reg.watchdog) { Write-Output '警告：看门狗任务未注册，将在下次启动或巡检时重试。' }
      Start-OwnedService $ProjectRoot $DataDir $true | Out-Null
    } else {
      # 旧安装是启动文件夹模式：注销本次新建的任务并恢复快捷方式
      try { Unregister-ScheduledTask -TaskName $WATCHDOG_TASK -Confirm:$false -ErrorAction SilentlyContinue } catch { }
      try { Unregister-ScheduledTask -TaskName $MAIN_TASK -Confirm:$false -ErrorAction SilentlyContinue } catch { }
      if ($null -ne $launcherAction) { New-HosoStartupShortcut $launcherAction.Exe $launcherAction.Args | Out-Null }
      Start-OwnedService $ProjectRoot $DataDir $false | Out-Null
    }
    return $true
  }
  $probeHealth = { Get-HealthProbe $healthUrl 3 }

  $swap = Invoke-HosoUpgradeSwap -ProjectRoot $ProjectRoot -DataDir $DataDir -NewLauncherDir $launcherNext `
    -NewState $newState -StopService $stopService -StartService $startService -ProbeHealth $probeHealth -HealthTimeoutSec 30
  Write-HosoInstallLog "swap status=$($swap.Status) version=$appVersion"
  if ($swap.Status -eq 'upgraded') {
    if (Test-Path -LiteralPath $launcherNext) { Remove-Item -LiteralPath $launcherNext -Recurse -Force }
    if (Test-HosoRootHtml $port) { Write-Output "首页可读：http://127.0.0.1:$port/" }
    else { Write-Output '警告：首页 HTML 暂不可读，服务启动后会继续尝试' }
    if ($useTask) {
      try { Enable-ScheduledTask -TaskName $WATCHDOG_TASK -ErrorAction SilentlyContinue | Out-Null } catch { }
    }
    Push-Location $ProjectRoot
    $previousDataDirEnv = $env:HOSO_DATA_DIR
    try {
      $env:HOSO_DATA_DIR = $DataDir
      & $node.Exe 'server/cli-refresh.js' 2>$null | Out-Null
      if ($LASTEXITCODE -ne 0) { Write-Output '警告：首份数据尚未就绪，服务启动后会继续尝试' }
    } catch {
      Write-Output '警告：首份数据尚未就绪，服务启动后会继续尝试'
    } finally {
      if ($null -eq $previousDataDirEnv) { Remove-Item Env:HOSO_DATA_DIR -ErrorAction SilentlyContinue }
      else { $env:HOSO_DATA_DIR = $previousDataDirEnv }
      Pop-Location
    }
    # 首份 SQLite 缓存就绪时顺带生成可双击打开的离线快照；失败不阻断安装。
    if (Test-Path -LiteralPath (Join-Path $DataDir 'data/hoso.sqlite') -PathType Leaf) {
      Push-Location $ProjectRoot
      $previousSnapshotEnv = $env:HOSO_DATA_DIR
      try {
        $env:HOSO_DATA_DIR = $DataDir
        & $node.Exe 'node_modules/vite/bin/vite.js' build --mode standalone --outDir dist.standalone --emptyOutDir 2>$null | Out-Null
        if ($LASTEXITCODE -eq 0) { & $node.Exe 'scripts/build-standalone.mjs' 2>$null | Out-Null }
        if ($LASTEXITCODE -ne 0) { Write-Output '警告：离线快照生成失败，可在项目根目录运行文档中的快照生成命令' }
      } catch {
        Write-Output '警告：离线快照生成失败，可在项目根目录运行文档中的快照生成命令'
      } finally {
        if ($null -eq $previousSnapshotEnv) { Remove-Item Env:HOSO_DATA_DIR -ErrorAction SilentlyContinue }
        else { $env:HOSO_DATA_DIR = $previousSnapshotEnv }
        Pop-Location
      }
    }
    Write-Output "安装/升级完成（$($swap.Status)）：http://127.0.0.1:$port/"
    Write-Output "任务名：$MAIN_TASK / $WATCHDOG_TASK；启动方式：$launcherMode（$mode）"
    Write-Output "数据目录：$DataDir；日志目录：$(Join-Path $DataDir 'logs')"
    exit 0
  }
  $final = if ($swap.FinalHealth -and $swap.FinalHealth.Health) { [string]$swap.FinalHealth.Health.version } else { '不可用' }
  Write-Output "安装/升级未完成：$($swap.Status)；当前 health version=$final"
  if ($swap.Status -eq 'rollback-failed') {
    Write-Output '旧服务未能自动恢复，请运行 npm run service:status 并按 docs/runbook.md 手动处理。'
  }
  exit 1
} catch {
  Write-HosoInstallLog "failed: $($_.Exception.Message)"
  Write-Output "安装失败：$($_.Exception.Message)"
  exit 1
}
