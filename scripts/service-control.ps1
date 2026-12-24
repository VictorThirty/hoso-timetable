<#
  service-control.ps1 — §6.2 start/stop/restart（永不提权）。
  UTF-8 with BOM。
#>
param(
  [ValidateSet('start', 'stop', 'restart')]
  [string]$Action,
  [string]$ProjectRoot,
  [string]$DataDir
)

[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib/common.ps1')

$MAIN_TASK = 'HosoTimetable'
$WATCHDOG_TASK = 'HosoTimetable-Watchdog'
if ([string]::IsNullOrWhiteSpace($ProjectRoot)) { $ProjectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..')) }
$ProjectRoot = Get-HosoFullPath $ProjectRoot
$configuredDataDir = if ([string]::IsNullOrWhiteSpace($env:HOSO_DATA_DIR)) { Join-Path $env:LOCALAPPDATA 'HosoTimetable' } else { $env:HOSO_DATA_DIR }
if ([string]::IsNullOrWhiteSpace($DataDir)) { $DataDir = $configuredDataDir }
$DataDir = Get-HosoFullPath $DataDir
$port = Get-HosoServicePort $DataDir
$healthUrl = "http://127.0.0.1:$port/api/health"

$state = $null
$statePath = Join-Path $DataDir 'install-state.json'
if (Test-Path -LiteralPath $statePath -PathType Leaf) {
  try { $state = (Get-Content -LiteralPath $statePath -Raw -Encoding UTF8) | ConvertFrom-Json } catch { }
}
$mode = if ($null -ne $state -and (Get-HosoProp $state 'mode')) { [string](Get-HosoProp $state 'mode') } else { 'startup-folder' }
$task = Get-ScheduledTask -TaskName $MAIN_TASK -ErrorAction SilentlyContinue
$useTask = ($mode -eq 'scheduled-task' -and $null -ne $task)

function Stop-HosoWatchdog {
  try { Stop-ScheduledTask -TaskName $WATCHDOG_TASK -ErrorAction SilentlyContinue } catch { }
  try { Disable-ScheduledTask -TaskName $WATCHDOG_TASK -ErrorAction SilentlyContinue | Out-Null } catch { }
}

function Invoke-HosoStart {
  # 先停用看门狗，避免启动竞态/冲突；health 通过后恢复
  Stop-HosoWatchdog
  $check = Get-HealthProbe $healthUrl 2
  $listener = Get-HosoPortListener $port
  if ($check.Status -eq 'foreign' -and $listener -gt 0) {
    Write-Output "端口 $port 被其他应用占用（pid $listener），不启动。"
    return 1
  }
  # 显式启动：先清掉上次「关闭网页自动停机」留下的标记，让看门狗恢复守护
  $idleMarker = Join-Path $DataDir 'idle-stop.flag'
  if (Test-Path -LiteralPath $idleMarker -PathType Leaf) {
    try { Remove-Item -LiteralPath $idleMarker -Force -ErrorAction SilentlyContinue } catch { }
  }
  Start-OwnedService $ProjectRoot $DataDir $useTask | Out-Null
  $probe = { Get-HealthProbe $healthUrl 3 }
  $health = Wait-HosoHealth -Probe $probe -TimeoutSec 15
  if (Test-HosoHealthy $health) {
    if ($useTask) { try { Enable-ScheduledTask -TaskName $WATCHDOG_TASK -ErrorAction SilentlyContinue | Out-Null } catch { } }
    Write-Output "已启动：$MAIN_TASK（http://127.0.0.1:$port/，pid $([string](Get-HosoProp $health.Health 'pid'))）"
    return 0
  }
  Write-Output '启动后 health 未就绪，请运行 npm run service:status 与 npm run doctor 检查。'
  return 1
}

function Invoke-HosoStop {
  Stop-HosoWatchdog
  $ok = Stop-OwnedService $ProjectRoot $DataDir
  if ($ok) { Write-Output "已停止本服务并确认端口 $port 释放；看门狗已停用。" }
  else { Write-Output "停止未完成：端口 $port 仍被占用，请运行 npm run service:status 检查。" }
  return $(if ($ok) { 0 } else { 1 })
}

switch ($Action) {
  'start' { exit (Invoke-HosoStart) }
  'stop' { exit (Invoke-HosoStop) }
  'restart' {
    $code = Invoke-HosoStop
    if ($code -ne 0) { exit $code }
    exit (Invoke-HosoStart)
  }
}
