import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { TexPackage } from './tex-catalog.ts'

const MiB = 1024 * 1024
const MAX_EXPANDED = 96 * MiB
const mapCommand = /^(?:addMap|addMixedMap) ([\w.+-]+\.map)$/
const device = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

// The catalog supplies both the archive hash and the exact member allowlist.
// No file names, options, or download URLs come directly from a document.
function runtimePath(file: string) {
  const relative = file.replace(/^(?:RELOC|texmf-dist)\//, '')
  if (file === relative || relative.length > 210) return
  if (
    relative
      .split('/')
      .some((part) => !/^[\w+@.-]+$/.test(part) || part.endsWith('.') || device.test(part))
  )
    return
  // Some classes resolve icons and translation dictionaries while loading.
  // These are runtime members under tex/, distinct from package documentation.
  if (
    /^tex\/(?:latex|generic|plain|fonts)\/.*\.(?:tex|sty|cls|def|clo|fd|cfg|ltx|ldf|bbx|cbx|lbx|dbx|code|tikz|pgf|dat|enc|tfm|ist|map|pro|ini|dict|png|jpe?g|pdf|fontspec)$/i.test(
      relative,
    ) ||
    /^bibtex\/bst\/.*\.bst$/i.test(relative) ||
    /^fonts\/(?:tfm|vf|type1|enc|map|afm|opentype|truetype)\/.*\.(?:tfm|vf|pfb|enc|map|afm|otf|ttf)$/i.test(
      relative,
    )
  )
    return relative
}

export function canInstall(pkg: TexPackage): boolean {
  return (
    /^[a-z0-9][a-z0-9+_.-]{0,99}$/i.test(pkg.name) &&
    !device.test(pkg.name) &&
    Number.isSafeInteger(pkg.revision) &&
    pkg.revision > 0 &&
    Number.isSafeInteger(pkg.size) &&
    pkg.size > 0 &&
    pkg.size <= 32 * MiB &&
    /^[0-9a-f]{128}$/.test(pkg.checksum) &&
    pkg.files.length <= 8192 &&
    pkg.execute.every((action) => {
      const map = mapCommand.exec(action)?.[1]
      return map && pkg.files.some((f) => f.endsWith('/' + map) && runtimePath(f))
    }) &&
    pkg.files.some(runtimePath)
  )
}

export function fontMaps(pkg: TexPackage) {
  return pkg.execute.map((action) => {
    const file = mapCommand.exec(action)?.[1]
    const path = pkg.files.find((entry) => entry.endsWith('/' + file))
    const relative = path && runtimePath(path)
    if (!relative) throw Error('This font needs a map outside the package.')
    return relative
  })
}

export function archiveName(pkg: TexPackage) {
  return pkg.name + '.r' + pkg.revision + '.tar.xz'
}

export function verified(pkg: TexPackage, data: Buffer) {
  return (
    data.length === pkg.size && createHash('sha512').update(data).digest('hex') === pkg.checksum
  )
}

export async function download(pkg: TexPackage, release: number, signal: AbortSignal) {
  const mirrors = [
    'https://ctan.math.illinois.edu/systems/texlive/tlnet/archive/',
    'https://mirrors.mit.edu/CTAN/systems/texlive/tlnet/archive/',
    'https://tug.ctan.org/systems/texlive/tlnet/archive/',
  ]
  const urls = [archiveName(pkg), pkg.name + '.tar.xz'].flatMap((file) =>
    mirrors.map((m) => m + file),
  )
  if (release < new Date().getFullYear()) {
    const historic =
      'https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/' +
      release +
      '/tlnet-final/archive/'
    urls.push(historic + archiveName(pkg), historic + pkg.name + '.tar.xz')
  }
  let mismatched = false
  for (const url of urls) {
    signal.throwIfAborted()
    try {
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
        redirect: 'error',
        credentials: 'omit',
      })
      if (!response.body) continue
      const reader = response.body.getReader()
      try {
        if (response.status !== 200) continue
        const data = Buffer.alloc(pkg.size)
        let offset = 0
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          offset += value.byteLength
          if (offset > pkg.size) break
          data.set(value, offset - value.byteLength)
        }
        if (offset === pkg.size && verified(pkg, data)) return data
        mismatched = true
      } finally {
        await reader.cancel().catch(() => {})
      }
    } catch {
      /* A mirror may be unavailable or lag behind TeX Live. */
    }
  }
  signal.throwIfAborted()
  if (mismatched)
    throw Error('The download for ' + pkg.name + ' failed verification. Try again later.')
  throw Error('Could not download ' + pkg.name + '. Check your connection and try again.')
}

function decompress(texRoot: string, data: Buffer, signal: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const bin = join(texRoot, 'tlpkg', 'installer', 'xz')
    const proc = execFile(
      join(bin, 'xz.exe'),
      ['-dc', '--memlimit-decompress=96MiB'],
      {
        cwd: bin,
        env: { SystemRoot: process.env.SystemRoot, NoDefaultCurrentDirectoryInExePath: '1' },
        encoding: 'buffer',
        windowsHide: true,
        timeout: 12_000,
        maxBuffer: MAX_EXPANDED,
        signal,
      },
      (err, output) =>
        err ? reject(Error('Could not unpack this TeX package.')) : resolve(output),
    )
    // The child can reject the stream early, e.g. on cancellation.
    proc.stdin?.on('error', () => {}).end(data)
  })
}

// Read ordinary ustar entries in memory. Extraction programs never write to
// disk. Fail closed on links, special files, long path records and truncation.
export async function unpack(texRoot: string, pkg: TexPackage, data: Buffer, signal: AbortSignal) {
  if (!canInstall(pkg) || !verified(pkg, data)) throw Error('TeX package failed verification.')
  const tar = await decompress(texRoot, data, signal)
  const expected = new Map<string, string>()
  for (const file of pkg.files) {
    const relative = runtimePath(file)
    if (relative) expected.set(file.replace(/^RELOC\//, ''), relative)
  }
  const files = new Map<string, Buffer>()
  const error = Error('Unexpected archive contents for ' + pkg.name + '.')
  for (let i = 0; i + 512 <= tar.length; ) {
    const header = tar.subarray(i, i + 512)
    if (header.every((byte) => !byte)) {
      if (expected.size || !files.size) throw error
      return files
    }
    const field = (start: number, end: number) => header.toString('utf8', start, end).split('\0')[0]
    const size = field(124, 136).trim()
    if (!/^[0-7]+$/.test(size) || ![0, 48, 53].includes(header[156])) throw error
    const prefix = field(345, 500)
    const name = (prefix ? prefix + '/' : '') + field(0, 100)
    const end = i + 512 + parseInt(size, 8)
    if (end > tar.length) throw error
    const relative = expected.get(name)
    if (relative) {
      if (header[156] === 53 || files.has(relative)) throw error
      files.set(relative, tar.subarray(i + 512, end))
      expected.delete(name)
    }
    i = Math.ceil(end / 512) * 512
  }
  throw error
}
