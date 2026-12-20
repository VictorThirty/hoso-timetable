<#
  service-status.ps1 — §6.2 启动后状态（只读，不修改任何东西）。
  UTF-8 with BOM。
#>
param([string]$DataDir)

[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'lib/common.ps1')

$MAIN_TASK = 'HosoTimetable'
$WATCHDOG_TASK = 'HosoTimetable-Watchdog'
$projectRoot = Get-HosoFullPath ([IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..')))
$defaultDataDir = Join-Path $env:LOCALAPPDATA 'HosoTimetable'
$configuredDataDir = if ([string]::IsNullOrWhiteSpace($env:HOSO_DATA_DIR)) { $defaultDataDir } else { $env:HOSO_DATA_DIR }
if ([string]::IsNullOrWhiteSpace($DataDir)) { $DataDir = $configuredDataDir }
$DataDir = Get-HosoFullPath $DataDir
$port = Get-HosoServicePort $DataDir
$startupShortcut = Join-Path $env:APPDATA 'Microsoft/Windows/Start Menu/Programs/Startup/HosoTimetable.lnk'

$state = $null
$statePath = Join-Path $DataDir 'install-state.json'
if (Test-Path -LiteralPath $statePath -PathType Leaf) {
  try { $state = (Get-Content -LiteralPath $statePath -Raw -Encoding UTF8) | ConvertFrom-Json } catch { }
}
$mode = if ($null -ne $state -and (Get-HosoProp $state 'mode')) { [string](Get-HosoProp $state 'mode') }
elseif (Test-Path -LiteralPath $startupShortcut) { 'startup-folder' }
else { 'not-installed' }
Write-Output "常驻模式：$mode；数据目录：$DataDir；端口：$port"

$mainTask = $null
$watchdogTask = $null
try { $mainTask = Get-ScheduledTask -TaskName $MAIN_TASK -ErrorAction SilentlyContinue } catch { }
try { $watchdogTask = Get-ScheduledTask -TaskName $WATCHDOG_TASK -ErrorAction SilentlyContinue } catch { }
$missingTasks = @()
foreach ($pair in @(
  @{ Name = $MAIN_TASK; Task = $mainTask },
  @{ Name = $WATCHDOG_TASK; Task = $watchdogTask }
)) {
  $name = $pair.Name
  $task = $pair.Task
  if ($null -eq $task) {
    $missingTasks += $name
    Write-Output "任务 $name：不存在"
    continue
  }
  $info = $null
  try { $info = Get-ScheduledTaskInfo -TaskName $name -ErrorAction SilentlyContinue } catch { }
  $last = if ($null -ne $info) { [string]$info.LastRunTime } else { '未知' }
  $result = if ($null -ne $info) { [string]$info.LastTaskResult } else { '未知' }
  Write-Output "任务 $name：状态 $($task.State)；上次运行 $last；结果 $result"
}

$probe = Get-HealthProbe "http://127.0.0.1:$port/api/health" 3
Write-Output "health：$($probe.Status)（耗时 $($probe.ElapsedMs)ms）"
if ($null -ne $probe.Health) {
  $h = $probe.Health
  $cache = Get-HosoProp $h 'cache'
  Write-Output ("health 摘要：version=$([string](Get-HosoProp $h 'version')) pid=$([string](Get-HosoProp $h 'pid')) " +
    "cache/state=$([string](Get-HosoProp $cache 'state')) generatedAt=$([string](Get-HosoProp $cache 'generatedAt')) " +
    "nextRefreshAt=$([string](Get-HosoProp $h 'nextRefreshAt'))")
}
$listener = Get-HosoPortListener $port
if ($listener -gt 0) {
  $proc = ''
  try { $proc = [string](Get-Process -Id $listener -ErrorAction SilentlyContinue).ProcessName } catch { }
  Write-Output "端口监听：$port（pid $listener，$proc）"
} else {
  Write-Output "端口监听：$port 空闲"
}

if ($mode -eq 'not-installed') {
  Write-Output '尚未安装后台常驻：请运行 npm run service:install 安装登录自启；安装失败时检查任务计划服务是否可用。'
  exit 1
}
if ($mode -eq 'scheduled-task' -and $missingTasks.Count -gt 0) {
  Write-Output "后台常驻任务缺失（$($missingTasks -join '、')）：请重新运行 npm run service:install 恢复任务；任务计划不可用时安装器会回退到启动文件夹。"
  Write-Output '可先运行 npm run service:status 复核，再运行 npm run doctor 查看诊断。'
  exit 1
}
if ($mode -eq 'startup-folder') {
  Write-Output '已回退到启动文件夹，自动巡检未启用；任务计划可用后重新安装启用。'
}

# doctor 关键项（只读诊断）
try {
  Push-Location $projectRoot
  try {
    $doctor = @(& npm.cmd run doctor 2>$null)
    foreach ($line in $doctor) {
      if ($line -match '^\[(OK|WARN|FAIL)\]\s*(node|dist|service|health|port|dataDir)\b') { Write-Output "doctor：$line" }
    }
  } finally { Pop-Location }
} catch {
  Write-Output 'doctor 不可用，请手动运行 npm run doctor。'
}
