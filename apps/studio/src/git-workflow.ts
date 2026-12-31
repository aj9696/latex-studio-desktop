import type { WorkRow, WorkState } from './git-local'

export function commitSubject(rows: WorkRow[], selected: string[]) {
  const chosen = new Set(selected)
  const files = rows.filter((row) => chosen.has(row.file))
  if (!files.length) return ''
  const verbs = new Set(
    files.map(({ stage, saved }) => {
      switch (stage || saved) {
        case 'New':
          return 'Add'
        case 'Deleted':
          return 'Remove'
        default:
          return 'Update'
      }
    }),
  )
  const verb = verbs.size === 1 ? [...verbs][0] : 'Update'
  const names = files.map((r) => r.file)
  if (names.length <= 2) {
    const subject = verb + ' ' + names.join(' and ')
    if (subject.length <= 72) return subject
    if (names.length === 1) return verb + ' …' + names[0].slice(-63)
  }
  const kind = names.every((n) => /\.(tex|ltx)$/i.test(n))
    ? 'LaTeX files'
    : names.every((n) => /\.(pdf|png|jpe?g|eps|svg)$/i.test(n))
      ? 'figures'
      : 'project files'
  return verb + ' ' + files.length + ' ' + kind
}

export function reconcileSelection(state: WorkState | undefined, selected: string[]) {
  if (!state) return []
  const wanted = new Set(selected)
  return state.rows
    .filter((row) => !row.blocked && (state.staged ? row.stage : wanted.has(row.file)))
    .map((row) => row.file)
}
