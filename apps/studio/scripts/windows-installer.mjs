import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const folder = fileURLToPath(new URL('..', import.meta.url))
process.chdir(folder)
import { tools, output as target } from './paths.mjs'
import { nativeFile, texFile } from './runtime-files.mjs'
import { runtimeLicenses } from './runtime-licenses.mjs'
const release = path.join(target, 'LaTeX Studio Workspace')
const modernNsis = path.join(tools, 'nsis-3.13', 'Bin', 'makensis.exe')
const compiler = fs.existsSync(modernNsis) ? modernNsis : path.join(tools, 'nsis', 'makensis.exe')
const signed = process.argv.includes('--sign')
const thumb = process.env.STUDIO_SIGN_CERT_SHA1 ?? ''
const signTool = process.env.STUDIO_SIGNTOOL ?? ''
const signArgs = ['sign','/sha1',thumb,'/fd','SHA256','/tr','http://timestamp.acs.microsoft.com','/td','SHA256']
if (signed && (!/^[0-9a-f]{40}$/i.test(thumb) ||
    !/^[a-z]:[\\][a-z0-9_. ()\\-]+[\\]signtool\.exe$/i.test(signTool) || !fs.existsSync(signTool)))
  throw Error('Signed release requires STUDIO_SIGNTOOL and STUDIO_SIGN_CERT_SHA1 in the local build environment.')
const sign = file => {
  execFileSync(signTool, [...signArgs,file],{stdio:'inherit',windowsHide:true})
  execFileSync(signTool, ['verify','/pa','/tw',file],{stdio:'inherit',windowsHide:true})
}
const version = JSON.parse(fs.readFileSync('package.json','utf8')).version
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Expected a numeric release version')
const escapeNsis = (value) => value.replaceAll('$', () => '$$')
const nsisRelease = escapeNsis(path.resolve(release))
const rel = (item) => escapeNsis(path.relative(release, path.join(item.parentPath, item.name)))
// The stock tree is a build-time verification reference. Only the live
// server and its verified upstream client/assets belong in the installer.
const items = fs
  .readdirSync(release, { recursive: true, withFileTypes: true })
  .filter((item) => !rel(item).split(path.sep).includes('t3-stock'))
const forbidden = items.find(item => {
  if (!item.isDirectory() && !item.isFile()) return true
  const file = rel(item).replaceAll('\\','/')
  if (/(?:^|\/)\.(?:git|env)(?:$|[./])|\.(?:pdb|log|pfx|p12)$/i.test(file)) return true
  const tex = 'resources/tools/TinyTeX/'
  const server = 'resources/tools/t3-server/'
  if (file.startsWith(tex)) return !texFile(file.slice(tex.length))
  if (file.startsWith(server)) return !nativeFile(file.slice(server.length)) || file.endsWith('.js.map')
  return false
})
if (forbidden) throw Error('Unexpected asset in release tree: ' + rel(forbidden))
runtimeLicenses(path.join(release, 'resources/app'), true)
if (signed) {
  if (compiler !== modernNsis) throw Error('Use NSIS 3.13 for signed releases.')
  sign(path.join(release, 'LaTeX Studio.exe'))
}
const cleanup = items.filter((i) => i.isFile()).map((i) => 'Delete "$INSTDIR\\' + rel(i) + '"')
const dirs = items
  .filter((i) => i.isDirectory())
  .map(rel)
  .sort((a, b) => b.length - a.length)
const source =
  String.raw`Unicode true
Name "LaTeX Studio Workspace"
VIProductVersion "${version}.0"
VIAddVersionKey "ProductName" "LaTeX Studio Workspace"
VIAddVersionKey "FileDescription" "LaTeX Studio Setup"
VIAddVersionKey "FileVersion" "${version}"
VIAddVersionKey "ProductVersion" "${version}"
VIAddVersionKey "LegalCopyright" "LaTeX Studio contributors"
OutFile "${nsisRelease} Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\LaTeX Studio Workspace"
RequestExecutionLevel user
${signed ? `!uninstfinalize '"${signTool}" ${signArgs.join(' ')} "%1"' = 0` : ''}
Icon "..\src\studio.ico"
${process.argv.includes('--fast') ? 'SetCompressor /SOLID zlib' : 'SetCompressor /SOLID lzma\nSetCompressorDictSize 16'}
ShowInstDetails nevershow
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles
Section
  SetShellVarContext current
  IfFileExists "$INSTDIR\*.*" 0 install
  IfFileExists "$INSTDIR\Uninstall Studio.exe" install
  MessageBox MB_OK "The destination is occupied. Existing files were left untouched." /SD IDOK
  Abort
  install:
  SetOutPath "$INSTDIR"
  File /r /x t3-stock "${nsisRelease}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall Studio.exe"
  IfSilent done
  CreateShortcut "$SMPROGRAMS\LaTeX Studio Workspace.lnk" "$INSTDIR\LaTeX Studio.exe" "" "$INSTDIR\resources\app\dist\studio.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\LaTeXStudioWorkspace" "DisplayName" "LaTeX Studio Workspace"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\LaTeXStudioWorkspace" "DisplayVersion" "${version}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\LaTeXStudioWorkspace" "UninstallString" '"$INSTDIR\Uninstall Studio.exe"'
  Exec '"$INSTDIR\LaTeX Studio.exe"'
  done:
SectionEnd
Section "Uninstall"
  SetShellVarContext current
  Delete "$SMPROGRAMS\LaTeX Studio Workspace.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\LaTeXStudioWorkspace"
` +
  cleanup.join('\n') +
  '\n' +
  dirs.map((dir) => 'RMDir "$INSTDIR\\' + dir + '"').join('\n') +
  '\nDelete "$INSTDIR\\Uninstall Studio.exe"\nRMDir "$INSTDIR"\nSectionEnd\n'
fs.mkdirSync('test-output', { recursive: true })
fs.writeFileSync('test-output/studio.nsi', '\ufeff' + source)
execFileSync(compiler, ['/V2', 'test-output/studio.nsi'], {
  stdio: 'inherit',
})
if (signed) sign(release+' Setup.exe')
