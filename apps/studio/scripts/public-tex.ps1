# Check the portable desktop toolchain. Only -Install downloads or updates TeX.
[CmdletBinding()]
param([switch] $Install)

$ErrorActionPreference = 'Stop'
$localTools = Join-Path (Split-Path -Parent $PSScriptRoot) 'tools'
$tools = if ($env:STUDIO_TOOLS) { [IO.Path]::GetFullPath($env:STUDIO_TOOLS) } else { $localTools }
$root = Join-Path $tools 'TinyTeX'
$tlmgr = Join-Path $root 'bin\windows\tlmgr.bat'
$db = Join-Path $root 'tlpkg\texlive.tlpdb'
# Extra packages present in the Windows release beyond the TinyTeX-1 archive.
# tlmgr handles the platform-specific components and additional dependencies.
$extra = ('algorithms appendix babel-english biber biblatex caption csquotes datatool eso-pic ' +
    'fp fpl glossaries grfext grffile hyphen-english koma-script logreq mathpazo mfirstuc ' +
    'multirow oberdiek palatino pdflscape pdfpages pgf scrhack setspace siunitx substr ' +
    'titlesec todonotes tracklang xfor xpatch cleveref floatbytocbasic floatrowbytocbasic ' +
    'fvextra lineno listings lscapeenhanced setspaceenhanced subfig upquote xstring') -split ' '

function Get-MissingStudioPackages {
    $names = @{}
    foreach ($entry in (Select-String -LiteralPath $db -Pattern '^name (\S+)$')) {
        $names[$entry.Matches[0].Groups[1].Value] = $true
    }
    foreach ($package in $extra) {
        if (-not $names.ContainsKey($package)) { $package }
    }
}

if ($Install) {
    if ($tools -ne $localTools) {
        throw 'Install only supports apps/studio/tools. Use a clean shell without STUDIO_TOOLS.'
    }
    foreach ($path in $tools, $root, "$root\bin", "$root\bin\windows", $tlmgr, "$root\tlpkg") {
        if ((Test-Path -LiteralPath $path) -and (Get-Item -LiteralPath $path -Force).LinkType) {
            throw "Refusing a linked TeX path at $path"
        }
    }
    & (Join-Path $PSScriptRoot 'install-tex.ps1')
}
if (-not (Test-Path -LiteralPath $db -PathType Leaf)) {
    throw 'Missing portable TeX. Run scripts/public-tex.ps1 -Install from apps/studio.'
}
if (-not (Select-String -LiteralPath $db -Pattern '^depend release/2026$' -Quiet)) {
    throw 'Expected the TeX Live 2026 toolchain.'
}
$missing = @(Get-MissingStudioPackages)
if ($Install -and $missing.Count) {
    # Call only the package manager belonging to this portable tree.
    & $tlmgr update --self
    if ($LASTEXITCODE -ne 0) { throw 'Could not update the portable TeX Live package manager.' }
    & $tlmgr install @missing
    if ($LASTEXITCODE -ne 0) { throw 'Portable TeX package installation failed.' }
    $missing = @(Get-MissingStudioPackages)
}
if ($missing.Count) {
    throw "Missing portable packages: $($missing -join ', '). Run scripts/public-tex.ps1 -Install."
}
foreach ($name in 'bin\windows\pdflatex.exe', 'bin\windows\latexmk.exe', 'bin\windows\bibtex.exe',
         'bin\windows\biber.exe', 'texmf-local\tex\latex\fancyhdr\fancyhdr.sty') {
    if (-not (Test-Path -LiteralPath (Join-Path $root $name) -PathType Leaf)) {
        throw "Incomplete portable TeX distribution. Missing $name."
    }
}
$catalogs = @(Get-ChildItem -LiteralPath "$root\tlpkg" -File |
    Where-Object { $_.Name -match '^texlive\.tlpdb\.main\.[\da-f]+$' })
if ($catalogs.Count -ne 1) {
    throw 'Studio needs one TeX Live mirror catalog. Use a fresh portable toolchain.'
}
Write-Output "Verified TeX Live 2026, Biber, package catalog and $($extra.Count) additional packages."
