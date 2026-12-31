// Assemble a disposable build tree from the original pinned Git objects.
// Local mode only reads the Git object database, never the existing worktree.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'

const base = '7d83e0cad934e53da313b1e4e410695d9706669d'
const upstreamURL = 'https://github.com/pingdotgg/t3code.git'
const source = fs.realpathSync(fileURLToPath(new URL('..', import.meta.url)))
const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  upstream: { type: 'string' }, 'verify-only': { type: 'boolean' }
} })
const checkOnly = values['verify-only']
if (positionals.length !== (checkOnly ? 0 : 1) || (checkOnly && values.upstream)) {
  throw Error('Use node scripts/prepare-workspace.mjs <new-folder> [--upstream <local Git repo>] or --verify-only.')
}
const manifest = JSON.parse(fs.readFileSync(path.join(source, 'source-manifest.json'), 'utf8'))
const files = Object.entries(manifest.files)
if (manifest.upstream !== base || files.length === 0) throw Error('Unexpected source manifest.')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
function validateName(name) {
  if (name === 'pnpm-workspace.yaml' || name === 'pnpm-lock.yaml') return
  if (!/^(apps\/(server|web|studio)|packages\/provider-core)\/[a-zA-Z0-9._/-]+$/.test(name) ||
    name.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) {
    throw Error('Invalid manifest path ' + name)
  }
}
function readLocal(name, hash) {
  validateName(name)
  const file = path.join(source, name)
  if (!fs.lstatSync(file).isFile() || fs.realpathSync(file) !== file) throw Error('Invalid source path ' + name)
  const content = fs.readFileSync(file)
  if (digest(content) !== hash) throw Error('File differs from this release: ' + name)
  return content
}
for (const [file, hash] of files) readLocal(file, hash)
console.log('Verified ' + files.length + ' Studio files against source-manifest.json.')
if (checkOnly) process.exit(0)

const dest = path.resolve(positionals[0])
if (fs.existsSync(dest)) throw Error('Choose a new folder. Existing folders are never reused.')
const parent = fs.realpathSync(path.dirname(dest))
if (parent !== path.dirname(dest)) throw Error('Use the literal local path to the parent directory.')
if (dest === source || dest.startsWith(source + path.sep)) throw Error('Choose a sibling folder outside the source.')
const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studio-upstream-'))
const upstream = values.upstream ? fs.realpathSync(values.upstream) : path.join(tmp, 'base.git')
const env = { ...process.env }
for (const key of Object.keys(env)) if (/^(GIT_|GCM_|SSH_)/i.test(key)) delete env[key]
Object.assign(env, {
  GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1',
  GIT_NO_LAZY_FETCH: '1', GIT_CONFIG_GLOBAL: path.join(tmp, 'empty.gitconfig'),
  GIT_ALLOW_PROTOCOL: values.upstream ? 'file' : 'https',
})
function git(...args) {
  return execFileSync('git', ['-c', 'credential.helper=', ...args], {
    cwd: tmp, env, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024
  })
}
try {
  if (!values.upstream) {
    git('clone', '--bare', '--single-branch', '--branch', 'v0.1.17', '--depth', '1', upstreamURL, upstream)
  }
  const fromBase = (...args) => git('-C', upstream, ...args)
  if (fromBase('rev-parse', '--verify', base + '^{commit}').trim() !== base) {
    throw Error('The pinned upstream commit is unavailable.')
  }
  // Restore required desktop workspace files and all workspace package manifests.
  // The full upstream repository includes mobile symlinks and unrelated reference trees.
  const roots = [
    '.gitattributes', '.gitignore', '.pnpmfile.cjs', 'LICENSE', 'TRADEMARK.md',
    'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.base.json',
    'tsconfig.effect.json', 'vite.config.ts', 'third-party-licenses.config.json',
    'third-party-licenses', 'apps/server', 'apps/web', 'apps/mobile/deps',
    'assets', 'evals', 'infra', 'native', 'oxlint-plugin-t3code', 'packages',
    'packaging', 'patches', 'scripts',
  ]
  for (const name of fromBase('ls-tree', '-rz', '--name-only', base, '--', 'apps').split('\0')) {
    if (/^apps\/(?:[^/]+|mobile-nitro\/Modules\/[^/]+)\/package\.json$/.test(name) &&
        !roots.includes(path.posix.dirname(name))) roots.push(name)
  }
  const inventory = fromBase('ls-tree', '-rz', base, '--', ...roots).split('\0').filter(Boolean)
  if (inventory.some(item => !/^100(644|755) blob /.test(item))) throw Error('Unexpected upstream link or device.')
  const archive = path.join(tmp, 'base.tar')
  fromBase('archive', '--format=tar', '--output=' + archive, base, '--', ...roots)
  fs.mkdirSync(dest)
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar'
  execFileSync(tar, ['-xf', archive, '-C', dest], { cwd: tmp, windowsHide: true, stdio: 'inherit' })
  for (const [name, hash] of files) {
    const file = path.join(dest, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    if (fs.realpathSync(path.dirname(file)) !== path.dirname(file)) throw Error('Linked directory detected.')
    if (fs.existsSync(file) && !fs.lstatSync(file).isFile()) throw Error('Unexpected workspace entry.')
    fs.writeFileSync(file, readLocal(name, hash))
    if (digest(fs.readFileSync(file)) !== hash) throw Error('Copy verification failed: ' + name)
  }
  // Preserve both copyright notices in the license bundled by the desktop packager.
  const original = fs.readFileSync(path.join(dest, 'LICENSE'), 'utf8')
  const notice = fs.readFileSync(path.join(source, 'licenses/T3-Code-LICENSE.txt'), 'utf8')
  if (original !== notice) throw Error('Unexpected upstream license.')
  fs.copyFileSync(path.join(source, 'LICENSE'), path.join(dest, 'LICENSE'))
  console.log('Prepared ' + dest + ' from ' + base + ' and verified all Studio replacements.')
  console.log('Next, follow apps/studio/docs/BUILD-PUBLIC.md inside the prepared workspace.')
} finally {
  if (path.dirname(tmp) === fs.realpathSync(os.tmpdir()) && fs.realpathSync(tmp) === tmp &&
      /^studio-upstream-[a-zA-Z0-9]{6}$/.test(path.basename(tmp))) {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4 })
  }
}
