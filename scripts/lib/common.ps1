<#
  common.ps1 — §6.2/§6.3 Windows 后台常驻脚本公共库（可 dot-source 测试）。
  文件编码 UTF-8 with BOM（PowerShell 5.1 正确读取中文）。
  本文件只定义函数，不写盘、不注册任务、不联网。
#>
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()

# ---------------------------------------------------------------------------
# 字符串/文件编码辅助
# ---------------------------------------------------------------------------

function ConvertTo-VbsStringLiteral {
  param([string]$Value)
  return ([string]$Value).Replace('"', '""')
}

function ConvertTo-PsSingleQuotedLiteral {
  param([string]$Value)
  return ([string]$Value).Replace("'", "''")
}

function Write-Utf8BomFile {
  param([string]$Path, [string]$Text)
  $dir = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($Path))
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  [IO.File]::WriteAllText([IO.Path]::GetFullPath($Path), [string]$Text, [Text.UTF8Encoding]::new($true))
}

function Write-Utf16LeBomFile {
  param([string]$Path, [string]$Text)
  $dir = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($Path))
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  [IO.File]::WriteAllText([IO.Path]::GetFullPath($Path), [string]$Text, [Text.UnicodeEncoding]::new($false, $true))
}

function Write-HosoUtf8File {
  param([string]$Path, [string]$Text)
  $dir = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($Path))
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  [IO.File]::WriteAllText([IO.Path]::GetFullPath($Path), [string]$Text, [Text.UTF8Encoding]::new($false))
}

function Get-HosoFullPath {
  param([string]$Path)
  if ([string]::IsNullOrWhiteSpace($Path)) { throw '路径不能为空。' }
  $full = [IO.Path]::GetFullPath($Path)
  $root = [IO.Path]::GetPathRoot($full)
  if ($full.Length -gt $root.Length) { $full = $full.TrimEnd('\', '/') }
  return $full
}

function Get-HosoProp {
  param($Object, [string]$Name)
  if ($null -eq $Object) { return $null }
  if ($Object -is [System.Collections.IDictionary]) {
    if ($Object.Contains($Name)) { return $Object[$Name] }
    return $null
  }
  $prop = $Object.PSObject.Properties[$Name]
  if ($null -eq $prop) { return $null }
  return $prop.Value
}

function ConvertTo-HosoDateTime {
  param($Value)
  if ($null -eq $Value -or [string]::IsNullOrWhiteSpace([string]$Value)) { return $null }
  if ($Value -is [datetime]) { return [datetime]$Value }
  $parsed = [datetime]::MinValue
  if ([datetime]::TryParse([string]$Value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind, [ref]$parsed)) {
    return $parsed
  }
  return $null
}

function Get-NodeHash8 {
  param([string]$NodeExe)
  if (-not (Test-Path -LiteralPath $NodeExe -PathType Leaf)) { throw "未找到 Node 可执行文件：$NodeExe" }
  $hash = (Get-FileHash -LiteralPath $NodeExe -Algorithm SHA256).Hash.ToLowerInvariant()
  return $hash.Substring(0, 8)
}

# ---------------------------------------------------------------------------
# health 探针：ok / down / foreign / hang
# ---------------------------------------------------------------------------

function Get-HealthProbe {
  param([string]$Url, [int]$TimeoutSec = 3)
  $watch = [Diagnostics.Stopwatch]::StartNew()
  $status = 'foreign'
  $health = $null
  $response = $null
  try {
    $request = [Net.HttpWebRequest]::Create([string]$Url)
    $request.Method = 'GET'
    $request.Timeout = [Math]::Max(1, $TimeoutSec) * 1000
    $request.ReadWriteTimeout = [Math]::Max(1, $TimeoutSec) * 1000
    $request.KeepAlive = $false
    $request.Proxy = $null
    $request.UserAgent = 'hoso-timetable-health-probe'
    try {
      $response = $request.GetResponse()
    } catch [Net.WebException] {
      # down 只在连接被拒（WSAECONNREFUSED 10061，即无监听）时成立；
      # 超时、协议错误、拒绝访问等一律 foreign，避免误判成无监听。
      $refused = $false
      $inner = $_.Exception.InnerException
      while ($null -ne $inner) {
        if ($inner -is [Net.Sockets.SocketException]) {
          if ([int]$inner.SocketErrorCode -eq 10061 -or [int]$inner.ErrorCode -eq 10061) { $refused = $true }
        }
        $inner = $inner.InnerException
      }
      if ($refused) { $status = 'down' } else {
        # HttpWebRequest 在无监听端口上偶尔报 Timeout 而非 ConnectFailure；
        # 只有「同步 TCP 连接被拒 + Get-NetTCPConnection 确认无监听」才判 down。
        $uri = [uri]$Url
        $isLoopback = @('127.0.0.1', 'localhost', '[::1]') -contains $uri.Host
        if ($isLoopback -and (Get-HosoPortListener ([int]$uri.Port)) -eq 0 -and (Test-HosoPortRefused ([int]$uri.Port))) {
          $status = 'down'
        } else {
          $status = 'foreign'
        }
      }
    }
    if ($null -ne $response) {
      $status = 'foreign'
      $reader = [IO.StreamReader]::new($response.GetResponseStream(), [Text.UTF8Encoding]::new($false))
      try { $text = $reader.ReadToEnd() } finally { $reader.Dispose() }
      try { $health = $text | ConvertFrom-Json } catch { $health = $null }
      $app = [string](Get-HosoProp $health 'app')
      $version = [string](Get-HosoProp $health 'version')
      $dataDir = [string](Get-HosoProp $health 'dataDir')
      if ($null -ne $health -and $app -eq 'hoso-timetable' -and $version -ne '' -and $dataDir -ne '') {
        $status = 'ok'
        $refreshing = Get-HosoProp $health 'refreshing'
        $startedAt = ConvertTo-HosoDateTime (Get-HosoProp $health 'refreshStartedAt')
        # 挂死只看本次 in-flight 的开始时间 refreshStartedAt，绝不读 lastAttempt.at
        if ($refreshing -eq $true -and $null -ne $startedAt -and ([datetime]::UtcNow - $startedAt.ToUniversalTime()).TotalSeconds -gt 90) {
          $status = 'hang'
        }
      }
    }
  } catch [Net.WebException] {
    $status = 'foreign'
    $health = $null
  } catch {
    $status = 'foreign'
    $health = $null
  } finally {
    if ($null -ne $response) { try { $response.Dispose() } catch { } }
    $watch.Stop()
  }
  return @{ Status = $status; Health = $health; ElapsedMs = [int]$watch.ElapsedMilliseconds }
}

function Test-HosoHealthy {
  param($Probe, [string]$ExpectedVersion = '')
  if ($null -eq $Probe) { return $false }
  if ([string](Get-HosoProp $Probe 'Status') -ne 'ok') { return $false }
  $h = Get-HosoProp $Probe 'Health'
  if ($null -eq $h) { return $false }
  if ([string](Get-HosoProp $h 'app') -ne 'hoso-timetable') { return $false }
  if ($ExpectedVersion -ne '' -and [string](Get-HosoProp $h 'version') -ne $ExpectedVersion) { return $false }
  $cache = Get-HosoProp $h 'cache'
  if ($null -ne $cache -and [string](Get-HosoProp $cache 'state') -eq 'corrupt') { return $false }
  return $true
}

function Wait-HosoHealth {
  param([scriptblock]$Probe, [string]$ExpectedVersion = '', [int]$TimeoutSec = 30)
  $watch = [Diagnostics.Stopwatch]::StartNew()
  $last = $null
  do {
    try { $last = & $Probe } catch { $last = $null }
    if (Test-HosoHealthy $last $ExpectedVersion) { return $last }
    Start-Sleep -Milliseconds 200
  } while ($watch.Elapsed.TotalSeconds -lt [Math]::Max(1, $TimeoutSec))
  return $last
}

# ---------------------------------------------------------------------------
# dist 交换 / 回滚（只操作 dist、dist.next、dist.prev）
# ---------------------------------------------------------------------------

function Test-HosoDistNext {
  param([string]$ProjectRoot)
  $next = Join-Path $ProjectRoot 'dist.next'
  $index = Join-Path $next 'index.html'
  $assets = Join-Path $next 'assets'
  if (-not (Test-Path -LiteralPath $index -PathType Leaf)) { throw "dist.next 缺少 index.html：$index" }
  if ((Get-Item -LiteralPath $index).Length -le 0) { throw "dist.next/index.html 为空：$index" }
  if (-not (Test-Path -LiteralPath $assets -PathType Container)) { throw "dist.next 缺少 assets 目录：$assets" }
  if (@(Get-ChildItem -LiteralPath $assets -Force).Count -eq 0) { throw "dist.next/assets 为空：$assets" }
  return $next
}

function Invoke-DistSwap {
  param([string]$ProjectRoot)
  $root = (Resolve-Path -LiteralPath $ProjectRoot).Path
  $next = Test-HosoDistNext $root
  $dist = Join-Path $root 'dist'
  $prev = Join-Path $root 'dist.prev'
  if (Test-Path -LiteralPath $prev) { Remove-Item -LiteralPath $prev -Recurse -Force }
  $moved = $false
  if (Test-Path -LiteralPath $dist) {
    Move-Item -LiteralPath $dist -Destination $prev -ErrorAction Stop
    $moved = $true
  }
  try {
    Move-Item -LiteralPath $next -Destination $dist -ErrorAction Stop
  } catch {
    if ($moved -and (Test-Path -LiteralPath $prev)) { Move-Item -LiteralPath $prev -Destination $dist -ErrorAction SilentlyContinue }
    throw
  }
  return @{ Dist = $dist; Previous = $prev; Swapped = $true }
}

function Restore-DistSwap {
  param([string]$ProjectRoot)
  $root = (Resolve-Path -LiteralPath $ProjectRoot).Path
  $dist = Join-Path $root 'dist'
  $prev = Join-Path $root 'dist.prev'
  if (-not (Test-Path -LiteralPath $prev -PathType Container)) { throw "没有可回滚的 dist.prev：$prev" }
  if (Test-Path -LiteralPath $dist) { Remove-Item -LiteralPath $dist -Recurse -Force }
  Move-Item -LiteralPath $prev -Destination $dist -ErrorAction Stop
  return @{ Dist = $dist; Restored = $true }
}

# ---------------------------------------------------------------------------
# 运行时 node 复制 / 数据目录校验删除
# ---------------------------------------------------------------------------

function Copy-RuntimeNode {
  param([string]$DataDir, [string]$NodeExe, [string]$Version)
  $safeVersion = [regex]::Replace([string]$Version, '[^A-Za-z0-9._-]', '-')
  $hash8 = Get-NodeHash8 $NodeExe
  $runtime = Join-Path $DataDir 'runtime'
  if (-not (Test-Path -LiteralPath $runtime)) { New-Item -ItemType Directory -Path $runtime -Force | Out-Null }
  $target = Join-Path $runtime "node-$safeVersion-$hash8.exe"
  if (Test-Path -LiteralPath $target) { return $target }
  $temp = Join-Path $runtime ".node-$safeVersion-$hash8-$PID-$(Get-Random).tmp"
  Copy-Item -LiteralPath $NodeExe -Destination $temp -Force -ErrorAction Stop
  if (Test-Path -LiteralPath $target) {
    Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
    return $target
  }
  # rename：不覆盖可能正在运行的旧 exe（文件名含 hash8，天然不冲突）
  [IO.File]::Move($temp, $target)
  return $target
}

function Remove-VerifiedDataDir {
  param(
    [string]$DataDir,
    [string]$DefaultDataDir,
    [string]$ConfiguredDataDir = $DefaultDataDir
  )
  $target = Get-HosoFullPath $DataDir
  $defaultDir = Get-HosoFullPath $DefaultDataDir
  $configuredDir = Get-HosoFullPath $ConfiguredDataDir
  $root = [IO.Path]::GetPathRoot($target)
  $userProfile = [Environment]::GetFolderPath('UserProfile')
  $localAppData = [Environment]::GetFolderPath('LocalApplicationData')
  $appData = [Environment]::GetFolderPath('ApplicationData')

  # 盘根、用户目录及其任何祖先一律拒绝
  if ($target -ieq $root) { throw "拒绝删除盘根：$target" }
  foreach ($forbidden in @($userProfile, $localAppData, $appData, [IO.Path]::GetTempPath())) {
    if ([string]::IsNullOrWhiteSpace($forbidden)) { continue }
    $f = Get-HosoFullPath $forbidden
    if ($target -ieq $f -or $f.StartsWith($target.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
      throw "拒绝删除用户目录或其上级目录：$target"
    }
  }

  $allowed = ($target -ieq $defaultDir) -or ($target -ieq $configuredDir)
  if (-not $allowed) { throw "数据目录不是默认目录或配置目录，拒绝删除：$target" }

  $marker = Join-Path $target 'install-state.json'
  if (-not (Test-Path -LiteralPath $marker -PathType Leaf)) { throw "缺少 install-state.json 标记，拒绝删除：$target" }
  $state = $null
  try { $state = (Get-Content -LiteralPath $marker -Raw -Encoding UTF8) | ConvertFrom-Json } catch { $state = $null }
  if ($null -eq $state) { throw "install-state.json 无法解析，拒绝删除：$target" }
  $markedDir = [string](Get-HosoProp $state 'dataDir')
  if ([string]::IsNullOrWhiteSpace($markedDir) -or -not ((Get-HosoFullPath $markedDir) -ieq $target)) {
    throw "install-state.json 的 dataDir 与目录不一致，拒绝删除：$target"
  }
  Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction Stop
}

# ---------------------------------------------------------------------------
# 安装/升级事务（安装器与自动化测试共用同一函数）
# ---------------------------------------------------------------------------

function Copy-HosoDirectory {
  param([string]$Source, [string]$Destination)
  if (Test-Path -LiteralPath $Destination) { Remove-Item -LiteralPath $Destination -Recurse -Force }
  New-Item -ItemType Directory -Path $Destination -Force | Out-Null
  foreach ($item in @(Get-ChildItem -LiteralPath $Source -Force)) {
    Copy-Item -LiteralPath $item.FullName -Destination $Destination -Recurse -Force
  }
}

function Write-HosoStateFile {
  param([string]$Path, [hashtable]$State)
  Write-HosoUtf8File $Path ($State | ConvertTo-Json -Depth 8)
}

# 读取 <DataDir>/install-state.json（不存在或损坏返回 $null）
function Get-HosoInstallState {
  param([string]$DataDir)
  $path = Join-Path $DataDir 'install-state.json'
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $null }
  try { return ((Get-Content -LiteralPath $path -Raw -Encoding UTF8) | ConvertFrom-Json) } catch { return $null }
}

# 依据当前（可能是回滚后的旧）launcher/ 里的实际文件推导启动动作。
# 升级/回滚共用，避免把新版本的 vbs/powershell 模式套到旧启动器上。
function Get-HosoLauncherAction {
  param([string]$DataDir)
  $dir = Join-Path $DataDir 'launcher'
  $vbs = Join-Path $dir 'start-hidden.vbs'
  $ps1 = Join-Path $dir 'start-hidden.ps1'
  $wscript = Join-Path $env:WINDIR 'System32/wscript.exe'
  $powershellExe = Join-Path $env:WINDIR 'System32/WindowsPowerShell/v1.0/powershell.exe'
  if (Test-Path -LiteralPath $vbs -PathType Leaf) {
    return @{ LauncherMode = 'vbs'; Exe = $wscript; Args = '//B //Nologo "' + $vbs + '"'; Launcher = $vbs }
  }
  if (Test-Path -LiteralPath $ps1 -PathType Leaf) {
    return @{ LauncherMode = 'powershell'; Exe = $powershellExe; Args = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $ps1 + '"'; Launcher = $ps1 }
  }
  return $null
}

function Restore-HosoUpgradeBackup {
  param([string]$ProjectRoot, [string]$DataDir, [bool]$HadOld)
  $launcherDir = Join-Path $DataDir 'launcher'
  $launcherPrev = Join-Path $DataDir 'launcher.prev'
  $statePath = Join-Path $DataDir 'install-state.json'
  $backupState = Join-Path $launcherPrev 'install-state.json'
  if (Test-Path -LiteralPath (Join-Path $ProjectRoot 'dist.prev')) {
    Restore-DistSwap $ProjectRoot | Out-Null
  } else {
    $dist = Join-Path $ProjectRoot 'dist'
    if (Test-Path -LiteralPath $dist) { Remove-Item -LiteralPath $dist -Recurse -Force }
  }
  if (Test-Path -LiteralPath $launcherDir) { Remove-Item -LiteralPath $launcherDir -Recurse -Force }
  if (Test-Path -LiteralPath $statePath) { Remove-Item -LiteralPath $statePath -Force }
  if ($HadOld) {
    New-Item -ItemType Directory -Path $launcherDir -Force | Out-Null
    foreach ($item in @(Get-ChildItem -LiteralPath $launcherPrev -Force)) {
      if ($item.Name -eq 'install-state.json') { continue }
      Copy-Item -LiteralPath $item.FullName -Destination $launcherDir -Recurse -Force
    }
    Copy-Item -LiteralPath $backupState -Destination $statePath -Force
  }
  if (Test-Path -LiteralPath $launcherPrev) { Remove-Item -LiteralPath $launcherPrev -Recurse -Force }
  return $HadOld
}

function Invoke-HosoUpgradeSwap {
  param(
    [string]$ProjectRoot,
    [string]$DataDir,
    [string]$NewLauncherDir,
    [hashtable]$NewState,
    [scriptblock]$StopService,
    [scriptblock]$StartService,
    [scriptblock]$ProbeHealth,
    [int]$HealthTimeoutSec = 30
  )
  $root = (Resolve-Path -LiteralPath $ProjectRoot).Path
  $data = (Resolve-Path -LiteralPath $DataDir).Path
  Test-HosoDistNext $root | Out-Null
  if (-not (Test-Path -LiteralPath $NewLauncherDir -PathType Container)) { throw "新启动器目录不存在：$NewLauncherDir" }
  if (@(Get-ChildItem -LiteralPath $NewLauncherDir -File -Recurse -Force).Count -eq 0) { throw "新启动器目录为空：$NewLauncherDir" }

  $statePath = Join-Path $data 'install-state.json'
  $launcherDir = Join-Path $data 'launcher'
  $launcherPrev = Join-Path $data 'launcher.prev'
  $hadOld = Test-Path -LiteralPath $statePath -PathType Leaf
  $oldVersion = ''
  if ($hadOld) {
    try {
      $oldState = (Get-Content -LiteralPath $statePath -Raw -Encoding UTF8) | ConvertFrom-Json
      $oldVersion = [string](Get-HosoProp $oldState 'version')
    } catch { $oldVersion = '' }
  }
  $newVersion = [string](Get-HosoProp $NewState 'version')

  # 停服务失败即 aborted，不动任何文件
  try { & $StopService | Out-Null } catch { return @{ Status = 'aborted'; FinalHealth = $null } }

  # 旧 install-state.json 与 launcher/ 备份到 launcher.prev/
  if (Test-Path -LiteralPath $launcherPrev) { Remove-Item -LiteralPath $launcherPrev -Recurse -Force }
  New-Item -ItemType Directory -Path $launcherPrev -Force | Out-Null
  if (Test-Path -LiteralPath $launcherDir) {
    foreach ($item in @(Get-ChildItem -LiteralPath $launcherDir -Force)) {
      Copy-Item -LiteralPath $item.FullName -Destination $launcherPrev -Recurse -Force
    }
  }
  if ($hadOld) { Copy-Item -LiteralPath $statePath -Destination (Join-Path $launcherPrev 'install-state.json') -Force }

  try {
    Copy-HosoDirectory $NewLauncherDir $launcherDir
    Write-HosoStateFile $statePath $NewState
    Invoke-DistSwap $root | Out-Null
    try { & $StartService | Out-Null } catch { }
    $newHealth = Wait-HosoHealth -Probe $ProbeHealth -ExpectedVersion $newVersion -TimeoutSec $HealthTimeoutSec
    if (Test-HosoHealthy $newHealth $newVersion) {
      if (Test-Path -LiteralPath $launcherPrev) { Remove-Item -LiteralPath $launcherPrev -Recurse -Force }
      return @{ Status = 'upgraded'; FinalHealth = $newHealth }
    }

    # 健康失败：停新服务、恢复三件套、重启并验证旧版本
    try { & $StopService | Out-Null } catch { }
    $restored = Restore-HosoUpgradeBackup -ProjectRoot $root -DataDir $data -HadOld $hadOld
    $finalHealth = $newHealth
    if ($restored) {
      try { & $StartService | Out-Null } catch { }
      $oldHealth = Wait-HosoHealth -Probe $ProbeHealth -ExpectedVersion $oldVersion -TimeoutSec $HealthTimeoutSec
      $finalHealth = $oldHealth
      if (Test-HosoHealthy $oldHealth $oldVersion) {
        return @{ Status = 'rolled-back'; FinalHealth = $finalHealth }
      }
      return @{ Status = 'rollback-failed'; FinalHealth = $finalHealth }
    }
    return @{ Status = 'first-install-failed'; FinalHealth = $finalHealth }
  } catch {
    # 切换阶段异常也要尽力恢复，绝不留新 dist + 旧配置
    try { & $StopService | Out-Null } catch { }
    $restored = $false
    try { $restored = Restore-HosoUpgradeBackup -ProjectRoot $root -DataDir $data -HadOld $hadOld } catch { }
    if (-not $restored) { return @{ Status = 'first-install-failed'; FinalHealth = $null } }
    try { & $StartService | Out-Null } catch { }
    $oldHealth = Wait-HosoHealth -Probe $ProbeHealth -ExpectedVersion $oldVersion -TimeoutSec $HealthTimeoutSec
    if (Test-HosoHealthy $oldHealth $oldVersion) { return @{ Status = 'rolled-back'; FinalHealth = $oldHealth } }
    return @{ Status = 'rollback-failed'; FinalHealth = $oldHealth }
  }
}

# ---------------------------------------------------------------------------
# 看门狗决策（health-repair.ps1 与自动化测试共用）
# ---------------------------------------------------------------------------

function Get-WatchdogAction {
  param(
    [string]$ProbeStatus,
    [hashtable]$State,
    [datetime]$Now,
    [datetime]$LastMainTaskRunAt
  )
  $s = @{ failures = 0; hangs = 0; lastActionAt = $null }
  if ($null -ne $State) {
    foreach ($key in @('failures', 'hangs', 'lastActionAt')) {
      if ($State.ContainsKey($key)) { $s[$key] = $State[$key] }
    }
  }
  $s.failures = [int]$s.failures
  $s.hangs = [int]$s.hangs

  # 登录/主任务刚启动后 30 秒宽限，避开启动竞态
  $sinceRun = ($Now - $LastMainTaskRunAt).TotalSeconds
  if ($sinceRun -ge 0 -and $sinceRun -lt 30) { return @{ Action = 'grace'; State = $s } }

  $candidate = ''
  switch ($ProbeStatus) {
    'ok' { $s.failures = 0; $s.hangs = 0; return @{ Action = 'none'; State = $s } }
    'foreign' { $s.failures = 0; $s.hangs = 0; return @{ Action = 'log-foreign'; State = $s } }
    'down' {
      $s.failures = [int]$s.failures + 1
      $s.hangs = 0
      if ($s.failures -ge 2) { $candidate = 'start' }
    }
    'hang' {
      $s.hangs = [int]$s.hangs + 1
      $s.failures = 0
      if ($s.hangs -ge 2) { $candidate = 'restart-hang' }
    }
    default { return @{ Action = 'none'; State = $s } }
  }
  if ($candidate -ne '') {
    $last = ConvertTo-HosoDateTime $s.lastActionAt
    if ($null -ne $last -and [Math]::Abs(($Now - $last).TotalSeconds) -lt 120) {
      return @{ Action = 'throttle'; State = $s }
    }
    $s.lastActionAt = $Now
    return @{ Action = $candidate; State = $s }
  }
  return @{ Action = 'none'; State = $s }
}

# ---------------------------------------------------------------------------
# 只停本服务进程（pid + runtime 路径 + server/index.js 命令行）
# ---------------------------------------------------------------------------

function Get-HosoServicePort {
  param([string]$DataDir)
  foreach ($file in @((Join-Path $DataDir 'config.json'), (Join-Path $DataDir 'install-state.json'))) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { continue }
    try {
      $json = (Get-Content -LiteralPath $file -Raw -Encoding UTF8) | ConvertFrom-Json
      $port = [int](Get-HosoProp $json 'port')
      if ($port -gt 0) { return $port }
    } catch { }
  }
  return 8787
}

function Test-HosoPortRefused {
  param([int]$Port)
  $client = [Net.Sockets.TcpClient]::new()
  try {
    $client.Connect('127.0.0.1', $Port)
    return $false
  } catch {
    $ex = $_.Exception
    while ($null -ne $ex) {
      if ($ex -is [Net.Sockets.SocketException] -and [int]$ex.SocketErrorCode -eq 10061) { return $true }
      $ex = $ex.InnerException
    }
    return $false
  } finally {
    try { $client.Dispose() } catch { }
  }
}

function Get-HosoPortListener {
  param([int]$Port)
  try {
    $conn = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $conn) { return [int]$conn.OwningProcess }
  } catch { }
  return 0
}

function Get-HosoOwnedProcesses {
  param([string]$ProjectRoot, [string]$DataDir)
  $runtime = (Get-HosoFullPath (Join-Path $DataDir 'runtime')) + '\'
  $project = (Get-HosoFullPath $ProjectRoot).Replace('\', '/')
  $entry = 'server/index.js'
  $result = @()
  try { $all = @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop) } catch { return $result }
  foreach ($proc in $all) {
    $exe = [string](Get-HosoProp $proc 'ExecutablePath')
    $cmd = [string](Get-HosoProp $proc 'CommandLine')
    if ([string]::IsNullOrWhiteSpace($exe) -or [string]::IsNullOrWhiteSpace($cmd)) { continue }
    if (-not $exe.StartsWith($runtime, [StringComparison]::OrdinalIgnoreCase)) { continue }
    $normalized = $cmd.Replace('\', '/')
    if ($normalized.IndexOf($project + '/' + $entry, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or
        $normalized.IndexOf(' ' + $entry, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or
        $normalized.IndexOf('"' + $entry + '"', [StringComparison]::OrdinalIgnoreCase) -ge 0) {
      $result += $proc
    }
  }
  return $result
}

function Start-OwnedService {
  param([string]$ProjectRoot, [string]$DataDir, [bool]$UseTask)
  if ($UseTask) {
    $task = Get-ScheduledTask -TaskName 'HosoTimetable' -ErrorAction SilentlyContinue
    if ($null -ne $task) {
      Start-ScheduledTask -TaskName 'HosoTimetable' -ErrorAction Stop
      return 'scheduled-task'
    }
  }
  $vbs = Join-Path $DataDir 'launcher/start-hidden.vbs'
  $ps1 = Join-Path $DataDir 'launcher/start-hidden.ps1'
  if (Test-Path -LiteralPath $vbs -PathType Leaf) {
    $wscript = Join-Path $env:WINDIR 'System32/wscript.exe'
    Start-Process -FilePath $wscript -ArgumentList @('//B', '//Nologo', ('"' + $vbs + '"')) -WindowStyle Hidden -WorkingDirectory $ProjectRoot | Out-Null
    return 'launcher-vbs'
  }
  if (Test-Path -LiteralPath $ps1 -PathType Leaf) {
    Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $ps1 + '"')) -WindowStyle Hidden -WorkingDirectory $ProjectRoot | Out-Null
    return 'launcher-ps'
  }
  throw "未找到隐藏启动器，无法启动服务：$DataDir"
}

function Stop-OwnedService {
  param([string]$ProjectRoot, [string]$DataDir)
  $port = Get-HosoServicePort $DataDir
  $url = "http://127.0.0.1:$port/api/health"
  $probe = Get-HealthProbe $url 3
  $healthPid = 0
  if ($probe.Status -eq 'ok' -or $probe.Status -eq 'hang') {
    try { $healthPid = [int](Get-HosoProp $probe.Health 'pid') } catch { $healthPid = 0 }
  }
  $owned = @(Get-HosoOwnedProcesses $ProjectRoot $DataDir)
  $targets = @()
  foreach ($proc in $owned) {
    $id = [int](Get-HosoProp $proc 'ProcessId')
    if ($healthPid -gt 0) {
      if ($id -eq $healthPid) { $targets += $proc }
    } elseif ((Get-HosoPortListener $port) -gt 0) {
      # health 不可用但端口属于本服务：CIM 路径 + 命令行兜底
      $targets += $proc
    }
  }
  foreach ($proc in $targets) {
    try { Stop-Process -Id ([int](Get-HosoProp $proc 'ProcessId')) -Force -ErrorAction Stop } catch { }
  }
  $watch = [Diagnostics.Stopwatch]::StartNew()
  do {
    $listener = Get-HosoPortListener $port
    if ($listener -eq 0) { return $true }
    $check = Get-HealthProbe $url 1
    if ($check.Status -eq 'down' -and (Get-HosoPortListener $port) -eq 0) { return $true }
    Start-Sleep -Milliseconds 300
  } while ($watch.Elapsed.TotalSeconds -lt 10)
  return ((Get-HosoPortListener $port) -eq 0)
}
