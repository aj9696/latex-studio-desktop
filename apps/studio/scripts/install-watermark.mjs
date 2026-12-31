// Build step only. No network, package manager, user TeX tree or registry change.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { 'tex-root': { type: 'string' } } })
if (process.platform !== 'win32' || !values['tex-root'])
  throw Error('Expected --tex-root <packaged resources/tools/TinyTeX> on Windows.')
const tex = resolve(values['tex-root'])
const tree = join(tex, 'texmf-local')
const bin = join(tex, 'bin', 'windows')
const vendor = fileURLToPath(new URL('../vendor/draftwatermark/', import.meta.url))
const system = join(process.env.SystemRoot, 'System32')

function directory(path) {
  const stat = lstatSync(path)
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    realpathSync(path).toLowerCase() !== path.toLowerCase()
  )
    throw Error('Expected a local directory without links at ' + path)
}
if (
  basename(tex).toLowerCase() !== 'tinytex' ||
  basename(dirname(tex)).toLowerCase() !== 'tools' ||
  basename(dirname(dirname(tex))).toLowerCase() !== 'resources'
)
  throw Error('This step targets only a packaged resources/tools/TinyTeX folder.')
for (const d of [tex, tree, bin]) directory(d)

// SHA-512 values from TeX Live's catalogue, revision 77682. Verify all archives
// before extraction. Only explicitly named members may be written.
const packages = [
  [
    'tex',
    'draftwatermark.tar.xz',
    '45663567f7f5040187c7332458952da96e3347ed9def93cde247557938de3bdad6609a090d6a847aaa870410891e50872de19ed35b377bfc97fcd96574bec9e6',
    ['draftwatermark.sty', 'draftwatermark-2x.sty'],
  ],
  [
    'source',
    'draftwatermark.source.tar.xz',
    'ddf6e3371342bb8e5c83a5a06f86332bf7a97623257762a5ae538398c1179c6459e441c09ca086272f03fcab083aec182e70d94ad2cb53a3aaac43889a96a052',
    ['draftwatermark.dtx', 'draftwatermark.ins'],
  ],
  [
    'doc',
    'draftwatermark.doc.tar.xz',
    '3ad7fae02df7e5ebf4c39c749a1171e5f5346b0fa0c21ddba2eb6d0bb4d881f68d1865185842fa7cac4252ab3138215a3874a9ff7021e080638eb95ae7d83cb0',
    [
      'README.md',
      'draftwatermark.pdf',
      ...Array.from({ length: 5 }, (_, i) => 'test_draftwatermark-' + (i + 1) + '.tex'),
    ],
  ],
].map(([kind, name, expected, files]) => {
  const archive = readFileSync(join(vendor, name))
  if (createHash('sha512').update(archive).digest('hex') !== expected)
    throw Error('Unexpected SHA-512 checksum for ' + name)
  return { kind, files, archive }
})

function regular(path) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
    throw Error('Expected an unlinked file at ' + path)
}

const index = join(tree, 'ls-R')
if (existsSync(index)) regular(index)
const options = {
  cwd: tree,
  windowsHide: true,
  timeout: 30000,
  env: {
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.SystemRoot,
    ComSpec: join(system, 'cmd.exe'),
    PATH: [bin, system, process.env.SystemRoot].join(';'),
    TEMP: tree,
    TMP: tree,
    NoDefaultCurrentDirectoryInExePath: '1',
    TEXLIVE_WINDOWS_TRY_EXTERNAL_PERL: '0',
  },
}
let changed = false
for (const { kind, files, archive } of packages) {
  let dir = tree
  for (const part of [kind, 'latex', 'draftwatermark']) {
    dir = join(dir, part)
    if (!existsSync(dir)) mkdirSync(dir)
    directory(dir)
  }
  for (const file of files) {
    const path = join(dir, file)
    const bytes = execFileSync(
      join(system, 'tar.exe'),
      ['-xOf', '-', kind + '/latex/draftwatermark/' + file],
      { ...options, input: archive },
    )
    if (!bytes.length) throw Error('Missing archive member ' + file)
    if (existsSync(path)) {
      regular(path)
      if (!readFileSync(path).equals(bytes)) throw Error('Refusing to replace a different ' + file)
    } else {
      writeFileSync(path, bytes, { flag: 'wx' })
      changed = true
    }
  }
}
if (changed || !existsSync(index) || !readFileSync(index, 'utf8').includes('draftwatermark.sty')) {
  execFileSync(join(bin, 'mktexlsr.exe'), [tree], options)
}
const installed = execFileSync(join(bin, 'kpsewhich.exe'), ['draftwatermark.sty'], {
  ...options,
  encoding: 'utf8',
}).trim()
if (
  resolve(installed).toLowerCase() !==
  join(tree, 'tex', 'latex', 'draftwatermark', 'draftwatermark.sty').toLowerCase()
)
  throw Error('Local package lookup failed.')
console.log('Verified draftwatermark 3.3 (TeX Live r77682) in', tree)
