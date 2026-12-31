import { invalidProjectName } from './file-actions.ts'
import { reportTitle, starterFiles, starterText, type Starter } from './templates.ts'

export type Passage = { file: string; start: number; text: string }
export type Recipe = {
  name: string
  title: string
  author: string
  date: string
  root: string
  folders: string[]
  files: Record<string, string>
  chart: boolean
  opening: Passage | null
}
export type Edition = {
  id: string
  version: number
  recipe: Recipe
  ready: boolean
  archived: boolean
}
export type TemplateAction =
  | { type: 'list' }
  | { type: 'import' }
  | { type: 'archive' | 'delete'; id: string }
  | { type: 'export'; id: string; version: number }
  | { type: 'save'; recipe: Recipe; id?: string; token?: string }
  | { type: 'preview'; recipe: Recipe; name: string }
export type TemplateResult = {
  editions?: Edition[]
  edition?: Edition
  incoming?: Recipe
  token?: string
  pdf?: Uint8Array
  message?: string
}
export type TemplateStart = Starter | { token: string }
export const chartPath = 'figures/flow.png'

export function personal(starter: Starter): Recipe {
  const base = starterFiles(starter, 'Report')
  base.files['main.tex'] = base.files['main.tex']
    .replace(/\\title\{.*\}/, '\\title{<<title>>}')
    .replace('\\author{}', '\\author{<<author>>}')
    .replace('\\date{}', '\\date{<<date>>}')
  return {
    name: starter === 'blank' ? 'My template' : 'My report',
    title: '',
    author: '',
    date: '',
    root: 'main.tex',
    folders: base.folders,
    files: base.files,
    chart: starter === 'report',
    opening: {
      file: base.opening,
      start: base.files[base.opening].indexOf(starterText),
      text: starterText,
    },
  }
}

export function validTemplatePath(file: string, folder = false) {
  const parts = file.split('/')
  return (
    file.length <= 150 &&
    parts.length <= 8 &&
    (folder || /\.(tex|bib|sty|cls|txt)$/.test(file)) &&
    parts.every(
      (part) =>
        !invalidProjectName(part) &&
        /^[a-zA-Z0-9][a-zA-Z0-9 _.-]*$/.test(part) &&
        !/^(node_modules|tinytex|release|dist|out|target|build|__pycache__|git|CONIN\$|CONOUT\$)$/i.test(
          part,
        ),
    )
  )
}

function exact(o: unknown, keys: string[]) {
  if (
    !o ||
    typeof o !== 'object' ||
    Array.isArray(o) ||
    Object.keys(o).sort().join('\n') !== [...keys].sort().join('\n')
  )
    throw Error('Unsupported template fields.')
}
// Validate a bounded plain-data recipe again at every disk and IPC boundary.
export function validateRecipe(r: Recipe) {
  exact(r, ['name', 'title', 'author', 'date', 'root', 'folders', 'files', 'chart', 'opening'])
  for (const value of [r.name, r.title, r.author, r.date, r.root]) {
    if (typeof value !== 'string' || value.length > 160 || /[\u0000-\u001f]/.test(value))
      throw Error('Use a single line of up to 160 characters for each field.')
  }
  if (
    !r.name.trim() ||
    typeof r.chart !== 'boolean' ||
    !Array.isArray(r.folders) ||
    !r.files ||
    typeof r.files !== 'object' ||
    Array.isArray(r.files)
  )
    throw Error('Missing template name or inventory.')
  const files = Object.keys(r.files)
  if (
    files.length + r.folders.length > 150 ||
    !files.includes(r.root) ||
    !r.root.endsWith('.tex') ||
    r.root.includes('/')
  )
    throw Error('Select a root .tex file at the top level and use at most 150 paths.')
  const seen = new Set<string>()
  const add = (name: string, folder: boolean) => {
    if (
      typeof name !== 'string' ||
      (!validTemplatePath(name, folder) && name !== chartPath) ||
      seen.has(name.toLowerCase())
    )
      throw Error('Invalid or duplicate path. Check ' + name)
    const parent = name.slice(0, name.lastIndexOf('/'))
    if (name.includes('/') && !r.folders.includes(parent))
      throw Error('Create the folder ' + parent + ' first.')
    seen.add(name.toLowerCase())
  }
  for (const f of r.folders) add(f, true)
  let length = 0
  for (const f of files) {
    if (f === chartPath) throw Error('Images must be reviewed separately.')
    add(f, false)
    const text = r.files[f]
    if (typeof text !== 'string' || /[\0\r\uFFFD]/.test(text) || (length += text.length) > 500000)
      throw Error('Use clean text inputs up to 500,000 characters in total.')
  }
  if (r.chart) add(chartPath, false)
  if (r.opening !== null) {
    exact(r.opening, ['file', 'start', 'text'])
    const { file, start, text } = r.opening
    if (
      !files.includes(file) ||
      !Number.isInteger(start) ||
      start < 0 ||
      typeof text !== 'string' ||
      !text.length ||
      text.length > 10000 ||
      r.files[file].slice(start, start + text.length) !== text ||
      /<<|>>/.test(text)
    )
      throw Error('Select the opening passage again or clear the selection.')
  }
}

export function escapeField(s: string) {
  return s.replace(/[\\#$%&_{}~^]/g, (c) =>
    c === '\\'
      ? '\\textbackslash{}'
      : c === '~'
        ? '\\textasciitilde{}'
        : c === '^'
          ? '\\textasciicircum{}'
          : '\\' + c,
  )
}

export function instantiate(r: Recipe, name: string) {
  validateRecipe(r)
  const values: Record<string, string> = {
    title: r.title || reportTitle(name),
    author: r.author,
    date: r.date,
  }
  const expand = (s: string) =>
    s.replace(/<<([^<>]*)>>/g, (_, k: string) => {
      if (!Object.hasOwn(values, k)) throw Error('Unknown field <<' + k + '>>.')
      return escapeField(values[k])
    })
  const files = Object.fromEntries(
    Object.entries(r.files).map(([f, text]) => {
      const output = expand(text)
      if (/<<|>>/.test(output)) throw Error('Unresolved field in ' + f)
      return [f, output]
    }),
  )
  const opening = r.opening
    ? { ...r.opening, start: expand(r.files[r.opening.file].slice(0, r.opening.start)).length }
    : undefined
  if (
    opening &&
    files[opening.file].slice(opening.start, opening.start + opening.text.length) !== opening.text
  )
    throw Error('Choose a passage outside a template field.')
  return {
    root: r.root,
    files,
    folders: [...r.folders].sort((a, b) => a.length - b.length),
    assets: r.chart ? [chartPath] : [],
    opening,
  }
}
