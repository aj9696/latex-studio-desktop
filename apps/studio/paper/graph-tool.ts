import { promisify } from 'node:util'
import { deflate, inflate } from 'node:zlib'

const compress = promisify(deflate)
const decompress = promisify(inflate)

// Pure hues. Each plotted color retains its original minimum and maximum
// components, preserving the lightness gradient between lines and fills.
const hues = new Map<string, number[]>([
  ['green', [0, 1, 0.22]],
  ['red', [1, 0, 0.04]],
  ['blue', [0, 0.38, 1]],
  ['teal', [0, 0.95, 1]],
  ['purple', [0.54, 0, 1]],
  ['orange', [1, 0.46, 0]],
  ['pink', [1, 0, 0.55]],
  ['yellow', [1, 0.86, 0]],
  ['cyan', [0, 1, 1]],
  ['magenta', [1, 0, 1]],
  ['violet', [0.42, 0, 1]],
])

const maxBytes = 2 ** 21
const maxContent = 2 ** 20

// Accept one classic cross-reference table with contiguous generation-zero
// objects. Follow Catalog → Pages → Page → Contents so fonts, images and
// strings elsewhere in the file cannot be mistaken for drawing commands.
function pageStream(pdf: string) {
  if (!/^%PDF-1\.[0-7]\r?\n/.test(pdf) || /\/(?:Linearized|ByteRange)\b/.test(pdf)) return
  const start = /startxref\s+(\d{1,8})\s+%%EOF\s*$/.exec(pdf.slice(-128))
  if (!start) return
  const xref = Number(start[1])
  const table = pdf.slice(xref)
  const head = /^xref\s+0\s+(\d{1,4})[ \t]*\r?\n/.exec(table)
  if (!head) return
  const count = Number(head[1])
  if (count < 5 || count > 2048) return
  const rows = table.slice(head[0].length, head[0].length + 20 * count)
  if (!/^0000000000 65535 f(?: \n|\r\n)/.test(rows)) return
  const offsets = [0]
  for (let i = 1; i < count; i++) {
    const row = rows.slice(i * 20, i * 20 + 20)
    if (!/^\d{10} 00000 n(?: \n|\r\n)$/.test(row)) return
    const offset = Number(row.slice(0, 10))
    const prefix = i + ' 0 obj'
    if (
      offset >= xref ||
      !pdf.startsWith(prefix, offset) ||
      !/[\s<\[(/]/.test(pdf[offset + prefix.length])
    )
      return
    offsets.push(offset)
  }
  const ends = new Map<number, number>()
  let end = xref
  for (const offset of offsets.slice(1).sort((a, b) => b - a)) {
    if (!/endobj\s+$/.test(pdf.slice(Math.max(offset, end - 32), end))) return
    ends.set(offset, end)
    end = offset
  }
  const trailer = table.slice(head[0].length + rows.length)
  if (
    trailer.length > 1024 ||
    !/^trailer\s*<<[\s\S]+>>\s*startxref\s+\d+\s+%%EOF\s*$/.test(trailer) ||
    /\/(?:Prev|XRefStm|Encrypt)\b|[#()]/.test(trailer) ||
    Number(/\/Size\s+(\d+)\b/.exec(trailer)?.[1]) !== count
  )
    return
  function ref(dict: string, key: string) {
    const parts = dict.split('/' + key)
    return parts.length === 2 ? Number(/^\s*(?:\[\s*)?(\d+) 0 R\b/.exec(parts[1])?.[1]) : NaN
  }
  function dictionary(id: number) {
    const offset = offsets[id]
    if (!offset || ends.get(offset)! - offset > 32768) return ''
    const obj = pdf.slice(offset, ends.get(offset))
    if (
      /[%#()\\]|\/(?:AA|OpenAction|AcroForm|Annots|XObject|Names|Perms)\b/.test(obj) ||
      !/^\d+ 0 obj\s*<<[\s\S]*>>\s*endobj\s*$/.test(obj)
    )
      return ''
    return obj
  }
  const catalog = dictionary(ref(trailer, 'Root'))
  const pagesId = ref(catalog, 'Pages')
  const pages = dictionary(pagesId)
  if (
    !/\/Type\s*\/Catalog\b/.test(catalog) ||
    !/\/Type\s*\/Pages\b/.test(pages) ||
    !/\/Count\s+1\b/.test(pages) ||
    !/\/Kids\s*\[\s*\d+ 0 R\s*\]/.test(pages)
  )
    return
  const page = dictionary(ref(pages, 'Kids'))
  if (
    !/\/Type\s*\/Page\b/.test(page) ||
    ref(page, 'Parent') !== pagesId ||
    !/\/Contents\s+\d+ 0 R\b/.test(page)
  )
    return
  const offset = offsets[ref(page, 'Contents')]
  if (!offset) return
  const header =
    /^\d+ 0 obj\s*<<\s*((?:\/Filter\s*\/FlateDecode\s*)?\/Length\s+(\d+)\s*(?:\/Filter\s*\/FlateDecode\s*)?)>>\s*stream\r?\n/.exec(
      pdf.slice(offset, offset + 256),
    )
  if (!header || header[1].split('/Filter').length > 2) return
  const data = offset + header[0].length
  const limit = data + Number(header[2])
  if (
    limit >= ends.get(offset)! ||
    !/^\r?\nendstream\s+endobj\s*$/.test(pdf.slice(limit, ends.get(offset)))
  )
    return
  const flate = header[1].includes('/Filter')
  const replace = (bytes: Buffer) => {
    const prelude = header[0].replace(/\/Length\s+\d+/, '/Length ' + bytes.length)
    const delta = prelude.length + bytes.length - (limit - offset)
    const updated = rows.replace(/\d{10}(?= 00000 n)/g, (n) =>
      Number(n) > offset ? String(Number(n) + delta).padStart(10, '0') : n,
    )
    const body = pdf.slice(0, offset) + prelude + bytes.toString('latin1') + pdf.slice(limit, xref)
    const tail = trailer.replace(/startxref\s+\d+/, 'startxref\n' + body.length)
    return Buffer.from(body + head[0] + updated + tail, 'latin1')
  }
  return { data, limit, flate, replace }
}

type Ink = { at: number; end: number; rgb: number[]; plot?: boolean; protected?: boolean }
type Paint = { fill?: Ink; stroke?: Ink }

// Only the page-content operators whose effects we understand. Decline forms,
// inline bitmaps, alternate color spaces, text arrays and unknown operators.
const arity = new Map<string, number>()
for (const [n, words] of [
  'q Q h S s f F f* B B* b b* W W* n BT ET T*',
  'w J j M i gs g G Tc Tw Tz TL Ts Tj',
  'm l Tf Td TD',
  'RG rg',
  're v y',
  '',
  'c cm Tm',
].entries()) {
  if (words) for (const key of words.split(' ')) arity.set(key, n)
}

// Trace the drawing state, including nested save/restore. A color used for
// text, ticks or a simple axis is protected even if it is reused by a curve.
function recolor(content: string, hue: number[]) {
  if (content.length > maxContent) return
  const tokens = /\s+|[-+]?(?:\d+\.?\d*|\.\d+)|\/[\w.-]+|<[\da-fA-F\s]*>|[A-Za-z]+\*?/gy
  const palette: Ink[] = []
  const stack: Paint[] = []
  let paint: Paint = {}
  let text = false,
    curve = false,
    segments = 0,
    path = false
  let x = 0,
    y = 0,
    diagonal = false
  let start = 0,
    pos = 0,
    operations = 0
  const args: string[] = []
  function mark(ink?: Ink) {
    if (!ink) return
    if (!text && (curve || (diagonal && segments >= 3))) ink.plot = true
    else ink.protected = true
  }
  while (pos < content.length) {
    const match = tokens.exec(content)
    if (!match) return
    pos = tokens.lastIndex
    const word = match[0]
    if (/^\s/.test(word)) continue
    if (!/^[a-zA-Z]/.test(word)) {
      if (word[0] !== '<' && word.length > 96) return
      if (!args.length) start = match.index
      if (args.length >= 6) return
      args.push(word)
      continue
    }
    if (++operations > 40000 || arity.get(word) !== args.length) return
    if (word === 'gs' || word === 'Tf') {
      if (args[0][0] !== '/' || (word === 'Tf' && !Number.isFinite(+args[1]))) return
    } else if (word === 'Tj') {
      if (args[0][0] !== '<') return
    } else if (args.some((value) => !Number.isFinite(+value))) return
    if (path && !/^(?:m|l|re|c|v|y|h|W\*?|[SsFfn]|[Bbf]\*?)$/.test(word)) return
    if (!path && /^(?:l|c|v|y|h|W\*?)$/.test(word)) return
    if (text) {
      if (word === 'ET') text = false
      else if (word === 'Tj') mark(paint.fill)
      else if (!/^(?:Tf|Tm|Td|TD|Tc|Tw|Tz|TL|Ts|T\*)$/.test(word)) return
    } else if (word === 'q') {
      if (stack.length >= 64) return
      stack.push({ ...paint })
    } else if (word === 'Q') {
      if (!stack.length) return
      paint = stack.pop()!
    } else if (word === 'BT') text = true
    else if (word === 'RG' || word === 'rg') {
      const rgb = args.map(Number)
      if (rgb.length !== 3 || !rgb.every((n) => n >= 0 && n <= 1) || palette.length >= 4096) return
      const ink = { at: start, end: match.index, rgb }
      palette.push(ink)
      paint[word === 'RG' ? 'stroke' : 'fill'] = ink
    } else if (word === 'g' || word === 'G') {
      paint[word === 'G' ? 'stroke' : 'fill'] = undefined
    } else if (word === 'm' || word === 're' || word === 'l') {
      if (word === 'l') {
        diagonal ||= x !== +args[0] && y !== +args[1]
        segments++
      }
      x = +args[0]
      y = +args[1]
      path = true
    } else if (word === 'c' || word === 'v' || word === 'y') curve = true
    else if (/^(?:[Ss]|[Ffn]|[Bbf]\*?)$/.test(word)) {
      if (!path) return
      if (/^[SsBb]/.test(word)) mark(paint.stroke)
      if (/^[FfBb]/.test(word)) mark(paint.fill)
      curve = path = diagonal = false
      segments = 0
    } else if (!/^(?:cm|gs|W\*?|h|w|J|j|M|i)$/.test(word)) return
    args.length = 0
  }
  if (stack.length || path || text || args.length) return
  let output = '',
    last = 0,
    chromatic = 0
  for (const ink of palette) {
    if (!ink.plot) continue
    const min = Math.min(...ink.rgb),
      span = Math.max(...ink.rgb) - min
    if (span < 0.01) continue
    if (ink.protected) return
    chromatic++
    const rgb = hue.map((value) => Number((min + span * value).toFixed(5)))
    if (rgb.every((value, i) => value === ink.rgb[i])) continue
    output += content.slice(last, ink.at) + rgb.join(' ') + ' '
    last = ink.end
  }
  if (last) return output + content.slice(last)
  if (chromatic) return content
}

// Returning the original buffer is a verified no-op. Undefined means we cannot
// classify the graphic, even if the visible page appears to use the target hue.
export async function prepareGraph(input: Buffer, color: string): Promise<Buffer | undefined> {
  const hue = hues.get(color)
  if (!hue || input.length > maxBytes) return
  try {
    const page = pageStream(input.toString('latin1'))
    if (!page) return
    const bytes = input.subarray(page.data, page.limit)
    const plain = page.flate ? await decompress(bytes, { maxOutputLength: maxContent }) : bytes
    const original = plain.toString('latin1')
    const next = recolor(original, hue)
    if (next === original) return input
    if (!next || next.length > maxContent) return
    const result = page.replace(page.flate ? await compress(next) : Buffer.from(next, 'latin1'))
    if (result.length <= maxBytes && pageStream(result.toString('latin1'))) return result
  } catch {
    return
  }
}

export async function recolorGraph(input: Buffer, color: string) {
  const next = await prepareGraph(input, color)
  return next === input ? undefined : next
}
