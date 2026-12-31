import type { Result, Files } from './bridge'
import { completePdf } from './file-actions.ts'

export type Finding = {
  title: string
  state: 'Passed' | 'Issue' | 'Skipped' | 'Stale' | 'Incomplete'
  detail: string
  file?: string
  line?: number
}
export type Evidence = { main: string; revision: number; at: number; findings: Finding[] }
type Diagnostic = Result['diagnostics'][number]

function citation(d: Diagnostic, files: Files): Finding {
  const key = d.message.match(/citation\s+[\x60'"]([^'"\x60]+)/i)?.[1]
  const hints: { file: string; line: number }[] = []
  if (key)
    for (const [file, text] of Object.entries(files)) {
      if (!/\.(?:tex|latex|ltx)$/i.test(file)) continue
      const rows = text.split('\n')
      for (let i = 0; i < rows.length; i++)
        for (const match of rows[i]
          .split(/(?<!\\)%/)[0]
          .matchAll(/\\\w*cite\w*\*?(?:\s*\[[^\]]*\])*\s*\{([^{}]+)\}/gi))
          if (match[1].split(',').some((k) => k.trim() === key)) hints.push({ file, line: i + 1 })
    }
  const target = hints.find((p) => p.file === d.file && p.line === d.line) || hints[0] || d
  return {
    title: key ? 'Citation “' + key + '”' : 'Citation',
    state: 'Issue',
    detail: d.message,
    file: target.file,
    line: target.line,
  }
}

// Capture only deterministic, bounded evidence. A reviewer's reply has no
// capability to update the status of a compiler or source check.
export function runChecks(
  main: string,
  files: Files,
  result: Result,
  revision: number,
  at = Date.now(),
): Evidence {
  const findings: Finding[] = []
  const err = result.diagnostics.find((d) => d.severity === 'error')
  const full =
    result.mode === 'full' &&
    !result.opening &&
    !result.focus &&
    !result.chapter &&
    !result.restored &&
    !result.pageOffset
  const built = full && result.ok && !!result.pdf?.length && !err
  if (!built) {
    findings.push(
      err || !result.ok
        ? {
            title: full ? 'Full build' : 'Preview build',
            state: 'Issue',
            detail: err?.message || 'Typesetting failed.',
            file: err?.file,
            line: err?.line,
          }
        : {
            title: 'Full build',
            state: 'Incomplete',
            detail: 'Only a preliminary PDF is available.',
          },
    )
  } else
    findings.push({
      title: 'Full build',
      state: 'Passed',
      detail: 'latexmk produced a PDF in ' + result.durationMs + ' ms.',
    })
  const cites = result.diagnostics.filter(
    (d) => /citations?\b/i.test(d.message) && /undefined|not found|missing/i.test(d.message),
  )
  if (cites.length)
    for (const warning of cites.slice(0, 40)) findings.push(citation(warning, files))
  else
    findings.push(
      built
        ? {
            title: 'Citation warnings',
            state: 'Passed',
            detail: 'No missing citations reported by the compiler.',
          }
        : {
            title: 'Citation warnings',
            state: 'Skipped',
            detail: 'A successful full build is needed.',
          },
    )
  const flags = result.diagnostics.filter(
    (d) => !cites.includes(d) && /rerun|undefined/i.test(d.message) && d.severity === 'warning',
  )
  if (flags.length)
    for (const d of flags.slice(0, 40))
      findings.push({
        title: 'References',
        state: 'Issue',
        detail: d.message,
        file: d.line > 1 || /on input line\s+1\b/i.test(d.message) ? d.file : undefined,
        line: d.line,
      })
  if (cites.length > 40 || flags.length > 40)
    findings.push({
      title: 'Further warnings',
      state: 'Incomplete',
      detail: 'Open Build log for the remaining diagnostics.',
    })
  findings.push(
    built
      ? {
          title: 'Export readiness',
          state: completePdf(result) ? 'Passed' : 'Issue',
          detail: completePdf(result)
            ? 'Full PDF available for export.'
            : 'Resolve reference warnings before export.',
        }
      : {
          title: 'Export readiness',
          state: 'Skipped',
          detail: 'A successful full build is needed.',
        },
  )
  return { main, revision, at, findings }
}
export function checkRows(
  snapshot: Evidence | undefined,
  revision: number,
  comparison?: Finding,
): Finding[] {
  const rows: Finding[] = snapshot
    ? snapshot.findings
    : [{ title: 'Full build', state: 'Incomplete', detail: 'Waiting for the compiler.' }]
  return [
    ...rows,
    comparison ?? {
      title: 'Figure comparison',
      state: 'Skipped',
      detail: 'No comparison image selected. Choose a project checkpoint to compare file bytes.',
    },
  ].map((r) =>
    snapshot && snapshot.revision !== revision && r.state !== 'Skipped'
      ? { ...r, state: 'Stale', detail: 'Source changed. Previous result · ' + r.detail }
      : r,
  )
}
