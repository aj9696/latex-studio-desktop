// Build-time only. The stock server and its matching UI are packaged together.
// Release source: https://github.com/pingdotgg/t3code/tree/v0.1.17
// Fetch exactly the Windows payload selected by the official npm t3@0.1.17 launcher.
import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { tools } from './paths.mjs'
import { parseArgs } from 'node:util'

const chunk = Buffer.allocUnsafe(1024 * 1024)
const version = '0.1.17'
const archiveName = `t3-${version}-win32-x64.zip`
const download = `https://github.com/pingdotgg/t3code/releases/download/v${version}/${archiveName}`
// The release's SHA256SUMS for this asset, pinned locally before extraction.
const archiveSha256 = '9ac0650518e96406ea44c5d81dc5ab4e6baf31637a054fdf0e7ddf00bb18295a'
// Every file, including optional native dependencies and client assets. Generated
// with inspect() against a fresh unpack of the verified release archive.
const treeSha256 = 'bb01171c27c010b9186706fab7d83d2c923a0e824675a21373bfaa62883d59f2'

function inspect(directory, relative = '', aggregate = { hash: createHash('sha256'), files: 0 }) {
  if (lstatSync(directory).isSymbolicLink()) throw new Error('Refusing a linked runtime tree.')
  const entries = readdirSync(directory).sort()
  for (const item of entries) {
    const name = relative + item
    const filePath = join(directory, item)
    const stat = lstatSync(filePath)
    if (stat.isDirectory()) inspect(filePath, name + '/', aggregate)
    else if (stat.isFile()) {
      aggregate.hash.update(name).update('\0').update(sha256(filePath)).update('\n')
      aggregate.files++
    } else throw new Error('Unexpected link or device in the runtime tree.')
  }
  if (!relative) return { files: aggregate.files, hash: aggregate.hash.digest('hex') }
}
function sha256(file) {
  const digest = createHash('sha256')
  const fd = openSync(file, 'r')
  try {
    let n
    while ((n = readSync(fd, chunk, 0, chunk.length, null)) > 0) digest.update(chunk.subarray(0, n))
  } finally {
    closeSync(fd)
  }
  return digest.digest('hex')
}

function verify(dir) {
  const { files, hash } = inspect(dir)
  if (files !== 4407 || hash !== treeSha256)
    throw new Error(
      'The bundled runtime differs from upstream. Choose an empty output path or restore the official archive.',
    )
  console.log(`Verified upstream v${version} — ${files} files at ${dir}`)
}

function main() {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('This build targets Windows x64.')
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      archive: { type: 'string' },
      'verify-only': { type: 'boolean' },
    },
  })
  const target = values.out ? resolve(values.out) : join(tools, 't3-stock')
  if (existsSync(target) || values['verify-only']) {
    verify(target)
    return
  }
  const parent = dirname(target)
  mkdirSync(parent, { recursive: true })
  const scratch = mkdtempSync(join(parent, '.t3-stock-'))
  try {
    const system = join(process.env.SystemRoot, 'System32')
    const archive = values.archive ? resolve(values.archive) : join(scratch, archiveName)
    if (!values.archive) {
      execFileSync(
        join(system, 'curl.exe'),
        [
          '--disable',
          '--fail',
          '--silent',
          '--show-error',
          '--location',
          '--proto',
          '=https',
          '--retry',
          '2',
          '--output',
          archive,
          download,
        ],
        { windowsHide: true, stdio: 'inherit' },
      )
    }
    if (sha256(archive) !== archiveSha256) throw new Error('T3 release archive checksum mismatch.')
    const extracted = join(scratch, 'payload')
    mkdirSync(extracted)
    execFileSync(
      join(system, 'tar.exe'),
      ['-xf', archive, '-C', extracted, '--strip-components=1'],
      { windowsHide: true, stdio: 'inherit' },
    )
    verify(extracted)
    renameSync(extracted, target)
    console.log('Installed stock T3 runtime at ' + target)
  } finally {
    if (dirname(scratch) === parent && !lstatSync(scratch).isSymbolicLink())
      rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
  }
}
main()
