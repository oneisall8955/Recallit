param(
  [string]$Version = "",
  [string]$OutDir = "release",
  [string]$NodeExePath = ""
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = [System.IO.Path]::GetFullPath((Join-Path $ScriptDir '..'))
Set-Location $RepoRoot

if (-not $Version) {
  $Pkg = Get-Content (Join-Path $RepoRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $Version = "v$($Pkg.version)"
}
Write-Host "[pack:windows] 开始打包 Recall $Version..." -ForegroundColor Cyan

# 1. Build web/server/bundle & native desktop binaries
Write-Host "[pack:windows] 1/5 构建前后端产物 (pnpm build)..." -ForegroundColor Cyan
& pnpm build
if ($LASTEXITCODE -ne 0) { throw "pnpm build 失败" }

Write-Host "[pack:windows] 2/5 打包服务端单文件 ESM bundle..." -ForegroundColor Cyan
& pnpm --filter @recall/server bundle
if ($LASTEXITCODE -ne 0) { throw "server bundle 失败" }

Write-Host "[pack:windows] 3/5 编译 RecallEdge.exe 与 RecallDesktop.exe..." -ForegroundColor Cyan
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $RepoRoot 'apps\edge-desktop\build.ps1')
if ($LASTEXITCODE -ne 0) { throw "build.ps1 失败" }

# 2. Resolve Node.js runtime (node.exe >= 22)
$TempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("recall-pack-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force -Path $TempRoot | Out-Null

$ResolvedNode = ""
$ResolvedNodeLicense = ""
try {
  if ($NodeExePath -and (Test-Path $NodeExePath)) {
    $ResolvedNode = (Resolve-Path $NodeExePath).Path
  } else {
    $Cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($Cmd) {
      $VerText = (& $Cmd.Source -p "process.versions.node.split('.')[0]").Trim()
      $Major = [int]$VerText
      if ($Major -ge 22) {
        $ResolvedNode = $Cmd.Source
        $PossibleLicense = Join-Path (Split-Path -Parent $ResolvedNode) 'LICENSE'
        if (Test-Path $PossibleLicense) { $ResolvedNodeLicense = $PossibleLicense }
      }
    }
  }

  if (-not $ResolvedNode) {
    $NodeZipUrl = 'https://nodejs.org/dist/v24.14.0/node-v24.14.0-win-x64.zip'
    $NodeZip = Join-Path $TempRoot 'node.zip'
    $NodeExtract = Join-Path $TempRoot 'node-dist'
    Write-Host "[pack:windows] 正在下载 Node.js 官方运行时: $NodeZipUrl" -ForegroundColor Yellow
    Invoke-WebRequest -Uri $NodeZipUrl -OutFile $NodeZip -UseBasicParsing
    Expand-Archive -Path $NodeZip -DestinationPath $NodeExtract -Force
    $Inner = Get-ChildItem $NodeExtract -Directory | Select-Object -First 1
    $ResolvedNode = Join-Path $Inner.FullName 'node.exe'
    $Lic = Join-Path $Inner.FullName 'LICENSE'
    if (Test-Path $Lic) { $ResolvedNodeLicense = $Lic }
  }
  Write-Host "[pack:windows] 使用 Node 运行时: $ResolvedNode" -ForegroundColor Green

  # 3. Clean release output dir
  $OutFull = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot $OutDir))
  if (Test-Path $OutFull) {
    Remove-Item -Recurse -Force $OutFull
  }
  New-Item -ItemType Directory -Force -Path $OutFull | Out-Null

  $EdgeExeSrc = Join-Path $RepoRoot 'apps\edge-desktop\dist\RecallEdge.exe'
  $DesktopExeSrc = Join-Path $RepoRoot 'apps\edge-desktop\dist\RecallDesktop.exe'
  $ServerBundleSrc = Join-Path $RepoRoot 'apps\server\dist-bundle\server.mjs'
  $WebDistSrc = Join-Path $RepoRoot 'apps\web\dist'

  # Artifact 1: Standalone exe
  $StandaloneExeOut = Join-Path $OutFull 'RecallEdge-Windows-x64.exe'
  Copy-Item -Force $EdgeExeSrc $StandaloneExeOut

  # Artifact 2: Standalone Edge zip
  $EdgeStage = Join-Path $TempRoot 'Recallit-Edge'
  New-Item -ItemType Directory -Force -Path $EdgeStage | Out-Null
  Copy-Item -Force $EdgeExeSrc (Join-Path $EdgeStage 'RecallEdge.exe')
  @"
Recall Edge · 留痕独立边缘客户端 ($Version)
==========================================

适用场景：
- 你的 Recall Hub 已部署在 Linux 服务器 / NAS (Docker) 上。
- 只需在 Windows 电脑双击运行 RecallEdge.exe，填入 Hub 地址与 Edge Auth Token，
  即可利用本机网络/代理安全同步 V2EX 收藏、回复与发送谢意（绕过云端 Cloudflare）。

配置目录：%APPDATA%\RecallEdge\config.json
项目主页：https://github.com/oneisall8955/Recallit
"@ | Set-Content -Path (Join-Path $EdgeStage 'README-Edge.txt') -Encoding UTF8

  $EdgeZipOut = Join-Path $OutFull 'Recallit-Edge-Windows-x64.zip'
  Compress-Archive -Path (Join-Path $EdgeStage '*') -DestinationPath $EdgeZipOut -Force

  # Artifact 3: All-in-One Desktop zip
  $AllInOneRoot = Join-Path $TempRoot 'Recallit-Desktop'
  $RuntimeDir = Join-Path $AllInOneRoot 'runtime'
  $HubDir = Join-Path $AllInOneRoot 'hub'
  $HubWebDir = Join-Path $HubDir 'web'
  New-Item -ItemType Directory -Force -Path $RuntimeDir, $HubWebDir | Out-Null

  Copy-Item -Force $DesktopExeSrc (Join-Path $AllInOneRoot 'RecallDesktop.exe')
  Copy-Item -Force $ResolvedNode (Join-Path $RuntimeDir 'node.exe')
  if ($ResolvedNodeLicense -and (Test-Path $ResolvedNodeLicense)) {
    Copy-Item -Force $ResolvedNodeLicense (Join-Path $RuntimeDir 'LICENSE-NODE.txt')
  }
  Copy-Item -Force $ServerBundleSrc (Join-Path $HubDir 'server.mjs')
  Copy-Item -Recurse -Force (Join-Path $WebDistSrc '*') $HubWebDir

  @"
Recall Desktop · 留痕桌面一体版 ($Version)
==========================================

开箱即用，无需安装 Node.js 或 Docker！
1. 解压整个文件夹到任意位置（请勿单独只拖出 RecallDesktop.exe）。
2. 双击 RecallDesktop.exe。
3. 桌面端会自动启动内嵌本地 Recall Hub（默认 http://127.0.0.1:3456）并完成 Edge 配对。
4. 点击右上角「打开 Web 界面」即可开始使用！

便携模式提示：
- 若在 RecallDesktop.exe 同级目录新建 portable.flag 或 data 文件夹，数据将保存在同级 data\ 目录。
- 默认数据目录：%APPDATA%\RecallDesktop\data\recall.db
- 退出桌面客户端时会自动停止内嵌 Hub 子进程（Win32 Job Object）。

项目主页：https://github.com/oneisall8955/Recallit
"@ | Set-Content -Path (Join-Path $AllInOneRoot 'README-Desktop.txt') -Encoding UTF8

  # 4. Automated smoke test of staged runtime\node.exe + hub\server.mjs
  Write-Host "[pack:windows] 4/5 对打包后的独立 Hub 进行启动冒烟测试..." -ForegroundColor Cyan
  $Listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
  $Listener.Start()
  $FreePort = $Listener.LocalEndpoint.Port
  $Listener.Stop()

  $SmokeData = Join-Path $TempRoot 'smoke-data'
  New-Item -ItemType Directory -Force -Path $SmokeData | Out-Null

  $Psi = New-Object System.Diagnostics.ProcessStartInfo
  $Psi.FileName = (Join-Path $RuntimeDir 'node.exe')
  $Psi.Arguments = '"' + (Join-Path $HubDir 'server.mjs') + '"'
  $Psi.WorkingDirectory = $HubDir
  $Psi.UseShellExecute = $false
  $Psi.CreateNoWindow = $true
  $Psi.EnvironmentVariables['NODE_ENV'] = 'production'
  $Psi.EnvironmentVariables['HOST'] = '127.0.0.1'
  $Psi.EnvironmentVariables['PORT'] = "$FreePort"
  $Psi.EnvironmentVariables['DATA_DIR'] = $SmokeData
  $Psi.EnvironmentVariables['WEB_DIST_DIR'] = $HubWebDir

  $SmokeProc = [System.Diagnostics.Process]::Start($Psi)
  try {
    $Ready = $false
    for ($i = 0; $i -lt 40; $i++) {
      if ($SmokeProc.HasExited) { throw "冒烟测试失败: 打包后的 Hub 提前退出 (exit=$($SmokeProc.ExitCode))" }
      try {
        $H = Invoke-WebRequest -Uri "http://127.0.0.1:$FreePort/api/health" -TimeoutSec 2 -UseBasicParsing
        if ($H.StatusCode -eq 200) { $Ready = $true; break }
      } catch { }
      Start-Sleep -Milliseconds 250
    }
    if (-not $Ready) { throw "冒烟测试失败: /api/health 未在 10s 内返回 HTTP 200" }
    $WebResp = Invoke-WebRequest -Uri "http://127.0.0.1:$FreePort/" -TimeoutSec 3 -UseBasicParsing
    if ($WebResp.StatusCode -ne 200) { throw "冒烟测试失败: 首页返回 HTTP $($WebResp.StatusCode)" }
    Write-Host "[pack:windows] 冒烟测试通过! (port=$FreePort, /api/health=200, /=200)" -ForegroundColor Green
  } finally {
    if ($SmokeProc -and -not $SmokeProc.HasExited) {
      $SmokeProc.Kill()
      $SmokeProc.WaitForExit(3000) | Out-Null
    }
    $SmokeProc.Dispose()
  }

  $AllInOneZipOut = Join-Path $OutFull 'Recallit-Hub-Edge-AllInOne-Windows-x64.zip'
  Compress-Archive -Path $AllInOneRoot -DestinationPath $AllInOneZipOut -Force

  # 5. Generate SHA256SUMS.txt
  Write-Host "[pack:windows] 5/5 生成 SHA256SUMS.txt..." -ForegroundColor Cyan
  $HashLines = @()
  foreach ($File in (Get-ChildItem $OutFull -File | Where-Object { $_.Extension -in '.exe', '.zip' } | Sort-Object Name)) {
    $Hash = (Get-FileHash -Path $File.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $HashLines += "$Hash  $($File.Name)"
  }
  $HashLines | Set-Content -Path (Join-Path $OutFull 'SHA256SUMS.txt') -Encoding ASCII

  Write-Host "`n[pack:windows] 全部打包完成! 产物列表 ($OutFull):" -ForegroundColor Green
  Get-ChildItem $OutFull | ForEach-Object {
    Write-Host ("  - {0} ({1:N2} MB)" -f $_.Name, ($_.Length / 1MB))
  }
} finally {
  if (Test-Path $TempRoot) {
    Remove-Item -Recurse -Force $TempRoot -ErrorAction SilentlyContinue
  }
}
