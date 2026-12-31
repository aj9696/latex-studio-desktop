// Pure local spelling and TeX diagnostic fixes. No connection to agent requests.
export interface Proposal {
  changes?: Record<string, string>
  from: number
  to: number
  replacement: string
  reason: string
}

function target(source: string, line: number, selection: string, start?: number) {
  if (!Number.isInteger(line) || line < 1) return
  let from = 0
  for (let n = 1; n < line; n++) {
    from = source.indexOf('\n', from) + 1
    if (!from) return
  }
  const newline = source.indexOf('\n', from)
  const end = newline === -1 ? source.length : newline
  const to = end > from && source[end - 1] === '\r' ? end - 1 : end
  if (!selection) return { from, text: source.slice(from, to) }
  if (start === undefined) {
    start = source.indexOf(selection, from)
    const again = source.indexOf(selection, start + 1)
    if (again >= 0 && again <= to) return
  }
  if (
    !Number.isInteger(start) ||
    start < from ||
    start > to ||
    !source.startsWith(selection, start)
  )
    return
  return { from: start, text: selection }
}

function argumentEnd(text: string, open: number) {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return i
    else if (text[i] === '%') break
  }
  return -1
}

const typo = new Map([
  ['\\frca', '\\frac'],
  ['\\fracr', '\\frac'],
  ['\\sqtr', '\\sqrt'],
  ['\\texbf', '\\textbf'],
  ['\\textb', '\\textbf'],
  ['\\emhp', '\\emph'],
  ['\\begn', '\\begin'],
  ['\\secton', '\\section'],
  ['\\alhpa', '\\alpha'],
  ['teh', 'the'],
  ['Teh', 'The'],
  ['recieve', 'receive'],
  ['seperate', 'separate'],
  ['equaiton', 'equation'],
  ['hte', 'the'],
  ['resutls', 'results'],
])

/** One small, deterministic suggestion at a time. Never send anything from this route. */
export function offlineFix(
  source: string,
  line: number,
  selection = '',
  selectionStart?: number,
  diagnostic?: string,
): Proposal | undefined {
  const region = target(source, line, selection, selectionStart)
  if (!region) return
  const edit = (index: number, before: string, replacement: string, reason: string): Proposal => {
    const from = region.from + index
    return { from, to: from + before.length, replacement, reason }
  }
  const { text } = region
  if (diagnostic?.includes('Misplaced alignment tab character')) {
    // Only act on the exact TeX error in ordinary prose. Leave table separators,
    // escaped ampersands, verbatim commands and trailing comments untouched.
    if (selection || /\\(?:begin|end|verb|url|href|multicolumn)\b/.test(text)) return
    const tail = source
      .slice(0, region.from)
      .split(
        /\\(?:begin|end)\{(?:align\*?|tabular\*?|array|matrix|aligned|cases|split|longtable)\}/,
      )
    if (tail.length % 2 === 0) return
    let changed = ''
    for (let i = 0; i < text.length; ++i) {
      if (text[i] === '%') {
        changed += text.slice(i)
        break
      }
      if (text[i] === '\\') {
        changed += text.slice(i, i + 2)
        i++
        continue
      }
      changed += text[i] === '&' ? '\\&' : text[i]
    }
    if (changed !== text)
      return edit(0, text, changed, 'Escape the ampersand so it prints as text.')
    return
  }
  // Tokenizing backslash pairs avoids treating a line break followed by 'abs' as a macro.
  for (const match of text.matchAll(/%[^\r\n]*|\\[a-zA-Z@]+|\\.|[a-zA-Z]+/g)) {
    const word = match[0]
    const i = match.index!
    const after = i + word.length
    if (word === '\\abs' && text[after] === '{') {
      const close = argumentEnd(text, after)
      if (close > after + 1) {
        return edit(
          i,
          text.slice(i, close + 1),
          '\\left|' + text.slice(after + 1, close) + '\\right|',
          'Use built-in absolute-value bars so the equation needs no custom \\abs macro.',
        )
      }
    }
    const correction = typo.get(word)
    if (
      correction &&
      (word.startsWith('\\') || !/[\w:]/.test((text[i - 1] ?? '') + (text[after] ?? '')))
    ) {
      return edit(i, word, correction, 'Correct a likely spelling mistake.')
    }
  }
  if (!selection) return
  const repeated = /\b(the|a|an|in|of|and|for|is|to|with)[ \t]+\1\b/i.exec(text)
  if (repeated) return edit(repeated.index, repeated[0], repeated[1]!, 'Remove the repeated word.')
  const quote = /"([^\r\n"\\%{}]+)"/.exec(text)
  if (quote)
    return edit(
      quote.index,
      quote[0],
      '\x60\x60' + quote[1] + "''",
      'Use paired LaTeX quotation marks.',
    )
}
