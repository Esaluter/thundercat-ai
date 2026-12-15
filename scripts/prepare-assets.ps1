param(
    [string]$Source = '',
    [string]$Backdrop = '',
    [string]$Objects = '',
    [string]$GuardSource = '',
    [string]$Icon = ''
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$root = Split-Path $PSScriptRoot -Parent
$copies = Join-Path $root 'asset-source'
$out = Join-Path $root 'public/assets'
$staging = Join-Path $copies 'staging'
$atlases = Join-Path $staging 'cat'
New-Item -ItemType Directory -Force $copies,$out,$atlases | Out-Null

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public static class SpriteBounds {
    public static Rectangle Alpha(Bitmap image, int threshold) {
        int left = image.Width, right = -1, top = image.Height, bottom = -1;
        var data = image.LockBits(new Rectangle(0, 0, image.Width, image.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try {
            var row = new byte[image.Width * 4];
            for (int y = 0; y < image.Height; y++) {
                Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), row, 0, row.Length);
                for (int x = 0; x < image.Width; x++) {
                    if (row[x * 4 + 3] < threshold) continue;
                    left = Math.Min(left, x); right = Math.Max(right, x);
                    top = Math.Min(top, y); bottom = Math.Max(bottom, y);
                }
            }
        } finally { image.UnlockBits(data); }
        if (right < left) throw new ArgumentException("Empty frame");
        return Rectangle.FromLTRB(left, top, right + 1, bottom + 1);
    }
}
"@

function Get-Cell($image, $i, $columns, $rows) {
    $column = $i % $columns
    $row = [math]::Floor($i / $columns)
    $x = [int][math]::Round($column * $image.Width / $columns)
    $y = [int][math]::Round($row * $image.Height / $rows)
    $right = [int][math]::Round(($column + 1) * $image.Width / $columns)
    $bottom = [int][math]::Round(($row + 1) * $image.Height / $rows)
    return $image.Clone([Drawing.Rectangle]::FromLTRB($x,$y,$right,$bottom),[Drawing.Imaging.PixelFormat]::Format32bppArgb)
}

function New-Graphics($bitmap) {
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    $graphics.CompositingMode = [Drawing.Drawing2D.CompositingMode]::SourceCopy
    $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    return $graphics
}

$names = 'idle','walk','sleep','stretch','roll','groom','purr','hiss','rage','run','hunt','eat','surprise','ignore','stare','scared','idle_front','walk_front','lie_front','walk_back','idle_back'
function Write-Atlas($name, $copy, $directory, [double]$scale) {
    $sheet = [Drawing.Bitmap]::new($copy)
    $target = [Drawing.Bitmap]::new(768,384,[Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = New-Graphics $target
    try {
        if ($sheet.Width -ne 1774 -or $sheet.Height -ne 887 -or $sheet.PixelFormat -ne [Drawing.Imaging.PixelFormat]::Format32bppArgb) {
            throw "Unexpected source geometry or pixel format in $name"
        }
        $bounds = @()
        $cells = @()
        try {
            for ($i=0; $i -lt 8; $i++) {
                $cells += Get-Cell $sheet $i 4 2
                $bounds += [SpriteBounds]::Alpha($cells[$i], 24)
            }
            # A shared anchor keeps hand-drawn lateral movement and air time.
            $center = (($bounds | Measure-Object Left -Minimum).Minimum + ($bounds | Measure-Object Right -Maximum).Maximum) / 2
            $ground = ($bounds | Measure-Object Bottom -Maximum).Maximum
            for ($i=0; $i -lt 8; $i++) {
                $cell = $cells[$i]
                $ink = $bounds[$i]
                $lowAlpha = [SpriteBounds]::Alpha($cell, 7)
                $crop = [Drawing.Rectangle]::Intersect($lowAlpha,$([Drawing.Rectangle]::FromLTRB(
                    ($ink.Left-12),($ink.Top-12),($ink.Right+12),($ink.Bottom+12))))
                $x = (($i % 4) * 192) + 96 + [math]::Round(($crop.Left - $center)*$scale)
                $y = ([math]::Floor($i/4) * 192) + 177 + [math]::Round(($crop.Top - $ground)*$scale)
                $w = [math]::Round($crop.Width*$scale)
                $h = [math]::Round($crop.Height*$scale)
                $cellX = ($i % 4) * 192
                $cellY = [math]::Floor($i/4) * 192
                if ($x -le $cellX -or $y -le $cellY -or $x+$w -ge $cellX+192 -or $y+$h -ge $cellY+192) {
                    throw "Clipped destination in $name, frame $i"
                }
                $graphics.DrawImage($cell,[Drawing.Rectangle]::new($x,$y,$w,$h),$crop,[Drawing.GraphicsUnit]::Pixel)
            }
            $target.Save((Join-Path $directory "$name.png"),[Drawing.Imaging.ImageFormat]::Png)
        } finally {
            foreach ($cell in $cells) { $cell.Dispose() }
        }
    } finally {
        $graphics.Dispose()
        $target.Dispose()
        $sheet.Dispose()
    }
    Write-Output "$name  1774x887 -> 8 x 192x192"
}

foreach ($name in $names) {
    $copy = Join-Path $copies "$name.png"
    if ($Source) { Copy-Item -LiteralPath (Join-Path $Source "$name.png") -Destination $copy -Force }
    Write-Atlas $name $copy $atlases 0.395
}
$guardCopies = Join-Path $copies 'gramapuma'
if ($GuardSource) {
    New-Item -ItemType Directory -Force $guardCopies | Out-Null
    foreach ($name in 'idle','marching','screaming') {
        Copy-Item -LiteralPath (Join-Path $GuardSource "$name.png") -Destination (Join-Path $guardCopies "$name.png") -Force
    }
}
if (Test-Path -LiteralPath $guardCopies) {
    $guardAtlases = Join-Path $staging 'gramapuma'
    New-Item -ItemType Directory -Force $guardAtlases | Out-Null
    foreach ($name in 'idle','marching','screaming') {
        Write-Atlas $name (Join-Path $guardCopies "$name.png") $guardAtlases 0.376
    }
}

$backdropCopy = Join-Path $copies 'veranda.png'
if ($Backdrop) { Copy-Item -LiteralPath $Backdrop -Destination $backdropCopy -Force }
if (Test-Path -LiteralPath $backdropCopy) {
    $image = [Drawing.Bitmap]::new($backdropCopy)
    $encoder = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
    $encoding = [Drawing.Imaging.EncoderParameters]::new(1)
    $encoding.Param[0] = [Drawing.Imaging.EncoderParameter]::new([Drawing.Imaging.Encoder]::Quality,[long]88)
    try { $image.Save((Join-Path $out 'veranda.jpg'),$encoder,$encoding) }
    finally { $image.Dispose(); $encoding.Dispose() }
}

$iconCopy = Join-Path $copies 'icon.png'
if ($Icon) { Copy-Item -LiteralPath $Icon -Destination $iconCopy -Force }
if (Test-Path -LiteralPath $iconCopy) {
    $iconImage = [Drawing.Bitmap]::new($iconCopy)
    try {
        foreach ($size in 16,32,64) {
            $iconBitmap = [Drawing.Bitmap]::new($size,$size,[Drawing.Imaging.PixelFormat]::Format32bppArgb)
            $iconGraphics = New-Graphics $iconBitmap
            try {
                $iconGraphics.DrawImage($iconImage,0,0,$size,$size)
                $iconBitmap.Save((Join-Path $out "icon-$size.png"),[Drawing.Imaging.ImageFormat]::Png)
            } finally { $iconGraphics.Dispose(); $iconBitmap.Dispose() }
        }
    } finally { $iconImage.Dispose() }
}

$objectCopy = Join-Path $copies 'objects.png'
if ($Objects) { Copy-Item -LiteralPath $Objects -Destination $objectCopy -Force }
if (Test-Path -LiteralPath $objectCopy) {
    $image = [Drawing.Bitmap]::new($objectCopy)
    $props = 'bed','bowl','box','toy','plant','butterfly'
    try {
        for ($i=0; $i -lt $props.Length; $i++) {
            $cell = Get-Cell $image $i 3 2
            $crop = [SpriteBounds]::Alpha($cell, 25)
            $crop.Inflate(5,5)
            $crop = [Drawing.Rectangle]::Intersect($crop,[Drawing.Rectangle]::new(0,0,$cell.Width,$cell.Height))
            $scale = 270 / [math]::Max($crop.Width, $crop.Height)
            $output = [Drawing.Bitmap]::new([int]($crop.Width*$scale),[int]($crop.Height*$scale),[Drawing.Imaging.PixelFormat]::Format32bppArgb)
            $graphics = New-Graphics $output
            try {
                $graphics.DrawImage($cell,[Drawing.Rectangle]::new(0,0,$output.Width,$output.Height),$crop,[Drawing.GraphicsUnit]::Pixel)
                $output.Save((Join-Path $staging ($props[$i]+'.png')),[Drawing.Imaging.ImageFormat]::Png)
            } finally { $graphics.Dispose(); $output.Dispose(); $cell.Dispose() }
        }
    } finally { $image.Dispose() }
}

