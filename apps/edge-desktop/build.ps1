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

$OutExe = Join-Path $OutDir 'RecallEdge.exe'
$Source = Join-Path $ScriptDir 'RecallEdge.cs'
$Manifest = Join-Path $ScriptDir 'app.manifest'
$IconFile = Join-Path $ScriptDir 'RecallEdge.ico'
$IconGen = Join-Path $ScriptDir 'generate-icon.ps1'

if (-not (Test-Path $IconFile) -and (Test-Path $IconGen)) {
  Write-Host "[build:desktop] 正在生成 RecallEdge.ico..." -ForegroundColor Cyan
  & powershell -NoProfile -ExecutionPolicy Bypass -File $IconGen
}

# Handle locked RecallEdge.exe if the user currently has it running
if (Test-Path $OutExe) {
  try {
    Remove-Item -Force $OutExe -ErrorAction Stop
  } catch {
    $OldExe = Join-Path $OutDir 'RecallEdge.old.exe'
    if (Test-Path $OldExe) {
      try {
        Remove-Item -Force $OldExe -ErrorAction Stop
      } catch {
        $Stamp = Get-Date -Format 'yyyyMMddHHmmss'
        $OldExe = Join-Path $OutDir "RecallEdge.old-$Stamp.exe"
      }
    }
    Write-Host "[build:desktop] 检测到 RecallEdge.exe 正在运行，已重命名为 $(Split-Path -Leaf $OldExe)" -ForegroundColor Yellow
    Move-Item -Force $OutExe $OldExe
  }
}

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
  "/r:$(Join-Path $FwDir 'System.Core.dll')",
  $Source
)

Write-Host "[build:desktop] 正在编译 RecallEdge.exe..." -ForegroundColor Cyan
& $Csc @ArgsList
if ($LASTEXITCODE -ne 0) {
  throw "csc.exe 编译失败 (exit=$LASTEXITCODE)"
}

$Info = Get-Item $OutExe
Write-Host ("[build:desktop] 编译成功: {0} ({1:N1} KB)" -f $Info.FullName, ($Info.Length / 1KB)) -ForegroundColor Green
