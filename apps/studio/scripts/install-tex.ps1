# Restore the optional development toolchain. The packaged desktop app already
# carries this directory. This script neither runs an installer nor modifies PATH.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$version = 'v2026.12.04'
$sha256 = '2b2293bfbdf03557b5a680f32a6aaee7f35ec9653a776c4e215522b83155e8c0'
$url = "https://github.com/rstudio/tinytex-releases/releases/download/$version/TinyTeX-1-windows-$version.exe"
$root = Split-Path -Parent $PSScriptRoot
$tools = Join-Path $root 'tools'
$target = Join-Path $tools 'TinyTeX'
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'

function Test-TinyTeXBundle([string] $folder) {
    foreach ($name in 'bin\windows\pdflatex.exe', 'bin\windows\latexmk.exe',
             'bin\windows\bibtex.exe', 'tlpkg\tlperl\bin\perl.exe',
             'texmf-dist\scripts\latexmk\latexmk.pl') {
        if (-not (Test-Path -LiteralPath (Join-Path $folder $name) -PathType Leaf)) { return $false }
    }
    return $true
}

function Install-FancyHdr([string] $folder) {
    # TinyTeX-1 omits fancyhdr. Keep this addition in the portable TEXMFLOCAL
    # tree, independent of the machine's TeX installation and package mirrors.
    $archives = @{
        'tex' = @('fancyhdr.tar.xz', '2c27b7438d234a18f0128c52d43dce97dbba730db21f03ac61a33340cb2d2bdddd0447407920b51bfa3b3fc935048024ee0b7094fd184b079bb6ea38d76a0c70')
        'source' = @('fancyhdr.source.tar.xz', '333ab08361fcbd5cfe892e745de95e34b61da27dd30e349135666aec0018a8cf24dda585e7d926c653afb118714c23a7adadd138c405858837099155dc0e924b')
    }
    $tree = Join-Path $folder 'texmf-local'
    foreach ($path in $tools, $folder) {
        if ((Get-Item -LiteralPath $path).LinkType) { throw "Expected a normal directory at $path" }
    }
    if (-not (Test-Path -LiteralPath $tree)) {
        New-Item -ItemType Directory -Path $tree | Out-Null
    }
    if ((Get-Item -LiteralPath $tree).LinkType) { throw 'Unexpected local TeX directory link.' }
    foreach ($kind in 'source', 'tex') {
        $directory = "$kind/latex/fancyhdr"
        $destination = Join-Path $tree $directory
        $archive, $checksum = $archives[$kind]
        $file = Join-Path $root "vendor/fancyhdr/$archive"
        if ((Get-FileHash -LiteralPath $file -Algorithm SHA512).Hash -ne $checksum) {
            throw "Unexpected TeX Live archive checksum for $archive."
        }
        foreach ($path in $kind, "$kind/latex", $directory) {
            $part = Join-Path $tree $path
            if ((Test-Path -LiteralPath $part) -and (Get-Item -LiteralPath $part).LinkType) {
                throw "Unexpected directory link at $part"
            }
        }
        if (Test-Path -LiteralPath $destination) { continue }
        & $tar -xf $file -C $tree --exclude 'tlpkg/*'
        if ($LASTEXITCODE -ne 0) { throw "Could not extract $archive." }
    }
    foreach ($name in 'tex/latex/fancyhdr/fancyhdr.sty', 'source/latex/fancyhdr/fancyhdr.dtx') {
        if (-not (Test-Path -LiteralPath (Join-Path $tree $name) -PathType Leaf)) {
            throw "Incomplete fancyhdr package. Missing $name."
        }
    }
    $index = Join-Path $tree 'ls-R'
    if ((Test-Path -LiteralPath $index) -and (Get-Item -LiteralPath $index).LinkType) {
        throw 'Unexpected local TeX index link.'
    }
    if (-not (Test-Path -LiteralPath $index) -or
        -not (Select-String -LiteralPath $index -Pattern '^fancyhdr\.sty$' -Quiet)) {
        & (Join-Path $folder 'bin\windows\mktexlsr.exe') $tree
        if ($LASTEXITCODE -ne 0 -or
            -not (Select-String -LiteralPath $index -Pattern '^fancyhdr\.sty$' -Quiet)) {
            throw 'Unable to index the portable TeX tree.'
        }
    }
}

if (Test-TinyTeXBundle $target) {
    Install-FancyHdr $target
    Write-Output "Portable TeX is already present at $target"
    return
}
if (Test-Path -LiteralPath $target) {
    throw "An incomplete folder exists at $target. Move it aside before restoring the tools."
}
New-Item -ItemType Directory -Path $tools -Force | Out-Null
if ((Get-Item -LiteralPath $tools).LinkType) { throw 'Expected a normal tools directory.' }
if (-not (Test-Path -LiteralPath $tar)) { throw 'Windows tar.exe is required to unpack TinyTeX.' }
$name = 'tex-stage-' + [guid]::NewGuid().ToString('N')
$stage = (New-Item -ItemType Directory -Path (Join-Path $tools $name)).FullName
try {
    $archive = Join-Path $stage 'TinyTeX-1.exe'
    Write-Output "Downloading TinyTeX-1 $version from rstudio/tinytex-releases..."
    Invoke-WebRequest -Uri $url -OutFile $archive -UseBasicParsing
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $sha256) {
        throw "TinyTeX SHA-256 mismatch. The archive will not be unpacked."
    }
    & $tar -xf $archive -C $stage
    if ($LASTEXITCODE -ne 0) { throw 'Unable to unpack TinyTeX.' }
    $extracted = Join-Path $stage 'TinyTeX'
    if (-not (Test-TinyTeXBundle $extracted)) { throw 'Incomplete TeX distribution.' }
    if ((Resolve-Path -LiteralPath $extracted).Path -ne $extracted -or
        (Get-Item -LiteralPath $extracted).LinkType -or
        (Test-Path -LiteralPath $target)) { throw 'Unexpected TeX staging or target path.' }
    Install-FancyHdr $extracted
    Move-Item -LiteralPath $extracted -Destination $target
    Write-Output "Installed portable TeX in $target"
} finally {
    $resolved = (Resolve-Path -LiteralPath $stage).Path
    if ($resolved -eq (Join-Path $tools $name) -and -not (Get-Item -LiteralPath $resolved).LinkType) {
        Remove-Item -LiteralPath $resolved -Force -Recurse
    }
}
