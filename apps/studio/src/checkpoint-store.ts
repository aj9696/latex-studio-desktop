import { randomUUID } from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs/promises'
import { createCapture, digest, mib, type Capture } from './snapshot.ts'
import type { Point } from './snapshot-types'

export type Protector = {
  encryptString(text: string): Buffer
  decryptString(bytes: Buffer): string
}
type Header = Point & { body: string; project: string }
export async function verifiedWrite(file: string, bytes: Buffer) {
  const temp = file + '.' + randomUUID()
  await fs.mkdir(path.dirname(file), { recursive: true })
  try {
    const f = await fs.open(temp, 'wx')
    try {
      await f.writeFile(bytes)
      await f.sync()
    } finally {
      await f.close()
    }
    if (!(await fs.readFile(temp)).equals(bytes)) throw Error('The private copy was incomplete.')
    await fs.rename(temp, file)
  } finally {
    await fs.unlink(temp).catch(() => {})
  }
}

// A small encrypted header lets History list checkpoints without decoding the
// manuscript, images or associated PDF. Update either both parts or neither.
export class CheckpointStore {
  readonly home: string
  readonly project: string
  readonly cipher: Protector
  readonly quota: number
  constructor(profile: string, root: string, cipher: Protector, quota = 500 * mib) {
    this.project = digest(root)
    this.home = path.join(profile, 'project-history', this.project)
    this.cipher = cipher
    this.quota = quota
  }
  private file(key: string) {
    if (!/^[a-f0-9-]{36}$/.test(key)) throw Error('Unknown checkpoint.')
    return path.join(this.home, key + '.point')
  }
  private encode(header: Header, body: Buffer) {
    const h = this.cipher.encryptString(JSON.stringify(header))
    const length = Buffer.alloc(4)
    length.writeUInt32LE(h.length)
    return Buffer.concat([length, h, body])
  }
  private async read(key: string, include = false) {
    const f = await fs.open(this.file(key), 'r')
    try {
      const size = (await f.stat()).size
      const prefix = Buffer.alloc(4)
      await f.read(prefix)
      const length = prefix.readUInt32LE()
      if (size > 120 * mib || length > 16384 || size <= length + 4)
        throw Error('Incomplete project checkpoint.')
      const buf = Buffer.alloc(length)
      await f.read(buf)
      const header: Header = JSON.parse(this.cipher.decryptString(buf))
      if (
        header.project !== this.project ||
        header.key !== key ||
        header.bytes !== size - 4 - length
      )
        throw Error('Mismatched project checkpoint.')
      const body = include ? await f.readFile() : Buffer.alloc(0)
      if (include && digest(body) !== header.body) throw Error('Incomplete project checkpoint.')
      const { key: id, label, at, hash, pdf, bytes, pinned } = header
      return { header, body, point: { key: id, label, at, hash, pdf, bytes, pinned } }
    } finally {
      await f.close()
    }
  }
  async list() {
    const files = await fs.readdir(this.home).catch((e) => {
      if (e.code === 'ENOENT') return []
      throw e
    })
    const points: Point[] = []
    for (const file of files)
      if (file.endsWith('.point')) {
        const key = file.slice(0, -6)
        try {
          points.push((await this.read(key)).point)
        } catch {
          // A damaged or unreadable entry must not hide its valid neighbours.
          // Retain its storage charge and never infer permission to remove it.
          const meta = await fs.lstat(path.join(this.home, file))
          points.push({
            key,
            label: 'Unreadable checkpoint',
            hash: '',
            at: meta.mtimeMs,
            pinned: true,
            bytes: meta.size,
            pdf: false,
            unavailable: true,
          })
        }
      }
    return points.sort((a, b) => b.at - a.at)
  }
  async save(item: Capture, name: string, pdf?: Uint8Array) {
    const label = name.trim()
    if (!label || label.length > 100 || /[\x00-\x1f]/.test(label))
      throw Error('Choose a name of up to 100 characters.')
    if (pdf && (pdf.length > 24 * mib || Buffer.from(pdf).toString('ascii', 0, 5) !== '%PDF-'))
      throw Error('The PDF is unavailable or too large. Save just the inputs.')
    const value = JSON.stringify({
      main: item.view.main,
      folders: item.view.folders,
      identities: item.view.identities,
      raw: [...item.raw].map(([name, data]) => [name, data.toString('base64')]),
      pdf: pdf && Buffer.from(pdf).toString('base64'),
    })
    const body = this.cipher.encryptString(value)
    const header: Header = {
      key: randomUUID(),
      project: this.project,
      label,
      at: Date.now(),
      pinned: false,
      pdf: !!pdf,
      hash: item.view.hash,
      body: digest(body),
      bytes: body.length,
    }
    const buffer = this.encode(header, body)
    const points = await this.list()
    if (
      points.length >= 200 ||
      points.reduce((sum, p) => sum + p.bytes, 0) + buffer.length > this.quota
    )
      throw Error('Project history is full. Delete an unpinned checkpoint and try again.')
    await verifiedWrite(this.file(header.key), buffer)
    return header.key
  }
  async open(key: string) {
    const { header, body } = await this.read(key, true)
    const doc = JSON.parse(this.cipher.decryptString(body))
    const raw = new Map<string, Buffer>(
      doc.raw.map(([name, b]: string[]) => [name, Buffer.from(b, 'base64')]),
    )
    const result = createCapture(
      raw,
      doc.folders,
      doc.main,
      header.label,
      doc.pdf && Buffer.from(doc.pdf, 'base64'),
    )
    result.view.identities = doc.identities
    if (result.view.hash !== header.hash || header.pdf !== !!result.view.pdf)
      throw Error('The checkpoint could not be verified.')
    return result
  }
  async pin(key: string, pinned: boolean) {
    const { header, body } = await this.read(key, true)
    await verifiedWrite(this.file(key), this.encode({ ...header, pinned: !!pinned }, body))
  }
  async delete(key: string) {
    const { header } = await this.read(key)
    if (header.pinned) throw Error('Unpin this project checkpoint before deleting it.')
    await fs.unlink(this.file(key))
  }
}
