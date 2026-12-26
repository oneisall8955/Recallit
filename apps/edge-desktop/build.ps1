$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$FwDir = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$Csc = Join-Path $FwDir 'csc.exe'
$WpfDir = Join-Path $FwDir 'WPF'

if (-not (Test-Path $Csc)) {
  throw "未找到 .NET Framework 4.8 编译器: $Csc"
}

$OutDir = Join-Path $ScriptDir 'dist'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$EdgeSource = Join-Path $ScriptDir 'RecallEdge.cs'
$HubSource = Join-Path $ScriptDir 'EmbeddedHubManager.cs'
$Manifest = Join-Path $ScriptDir 'app.manifest'
$IconFile = Join-Path $ScriptDir 'RecallEdge.ico'
$IconGen = Join-Path $ScriptDir 'generate-icon.ps1'

if (-not (Test-Path $IconFile) -and (Test-Path $IconGen)) {
  Write-Host "[build:desktop] 正在生成 RecallEdge.ico..." -ForegroundColor Cyan
  & powershell -NoProfile -ExecutionPolicy Bypass -File $IconGen
}

function Prepare-OutputPath {
  param([string]$TargetExe)
  if (-not (Test-Path $TargetExe)) { return }
  try {
    Remove-Item -Force $TargetExe -ErrorAction Stop
  } catch {
    $Base = [System.IO.Path]::GetFileNameWithoutExtension($TargetExe)
    $Dir = Split-Path -Parent $TargetExe
    $OldExe = Join-Path $Dir "$Base.old.exe"
    if (Test-Path $OldExe) {
      try {
        Remove-Item -Force $OldExe -ErrorAction Stop
      } catch {
        $Stamp = Get-Date -Format 'yyyyMMddHHmmss'
        $OldExe = Join-Path $Dir "$Base.old-$Stamp.exe"
      }
    }
    Write-Host "[build:desktop] 检测到 $(Split-Path -Leaf $TargetExe) 正在运行，已重命名为 $(Split-Path -Leaf $OldExe)" -ForegroundColor Yellow
    Move-Item -Force $TargetExe $OldExe
  }
}

function Invoke-CscBuild {
  param(
    [string]$OutExe,
    [string[]]$Sources,
    [string[]]$Defines = @()
  )
  Prepare-OutputPath -TargetExe $OutExe
  $ArgsList = @(
    '/nologo',
    '/optimize+',
    '/target:winexe',
    '/platform:anycpu',
    "/out:$OutExe",
    "/win32manifest:$Manifest"
  )
  if (Test-Path $IconFile) {
    $ArgsList += "/win32icon:$IconFile"
  }
  foreach ($Def in $Defines) {
    $ArgsList += "/define:$Def"
  }
  $ArgsList += @(
    "/r:$(Join-Path $WpfDir 'PresentationFramework.dll')",
    "/r:$(Join-Path $WpfDir 'PresentationCore.dll')",
    "/r:$(Join-Path $WpfDir 'WindowsBase.dll')",
    "/r:$(Join-Path $FwDir 'System.Xaml.dll')",
    "/r:$(Join-Path $FwDir 'System.Windows.Forms.dll')",
    "/r:$(Join-Path $FwDir 'System.Drawing.dll')",
    "/r:$(Join-Path $FwDir 'System.Web.Extensions.dll')",
    "/r:$(Join-Path $FwDir 'System.Net.Http.dll')",
    "/r:$(Join-Path $FwDir 'System.dll')",
    "/r:$(Join-Path $FwDir 'System.Core.dll')"
  )
  $ArgsList += $Sources

  $Name = Split-Path -Leaf $OutExe
  Write-Host "[build:desktop] 正在编译 $Name..." -ForegroundColor Cyan
  & $Csc @ArgsList
  if ($LASTEXITCODE -ne 0) {
    throw "csc.exe 编译 $Name 失败 (exit=$LASTEXITCODE)"
  }
  $Info = Get-Item $OutExe
  Write-Host ("[build:desktop] 编译成功: {0} ({1:N1} KB)" -f $Info.FullName, ($Info.Length / 1KB)) -ForegroundColor Green
}

# Target 1: Standalone Edge Client (RecallEdge.exe)
Invoke-CscBuild -OutExe (Join-Path $OutDir 'RecallEdge.exe') -Sources @($EdgeSource)

# Target 2: All-in-One Desktop Edition with Embedded Hub (RecallDesktop.exe)
Invoke-CscBuild -OutExe (Join-Path $OutDir 'RecallDesktop.exe') -Sources @($EdgeSource, $HubSource) -Defines @('EMBEDDED_HUB')
