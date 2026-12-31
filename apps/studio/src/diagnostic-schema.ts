// These fixed names are the entire reporting vocabulary. No free-text event data.
export const counters = [
  'launch', 'uncleanExit', 'previewOk', 'previewFailed', 'fullOk', 'fullFailed',
  'packagesReady', 'packagesFailed', 'gitOpened', 'gitCommit', 'agentEdit',
  'agentRejected', 'agentUndo', 'exportPdf',
] as const
export const incidents = [
  'mainException', 'rendererCrash', 'rendererOutOfMemory', 'rendererUnresponsive',
  'rendererError', 'rendererRejection', 'gpuCrash', 'utilityCrash', 'agentViewCrash',
] as const
export const timings = ['firstPage', 'editToPage', 'fastBuild', 'fullBuild'] as const
export const limits = [100, 250, 400, 500, 750, 1000, 2000, 5000, 10000, 30000] as const
export type Counter = typeof counters[number]
export type Incident = typeof incidents[number]
export type Timing = typeof timings[number]
export type Totals = {
  counts: Partial<Record<Counter, number>>
  incidents: Partial<Record<Incident, number>>
  timings: Partial<Record<Timing, number[]>>
}
export type DiagnosticReport = Totals & {
  schema: 1
  version: string
  platform: 'windows'
  upperBoundsMs: readonly (number | null)[]
}
export type Sharing = { analytics: boolean; crashes: boolean }
export type DiagnosticView = {
  report: DiagnosticReport
  sharing: Sharing
  failed: Sharing
  configured: Sharing
  local: boolean
  doNotTrack: boolean
  showFirstRunChoice: boolean
  writable: boolean
  exported?: boolean
}
export type DiagnosticAction = 'view' | 'export' | 'clear'
  | { option: keyof Sharing | 'local'; value: boolean }
  | ({ option: 'firstRun' } & Sharing)
export type RendererSignal = 'rendererError' | 'rendererRejection' | 'firstPage' | 'editToPage'
  | 'agentUndo' | 'gitOpened'
export const emptyTotals = (): Totals => ({ counts: {}, incidents: {}, timings: {} })
const valid = (count: unknown) => Number.isSafeInteger(count) && Number(count) > 0 && Number(count) <= 1e9
export function safeTotals(input: unknown): Totals {
  const clean = emptyTotals()
  const data = input as Totals | undefined
  for (const name of counters) {
    const n = data?.counts?.[name]
    if (valid(n)) clean.counts[name] = n
  }
  for (const name of incidents) {
    const n = data?.incidents?.[name]
    if (valid(n)) clean.incidents[name] = n
  }
  for (const name of timings) {
    const bins = data?.timings?.[name]
    if (Array.isArray(bins) && bins.length === limits.length + 1)
      clean.timings[name] = Array.from(bins, n => valid(n) ? n : 0)
  }
  return clean
}
export function timing(totals: Totals, name: Timing, ms: number) {
  if (!timings.includes(name) || !Number.isFinite(ms) || ms < 0) return
  const row = totals.timings[name] ??= Array(limits.length + 1).fill(0)
  const i = limits.findIndex(limit => ms <= limit)
  row[i < 0 ? limits.length : i]++
}
export function percentile(bins: number[] | undefined, p: number) {
  if (!bins) return '—'
  const sum = bins.reduce((a, b) => a + b, 0)
  if (!sum) return '—'
  let target = Math.ceil(sum * p)
  for (let i = 0; i < limits.length; i++) {
    target -= bins[i]
    if (target <= 0) return '≤ ' + (limits[i] >= 1000 ? limits[i] / 1000 + ' s' : limits[i] + ' ms')
  }
  return '> 30 s'
}

