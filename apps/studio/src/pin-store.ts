import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { Anchor, Pin, PinAction } from './pins'

const text = (v: unknown, limit: number) => typeof v === 'string' && v.length <= limit
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
const hash = (v: string) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
function checked(a: Anchor) {
  if (
    !a ||
    !text(a.file, 1024) ||
    !text(a.quote, 12000) ||
    !a.quote.trim() ||
    !text(a.before, 100) ||
    !text(a.after, 100) ||
    !hash(a.version) ||
    !positive(a.line) ||
    !positive(a.start + 1) ||
    (a.asset !== undefined && (!text(a.asset, 1024) || !hash(a.signature || ''))) ||
    (a.label !== undefined && !text(a.label, 500)) ||
    (a.page !== undefined && !positive(a.page)) ||
    (a.rect !== undefined &&
      (!Array.isArray(a.rect) ||
        a.rect.length !== 4 ||
        !a.rect.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)))
  )
    throw Error('Select a valid source location.')
  const { file, quote, before, after, version, line, start, asset, signature, label, page, rect } =
    a
  return {
    file,
    quote,
    before,
    after,
    version,
    line,
    start,
    asset,
    signature: asset ? signature : undefined,
    label,
    page,
    rect,
  }
}

export async function notes(
  root: string,
  dir: string,
  cipher: { encryptString(v: string): Buffer; decryptString(b: Buffer): string },
  action?: PinAction,
) {
  const file = path.join(dir, 'pins-' + createHash('sha256').update(root).digest('hex') + '.dpapi')
  const raw = await fs.readFile(file).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  let list: Pin[] = raw ? JSON.parse(cipher.decryptString(raw)) : []
  if (!action) return list
  if (action.kind === 'save') {
    if (!text(action.note, 2000) || !action.note.trim())
      throw Error('Enter a note up to 2,000 characters.')
    list.unshift({
      id: randomUUID(),
      at: Date.now(),
      note: action.note.trim(),
      original: checked(action.anchor),
    })
  } else {
    const pin = list.find((p) => p.id === action.id)
    if (!pin) throw Error('Reopen pins to refresh this list.')
    if (action.kind === 'resolve' && hash(action.version))
      pin.resolved = { at: Date.now(), version: action.version }
    else if (action.kind === 'reopen') delete pin.resolved
    else if (action.kind === 'remove') list = list.filter((p) => p !== pin)
    else if (action.kind === 'link') {
      pin.linked = checked(action.anchor)
      delete pin.resolved
    } else throw Error('Unknown pin action.')
  }
  const body = JSON.stringify(list)
  if (list.length > 300 || Buffer.byteLength(body) > 5 * 1024 * 1024)
    throw Error('Pin storage full. Remove old notes to continue.')
  const tmp = file + '.' + randomUUID()
  try {
    await fs.writeFile(tmp, cipher.encryptString(body), { flag: 'wx' })
    await fs.rename(tmp, file)
  } finally {
    await fs.unlink(tmp).catch(() => {})
  }
  return list
}
