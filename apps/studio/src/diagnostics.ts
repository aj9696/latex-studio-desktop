import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import {
  counters, incidents, emptyTotals, safeTotals, timing, limits,
  type Counter, type Incident, type Timing, type Totals, type Sharing,
  type DiagnosticReport, type DiagnosticView,
} from './diagnostic-schema.ts'

// Public ingestion identifiers only, supplied by the release build. No project,
// webview, preference file or runtime environment can choose a destination.
export type Destinations = { sentry?: string; posthog?: string; region?: string }
type Send = (url: string, init: RequestInit) => Promise<Pick<Response, 'ok'>>
const off = (): Sharing => ({ analytics: false, crashes: false })
const increment = <K extends string>(map: Partial<Record<K, number>>, key: K) => {
  map[key] = Math.min(1e9, (map[key] ?? 0) + 1)
}
export function routes(input: Destinations) {
  const match = /^https:\/\/([0-9a-f]{32})@(o\d+\.ingest(?:\.(?:us|de))?\.sentry\.io)\/(\d+)$/.exec(input.sentry ?? '')
  const region = input.region === 'eu' ? 'eu' : 'us'
  const token = /^phc_[a-zA-Z0-9_-]{16,128}$/.test(input.posthog ?? '') ? input.posthog : undefined
  return {
    analytics: token ? { token, url: 'https://' + region + '.i.posthog.com/i/v0/e/' } : null,
    crashes: match ? { url: 'https://' + match[2] + '/api/' + match[3] + '/envelope/', dsn: match[0] } : null,
  }
}

export class Diagnostics {
  private target: string
  private release: string
  private readonly endpoints: ReturnType<typeof routes>
  private readonly policy: string
  private readonly dnt: boolean
  private readonly send: Send
  private sharing = off()
  private failed = off()
  private local = true
  private firstRunPending = false
  private writable = true
  private running = true
  private totals = emptyTotals()
  private pending = emptyTotals()
  private abort = new AbortController()
  private reported = new Set<Incident>()
  private timer?: ReturnType<typeof setTimeout>
  private batch?: ReturnType<typeof setTimeout>

  constructor(profile: string, version: string, destinations: Destinations = {},
    send: Send = fetch, dnt = !!process.env.DO_NOT_TRACK && process.env.DO_NOT_TRACK !== '0') {
    this.release = /^\d+\.\d+\.\d+$/.test(version) ? version : 'development'
    this.target = join(profile, 'studio-diagnostics.json')
    this.send = send
    this.dnt = dnt
    this.endpoints = routes(destinations)
    this.policy = createHash('sha256').update(JSON.stringify(this.endpoints)).digest('hex')
    const canOffer = !dnt && !!(this.endpoints.analytics || this.endpoints.crashes)
    let interrupted = false
    try {
      const file = lstatSync(this.target)
      if (!file.isFile() || file.size > 16_384 || file.nlink !== 1) throw Error()
      const last = JSON.parse(readFileSync(this.target, 'utf8'))
      this.local = last.local === true
      if (this.local && last.version === this.release) {
        this.totals = safeTotals(last)
        interrupted = last.running === true
      }
      if (this.local && !dnt && last.policy === this.policy) {
        this.sharing.analytics = !!this.endpoints.analytics && last.analytics === true
        this.sharing.crashes = !!this.endpoints.crashes && last.crashes === true
        // Older records have no marker. A background save on first launch must
        // keep the choice open until the writer explicitly answers it.
        this.firstRunPending = canOffer && last.firstRunPending === true &&
          last.analytics === false && last.crashes === false
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.local = false
      else this.firstRunPending = canOffer && ![
        'Wave packet dynamics', 'last-project.dpapi', 'last-book.bin', 'templates.dpapi', 'tex-downloads.json',
      ].some(name => existsSync(join(profile, name)))
    }
    this.count('launch')
    if (interrupted) this.count('uncleanExit')
    this.persist()
  }
  private report(totals: Totals): DiagnosticReport {
    return { schema: 1, version: this.release, platform: 'windows',
      upperBoundsMs: [...limits, null], ...safeTotals(totals) }
  }
  view(): DiagnosticView {
    return {
      report: this.report(this.totals), local: this.local, sharing: { ...this.sharing },
      failed: { ...this.failed },
      configured: { analytics: !!this.endpoints.analytics, crashes: !!this.endpoints.crashes },
      showFirstRunChoice: this.firstRunPending && this.writable,
      writable: this.writable, doNotTrack: this.dnt,
    }
  }
  private persist() {
    clearTimeout(this.timer)
    this.timer = undefined
    const temp = this.target + '.' + randomUUID()
    try {
      const record = {
        ...this.report(this.totals), running: this.running && this.local, local: this.local,
        policy: this.policy, firstRunPending: this.firstRunPending, ...this.sharing,
      }
      writeFileSync(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 })
      renameSync(temp, this.target)
      this.writable = true
    } catch {
      this.writable = false
      this.sharing = off()
      this.resetPending()
      try { unlinkSync(temp) } catch {}
    }
  }
  private resetPending() {
    this.abort.abort()
    this.abort = new AbortController()
    this.failed = off()
    clearTimeout(this.batch)
    this.batch = undefined
    this.pending = emptyTotals()
  }
  private validateOption(option: keyof Sharing | 'local', value: boolean) {
    if (typeof value !== 'boolean' || !['local','analytics','crashes'].includes(option))
      throw Error('Invalid diagnostics setting.')
    if (option !== 'local' && value && (!this.local || this.dnt || !this.endpoints[option]))
      throw Error('Sharing is disabled for this build.')
  }
  setFirstRun({ analytics, crashes }: Sharing) {
    if (!this.firstRunPending || !this.writable) throw Error('Diagnostics choice is unavailable.')
    this.validateOption('analytics', analytics)
    this.validateOption('crashes', crashes)
    this.sharing = { analytics, crashes }
    this.firstRunPending = false
    this.resetPending()
    this.persist()
    if (!this.writable) this.firstRunPending = true
  }
  set(option: keyof Sharing | 'local', value: boolean) {
    this.validateOption(option, value)
    this.firstRunPending = false
    if (option === 'local') {
      this.local = value
      if (!value) {
        this.sharing = off()
        this.totals = emptyTotals()
      }
    } else {
      this.sharing[option] = value
    }
    this.resetPending()
    this.persist()
  }
  clear() {
    this.totals = emptyTotals()
    this.resetPending()
    this.persist()
  }
  private changed() {
    if (!this.timer) this.timer = setTimeout(() => this.persist(), 5000).unref()
    if (this.sharing.analytics && !this.batch)
      this.batch = setTimeout(() => void this.flush(), 300_000).unref()
  }
  count(name: Counter) {
    if (!this.running || !this.local || !counters.includes(name)) return
    increment(this.totals.counts, name)
    if (this.sharing.analytics) increment(this.pending.counts, name)
    this.changed()
  }
  measure(name: Timing, ms: number) {
    if (!this.running || !this.local) return
    timing(this.totals, name, ms)
    if (this.sharing.analytics) timing(this.pending, name, ms)
    this.changed()
  }
  private async transmit(channel: keyof Sharing, url: string, body: string, type: string) {
    const { signal } = this.abort
    let accepted = false
    try {
      const response = await this.send(url, {
        method: 'POST', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
        signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
        headers: { 'Content-Type': type }, body,
      })
      accepted = response.ok
    } catch { /* Never store response text, connection details or a retry queue. */ }
    if (!signal.aborted) this.failed[channel] = !accepted
  }
  async flush() {
    clearTimeout(this.batch)
    this.batch = undefined
    const target = this.endpoints.analytics
    if (!this.running || !target || !this.sharing.analytics) return
    const report = this.report(this.pending)
    this.pending = emptyTotals()
    if (!Object.keys(report.counts).length && !Object.keys(report.timings).length) return
    await this.transmit('analytics', target.url, JSON.stringify({
      api_key: target.token, event: 'studio_summary',
      properties: {
        distinct_id: randomUUID(), $process_person_profile: false, $geoip_disable: true,
        version: report.version, counts: report.counts, timings: report.timings, schema: 1,
      },
    }), 'application/json')
  }
  incident(name: Incident) {
    if (!this.running || !this.local || !incidents.includes(name)) return
    increment(this.totals.incidents, name)
    if (this.totals.incidents[name] === 1) this.persist()
    else this.changed()
    const target = this.endpoints.crashes
    if (!this.sharing.crashes || !target || this.reported.has(name)) return
    this.reported.add(name)
    const id = randomUUID().replaceAll('-', '')
    // Keep delivery probes out of real issue groups, including first-seen statistics.
    const probe = this.release === '0.0.0'
    const envelope = [
      { event_id: id, dsn: target.dsn }, { type: 'event' },
      { event_id: id, platform: 'other', level: 'error', release: this.release,
        environment: probe ? 'synthetic' : 'beta',
        message: probe ? 'Studio delivery test' : name,
        fingerprint: probe ? ['studio', 'delivery-test'] : ['studio', name] },
    ].map(v => JSON.stringify(v)).join('\n') + '\n'
    return this.transmit('crashes', target.url, envelope, 'application/x-sentry-envelope')
  }
  close() {
    if (!this.running) return
    this.running = false
    this.resetPending()
    this.persist()
  }
}
