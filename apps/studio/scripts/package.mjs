import {
  cpSync,
  mkdirSync,
  existsSync,
  renameSync,
  writeFileSync,
  readFileSync,
  copyFileSync,
  readdirSync,
  realpathSync,
  unlinkSync,
} from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as PE from 'pe-library'
import { Resource, Data } from 'resedit'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const folder = fileURLToPath(new URL('..', import.meta.url))
process.chdir(folder)
import { tools, output as release } from './paths.mjs'
import { buildClient } from './studio-client.mjs'
import { copyTex, nativeFile } from './runtime-files.mjs'
const base = path.join(release, 'LaTeX Studio Workspace'),
  app = base + '/resources/app'
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const buildTools = path.join(tools, 't3-build')
const node = path.join(buildTools, 'node_modules/node-win-x64/bin/node.exe')
const nodeLicense = path.join(buildTools, 'NODE_LICENSE')
const digest = (data) => createHash('sha256').update(data).digest('hex')
// Pin the official win-x64 executable and its matching license. The npm
// distribution includes only the executable. Cache the notice for offline use.
if (
  !existsSync(node) ||
  digest(readFileSync(node)) !== '14c768f33959dd5678c37be4d8c31784f6821dedd3b7fe49831858d6d1345623'
)
  throw Error(
    'The pinned Node.js 26.14.0 runtime is missing or changed. See scripts/build-server.mjs.',
  )
const notice = existsSync(nodeLicense)
  ? readFileSync(nodeLicense)
  : execFileSync(
      path.join(process.env.SystemRoot, 'System32/curl.exe'),
      [
        '--disable',
        '--fail',
        '--silent',
        '--show-error',
        '--proto',
        '=https',
        '--max-time',
        '30',
        'https://raw.githubusercontent.com/nodejs/node/v26.14.0/LICENSE',
      ],
      { windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
    )
if (digest(notice) !== '8e603aa87c70d36e497004f0dec63111511cb61b7d65ace12e10ea791599286c')
  throw Error('Unexpected Node.js 26.14.0 license digest.')
if (!existsSync(nodeLicense)) writeFileSync(nodeLicense, notice, { flag: 'wx' })
execFileSync(process.execPath, ['scripts/build-server.mjs'], {
  windowsHide: true,
  stdio: 'inherit',
})
const electron = require('electron')
if (!existsSync(base + '/LaTeX Studio.exe')) {
  cpSync(path.dirname(electron), base, {
    recursive: true,
    // Chromium UI strings for the English shell. Chat translations are bundled separately.
    filter: (src) => !src.endsWith('default_app.asar') &&
      (path.basename(path.dirname(src)) !== 'locales' || path.basename(src) === 'en-US.pak'),
  })
  renameSync(base + '/electron.exe', base + '/LaTeX Studio.exe')
}
const exe = PE.NtExecutable.from(readFileSync(electron), {
  ignoreCert: true,
})
const res = PE.NtExecutableResource.from(exe)
const icons = Data.IconFile.from(readFileSync('src/studio.ico')).icons.map((item) => item.data)
for (const group of Resource.IconGroupEntry.fromEntries(res.entries)) {
  Resource.IconGroupEntry.replaceIconsForResource(res.entries, group.id, group.lang, icons)
}
for (const info of Resource.VersionInfo.fromEntries(res.entries)) {
  info.setFileVersion(pkg.version)
  info.setProductVersion(pkg.version)
  for (const language of info.getAllLanguagesForStringValues()) {
    info.setStringValues(language, { ProductName: pkg.productName, FileDescription: pkg.productName,
      CompanyName: 'LaTeX Studio contributors', OriginalFilename: 'LaTeX Studio.exe',
      InternalName: 'LaTeX Studio' })
  }
  info.outputToResourceEntries(res.entries)
}
res.outputResource(exe)
// An unchanged Electron host can be locked by the author's running window.
const binary = Buffer.from(exe.generate())
if (!readFileSync(base + '/LaTeX Studio.exe').equals(binary)) {
  writeFileSync(base + '/LaTeX Studio.exe', binary)
}
mkdirSync(app, { recursive: true })
writeFileSync(
  app + '/package.json',
  JSON.stringify({
    name: pkg.name,
    productName: pkg.productName,
    main: pkg.main,
    version: pkg.version,
  }),
)
for (const f of ['main.cjs', 'preload.cjs', 'renderer.js', 'renderer.css'])
  if (!existsSync('dist/' + f)) throw new Error('Missing build output ' + f)
for (const f of ['dist', 'sample']) cpSync(f, app + '/' + f, { recursive: true })
if (
  !existsSync(base + '/resources/tools/TinyTeX/bin/windows/pdflatex.exe') ||
  process.argv.includes('--tools')
) {
  copyTex(path.join(tools, 'TinyTeX'), base + '/resources/tools/TinyTeX')
}
writeFileSync(
  base + '/resources/tools/TinyTeX/bin/windows/studio-recolor.cmd',
  '@echo off\r\n"%~dp0..\\..\\..\\t3-server\\node.exe" "%~dp0..\\..\\..\\..\\app\\dist\\studio-recolor.cjs" %*\r\n',
)
copyFileSync('scripts/studio-check.cjs', app + '/dist/studio-check.cjs')
writeFileSync(
  base + '/resources/tools/TinyTeX/bin/windows/studio-check.cmd',
  '@echo off\r\n"%~dp0..\\..\\..\\t3-server\\node.exe" "%~dp0..\\..\\..\\..\\app\\dist\\studio-check.cjs"\r\n',
)
const stock = path.join(tools, 't3-stock')
execFileSync(
  process.execPath,
  ['scripts/install-watermark.mjs', '--tex-root', path.join(base, 'resources', 'tools', 'TinyTeX')],
  { stdio: 'inherit', windowsHide: true },
)
execFileSync(
  process.execPath,
  [
    'scripts/prepare-runtime.mjs',
    '--verify-only',
    '--out',
    stock,
  ],
  { windowsHide: true, stdio: 'inherit' },
)
// Only native libraries and the monitoring helper use the stock release.
const server = path.join(base, 'resources/tools/t3-server')
const dist = path.resolve('../server/dist')
const modules = readdirSync(dist)
  .filter((name) => name.endsWith('.mjs'))
  .sort()
if (!modules.includes('bin.mjs') || !modules.includes('claude-history-worker.mjs'))
  throw Error('Missing T3 server entry points.')
mkdirSync(server, { recursive: true })
if (realpathSync(server).toLowerCase() !== path.resolve(server).toLowerCase())
  throw Error('The T3 server output must be a plain directory.')
const manifestPath = path.join(server, 'bundle.json')
const prior = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {}
const manifest = Object.fromEntries(
  modules.map((name) => [name, digest(readFileSync(path.join(dist, name)))]),
)
// Hashed chunk names change with every server edit. Retire only unchanged
// artifacts from our own previous build, never unrelated or modified files.
for (const file of readdirSync(server, { withFileTypes: true })) {
  const name = file.name
  if (!file.isFile() && !file.isDirectory()) throw Error('Unexpected link in T3 server output.')
  if (!name.endsWith('.mjs')) continue
  if (
    !file.isFile() ||
    !Object.hasOwn(prior, name) ||
    prior[name] !== digest(readFileSync(path.join(server, name)))
  )
    throw Error('Unexpected module in T3 server output. Choose a new output path.')
  if (!Object.hasOwn(manifest, name)) unlinkSync(path.join(server, name))
}
for (const name of modules) copyFileSync(path.join(dist, name), path.join(server, name))
writeFileSync(manifestPath, JSON.stringify(manifest))
for (const name of ['node_modules', 'resource-monitor']) {
  const target = path.join(server, name)
  if (!existsSync(target) || process.argv.includes('--runtime'))
    cpSync(path.join(stock, name), target, {
      recursive: true, filter: file => nativeFile(path.relative(stock, file)),
    })
}
buildClient(server, stock, node, pkg.version)
const runtime = path.join(server, 'node.exe')
if (!existsSync(runtime) || digest(readFileSync(runtime)) !== digest(readFileSync(node)))
  copyFileSync(node, runtime)
writeFileSync(path.join(server, 'NODE-LICENSE.txt'), notice)
copyFileSync('../../LICENSE', path.join(server, 'T3-Code-LICENSE.txt'))
const version = execFileSync(runtime, [path.join(server, 'bin.mjs'), '--version'], {
  windowsHide: true,
  encoding: 'utf8',
}).trim()
if (version !== 't3 v0.1.17') throw Error('Unexpected packaged T3 server version.')
console.log('Packaged', version, 'with', modules.length, 'modules and the Studio client.')
for (const dep of Object.keys(pkg.dependencies)) {
  const source = require.resolve
    .paths(dep)
    .map((p) => path.join(p, dep))
    .find((p) => existsSync(p + '/package.json'))
  if (!source) throw Error('Missing dependency ' + dep)
  for (const name of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENSE-MIT', 'LICENSE-MIT.txt']) {
    if (!existsSync(source + '/' + name)) continue
    const out = app + '/licenses/' + dep
    mkdirSync(out, { recursive: true })
    copyFileSync(source + '/' + name, out + '/' + name)
  }
}
console.log(path.resolve(base, 'LaTeX Studio.exe'))
