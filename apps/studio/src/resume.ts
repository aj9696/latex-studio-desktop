import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { serialize, deserialize } from 'node:v8'
import * as fs from 'node:fs/promises'

// A single, bounded snapshot. The profile never stores the document key in plaintext.
type Protector = { encryptString(s: string): Buffer; decryptString(b: Buffer): string }
const limit = 96 * 1024 * 1024
export class ResumeStore {
  constructor(privateFile: string, protector: Protector) {
    this.file = privateFile
    this.protector = protector
  }
  private file: string
  private protector: Protector
  async available() {
    return fs.stat(this.file).then(
      (s) => s.isFile() && s.size <= limit && s.size >= 64,
      () => false,
    )
  }
  async read(id: string) {
    const { size } = await fs.stat(this.file)
    if (size > limit || size < 64) return
    const b = await fs.readFile(this.file)
    if (b.subarray(0, 32).toString('hex') !== id) return
    const end = 62 + b.readUInt16BE(60)
    const key = Buffer.from(this.protector.decryptString(b.subarray(62, end)), 'base64')
    const decipher = createDecipheriv('aes-256-gcm', key, b.subarray(32, 44))
    decipher.setAAD(b.subarray(0, 32))
    decipher.setAuthTag(b.subarray(44, 60))
    return deserialize(Buffer.concat([decipher.update(b.subarray(end)), decipher.final()]))
  }
  async write(id: string, value: unknown) {
    const raw = serialize(value)
    if (raw.length > limit - 65536) return
    const key = randomBytes(32),
      nonce = randomBytes(12)
    const wrapped = this.protector.encryptString(key.toString('base64'))
    const header = Buffer.from(id, 'hex'),
      len = Buffer.alloc(2)
    len.writeUInt16BE(wrapped.length)
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(header)
    const payload = cipher.update(raw)
    cipher.final()
    const tmp = this.file + '.' + randomBytes(8).toString('hex')
    try {
      await fs.writeFile(
        tmp,
        Buffer.concat([header, nonce, cipher.getAuthTag(), len, wrapped, payload]),
        { flag: 'wx' },
      )
      await fs.rename(tmp, this.file)
    } finally {
      await fs.rm(tmp, { force: true }).catch(() => {})
    }
  }
}
