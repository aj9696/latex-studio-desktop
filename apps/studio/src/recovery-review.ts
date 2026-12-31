import { diffWordsWithSpace } from 'diff'
import type { Frozen } from './snapshot-types'

export type Piece = {
  from: number
  to: number
  before: string
  after: string
  lead: string
  tail: string
  unique: boolean
}
export function passages(current: string, target: string) {
  if (current.length + target.length > 250000) return []
  const diff = diffWordsWithSpace(current, target, { timeout: 75, maxEditLength: 1000 })
  if (!diff) return []
  const result: Piece[] = []
  let n = 0
  for (let i = 0; i < diff.length; i++) {
    const d = diff[i]
    if (!d.removed && !d.added) {
      n += d.value.length
      continue
    }
    const from = n
    let after = ''
    while (diff[i] && (diff[i].removed || diff[i].added)) {
      if (diff[i].removed) n += diff[i].value.length
      else after += diff[i].value
      i++
    }
    i--
    const before = current.slice(from, n),
      lead = current.slice(Math.max(0, from - 36), from),
      tail = current.slice(n, n + 36)
    const context = lead + before + tail
    const unique = context.length > 0 && current.indexOf(context) === current.lastIndexOf(context)
    result.push({ from, to: n, before, after, lead, tail, unique })
    if (result.length === 100) break
  }
  return result
}
export function recoverPiece(current: string, p: Piece) {
  if (
    !p.unique ||
    current.slice(p.from - p.lead.length, p.to + p.tail.length) !== p.lead + p.before + p.tail
  )
    throw Error('This passage moved or is ambiguous. Compare again.')
  return current.slice(0, p.from) + p.after + current.slice(p.to)
}
export function differences(now: Frozen, earlier: Frozen) {
  const names = (s: Frozen) => [...Object.keys(s.files), ...Object.keys(s.assets)]
  const get = (s: Frozen, n: string) =>
    Object.hasOwn(s.files, n) ? s.files[n] : Object.hasOwn(s.assets, n) ? s.assets[n] : undefined
  const changes = []
  for (const name of [...new Set([...names(now), ...names(earlier)])].sort()) {
    const a = get(now, name),
      b = get(earlier, name)
    if (
      a === b ||
      (a instanceof Uint8Array &&
        b instanceof Uint8Array &&
        a.length === b.length &&
        a.every((x, i) => x === b[i]))
    )
      continue
    const action = a === undefined ? 'Add' : b === undefined ? 'Remove' : 'Replace'
    const blocked =
      name === now.main && b === undefined
        ? 'Keep root'
        : earlier.tracked && a !== undefined && !earlier.tracked.includes(name)
          ? 'Untracked'
          : ''
    const previous = earlier.identities?.[name]
    const current = now.identities?.[name]
    const replaced = !!(previous && current && previous !== current)
    changes.push({ name, action, blocked, replaced })
  }
  return changes
}
