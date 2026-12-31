/** Only one compiler call is active per live workspace. A new revision replaces pending work. */
export class BuildQueue {
  private busy = false
  private pending?: { revision: number; mode: 'fast' | 'full' }
  private fast?: ReturnType<typeof setTimeout>
  private idle?: ReturnType<typeof setTimeout>
  private started = 0
  revision = 0
  constructor(private run: (revision: number, mode: 'fast' | 'full') => Promise<void>) {}
  change(first = false, focus = false, shortPaper = false) {
    this.cancelTimers()
    this.pending = undefined
    const rev = ++this.revision
    // Isolated keystrokes get a shorter delay. Coalesce a typing burst for longer.
    // Give the editor one frame on small, already displayed papers. Keep
    // the burst delay and avoid speculative work on unknown or long jobs.
    const now = performance.now()
    const gap = now - this.started
    // After very fast input, wait at least two intervals for more text.
    // Slower typing keeps the existing coalescing window.
    const burst = shortPaper ? Math.max(55, Math.min(110, gap * 2)) : 110
    const delay = gap > 600 ? (shortPaper ? 16 : 55) : burst
    this.started = now
    this.fast = setTimeout(() => this.enqueue(rev, 'fast'), first ? 0 : delay)
    this.idle = setTimeout(() => this.enqueue(rev, 'full'), focus ? 5000 : shortPaper ? 850 : 1350)
    return rev
  }
  // The verified edit already supplied the quick PDF. On short articles
  // resolve references after the viewer gets a chance to paint. A new edit
  // still supersedes this timer, and chapter views retain the long idle.
  previewReady(revision: number, shortPaper = false) {
    if (revision !== this.revision) return
    clearTimeout(this.fast)
    if (shortPaper) {
      clearTimeout(this.idle)
      // Give the verified preview a few frames before resolving references.
      // Only accepted edits use this path. Typing keeps the normal debounce.
      this.idle = setTimeout(() => this.enqueue(revision, 'full'), 60)
    }
  }
  full() {
    this.cancelTimers()
    this.enqueue(this.revision, 'full')
  }
  resolved(revision: number) {
    if (revision !== this.revision) return
    this.cancelTimers()
    this.pending = undefined
  }
  restored() {
    if (this.pending) return
    clearTimeout(this.idle)
    const rev = this.revision
    this.idle = setTimeout(() => this.enqueue(rev, 'full'), 8000)
  }
  elapsed() {
    return Math.round(performance.now() - this.started)
  }
  private cancelTimers() {
    clearTimeout(this.fast)
    clearTimeout(this.idle)
  }
  private enqueue(revision: number, mode: 'fast' | 'full') {
    if (revision !== this.revision) return
    this.pending = { revision, mode }
    void this.drain()
  }
  private async drain() {
    if (this.busy) return
    this.busy = true
    try {
      while (this.pending) {
        const job = this.pending
        this.pending = undefined
        await this.run(job.revision, job.mode)
      }
    } finally {
      this.busy = false
    }
  }
}
