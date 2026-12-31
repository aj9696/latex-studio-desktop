type Snapshot = {
  files: Record<string, string>
  main: string
  assets: readonly string[]
  active?: string
  line?: number
  selection?: string
  page?: number
}

const source = /\.(?:tex|ltx|sty|cls|tikz|bib|bst)$/i
const visible = (name: string) =>
  name.length <= 240 &&
  !/[\\:<>"|?*\x00-\x1f]/.test(name) &&
  name.split('/').every((part) => part && part === part.trim() && !part.startsWith('.'))

// Exclude paths even inside source fragments. The index never follows paths on disk.
const external =
  /[a-z]:[\\/]|\\\\[^\\\s]+\\|(?:^|[\s"'({[=])(?:~?\/\S|\.\.[\\/]|\.([a-z_][\w.-]*))|\/\.[\w.]/i
const commands =
  /\\(documentclass|usepackage|RequirePackage|part|chapter|(?:sub){0,2}section|input|subfile|include|includegraphics|bibliography|addbibresource|label|[a-zA-Z]{0,12}cite\w{0,12})\*?\s*(?:\[[^\]]{0,300}\]\s*){0,2}\{((?:[^{}]|\{[^{}]{0,90}\}){1,180})\}/g
const layout = /\\(?:geometry|newgeometry|pagestyle|thispagestyle|fancy\w+|AddToHook|setlength)\b/

function parse(raw: string, name: string) {
  // Consume escaped backslashes in pairs before interpreting percent signs.
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\\\\|\\%|%[^\n]*|\\begin\{comment\}[\s\S]*?(?:\\end\{comment\}|$)/g, (match) =>
      match.startsWith('\\begin')
        ? match.replace(/[^\n]+/g, '')
        : match.startsWith('%') && match.length > 1
          ? ''
          : match,
    )
    .replace(/^.+$/gm, (line) => (external.test(line) ? '' : line))
  const packages: string[] = [],
    inputs: string[] = [],
    graphics: string[] = []
  const bibliography: string[] = [],
    headings: string[] = [],
    labels: string[] = [],
    citations: string[] = []
  let documentClass: string | undefined
  if (name.toLowerCase().endsWith('.bib')) {
    for (const match of text.matchAll(/^[ \t]*@\w+\s*[{(]\s*([^,\s}]{1,100})\s*,/gm)) {
      citations.push(match[1])
      if (citations.length >= 32) break
    }
  } else {
    let line = 1,
      offset = 0
    for (const match of text.matchAll(commands)) {
      const key = match[1]
      if (match[2].length > 240) continue
      const value = match[2].trim().replace(/\s+/g, ' ')
      if (key === 'documentclass') documentClass ??= value
      else if (key === 'usepackage' || key === 'RequirePackage') {
        if (packages.length < 64) packages.push(...value.split(',').map((s) => s.trim()))
      } else if (key === 'input' || key === 'include' || key === 'subfile') {
        if (inputs.length < 1000) inputs.push(value)
      } else if (key === 'includegraphics') {
        if (graphics.length < 24) graphics.push(value)
      } else if (key === 'bibliography' || key === 'addbibresource') {
        if (bibliography.length < 16) bibliography.push(...value.split(',').map((s) => s.trim()))
      } else if (key === 'label') {
        if (labels.length < 24) labels.push(value)
      } else if (key.includes('cite')) {
        if (citations.length < 24) citations.push(...value.split(',').map((s) => s.trim()))
      } else if (headings.length < 48) {
        while (offset < match.index) if (text[offset++] === '\n') line++
        headings.push(name + ':' + line + ' ' + key + ' ' + value)
      }
    }
  }
  const end = /\\begin\s*\{document\}(?:[ \t]*\n[ \t]*\\maketitle\b)?/.exec(text)
  const opening = end ? end.index + end[0].length : text.length
  const preamble = text.slice(0, Math.min(1100, opening))
  const controls: string[] = []
  for (const row of text.slice(end ? preamble.length : 0).matchAll(/^.+$/gm)) {
    if (row[0].length <= 280 && layout.test(row[0])) controls.push(row[0])
    if (controls.length >= 12) break
  }
  return {
    raw,
    text,
    documentClass,
    packages,
    inputs,
    graphics,
    bibliography,
    headings,
    labels,
    citations,
    preamble,
    clipped: !end || opening > preamble.length,
    controls,
  }
}

function compact(values: Iterable<string>, budget: number) {
  const result = new Set<string>()
  for (const value of values) {
    if (!value || result.has(value)) continue
    if (value.length > budget) continue
    result.add(value)
    budget -= value.length + 3
  }
  return [...result]
}

// Keep source in JSON string values. Never embed raw markup in a provider envelope.
const contextLimit = 4800
const encode = (value: unknown) =>
  JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')

function nearby(text: string, line: number) {
  let offset = 0
  for (let n = 1; n < line; n++) {
    offset = text.indexOf('\n', offset) + 1
    if (!offset) return
  }
  // A long line before the caret must never crowd out the current line.
  let from = line
  const start = offset
  while (from > line - 2 && offset > 0) {
    const previous = offset > 1 ? text.lastIndexOf('\n', offset - 2) + 1 : 0
    if (start - previous > 220) break
    offset = previous
    from--
  }
  return {
    from,
    text: text
      .slice(offset, offset + 500)
      .split('\n', line - from + 3)
      .join('\n'),
  }
}

export class LatexIndex {
  private cache = new Map<string, ReturnType<typeof parse>>()

  describe({ files, main, assets, active, line, selection, page }: Snapshot): string {
    const has = (name: string) => visible(name) && source.test(name) && Object.hasOwn(files, name)
    if (!has(main) || !/\.(tex|ltx)$/i.test(main)) {
      this.cache.clear()
      return '{}'
    }
    const focus = active && has(active) ? active : main
    const names = new Set([main, focus])
    const index = new Map<string, ReturnType<typeof parse>>()
    const resolve = (file: string, path: string, suffix: string) => {
      const base = path.replace(/^\.\//, '')
      const candidates = [base, file.slice(0, file.lastIndexOf('/') + 1) + base]
      for (const candidate of candidates) {
        if (has(candidate)) return candidate
        if (has(candidate + suffix)) return candidate + suffix
      }
    }
    const includes: string[] = [],
      bibliography: string[] = []
    // Insertion-order traversal keeps cycles finite and ignores unrelated drafts.
    for (const name of names) {
      const old = this.cache.get(name)
      const file = old && old.raw === files[name] ? old : parse(files[name], name)
      index.set(name, file)
      for (const ref of file.inputs) {
        const child = resolve(name, ref, '.tex')
        if (child) {
          names.add(child)
          includes.push(child)
        }
      }
      for (const ref of file.bibliography) {
        const bib = resolve(name, ref, '.bib')
        if (bib) {
          names.add(bib)
          bibliography.push(bib)
        }
      }
    }
    this.cache = index

    const root = index.get(main)!
    const here = index.get(focus)!
    const excerpt =
      line && Number.isSafeInteger(line) && line > 0 && focus === active
        ? nearby(here.text, line)
        : undefined
    const result: Record<string, unknown> = {
      root: main,
      class: root.documentClass,
      active: focus,
      line: excerpt ? line : undefined,
      page: page && Number.isSafeInteger(page) && page > 0 ? page : undefined,
      packages: compact(
        [...index.values()].flatMap((item) => item.packages),
        300,
      ),
      preamble: root.preamble,
      preambleClipped: root.clipped || undefined,
      nearby: excerpt,
    }
    if (selection && focus === active && selection.length <= 8192 && here.text.includes(selection))
      result.selection = selection.slice(0, 360)
    const ordered = [here, ...[...index.values()].filter((item) => item !== here)]
    const output = main.replace(/\.(tex|ltx)$/i, '.pdf').toLowerCase()
    const art = new Map<string, string>()
    for (const path of assets) {
      if (!visible(path) || !/\.(pdf|png|jpe?g)$/i.test(path) || path.toLowerCase() === output)
        continue
      art.set(path.replace(/\.[^.]+$/, ''), path)
      art.set(path, path)
    }
    const graphics = ordered.flatMap((file) => file.graphics.map((ref) => art.get(ref) ?? ref))
    const fields: Record<string, string[]> = {
      layout: compact(
        ordered.flatMap((file) => file.controls),
        280,
      ),
      includes: compact(includes, 380),
      outline: compact(
        ordered.flatMap((file) => file.headings),
        660,
      ),
      graphics: compact([...graphics, ...art.values()], 220),
      bibliography: compact(bibliography, 160),
      labels: compact(
        ordered.flatMap((file) => file.labels),
        150,
      ),
      citations: compact(
        ordered.flatMap((file) => file.citations),
        150,
      ),
    }
    for (const [key, values] of Object.entries(fields)) if (values.length) result[key] = values
    // Supply the entire sanitized active TeX file only when it fits alongside
    // all existing context. Escaping can expand the serialized text considerably.
    if (excerpt && /\.tex$/i.test(focus) && here.text.length < contextLimit) {
      const expanded = encode({ ...result, nearby: { from: 1, text: here.text } })
      if (expanded.length <= contextLimit) return expanded
    }
    for (const key of [
      ...Object.keys(fields).reverse(),
      'nearby',
      'selection',
      'preamble',
      'packages',
      'class',
    ]) {
      const json = encode(result)
      if (json.length <= contextLimit) return json
      delete result[key]
      result.partial = true
    }
    return encode(result)
  }
}
