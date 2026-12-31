import type { Text } from '@codemirror/state'
import type { SyncPoint } from './compiler'

/** Resolve a PDF click (points from top left) against the current project's source files. */
export function sourceHit(
  sync: readonly SyncPoint[],
  files: Record<string, string>,
  page: number,
  x: number,
  y: number,
) {
  let nearest: SyncPoint | undefined
  let below: SyncPoint | undefined
  let best = Infinity
  let next = Infinity
  for (const pt of sync) {
    if (pt.page !== page || !Object.hasOwn(files, pt.file)) continue
    const distance = Math.abs(pt.y - y - 3) + Math.abs(pt.x - x) / 12
    if (distance < best) {
      best = distance
      nearest = pt
    }
    if (pt.y > y && distance < next) {
      next = distance
      below = pt
    }
  }
  // A graphic often has no text points. When inside a tall gap directly above a
  // caption, prefer that caption while keeping the preceding text selectable.
  if (nearest && below && y - nearest.y > 18 && below.y - nearest.y > 48) {
    const row = files[below.file].split('\n', below.line)[below.line - 1] ?? ''
    if (/\\(?:caption|includegraphics)\b|\\end\{(?:wrap)?figure\*?\}/.test(row)) return below
  }
  return nearest
}

const delimiter =
  /\\(begin|end)\s*\{((?:figure|table|wrapfigure|wraptable|equation|displaymath|align|alignat|flalign|gather|multline|eqnarray)\*?)\}|\\[[\]]|\$\$/g
const boundary =
  /^\s*(?:$|\\(?:begin|end|part|chapter|(?:sub){0,2}section|(?:sub)?paragraph|item|par|title|author|date|maketitle|documentclass|usepackage|label|includegraphics|caption|input|include|bibliography|bibliographystyle|clearpage|newpage)\b|\\[[\]]|\$\$)/

/** Select a complete float, display, paragraph, or standalone source line at a SyncTeX hit. */
export function sourceBlock(doc: Text, line: number): { from: number; to: number } {
  const hit = Math.max(1, Math.min(doc.lines, Math.trunc(line) || 1))
  // Bound work on large manuscripts and fall back to the hit for incomplete blocks.
  const start = Math.max(hit - 200, 1)
  const stop = Math.min(hit + 200, doc.lines)
  const code = (n: number) => doc.line(n).text.replace(/(?<!\\)(?:\\\\)*%.*/, '')
  const range = (a: number, b: number) => ({ from: doc.line(a).from, to: doc.line(b).to })
  const stack: { name: string; line: number }[] = []
  for (let n = start; n <= stop; n++) {
    for (const [mark, kind, env] of code(n).matchAll(delimiter)) {
      const name = env ?? (mark === '$$' ? '$$' : 'display')
      const last = stack.at(-1)
      if (kind === 'begin' || mark === '\\[' || (mark === '$$' && last?.name !== name)) {
        stack.push({ name, line: n })
      } else if (last?.name === name) {
        stack.pop()
        if (last.line <= hit && n >= hit) return range(last.line, n)
      }
    }
    if (n >= hit && !stack.length) break
  }
  if (boundary.test(code(hit))) return range(hit, hit)
  let first = hit
  let last = hit
  while (first > start && !boundary.test(code(first - 1))) first--
  while (last < stop && !boundary.test(code(last + 1))) last++
  return range(first, last)
}
