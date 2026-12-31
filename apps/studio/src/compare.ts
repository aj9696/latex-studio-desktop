import type { Frozen } from './snapshot-types'
import type { SyncPoint } from './compiler'
import { comparison, type CompareLine } from './history-view.ts'

// Pair one contiguous run of removals with the insertions at the same position.
export function parallelRows(a: string, b: string) {
  const diff = comparison(a, b)
  if (!diff) return
  const rows: { left?: CompareLine; right?: CompareLine; start?: boolean }[] = []
  for (let i = 0; i < diff.rows.length; ) {
    const line = diff.rows[i]
    if (!line.change) {
      rows.push({ left: line, right: line.right ? line : { ...line, right: line.left } })
      i++
      continue
    }
    const l: CompareLine[] = [],
      r: CompareLine[] = []
    while (i < diff.rows.length && diff.rows[i].change) {
      const change = diff.rows[i++]
      if (change.change === 'added') r.push(change)
      else l.push(change)
    }
    for (let n = 0; n < Math.max(l.length, r.length); n++)
      rows.push({ left: l[n], right: r[n], start: n === 0 })
  }
  return rows
}

export type Change = {
  status: 'Added' | 'Deleted' | 'Modified' | 'Renamed' | 'Same'
  a?: string
  b?: string
  media: boolean
}
type Input = Pick<Frozen, 'files' | 'assets'>

const owns = (o: object, k: string) => Object.hasOwn(o, k)
function equal(a: Input, b: Input, x: string, y: string) {
  if (owns(a.files, x)) return owns(b.files, y) && a.files[x] === b.files[y]
  if (!owns(b.assets, y)) return false
  const l = a.assets[x],
    r = b.assets[y]
  if (l.length !== r.length) return false
  for (let i = 0; i < l.length; ++i) if (l[i] !== r[i]) return false
  return true
}

// Group candidates cheaply before doing exact comparisons. Only unique, unchanged
// content is evidence for a rename. Do not guess among copied figures.
function signature(s: Input, k: string) {
  if (owns(s.files, k)) {
    const t = s.files[k]
    return 't' + t.length + ':' + t.slice(0, 64) + t.slice(-64)
  }
  const b = s.assets[k]
  return 'b' + b.length + ':' + b.slice(0, 64).join('.') + ':' + b.slice(-64).join('.')
}
function unique(s: Input, keys: string[]) {
  const seen = new Map<string, string | undefined>()
  for (const k of keys) {
    const id = signature(s, k)
    seen.set(id, seen.has(id) ? undefined : k)
  }
  return seen
}

export function compareInputs(a: Input, b: Input): Change[] {
  const keys = (s: Input) => [...Object.keys(s.files), ...Object.keys(s.assets)]
  const l = new Set(keys(a)),
    r = new Set(keys(b))
  const gone = unique(
    a,
    [...l].filter((k) => !r.has(k)),
  )
  const added = unique(
    b,
    [...r].filter((k) => !l.has(k)),
  )
  const changes: Change[] = []
  for (const x of l) {
    const media = owns(a.assets, x)
    if (r.has(x)) {
      changes.push({
        status: equal(a, b, x, x) ? 'Same' : 'Modified',
        a: x,
        b: x,
        media: media || owns(b.assets, x),
      })
      r.delete(x)
    } else {
      const id = signature(a, x),
        y = added.get(id)
      if (y && gone.get(id) === x && equal(a, b, x, y)) {
        changes.push({ status: 'Renamed', a: x, b: y, media })
        r.delete(y)
      } else changes.push({ status: 'Deleted', a: x, media })
    }
  }
  for (const y of r) changes.push({ status: 'Added', b: y, media: owns(b.assets, y) })
  return changes.sort(
    (x, y) =>
      Number(x.status === 'Same') - Number(y.status === 'Same') ||
      (x.b || x.a!).localeCompare(y.b || y.a!),
  )
}

export type Position = { file: string; line: number }
export function sourcePoint(sync: SyncPoint[], target: Position) {
  let best: SyncPoint | undefined
  for (const p of sync)
    if (
      p.file === target.file &&
      (!best || Math.abs(p.line - target.line) < Math.abs(best.line - target.line))
    )
      best = p
  return best
}
export function pagePoint(sync: SyncPoint[], page: number, y: number, x?: number) {
  let best: SyncPoint | undefined,
    score = Infinity
  for (const p of sync) {
    if (p.page !== page) continue
    const d = Math.abs(p.y - y) + (x === undefined ? 0 : Math.abs(p.x - x) * 0.25)
    if (d < score) {
      best = p
      score = d
    }
  }
  return best
}

// A source line remains meaningful after page reflow. Anchor with unique text,
// then neighboring context. Duplicate lines never produce a confident match.
export function matchPosition(a: Input, b: Input, changes: Change[], target: Position) {
  const file = changes.find((c) => c.a === target.file)?.b
  if (!file || !owns(a.files, target.file) || !owns(b.files, file)) return
  const before = a.files[target.file],
    after = b.files[file]
  if (before === after) return { file, line: target.line, exact: true }
  const lines = before.split('\n'),
    next = after.split('\n')
  const i = target.line - 1
  for (const n of [0, -1, 1, -2, 2, -3, 3]) {
    const value = lines[i + n]?.trim()
    if (!value || value.length < 5) continue
    const j = next.findIndex((line) => line.trim() === value)
    if (j === -1 || next.some((line, index) => index !== j && line.trim() === value)) continue
    if (lines.some((line, index) => index !== i + n && line.trim() === value)) continue
    return { file, line: Math.max(1, Math.min(next.length, j - n + 1)), exact: n === 0 }
  }
}

// Report literal graphic references only. TeX macros or ambiguous short names
// remain unlocated until the writer can inspect the historical PDF.
export function occurrences(s: Input, path: string) {
  const found: (Position & { caption?: string })[] = []
  const stem = (name: string) => name.replace(/^\.\//, '').replace(/\.(pdf|png|jpg|jpeg)$/i, '')
  const paths = Object.keys(s.assets)
  for (const [file, text] of Object.entries(s.files)) {
    if (!/\.([l]?tex|ltx)$/i.test(file)) continue
    const lines = text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const name = lines[i]
        .split('%')[0]
        .match(/\\includegraphics\*?(?:\s*\[[^\]]*\])?\s*\{([^{}]+)\}/)?.[1]
        ?.trim()
      if (!name) continue
      const matches = paths.filter(
        (p) => name === p || stem(name) === stem(p) || stem(p).endsWith('/' + stem(name)),
      )
      if (matches.length !== 1 || matches[0] !== path) continue
      const nearby = lines
        .slice(i, i + 20)
        .join('\n')
        .split(/\\end\{figure\*?\}|\\begin\{figure\*?\}/)[0]
      found.push({
        file,
        line: i + 1,
        caption: nearby.match(/\\caption(?:\[[^\]]*\])?\{([^{}]+)\}/)?.[1],
      })
    }
  }
  return found
}
