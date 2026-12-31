import { LatexIndex } from './latex-index.ts'

type Files = Record<string, string>
type Args = Record<string, unknown>

const source = /\.(?:tex|ltx|sty|cls|bib|bst|tikz)$/i
const ignored = /^(?:node_modules|tinytex|release|dist|out|target|build|__pycache__)$/i
const device = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i

function visible(file: string) {
  return (
    file.length <= 512 &&
    !/[\\:<>"|?*\x00-\x1f]/.test(file) &&
    file
      .split('/')
      .every(
        (part) =>
          part &&
          part.trim() === part &&
          !part.startsWith('.') &&
          !part.endsWith('.') &&
          !device.test(part) &&
          !ignored.test(part),
      )
  )
}

function sourceFile(files: Files, file: unknown): string {
  if (
    typeof file !== 'string' ||
    !source.test(file) ||
    !visible(file) ||
    !Object.hasOwn(files, file) ||
    typeof files[file] !== 'string'
  ) {
    throw Error(
      'Choose an existing LaTeX source from the outline using its exact project-relative path.',
    )
  }
  return file
}

function object(value: unknown): value is Args {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

type Replacement = { start: number; end: number; text: string }

// Anchor every replacement in the same immutable snapshot. Never cascade
// earlier replacements into later matches or search for an approximate match.
export function prepareEdits(args: Args, files: Files): Files {
  if (!object(args) || !Array.isArray(args.edits) || !args.edits.length || args.edits.length > 32)
    throw Error('Supply 1 to 32 edits for existing sources.')
  let budget = 128 * 1024
  const byFile = new Map<string, Replacement[]>()
  for (const edit of args.edits) {
    if (!object(edit)) throw Error('Each edit needs file, oldText and newText.')
    const file = sourceFile(files, edit.file)
    const { oldText, newText } = edit
    if (
      typeof oldText !== 'string' ||
      !oldText.trim() ||
      typeof newText !== 'string' ||
      /[\x00\uFFFD\uD800-\uDFFF]/u.test(oldText) ||
      /[\x00\uFFFD\uD800-\uDFFF]/u.test(newText)
    )
      throw Error(
        'Provide nonblank oldText and valid text for newText. Use an empty newText to delete.',
      )
    budget -= oldText.length + newText.length
    if (budget < 0) throw Error('Use smaller anchored edits within 131072 characters.')
    const original = files[file]
    const start = original.indexOf(oldText)
    if (start < 0) throw Error('No exact match in ' + file + '. Read its current source and retry.')
    if (original.indexOf(oldText, start + 1) !== -1)
      throw Error('Multiple matches in ' + file + '. Include more surrounding text in oldText.')
    const edits = byFile.get(file) ?? []
    edits.push({ start, end: start + oldText.length, text: newText.replace(/\r\n?/g, '\n') })
    byFile.set(file, edits)
  }

  const changes: Files = {}
  for (const [file, edits] of byFile) {
    const original = files[file]
    let offset = 0,
      result = ''
    for (const edit of edits.sort((a, b) => a.start - b.start)) {
      if (edit.start < offset)
        throw Error('Overlapping edits in ' + file + '. Combine them into one replacement.')
      result += original.slice(offset, edit.start) + edit.text
      offset = edit.end
    }
    result += original.slice(offset)
    if (result !== original) changes[file] = result
  }
  if (!Object.keys(changes).length) throw Error('The requested edits would not change the source.')
  return changes
}

function numberArg(name: string, value: unknown, fallback: number, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max)
    throw Error(name + ' must be a positive integer' + (max < 1000 ? ' up to ' + max : '') + '.')
  return value
}

function read(file: string, text: string, args: Args) {
  const start = numberArg('start', args.start, 1)
  const end = numberArg('end', args.end, start + 119)
  if (end < start) throw Error('end must be on or after start.')
  let totalLines = 1,
    offset = 0,
    from = 0,
    to = -1
  while ((offset = text.indexOf('\n', offset) + 1) > 0) {
    if (totalLines === end) to = offset - (text[offset - 2] === '\r' ? 2 : 1)
    if (++totalLines === start) from = offset
  }
  if (start > totalLines) throw Error('This file has only ' + totalLines + ' lines.')
  const stop = to < 0 ? text.length : to
  let excerpt = text.slice(from, Math.min(stop, from + 10000))
  while (JSON.stringify(excerpt).length > 10000)
    excerpt = excerpt.slice(0, Math.floor(excerpt.length * 0.9))
  const truncated = excerpt.length < stop - from || (args.end === undefined && end < totalLines)
  if (excerpt.length < stop - from) {
    const previous = excerpt.lastIndexOf('\n')
    if (previous > 0) excerpt = excerpt.slice(0, previous).replace(/\r$/, '')
    else excerpt = excerpt.replace(/[\uD800-\uDBFF]$/, '')
  }
  return {
    file,
    start,
    end: start + excerpt.split('\n').length - 1,
    totalLines,
    text: excerpt,
    truncated,
  }
}

function search(names: string[], files: Files, args: Args) {
  const { query, caseSensitive } = args
  if (typeof query !== 'string' || !query.trim() || /[\r\n\0]/.test(query) || query.length > 256)
    throw Error('Use one nonempty line of literal text up to 256 characters.')
  if (caseSensitive !== undefined && typeof caseSensitive !== 'boolean')
    throw Error('caseSensitive must be true or false.')
  const limit = numberArg('limit', args.limit, 20, 50)
  const pattern = new RegExp(
    query.replace(/[.*+?^$()|[\]\\]/g, '\\$&'),
    caseSensitive ? 'gu' : 'giu',
  )
  let budget = 11000
  const matches: { file: string; line: number; column: number; text: string }[] = []
  for (const file of names) {
    const text = files[file]
    let from = 0,
      line = 1,
      newline = text.indexOf('\n')
    for (const hit of text.matchAll(pattern)) {
      if (matches.length >= limit) return { matches, truncated: true }
      const at = hit.index!
      while (newline >= 0 && newline < at) {
        from = newline + 1
        newline = text.indexOf('\n', from)
        line++
      }
      const end = newline < 0 ? text.length : newline
      const excerpt = text
        .slice(Math.max(from, at - 96), Math.min(end, at + hit[0].length + 128))
        .replace(/\r$/, '')
      const match = { file, line, column: at - from + 1, text: excerpt }
      budget -= JSON.stringify(match).length + 1
      if (budget < 0) return { matches, truncated: true }
      matches.push(match)
    }
  }
  return { matches, truncated: false }
}

export function documentTool(
  name: string,
  args: Args,
  files: Files,
  main: string,
  assets: readonly string[],
): unknown {
  if (!object(args)) throw Error('Expected tool arguments.')
  if (name === 'read') {
    const file = sourceFile(files, args.file)
    return read(file, files[file], args)
  }
  const focus = args.file === undefined ? undefined : sourceFile(files, args.file)
  const names = Object.keys(files).filter(
    (file) => visible(file) && source.test(file) && typeof files[file] === 'string',
  )
  if (name === 'search') return search(focus ? [focus] : names, files, args)
  if (name === 'outline') return outline(names, files, sourceFile(files, main), assets, focus)
  throw Error('Unknown document tool.')
}

// Lexical hints are for navigation. The model still needs exact source
// before editing. No commands, package code or external paths are evaluated.
const symbols =
  /\\\\|\\%|%[^\n]*|\\begin\{(?:comment|verbatim\*?|lstlisting|minted)\}[\s\S]*?(?:\\end\{(?:comment|verbatim\*?|lstlisting|minted)\}|$)|\\(part|chapter|(?:sub){0,2}section|label|(?:auto|eq|[cC]|page)?ref|[A-Za-z]{0,10}cite[A-Za-z]{0,6}|begin|(?:re)?newcommand|providecommand|DeclareMathOperator|input|include|includegraphics|subfile|addbibresource|bibliography)\*?\s*(?:\[[^\]]{0,200}\]\s*){0,2}\{([^{}\r\n]{1,180})\}/g
const bibEntries = /^[ \t]*@(\w+)\s*[{(]\s*([^,\s}]{1,120})\s*,/gm

function outline(
  names: string[],
  files: Files,
  main: string,
  assets: readonly string[],
  focus?: string,
) {
  const output = main.replace(/\.(tex|ltx)$/i, '.pdf').toLowerCase()
  const graphics = assets.filter(
    (file) =>
      visible(file) && /\.(pdf|png|jpe?g|eps|svg)$/i.test(file) && file.toLowerCase() !== output,
  )
  const summary = JSON.parse(
    new LatexIndex().describe({
      main,
      files: Object.fromEntries(names.map((file) => [file, files[file]])),
      active: focus,
      assets: graphics,
    }),
  ) as Record<string, unknown>
  let truncated = !!summary.partial || !!summary.preambleClipped
  const list = (entries: string[], budget: number) => {
    const out: string[] = []
    for (const file of entries) {
      budget -= JSON.stringify(file).length + 1
      if (budget < 0) {
        truncated = true
        break
      }
      out.push(file)
    }
    return out
  }
  const ordered = [...new Set([focus ?? main, main, ...names])]
  const sources = list(ordered, 1850)
  const art = list(graphics, 800)
  const locations: { file: string; line: number; command: string; value: string }[] = []
  let budget = 3900
  scan: for (const file of focus ? [focus] : ordered) {
    const text = files[file]
    const matcher = /\.bib$/i.test(file) ? bibEntries : symbols
    let line = 1,
      from = 0,
      newline = text.indexOf('\n')
    for (const match of text.matchAll(matcher)) {
      const [, command, value] = match
      if (!command || !value) continue
      if (
        /^(?:input|include|includegraphics|subfile|addbibresource|bibliography)$/.test(command) &&
        !visible(value.replace(/^\.\//, ''))
      )
        continue
      while (newline >= 0 && newline < match.index!) {
        from = newline + 1
        newline = text.indexOf('\n', from)
        line++
      }
      const item = { file, line, command, value }
      budget -= JSON.stringify(item).length + 1
      if (budget < 0) {
        truncated = true
        break scan
      }
      locations.push(item)
    }
  }
  return { ...summary, main, files: sources, assets: art, locations, truncated }
}
