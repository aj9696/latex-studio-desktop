import { personal, validateRecipe, type Recipe } from './template-model.ts'

export function setSource(r: Recipe, file: string, text: string) {
  const op = r.opening
  // Don't silently retarget to another occurrence after edits.
  const opening =
    op?.file === file && text.slice(op.start, op.start + op.text.length) !== op.text ? null : op
  return { ...r, opening, files: { ...r.files, [file]: text } }
}

export function appendSource(body: string, extra: string) {
  const before = body.search(/\\(?:end\{document\}|bibliographystyle\{)/)
  return before < 0
    ? body.trimEnd() + '\n' + extra + '\n'
    : body.slice(0, before) + extra + '\n' + body.slice(before)
}

export function insertItem(
  r: Recipe,
  kind: 'file' | 'section' | 'folder' | 'chart' | 'bibliography',
  name: string,
) {
  const copy = structuredClone(r),
    source = copy.files
  const report = personal('report')
  const file =
    kind === 'chart' ? 'sections/results.tex' : kind === 'bibliography' ? 'references.bib' : name
  if (Object.hasOwn(source, file) || copy.folders.includes(file)) throw Error('Choose a new path.')
  if (kind === 'folder') copy.folders.push(file)
  else {
    const parts = file.split('/').slice(0, -1)
    for (let i = 1; i <= parts.length; i++) {
      const folder = parts.slice(0, i).join('/')
      if (!copy.folders.includes(folder)) copy.folders.push(folder)
    }

    const before = source[copy.root]
    if (kind === 'chart') {
      copy.chart = true
      if (!copy.folders.includes('figures')) copy.folders.push('figures')
      const head = before.includes('{graphicx}')
        ? before
        : before.replace('\\begin{document}', '\\usepackage{graphicx}\n\\begin{document}')
      source[file] = report.files[file]
      source[copy.root] = appendSource(head, '\\input{sections/results}')
    } else if (kind === 'bibliography') {
      source[file] = report.files[file]
      source[copy.root] = appendSource(
        before,
        'Illustrative data~\\cite{flow-demo}.\n\\bibliographystyle{plain}\n\\bibliography{references}',
      )
    } else if (kind === 'section') {
      if (!file.endsWith('.tex')) throw Error('Use a .tex path for a section.')
      source[file] = '\\section{New section}\nWrite your paragraph here.\n'
      source[copy.root] = appendSource(before, '\\input{' + file.slice(0, -4) + '}')
    } else source[file] = ''
  }
  const result = setSource(copy, copy.root, source[copy.root])
  validateRecipe(result)
  return { recipe: result, file: kind === 'folder' ? r.root : file }
}

export function omitItem(r: Recipe, file: string) {
  if (file === r.root) throw Error('Choose another root first.')
  if (r.folders.includes(file)) {
    if (
      [...Object.keys(r.files), ...r.folders, ...(r.chart ? ['figures/flow.png'] : [])].some((f) =>
        f.startsWith(file + '/'),
      )
    )
      throw Error('Remove the contents of this folder first.')
    return { ...r, folders: r.folders.filter((f) => f !== file) }
  }
  let next = structuredClone(r)
  delete next.files[file]
  if (next.opening?.file === file) next.opening = null
  for (const [f, body] of Object.entries(next.files)) {
    const text = body
      .split('\n')
      .filter(
        (line) =>
          !['\\input{' + file + '}', '\\input{' + file.replace(/\.tex$/, '') + '}'].includes(
            line.trim(),
          ),
      )
      .join('\n')
    next = setSource(next, f, text)
  }
  if (!Object.values(next.files).some((body) => body.includes('figures/flow'))) next.chart = false
  return next
}
