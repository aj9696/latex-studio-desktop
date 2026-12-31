import type { Result } from './bridge'

export function invalidProjectName(name: string, kind: 'project' | 'folder' | 'file' = 'project') {
  if (!name.trim()) return 'Enter a ' + kind + ' name.'
  if (name.length > 120) return 'Choose a shorter ' + kind + ' name.'
  if (
    name !== name.trim() ||
    name.startsWith('.') ||
    name.endsWith('.') ||
    /[<>:"/\\|?*\u0000-\u001F]/.test(name) ||
    /^(con|prn|nul|aux|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(name)
  )
    return (
      'Choose a valid ' +
      (kind === 'file' ? 'file' : 'folder') +
      ' name without paths or reserved characters.'
    )
  return ''
}

export function sourceName(input: string) {
  const issue = invalidProjectName(input, 'file')
  if (issue) throw Error(issue)
  const name = input.includes('.') ? input : input + '.tex'
  if (!/\.(tex|bib|sty)$/i.test(name)) throw Error('Use .tex, .bib or .sty.')
  return name
}

// A fast pass may span the whole paper but still lack updated references.
export function completePdf(data?: Result): data is Result & { pdf: Uint8Array } {
  return !!(
    data?.ok &&
    data.pdf?.length &&
    data.mode === 'full' &&
    !data.opening &&
    !data.restored &&
    !data.chapter &&
    !data.focus &&
    !data.pageOffset &&
    !data.diagnostics.some((d) => d.severity === 'error' || /undefined|rerun/i.test(d.message))
  )
}
