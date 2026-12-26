$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Drawing

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$OutIco = Join-Path $ScriptDir 'RecallEdge.ico'
$Sizes = @(16, 24, 32, 48, 64, 256)

function New-RoundedRectPath {
  param([float]$X, [float]$Y, [float]$W, [float]$H, [float]$R)
  $Path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $D = $R * 2
  $Path.AddArc($X, $Y, $D, $D, 180, 90)
  $Path.AddArc($X + $W - $D, $Y, $D, $D, 270, 90)
  $Path.AddArc($X + $W - $D, $Y + $H - $D, $D, $D, 0, 90)
  $Path.AddArc($X, $Y + $H - $D, $D, $D, 90, 90)
  $Path.CloseFigure()
  return $Path
}

function Render-IconPng {
  param([int]$Size)
  $Bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $G = [System.Drawing.Graphics]::FromImage($Bmp)
  $G.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $G.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $G.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $G.Clear([System.Drawing.Color]::Transparent)

  $Pad = [float]($Size * 0.04)
  $Side = [float]($Size - $Pad * 2)
  $Radius = [float]($Side * 0.23)

  # Deep obsidian rounded square (#1C1917) with subtle warm sheen
  $BgPath = New-RoundedRectPath -X $Pad -Y $Pad -W $Side -H $Side -R $Radius
  $BgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.PointF($Pad, $Pad)),
    (New-Object System.Drawing.PointF(($Pad + $Side), ($Pad + $Side))),
    [System.Drawing.Color]::FromArgb(255, 41, 37, 36),
    [System.Drawing.Color]::FromArgb(255, 24, 21, 19)
  )
  $G.FillPath($BgBrush, $BgPath)

  $BorderPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(140, 120, 113, 108), [Math]::Max(1.0, $Size * 0.02))
  $G.DrawPath($BorderPen, $BgPath)

  # Scale helper (normalized on 100x100 canvas)
  $S = { param($v) [float]($v * $Size / 100.0) }

  # Warm amber vertical timeline rail (#F59E0B)
  $RailX = & $S 27
  $RailW = [Math]::Max(1.6, (& $S 5.2))
  $RailPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(220, 245, 158, 11), $RailW)
  $RailPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $RailPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $G.DrawLine($RailPen, $RailX, (& $S 22), $RailX, (& $S 78))

  # Glowing amber node dot on the rail
  $DotY = & $S 50
  $GlowR = & $S 14.5
  $GlowBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(75, 251, 191, 36))
  $G.FillEllipse($GlowBrush, ($RailX - $GlowR), ($DotY - $GlowR), ($GlowR * 2), ($GlowR * 2))

  $DotR = & $S 7.8
  $DotBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 245, 158, 11))
  $G.FillEllipse($DotBrush, ($RailX - $DotR), ($DotY - $DotR), ($DotR * 2), ($DotR * 2))

  $CoreR = & $S 3.2
  $CoreBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 254, 243, 199))
  $G.FillEllipse($CoreBrush, ($RailX - $CoreR), ($DotY - $CoreR), ($CoreR * 2), ($CoreR * 2))

  # Clean geometric white "R" / trace mark
  $Stroke = [Math]::Max(1.8, (& $S 8.8))
  $WhitePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 250, 250, 249), $Stroke)
  $WhitePen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $WhitePen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $WhitePen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round

  $Rx = & $S 48
  $TopY = & $S 27
  $MidY = & $S 51
  $BotY = & $S 74
  $RightX = & $S 75

  # Stem
  $G.DrawLine($WhitePen, $Rx, $TopY, $Rx, $BotY)
  # Bowl of R
  $BowlPath = New-Object System.Drawing.Drawing2D.GraphicsPath
  $BowlPath.AddLine($Rx, $TopY, (& $S 63), $TopY)
  $BowlPath.AddArc((& $S 51), $TopY, (& $S 24), ($MidY - $TopY), 270, 180)
  $BowlPath.AddLine((& $S 63), $MidY, $Rx, $MidY)
  $G.DrawPath($WhitePen, $BowlPath)
  # Leg of R
  $G.DrawLine($WhitePen, (& $S 60), $MidY, $RightX, $BotY)

  # Subtle secondary trace dot near bottom right of rail
  if ($Size -ge 32) {
    $SubR = & $S 3.0
    $SubBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(230, 251, 191, 36))
    $G.FillEllipse($SubBrush, ($RailX - $SubR), ((& $S 78) - $SubR), ($SubR * 2), ($SubR * 2))
  }

  $Ms = New-Object System.IO.MemoryStream
  $Bmp.Save($Ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $Bytes = $Ms.ToArray()

  $Ms.Dispose()
  $WhitePen.Dispose()
  $BowlPath.Dispose()
  $CoreBrush.Dispose()
  $DotBrush.Dispose()
  $GlowBrush.Dispose()
  $RailPen.Dispose()
  $BorderPen.Dispose()
  $BgBrush.Dispose()
  $BgPath.Dispose()
  $G.Dispose()
  $Bmp.Dispose()

  return ,$Bytes
}

$Images = New-Object System.Collections.ArrayList
foreach ($Sz in $Sizes) {
  [void]$Images.Add(@{ Size = $Sz; Bytes = (Render-IconPng -Size $Sz) })
}

$Fs = [System.IO.File]::Open($OutIco, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write)
$Bw = New-Object System.IO.BinaryWriter($Fs)

# ICONDIR header
$Bw.Write([uint16]0)
$Bw.Write([uint16]1)
$Bw.Write([uint16]$Images.Count)

$Offset = 6 + (16 * $Images.Count)
foreach ($Img in $Images) {
  $W = if ($Img.Size -ge 256) { [byte]0 } else { [byte]$Img.Size }
  $H = $W
  $Bw.Write($W)
  $Bw.Write($H)
  $Bw.Write([byte]0) # ColorCount
  $Bw.Write([byte]0) # Reserved
  $Bw.Write([uint16]1) # Planes
  $Bw.Write([uint16]32) # BitCount
  $Bw.Write([uint32]$Img.Bytes.Length)
  $Bw.Write([uint32]$Offset)
  $Offset += $Img.Bytes.Length
}

foreach ($Img in $Images) {
  $Bw.Write($Img.Bytes)
}

$Bw.Close()
$Fs.Close()

$Info = Get-Item $OutIco
Write-Host ("[icon] 已生成 {0} ({1:N1} KB, sizes={2})" -f $Info.FullName, ($Info.Length / 1KB), ($Sizes -join ',')) -ForegroundColor Green
