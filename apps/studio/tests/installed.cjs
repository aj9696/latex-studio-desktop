// Install to a unique disposable location. Silent mode suppresses shortcuts,
// registry entries and launching an application with the real user's profile.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const path = require('node:path')
const os = require('node:os')
const { output, tools } = require('../scripts/paths.mjs')
const { nativeFile } = require('../scripts/runtime-files.mjs')
const { runtimeLicenses } = require('../scripts/runtime-licenses.mjs')
const app = 'LaTeX Studio Workspace'
const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 't3-install-'))
const dest = path.join(scratch, app)
const setup = path.join(output, app + ' Setup.exe')
const exe = path.join(dest, 'LaTeX Studio.exe')
const env = {
  ...process.env,
  STUDIO_TEST_EXE: exe,
  STUDIO_TEST_SHOTS: process.env.STUDIO_TEST_SHOTS || path.join(scratch, 'screens'),
}
const check = (file, ...args) =>
  execFileSync(process.execPath, [path.resolve(__dirname, file), ...args], {
    env,
    windowsHide: true,
    stdio: 'inherit',
    timeout: 200000,
  })
assert(!fs.existsSync(dest))
console.log('Fresh install', dest)
execFileSync(setup, ['/S', '/D=' + dest], {
  windowsVerbatimArguments: true,
  windowsHide: true,
  timeout: 300000,
})
for (const f of [
  'LaTeX Studio.exe',
  'resources/app/dist/main.cjs',
  'resources/app/dist/studio-check.cjs',
  'resources/app/dist/studio-recolor.cjs',
  'resources/tools/TinyTeX/bin/windows/studio-recolor.cmd',
  'resources/tools/TinyTeX/bin/windows/studio-check.cmd',
  'resources/app/dist/preload.cjs',
  'resources/app/dist/renderer.js',
  'resources/app/dist/renderer.css',
  'resources/tools/TinyTeX/bin/windows/pdflatex.exe',
  'resources/tools/TinyTeX/bin/windows/latexmk.exe',
  'resources/tools/TinyTeX/bin/windows/biber.exe',
]) {
  const actual = fs.readFileSync(path.join(dest, f))
  assert(actual.equals(fs.readFileSync(path.join(output, app, f))), f + ' differs after install')
}
assert(fs.existsSync(path.join(dest, 'Uninstall Studio.exe')))
console.log('PASS verified', runtimeLicenses(path.join(dest, 'resources/app'), true), 'desktop dependency notices')
if (process.argv.includes('--signed')) {
  assert.match(process.env.STUDIO_SIGN_CERT_SHA1 ?? '', /^[a-f0-9]{40}$/i)
  for (const file of [setup,exe,path.join(dest,'Uninstall Studio.exe')]) {
    execFileSync(process.env.STUDIO_SIGNTOOL,['verify','/pa','/tw',file],{windowsHide:true,stdio:'inherit'})
    const ps = path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
    execFileSync(ps,['-NoProfile','-NonInteractive','-Command',
      '$s=Get-AuthenticodeSignature -LiteralPath $env:STUDIO_SIGNATURE_TARGET; if($s.Status -ne "Valid" -or $s.SignerCertificate.Thumbprint -ne $env:STUDIO_SIGN_CERT_SHA1 -or !$s.TimeStamperCertificate){exit 1}'],
      {env:{...process.env, STUDIO_SIGNATURE_TARGET:file},windowsHide:true})
  }
}
check(
  '../scripts/prepare-runtime.mjs',
  '--verify-only',
  '--out',
  path.join(tools, 't3-stock'),
)
// Check both rebuilt surfaces against their manifests and native dependencies
// against the pinned upstream release.
const installed = path.join(dest, 'resources/tools/t3-server')
assert(!fs.existsSync(path.join(dest, 'resources/tools/t3-stock', 't3.exe')))
const stock = path.join(tools, 't3-stock')
const portable = path.join(output, app, 'resources/tools/t3-server')
function inventory(root) {
  const files = fs.readdirSync(root, { recursive: true, withFileTypes: true })
  return files
    .filter((entry) => {
      assert(entry.isFile() || entry.isDirectory(), 'Unexpected link in server installation')
      return entry.isFile()
    })
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
    .sort()
}
const modules = JSON.parse(fs.readFileSync(path.join(installed, 'bundle.json'), 'utf8'))
const assets = inventory(stock).filter((name) => nativeFile(name) && name !== 't3.exe' && !name.startsWith('client' + path.sep))
const client = JSON.parse(fs.readFileSync(path.join(installed, 'client.json'), 'utf8'))
const files = inventory(installed)
assert.deepEqual(files, inventory(portable))
assert.deepEqual(
  files,
  [
    ...assets,
    ...Object.keys(client).map(name=>path.join('client', name)),
    'client.json',
    ...Object.keys(modules),
    'bundle.json',
    'NODE-LICENSE.txt',
    'T3-Code-LICENSE.txt',
    'node.exe',
  ].sort(),
)
assert(Object.hasOwn(modules, 'bin.mjs') && Object.hasOwn(modules, 'claude-history-worker.mjs'))
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
for (const name of files) {
  const content = hash(path.join(installed, name))
  assert.equal(content, hash(path.join(portable, name)), name + ' differs after install')
  if (Object.hasOwn(modules, name)) assert.equal(content, modules[name], 'Wrong T3 module ' + name)
  else if (name.startsWith('client' + path.sep))
    assert.equal(content,client[name.slice('client/'.length).replaceAll(path.sep, '/')], 'Wrong client file ' + name)
  else if (name.includes(path.sep))
    assert.equal(content, hash(path.join(stock, name)), 'Wrong upstream asset ' + name)
}
assert.equal(
  execFileSync(path.join(installed, 'node.exe'), [path.join(installed, 'bin.mjs'), '--version'], {
    windowsHide: true,
    encoding: 'utf8',
  }).trim(),
  't3 v0.1.17',
)
console.log(
  'PASS installed Studio server matches portable build,',
  Object.keys(modules).length,
  'modules,',
  Object.keys(client).length,
  'Studio client files and',
  assets.length,
  'upstream assets verified',
)
check('client-brand.cjs', path.join(installed, 'client'))
if (process.argv.includes('--verify-bundle')) {
  console.log('PASS clean silent install and bundle verification. Desktop workflows skipped.')
} else {
  check('source-block.cjs')
  check('diagnostics-ui.cjs')
  if (process.argv.includes('--hosted')) check('hosted-diagnostics-ui.cjs')
  check('git-workflow.cjs')
  check('provider.cjs')
  check('tools-smoke.cjs')
  console.log(
    'PASS clean silent install, verified T3 fork, live PDF, offline provider history and authenticated document tools',
  )
}
if (
  path.dirname(scratch) === fs.realpathSync(os.tmpdir()) &&
  /^t3-install-[A-Za-z0-9]{6}$/.test(path.basename(scratch)) &&
  fs.realpathSync(scratch) === scratch &&
  fs.realpathSync(dest) === dest &&
  !process.env.STUDIO_TEST_KEEP
) {
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 })
}
