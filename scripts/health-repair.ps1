<#
  health-repair.ps1 — §6.3 进程外看门狗（3s health、30s 宽限、连续 2 次、2 分钟节流、5MB 轮转）。
  决策函数 Get-WatchdogAction 与自动化测试共用 common.ps1 同一实现；任何异常只记日志不弹窗。
  UTF-8 with BOM。
#>
param(
  [string]$DataDir,
  [string]$HealthUrl,
  [datetime]$Now = [datetime]::MinValue,
  [string]$StatePath
)

[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'lib/common.ps1')

$MAIN_TASK = 'HosoTimetable'
$projectRoot = Get-HosoFullPath ([IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..')))
$configuredDataDir = if ([string]::IsNullOrWhiteSpace($env:HOSO_DATA_DIR)) { Join-Path $env:LOCALAPPDATA 'HosoTimetable' } else { $env:HOSO_DATA_DIR }
if ([string]::IsNullOrWhiteSpace($DataDir)) { $DataDir = $configuredDataDir }
$DataDir = Get-HosoFullPath $DataDir
$port = Get-HosoServicePort $DataDir
if ([string]::IsNullOrWhiteSpace($HealthUrl)) { $HealthUrl = "http://127.0.0.1:$port/api/health" }
# PowerShell 5.1 用 -File 调用且不传 -Now 时，[datetime] 参数可能绑定为 $null；
# 必须同时兜住 $null 与 MinValue，否则 $Now.ToUniversalTime() 抛错会让看门狗静默失效。
if ($null -eq $Now -or $Now -eq [datetime]::MinValue) { $Now = [datetime]::UtcNow }
$logDir = Join-Path $DataDir 'logs'
$logPath = Join-Path $logDir 'watchdog.log'
if ([string]::IsNullOrWhiteSpace($StatePath)) { $StatePath = Join-Path $logDir 'watchdog.state.json' }
$lastPath = Join-Path $logDir 'watchdog.last'
$MAX_LOG = 5 * 1024 * 1024

function Write-WatchdogLog {
  param([string]$Kind, [string]$Action)
  try {
    if (-not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
    if (Test-Path -LiteralPath $logPath -PathType Leaf) {
      $item = Get-Item -LiteralPath $logPath
      if ($item.Length -ge $MAX_LOG) {
        $old = "$logPath.1"
        if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Force }
        Move-Item -LiteralPath $logPath -Destination $old -Force
      }
    }
    $line = $Now.ToUniversalTime().ToString('o') + " $Kind $Action"
    [IO.File]::AppendAllText($logPath, $line + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
  } catch { }
}

# 空闲自动停机标记（服务端在网页全部关闭后写入）：存在时跳过拉起，避免看门狗把刚停掉的服务
# 又拉起来。下次显式启动（service-control.ps1 start / 桌面启动脚本）或服务启动时清除该标记。
$idleMarker = Join-Path $DataDir 'idle-stop.flag'
if (Test-Path -LiteralPath $idleMarker -PathType Leaf) {
  Write-WatchdogLog 'idle' 'skip'
  try {
    Write-HosoUtf8File $StatePath (@{ failures = 0; hangs = 0; lastActionAt = $null } | ConvertTo-Json -Compress)
  } catch { }
  return
}

try {
  $statePathOnDisk = Join-Path $DataDir 'install-state.json'
  $state = $null
  if (Test-Path -LiteralPath $statePathOnDisk -PathType Leaf) {
    try { $state = (Get-Content -LiteralPath $statePathOnDisk -Raw -Encoding UTF8) | ConvertFrom-Json } catch { }
  }
  $mode = if ($null -ne $state -and (Get-HosoProp $state 'mode')) { [string](Get-HosoProp $state 'mode') } else { 'startup-folder' }
  $useTask = ($mode -eq 'scheduled-task')

  $lastRunAt = [datetime]::MinValue
  if ($useTask) {
    try {
      $info = Get-ScheduledTaskInfo -TaskName $MAIN_TASK -ErrorAction SilentlyContinue
      if ($null -ne $info -and $info.LastRunTime -is [datetime] -and $info.LastRunTime -gt [datetime]::MinValue) {
        $lastRunAt = [datetime]$info.LastRunTime
      }
    } catch { }
  }
  if ($lastRunAt -eq [datetime]::MinValue -and $null -ne $state) {
    $installedAt = ConvertTo-HosoDateTime (Get-HosoProp $state 'installedAt')
    if ($null -ne $installedAt) { $lastRunAt = $installedAt }
  }

  $watchdogState = @{ failures = 0; hangs = 0; lastActionAt = $null }
  if (Test-Path -LiteralPath $StatePath -PathType Leaf) {
    try {
      $saved = (Get-Content -LiteralPath $StatePath -Raw -Encoding UTF8) | ConvertFrom-Json
      foreach ($key in @('failures', 'hangs', 'lastActionAt')) {
        $value = Get-HosoProp $saved $key
        if ($null -ne $value) { $watchdogState[$key] = $value }
      }
    } catch { }
  }
  if (Test-Path -LiteralPath $lastPath -PathType Leaf) {
    try {
      $stamp = ConvertTo-HosoDateTime ([IO.File]::ReadAllText($lastPath, [Text.UTF8Encoding]::new($false)).Trim())
      if ($null -ne $stamp) { $watchdogState.lastActionAt = $stamp }
    } catch { }
  }

  $probe = Get-HealthProbe $HealthUrl 3
  $decision = Get-WatchdogAction $probe.Status $watchdogState ([datetime]$Now) (([datetime]$lastRunAt).ToUniversalTime())
  $kind = switch ($probe.Status) {
    'ok' { 'ok' }
    'down' { 'fail' }
    'foreign' { 'foreign' }
    'hang' { 'hang' }
    default { 'fail' }
  }

  # 动作前写 watchdog.last 节流 2 分钟；foreign 只记日志、不杀进程
  if ($decision.Action -eq 'start' -or $decision.Action -eq 'restart-hang') {
    try {
      if (-not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
      Write-HosoUtf8File $lastPath $Now.ToUniversalTime().ToString('o')
    } catch { }
    if ($decision.Action -eq 'restart-hang') { Stop-OwnedService $projectRoot $DataDir | Out-Null }
    try { Start-OwnedService $projectRoot $DataDir $useTask | Out-Null } catch { }
  }
  try {
    $stamp = ConvertTo-HosoDateTime $decision.State.lastActionAt
    $stampText = $null
    if ($null -ne $stamp) { $stampText = $stamp.ToUniversalTime().ToString('o') }
    $out = @{ failures = $decision.State.failures; hangs = $decision.State.hangs; lastActionAt = $stampText } | ConvertTo-Json -Compress
    Write-HosoUtf8File $StatePath $out
  } catch { }
  Write-WatchdogLog $kind $decision.Action
} catch {
  Write-WatchdogLog 'fail' ("exception:" + $_.Exception.Message)
}
