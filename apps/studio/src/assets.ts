import path from 'node:path'
import fs from 'node:fs/promises'
import type { Project, ProjectAsset } from './bridge'

const maxBytes = 24 * 1024 * 1024

function jpegSize(bytes: Buffer) {
  if (bytes.readUInt16BE(0) !== 0xffd8) return
  for (let i = 2; i + 9 <= bytes.length && bytes[i] === 0xff; ) {
    while (bytes[i] === 0xff) i++
    if (i + 8 > bytes.length) return
    const marker = bytes[i++]
    const length = bytes.readUInt16BE(i)
    if (length < 2 || i + length > bytes.length || marker === 0xda) return
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      return [bytes.readUInt16BE(i + 5), bytes.readUInt16BE(i + 3)]
    }
    i += length
  }
}

export function identify(name: string, bytes: Buffer): ProjectAsset['mime'] {
  const ext = path.extname(name).toLowerCase()
  if (ext === '.pdf' && bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) return 'application/pdf'
  const png =
    ext === '.png' &&
    bytes.length >= 24 &&
    bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
    bytes.toString('ascii', 12, 16) === 'IHDR'
  const dims = png
    ? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
    : /\.jpe?g$/i.test(ext)
      ? jpegSize(bytes)
      : undefined
  if (!dims || !dims[0] || !dims[1])
    throw Error('This file does not match its format or is damaged.')
  if (Math.max(...dims) > 16384 || dims[0] * dims[1] > 24_000_000)
    throw Error('Image exceeds the preview size limit.')
  return png ? 'image/png' : 'image/jpeg'
}

export async function readAsset(project: Project, name: string): Promise<ProjectAsset> {
  if (
    typeof name !== 'string' ||
    !project.assets.includes(name) ||
    /[:\\\0]/.test(name) ||
    name.split('/').some((part) => !part || part.startsWith('.'))
  )
    throw Error('Select an asset from the active project.')
  if (!/\.(pdf|png|jpe?g)$/i.test(name)) throw Error('Preview supports PDF, PNG and JPEG files.')
  const file = path.join(project.root, name)
  const check = async () => {
    const stat = await fs.lstat(file, { bigint: true })
    if (!stat.isFile() || (await fs.realpath(file)) !== file)
      throw Error('The asset must be a regular file inside the project.')
    return stat
  }
  const before = await check()
  if (before.size < 8 || before.size > maxBytes)
    throw Error('Preview needs a nonempty file up to 24 MiB.')
  const handle = await fs.open(file, 'r')
  try {
    const opened = await handle.stat({ bigint: true })
    // Some Windows libuv versions report dev=0 via lstat but the volume ID via fstat.
    const matches = (stat: typeof opened) =>
      (stat.dev === opened.dev || (process.platform === 'win32' && stat.dev === 0n)) &&
      stat.ino === opened.ino &&
      stat.mtimeNs === opened.mtimeNs &&
      stat.size === opened.size
    if (!matches(before)) throw Error('The asset changed while opening. Try again.')
    const bytes = Buffer.alloc(Number(opened.size))
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) throw Error('The asset changed while opening. Try again.')
      offset += bytesRead
    }
    if (!matches(await check())) throw Error('The asset changed while opening. Try again.')
    return { mime: identify(name, bytes), bytes }
  } finally {
    await handle.close()
  }
}
