import { diffLines } from 'diff'
import type { EditVerification, Files, PaperFocus } from '../src/bridge'

export type PageCheck = { page: number; contains: string[]; wholeWords?: boolean }
type Checks = { preserve: string[]; require: string[]; pdf?: PageCheck }
function object(value: unknown, allowed: string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((k) => allowed.includes(k))
  )
}
function strings(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > 8 ||
    !value.every((s) => typeof s === 'string' && s.trim() && s.length <= 160 && !s.includes('\0'))
  )
    throw Error('Supply 1–8 nonblank strings, up to 160 characters each, for each check.')
  return [...new Set<string>(value)]
}
export function readChecks(value: unknown): Checks {
  if (value === undefined) return { preserve: [], require: [] }
  if (!object(value, ['preserve', 'require', 'pdf'])) throw Error('Invalid edit checks.')
  const checks: Checks = {
    preserve: value.preserve === undefined ? [] : strings(value.preserve),
    require: value.require === undefined ? [] : strings(value.require),
  }
  if (value.pdf !== undefined) {
    const pdf = value.pdf
    if (
      !object(pdf, ['page', 'contains']) ||
      typeof pdf.page !== 'number' ||
      !Number.isSafeInteger(pdf.page) ||
      pdf.page < 1
    )
      throw Error('Use a one-based PDF page number.')
    checks.pdf = { page: pdf.page, contains: strings(pdf.contains) }
  }
  return checks
}
function occurrences(source: string, needle: string) {
  let count = 0
  for (let i = source.indexOf(needle); i >= 0; i = source.indexOf(needle, i + 1)) count++
  return count
}

// Project protections are independent of the model's optional assertions.
// Count per file, including overlapping matches and matches across an edit edge.
export function checkSource(
  before: Files,
  changes: Files,
  checks: Checks,
  protectedPhrases: string[],
) {
  const edited = Object.entries(changes)
  for (const [i, literal] of checks.require.entries()) {
    if (!edited.some(([, text]) => text.includes(literal)))
      return 'Required source text #' + (i + 1) + ' is absent from the edited files.'
  }
  for (const [i, literal] of checks.preserve.entries()) {
    if (!Object.values(before).some((s) => s.includes(literal)))
      return 'Preserve check #' + (i + 1) + ' did not match this source snapshot.'
  }
  for (const literal of new Set([...protectedPhrases, ...checks.preserve])) {
    if (!literal) throw Error('Invalid empty protection.')
    for (const [file, text] of edited) {
      const previous = occurrences(before[file], literal)
      const count = occurrences(text, literal)
      if (count !== previous && (previous > 0 || checks.preserve.includes(literal))) {
        const index = protectedPhrases.indexOf(literal)
        const rule =
          index >= 0
            ? 'Protected text #' + (index + 1)
            : 'Preserve check #' + (checks.preserve.indexOf(literal) + 1)
        return (
          rule +
          ' in ' +
          file +
          ' would change from ' +
          previous +
          ' to ' +
          count +
          ' occurrences. Narrow the edit.'
        )
      }
    }
  }
}

// On a one-page paper every printable line has a known target page. Use
// bounded line differences so changes need not form a single character run.
// Leave complex TeX, math and translations to an explicit page assertion.
export function proseCheck(
  before: Files,
  changes: Files,
  focus: PaperFocus,
): PageCheck | undefined {
  const names = Object.keys(changes)
  if (
    names.length !== 1 ||
    !focus.completePreview ||
    focus.pages !== 1 ||
    !/\.tex$/i.test(names[0])
  )
    return
  const a = before[names[0]],
    b = changes[names[0]]
  if (a.length + b.length > 128 * 1024) return
  const diff = diffLines(a, b, { maxEditLength: 32 })
  if (!diff) return
  const samples = new Set<string>()
  for (const chunk of diff) {
    if (!chunk.added) continue
    for (const line of chunk.value.split('\n')) {
      const raw = line.trim()
      if (!raw || raw.startsWith('%')) continue
      const printable = raw.replace(/\\\\$/, '').replaceAll('&', ' ').replace(/\s+/g, ' ').trim()
      if (
        !printable ||
        printable.length > 160 ||
        /[\\%{}$#_^~]|--|''/.test(printable) ||
        !/[\p{L}\p{N}]/u.test(printable) ||
        a.includes(raw)
      )
        return
      samples.add(printable)
      if (samples.size > 8) return
    }
  }
  if (samples.size) return { page: 1, contains: [...samples], wholeWords: true }
}

export function pageIssue(pdf: PageCheck, result: Record<string, unknown>): string | undefined {
  const norm = (s: string) => s.normalize('NFKC').replace(/\s+/gu, ' ').trim()
  if (result.page !== pdf.page || typeof result.text !== 'string') return 'Page text unavailable'
  const text = norm(result.text)
  const matched = pdf.contains.every((literal) => {
    const value = norm(literal)
    if (!pdf.wholeWords) return text.includes(value)
    for (let i = text.indexOf(value); i >= 0; i = text.indexOf(value, i + 1)) {
      const left = (text[i - 1] ?? ' ') + value[0]
      const right = value.at(-1)! + (text[i + value.length] ?? ' ')
      if (!/[\p{L}\p{N}]{2}/u.test(left) && !/[\p{L}\p{N}]{2}/u.test(right)) return true
    }
    return false
  })
  if (!matched)
    return result.truncated ? 'Page text incomplete' : 'Text not found on page ' + pdf.page
}

export function report(
  focus: PaperFocus,
  before: PaperFocus,
  page?: PageCheck,
  problem?: string,
): EditVerification {
  const revision = focus.revision
  if (focus.build === 'failed')
    return {
      revision,
      status: 'review',
      label: 'Check build log',
      detail: 'The full build failed. Your edit is still undoable.',
    }
  if (!focus.completePreview || focus.build !== 'resolved')
    return {
      revision,
      status: 'checking',
      label: 'Applied · checking PDF',
      detail: 'Source and quick compile passed. Waiting for the full PDF.',
    }
  const issues: string[] = []
  if (problem) issues.push(problem)
  if (focus.issues?.references) issues.push('Check references')
  if ((focus.issues?.overflows ?? 0) > (before.issues?.overflows ?? 0)) issues.push('Check layout')
  if (before.completePreview && before.pages && focus.pages && before.pages !== focus.pages)
    issues.push('Page count changed from ' + before.pages + ' to ' + focus.pages)
  if (issues.length)
    return {
      revision,
      status: 'review',
      label: issues[0],
      detail: issues.join('. ') + '. Review the draft or undo.',
    }
  if (page)
    return {
      revision,
      status: 'checked',
      label: 'PDF text matched',
      detail:
        'Source checks and full build passed. Expected text found on page ' +
        page.page +
        '. Layout and meaning need your judgment.',
    }
  return {
    revision,
    status: 'checked',
    label: 'Source & build checked',
    detail: 'Source checks and full build passed. No PDF text target was specified.',
  }
}
