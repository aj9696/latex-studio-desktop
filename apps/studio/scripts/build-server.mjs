// Build the server with the fork's locked toolchain, independently of Studio's
// Electron dependencies. On a fresh Windows checkout, from apps/studio:
//   npm.cmd install --prefix tools/t3-build --no-audit --no-fund --ignore-scripts --save-exact node-win-x64@26.14.0 pnpm@12.26.0
//   node scripts/build-server.mjs --install
// Subsequent builds need only `node scripts/build-server.mjs`.
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tools } from './paths.mjs'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const build = join(tools, 't3-build')
const node = join(build, 'node_modules', 'node-win-x64', 'bin', 'node.exe')
const pnpm = join(build, 'node_modules', 'pnpm', 'bin', 'pnpm.mjs')
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const server = join(root, 'apps', 'server', 'dist', 'bin.mjs')
if (!existsSync(node) || !existsSync(pnpm)) {
  throw Error('Install the pinned node-win-x64 and pnpm tools in ' + build + ' first.')
}
const env = { ...process.env }
for (const key of Object.keys(env)) {
  if (/^(path|node_options|node_path|t3code_.*|vite_.*)$/i.test(key)) delete env[key]
}
env.PATH = dirname(node) + ';' + process.env.PATH
env.APP_VERSION = '0.1.17'
env.CI = '1'
const options = { cwd: root, env, windowsHide: true }
const capture = (...args) => execFileSync(node, args, { ...options, encoding: 'utf8' }).trim()
const run = (...args) => execFileSync(node, [pnpm, ...args], { ...options, stdio: 'inherit' })
if (
  capture('--version') !== 'v' + manifest.engines.node ||
  'pnpm@' + capture(pnpm, '--version') !== manifest.packageManager
)
  throw Error('Node and pnpm must match the pinned versions in ' + join(root, 'package.json'))
if (
  process.argv.includes('--install') ||
  !existsSync(join(root, 'apps/server/node_modules/vite-plus'))
) {
  run(
    '--filter',
    't3...',
    '--filter',
    '@t3tools/monorepo',
    'install',
    '--frozen-lockfile',
    '--ignore-scripts',
    '--reporter=append-only',
    '--store-dir',
    join(build, 'store'),
  )
}
run('--store-dir', join(build, 'store'), '--filter', 't3', 'run', 'build:bundle')
const version = capture(server, '--version')
if (version !== 't3 v' + env.APP_VERSION) throw Error('Unexpected T3 server version: ' + version)
console.log('Built ' + version + ' at ' + server)
