<#
  uninstall-windows.ps1 — §6.2 卸载（默认保留数据；-PurgeData 仅删验证过的目录）。
  UTF-8 with BOM；-DryRun 只打印。
#>
param(
  [switch]$DryRun,
  [switch]$PurgeData,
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
$defaultDataDir = Join-Path $env:LOCALAPPDATA 'HosoTimetable'
$configuredDataDir = if ([string]::IsNullOrWhiteSpace($env:HOSO_DATA_DIR)) { $defaultDataDir } else { $env:HOSO_DATA_DIR }
if ([string]::IsNullOrWhiteSpace($DataDir)) { $DataDir = $configuredDataDir }
$DataDir = Get-HosoFullPath $DataDir
$port = Get-HosoServicePort $DataDir
$startupShortcut = Join-Path $env:APPDATA 'Microsoft/Windows/Start Menu/Programs/Startup/HosoTimetable.lnk'
$launcherDir = Join-Path $DataDir 'launcher'
$statePath = Join-Path $DataDir 'install-state.json'

$toDelete = [ordered]@{
  mainTask = "计划任务 $MAIN_TASK"
  watchdogTask = "计划任务 $WATCHDOG_TASK"
  shortcut = "启动项 $startupShortcut"
  launcher = "启动器 $launcherDir"
  installState = "安装状态 $statePath"
  watchdogState = "看门狗状态 $(Join-Path $DataDir 'logs/watchdog.state.json')"
  watchdogLast = "看门狗节流戳 $(Join-Path $DataDir 'logs/watchdog.last')"
}
$toKeep = @('data/', 'cache/', 'logs/', 'runtime/')

if ($DryRun) {
  Write-Output "-DryRun 卸载计划（数据目录：$DataDir；端口：$port）"
  Write-Output '将停止并删除：'
  foreach ($key in $toDelete.Keys) { Write-Output ("  - " + $toDelete[$key]) }
  Write-Output '停用看门狗后按 pid + runtime 路径 + server/index.js 命令行停止本服务，并确认端口释放。'
  if ($PurgeData) {
    Write-Output "-PurgeData：将调用 Remove-VerifiedDataDir 校验 $DataDir（需 install-state.json 标记且等于默认/配置目录）。"
  } else {
    Write-Output ('保留：' + ($toKeep -join '、'))
  }
  Write-Output '-DryRun：未做任何修改。'
  exit 0
}

$deleted = @()
foreach ($taskName in @($MAIN_TASK, $WATCHDOG_TASK)) {
  try {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Output "已注销任务：$taskName"
    $deleted += $taskName
  } catch {
    Write-Output "任务 $taskName 不存在或已禁用，忽略。"
  }
}
$released = Stop-OwnedService $ProjectRoot $DataDir
if (-not $released) { Write-Output "警告：端口 $port 仍被占用，请运行 npm run service:status 检查。" }
else { Write-Output "本服务已停止，端口 $port 已释放。" }

# -PurgeData 必须在 install-state.json 标记被删除之前调用（函数依赖该标记做校验）
$purged = $false
if ($PurgeData) {
  try {
    Remove-VerifiedDataDir $DataDir $defaultDataDir $configuredDataDir
    Write-Output "已校验并删除数据目录：$DataDir"
    $purged = $true
  } catch {
    Write-Output "拒绝清除数据目录：$($_.Exception.Message)"
    exit 1
  }
}

if (-not $purged) {
  foreach ($item in @(
    @{ Path = $startupShortcut; Label = '启动项' },
    @{ Path = $launcherDir; Label = '启动器' },
    @{ Path = $statePath; Label = '安装状态' },
    @{ Path = (Join-Path $DataDir 'logs/watchdog.state.json'); Label = '看门狗状态' },
    @{ Path = (Join-Path $DataDir 'logs/watchdog.last'); Label = '看门狗节流戳' }
  )) {
    if (Test-Path -LiteralPath $item.Path) {
      Remove-Item -LiteralPath $item.Path -Recurse -Force -ErrorAction SilentlyContinue
      Write-Output "已删除$($item.Label)：$($item.Path)"
      $deleted += $item.Path
    }
  }
}
foreach ($dir in $toKeep) {
  $full = Join-Path $DataDir $dir
  if (Test-Path -LiteralPath $full) { Write-Output "保留：$full" }
}
Write-Output "卸载完成（本次删除 $($deleted.Count) 项）。"
