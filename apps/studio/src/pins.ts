import type { Files } from './bridge'
import type { SyncPoint } from './compiler'

export type Anchor = {
  file: string
  line: number
  start: number
  version: string
  quote: string
  before: string
  after: string
  label?: string
  asset?: string
  signature?: string
  page?: number
  rect?: number[]
}
export type Pin = {
  id: string
  note: string
  at: number
  original: Anchor
  linked?: Anchor
  resolved?: { at: number; version: string }
}
export type PinAction =
  | { kind: 'save'; note: string; anchor: Anchor }
  | { kind: 'resolve'; id: string; version: string }
  | { kind: 'reopen' | 'remove'; id: string }
  | { kind: 'link'; id: string; anchor: Anchor }
type Position = { file: string; start: number; line: number }
type Candidate = Position & { excerpt: string }
export type Located = { found?: Position; reason?: string; candidates?: Candidate[] }

export function anchorInput(
  file: string,
  source: string,
  start: number,
  quote: string,
  assets: string[],
) {
  if (!quote.trim() || quote.length > 12000 || start < 0 || !source.startsWith(quote, start))
    throw Error('Select a passage up to 12,000 characters.')
  const clean = quote
    .split('\n')
    .map((line) => line.split(/(?<!\\)%/)[0])
    .join('\n')
  const label = clean.match(/\\label\s*\{([^{}]+)\}/)?.[1]?.trim()
  const graphics = Array.from(
    clean.matchAll(/\\includegraphics\*?\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g),
  )
  let asset: string | undefined
  if (/\\includegraphics\b/.test(clean)) {
    if (graphics.length !== 1) throw Error('Select a single figure with a literal image path.')
    const name = graphics[0][1].trim().replace(/^\.\//, '')
    const stem = (s: string) => s.replace(/\.(png|jpg|jpeg|pdf)$/i, '')
    const paths = assets.filter(
      (path) => name === path || stem(name) === stem(path) || stem(path).endsWith('/' + stem(name)),
    )
    if (paths.length !== 1)
      throw Error('This graphic is missing or ambiguous. Select a distinct passage.')
    asset = paths[0]
  }
  return {
    file,
    start,
    line: source.slice(0, start).split('\n').length,
    quote,
    before: source.slice(Math.max(0, start - 100), start),
    after: source.slice(start + quote.length, start + quote.length + 100),
    label,
    asset,
  }
}

// Never infer the destination from a page number or a line number. Even a
// unique caption can belong to a replaced asset. Surface uncertainty instead.
export function locate(anchor: Anchor, files: Files, signatures: Record<string, string>): Located {
  const candidates: Candidate[] = [],
    labels: Candidate[] = []
  for (const [file, text] of Object.entries(files)) {
    if (!/\.(?:tex|ltx|latex)$/i.test(file) && file !== anchor.file) continue
    const candidate = (at: number) => ({
      file,
      start: at,
      line: text.slice(0, at).split('\n').length,
      excerpt: text.slice(Math.max(0, at - 40), at + 110),
    })
    if (anchor.label)
      for (const match of text.matchAll(/\\label\s*\{([^{}]+)\}/g)) {
        if (
          match[1].trim() !== anchor.label ||
          /(?<!\\)%/.test(text.slice(text.lastIndexOf('\n', match.index) + 1, match.index))
        )
          continue
        labels.push(candidate(match.index))
        if (labels.length > 1) return { reason: 'Duplicate label', candidates: labels }
      }
    if (!anchor.quote) continue
    let i = 0
    while (candidates.length < 3 && (i = text.indexOf(anchor.quote, i)) !== -1) {
      candidates.push(candidate(i))
      i += anchor.quote.length
    }
  }
  if (anchor.label && !labels.length) return { reason: 'Label removed', candidates }
  if (candidates.length !== 1)
    return {
      reason: candidates.length ? 'Duplicate passage' : 'Passage changed or removed',
      candidates: labels.length ? labels : candidates,
    }
  if (anchor.asset && (!anchor.signature || signatures[anchor.asset] !== anchor.signature))
    return {
      reason: signatures[anchor.asset] ? 'Artwork changed' : 'Artwork unavailable',
      candidates,
    }
  const c = candidates[0]
  if (
    anchor.label &&
    (labels[0].file !== c.file ||
      labels[0].start < c.start ||
      labels[0].start >= c.start + anchor.quote.length)
  )
    return { reason: 'Label moved to different content', candidates: labels }
  if (anchor.quote.trim().length < 12 && !anchor.label) {
    const t = files[c.file],
      end = c.start + anchor.quote.length
    if (
      !(anchor.before && t.slice(0, c.start).endsWith(anchor.before)) &&
      !(anchor.after && t.slice(end).startsWith(anchor.after))
    )
      return { reason: 'Short passage needs context', candidates }
  }
  return { found: c }
}
export function pinPoint(anchor: Pick<Anchor, 'quote'>, p: Position, sync: SyncPoint[]) {
  const lines = anchor.quote.split('\n')
  const caption = lines.findIndex((l) => /\\caption\b/.test(l))
  const target = p.line + Math.max(0, caption)
  let best: SyncPoint | undefined
  for (const s of sync) {
    if (s.file !== p.file || s.line < p.line || s.line >= p.line + lines.length) continue
    if (!best || Math.abs(s.line - target) < Math.abs(best.line - target)) best = s
  }
  return best
}
