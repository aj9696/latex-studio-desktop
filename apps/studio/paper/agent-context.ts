import { bundledFiles, packagesFor } from '../src/tex-packages.ts'
import { join, relative } from 'node:path'
import { createServer, type Server } from 'node:net'
import { createHash, randomUUID } from 'node:crypto'
import { LatexIndex } from './latex-index.ts'
import { agentGit } from './agent-git.ts'
import { documentTool, prepareEdits } from './document-tools.ts'
import { Compiler } from '../src/compiler.ts'
import { TrialProof } from './trial-proof.ts'
import {
  checkSource,
  pageIssue,
  proseCheck,
  readChecks,
  report,
  type PageCheck,
} from './verification.ts'
import type {
  Files,
  Project,
  PaperFocus,
  EditVerification,
  ProjectMemory,
  Request as TrialRequest,
} from '../src/bridge'
import type { PaperStage, StageView } from './staging.ts'

export async function installedPackages(tools: string) {
  const files = await bundledFiles(join(tools, 'TinyTeX'))
  return [...files].filter(f => f.endsWith('.sty')).map(f => f.slice(0, -4)).sort()
}
const packageManager = (tools: string) => packagesFor(join(tools, 'TinyTeX', 'bin', 'windows'))
type Frame = {
  project: Project
  files: Files
  focus: PaperFocus
  stage: StageView
  memory?: ProjectMemory
}
type Receipt = {
  project: string
  root: string
  memory: string
  before: PaperFocus
  after?: Files
  page?: PageCheck
  snapshot?: string
  reading?: boolean
  result?: EditVerification
}

type Request = {
  cwd: string
  id: string
  text?: string
  preflight?: boolean
  edit: boolean
  threadId?: string
  authorize?: () => Promise<boolean>
  tool?: string
  args?: Record<string, unknown>
}
type ToolReply = Record<string, unknown> & { ok: boolean }
type Response = { paper?: string; blocked?: 'conflict' | 'failed' } | ToolReply
type PageReader = (
  project: string,
  revision: number,
  page: number,
  image: boolean,
) => Promise<Record<string, unknown>>
const normalize = (s: string) => s.replaceAll('/', '\\').toLowerCase()
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const pending = (f: Frame) => !!f.stage.figures || Object.keys(f.stage.changes).length > 0
const blocked = (f: Frame) => !!(f.stage.unsupported.length || f.stage.conflicts.length)
const memoryOf = (f: Frame) =>
  f.memory?.notes || f.memory?.protectedPhrases.length ? f.memory : undefined
const memoryKey = (f: Frame) =>
  memoryOf(f)
    ? '-' + createHash('sha256').update(JSON.stringify(f.memory)).digest('hex').slice(0, 16)
    : ''
const snapshot = (f: Frame) => f.focus.revision + '-' + f.stage.token.slice(0, 16) + memoryKey(f)
const safe = (s: string) =>
  /[a-z]:[\\/]|\\\\|\/(?:Users|home|var|tmp)\//i.test(s) ? 'See Studio build log' : s.slice(0, 400)
function diagnostics(frame: Frame) {
  const problem =
    frame.focus.trialError?.token === frame.stage.token ? frame.focus.trialError : frame.focus.error
  return problem
    ? [
        {
          file: Object.hasOwn(frame.files, problem.file) ? problem.file : frame.project.main,
          line: problem.line,
          message: safe(problem.message),
        },
      ]
    : []
}
const retryable = (f: Frame) =>
  pending(f) && f.focus.trialError?.token === f.stage.token && !f.stage.figures
const state = (f: Frame) =>
  blocked(f) ? 'blocked' : retryable(f) ? 'failed' : pending(f) ? 'pending' : f.focus.build
const sourceView = (f: Frame) => ({ ...f.files, ...f.stage.changes })
const stale = () =>
  ({
    ok: false,
    status: 'stale',
    error: 'The paper changed. Read the current source and reapply only what is still needed.',
  }) as const

// The model chooses a tool. Chat text never authorizes or dispatches an edit.
export class ContextEngine {
  private readonly index = new LatexIndex()
  private readonly packages: Promise<string[]>
  private current?: Frame
  private readonly trial = new TrialProof()
  private receipt?: Receipt
  private editing = false
  private processed = new Set<string>()
  constructor(
    private stage: PaperStage,
    private tools: string,
    private readonly published?: (projectId: string) => void,
    private readonly inspectPage?: PageReader,
  ) {
    this.packages = installedPackages(tools)
  }
  update(frame?: Frame) {
    this.current = frame
    this.trial.update(frame, frame ? memoryKey(frame) : '')
    if (frame) this.advance(frame)
  }

  takeTrial(project: Project, request: TrialRequest) {
    return this.trial.take(project, request, this.stage, () => this.current)
  }

  updateMemory(projectId: string, memory: ProjectMemory) {
    if (this.current?.project.id === projectId) this.update({ ...this.current, memory })
  }

  verification(): EditVerification | undefined {
    const f = this.current,
      r = this.receipt
    if (f && r && !pending(f) && !blocked(f) && r.snapshot === snapshot(f)) return r.result
  }

  // Binding requires a new editor revision and the exact staged sources. The
  // short focus-less sync during import is not itself an acknowledgement.
  private advance(f: Frame) {
    const r = this.receipt
    if (!r) return
    if (
      r.root !== f.stage.root ||
      r.project !== f.project.id ||
      memoryKey(f) !== r.memory ||
      (r.snapshot && r.snapshot !== snapshot(f)) ||
      blocked(f)
    ) {
      this.receipt = undefined
      return
    }
    if (pending(f) || f.focus.revision <= r.before.revision) return
    if (r.after) {
      if (
        Object.keys(r.after).length !== Object.keys(f.files).length ||
        !Object.entries(r.after).every(([n, text]) => f.files[n] === text)
      ) {
        this.receipt = undefined
        return
      }
      r.after = undefined
      r.snapshot = snapshot(f)
    }
    if (f.focus.build === 'failed') {
      r.result = report(f.focus, r.before)
      return
    }
    if (
      r.reading ||
      (r.result &&
        r.result.status !== 'checking' &&
        f.focus.build === 'resolved' &&
        f.focus.completePreview)
    )
      return
    const page = r.page
    if (!page || f.focus.build !== 'resolved' || !f.focus.completePreview) {
      r.result = report(f.focus, r.before)
      return
    }
    r.result = report({ ...f.focus, build: 'quick' }, r.before)
    r.reading = true
    void this.verifyPage(f, r, page)
  }

  private async verifyPage(f: Frame, r: Receipt, page: PageCheck) {
    let problem: string | undefined
    try {
      if (!this.inspectPage || page.page > (f.focus.pages ?? 0)) problem = 'Page unavailable'
      else
        problem = pageIssue(
          page,
          await this.inspectPage(f.project.id, f.focus.revision, page.page, false),
        )
    } catch {
      problem = 'Page text unavailable'
    }
    r.reading = false
    const now = this.current
    if (
      this.receipt !== r ||
      !now ||
      snapshot(now) !== r.snapshot ||
      pending(now) ||
      blocked(now) ||
      !now.focus.completePreview ||
      now.focus.build !== 'resolved'
    )
      return
    r.result = report(now.focus, r.before, page, problem)
    this.published?.(now.project.id)
  }

  // A clean editor alone is insufficient. Check the actual staged bytes against
  // the same rendered revision, even when a filesystem event is still in flight.
  private async status(
    root: string,
    connected: () => boolean,
    ms: number,
    settle = false,
  ): Promise<ToolReply> {
    const stop = Date.now() + ms
    let notified = false
    while (connected() && Date.now() < stop) {
      const f = this.current
      if (f && f.stage.root !== root) return { ok: false, status: 'unavailable' }
      if (f) {
        const phase = state(f)
        const info = { snapshot: snapshot(f), revision: f.focus.revision }
        if (phase === 'blocked')
          return {
            ok: false,
            status: 'blocked',
            ...info,
            error: 'Check conflicts and unsupported files in Studio.',
          }
        if (phase === 'failed')
          return {
            ok: false,
            status: 'failed',
            ...info,
            diagnostics: diagnostics(f),
            error: retryable(f)
              ? 'A private change failed. Resolve it in Studio before another native edit.'
              : 'Repair the indicated source and compile again.',
          }
        if (
          f.focus.ready &&
          (phase === 'resolved' || phase === 'quick') &&
          (!settle || phase === 'resolved' || Date.now() + 250 >= stop)
        ) {
          try {
            await this.stage.accept(f.project, f.files, f.stage.token)
            if (this.current === f && connected()) {
              const verification = this.verification()
              if (settle && verification?.status === 'checking' && Date.now() + 200 < stop) {
                await delay(40)
                continue
              }
              return {
                ok: true,
                ...info,
                status: 'rendered',
                build: phase,
                complete: !!f.focus.completePreview,
                pages: f.focus.pages,
                diagnostics: f.focus.warnings ?? [],
                ...(verification && { verification }),
              }
            }
          } catch {
            if (!notified && this.current === f && connected()) {
              notified = true
              this.published?.(f.project.id)
            }
          }
        }
      }
      await delay(50)
    }
    return {
      ok: false,
      status: 'pending',
      error: 'Rendering has not been confirmed. Check latex_compile before claiming success.',
    }
  }
  async previewStatus(root: string, connected: () => boolean) {
    const result = await this.status(root, connected, 4200)
    const d = (
      result.diagnostics as Array<{ file: string; line: number; message: string }> | undefined
    )?.[0]
    if (result.status === 'failed' && d) return 'failed ' + JSON.stringify(d)
    return String(result.status)
  }

  async query(root: string, req: Request, connected = () => true): Promise<Response | undefined> {
    const frame = this.current
    if (
      !frame ||
      frame.stage.root !== root ||
      normalize(req.cwd) !== normalize(root) ||
      !req.id ||
      !connected()
    )
      return
    if (req.tool) {
      try {
        return await this.tool(frame, req, connected)
      } catch (e) {
        return {
          ok: false,
          status: 'rejected',
          error: safe(e instanceof Error ? e.message : 'Check the current paper.'),
        }
      }
    }
    const block = blocked(frame)
      ? ('conflict' as const)
      : retryable(frame)
        ? ('failed' as const)
        : undefined
    const gate = block ? { blocked: block } : {}
    if (req.preflight === true) return gate
    const f = frame.focus,
      p = frame.project
    const available = await this.packages
    if (
      !connected() ||
      this.current?.stage.root !== root ||
      snapshot(this.current) !== snapshot(frame)
    )
      return
    const parsed = JSON.parse(
      this.index.describe({
        files: sourceView(frame),
        main: p.main,
        assets: p.assets,
        active: f.active,
        line: f.line,
        page: f.page,
        selection: f.selection,
      }),
    )
    const context = {
      snapshot: snapshot(frame),
      revision: f.revision,
      projectMemory: memoryOf(frame),
      source: parsed,
      toolchain: {
        engine: 'pdfLaTeX',
        resolver: 'latexmk',
        dependencies: packageManager(this.tools)?.state.enabled
          ? 'Use available classes, styles and fonts directly. Studio provisions supported packages automatically. Check uncertain filenames with latex_packages.'
          : 'Use installed classes and packages. Check uncertain filenames with latex_packages.',
        availablePackages: available.filter((n) =>
          [
            'geometry',
            'graphicx',
            'amsmath',
            'xcolor',
            'hyperref',
            'tikz',
            'booktabs',
            'biblatex',
            'caption',
            'fancyhdr',
            'draftwatermark',
          ].includes(n),
        ),
      },
      build: state(frame),
      pages: f.pages,
      diagnostics: diagnostics(frame),
      pendingFiles: Object.keys(frame.stage.changes).slice(0, 12),
    }
    // Keep project constraints and the snapshot even with long escaped paths.
    let paper = JSON.stringify(context)
    if (paper.length > 12000) {
      paper = JSON.stringify({ ...context, pendingFiles: [], diagnostics: [], partial: true })
      if (paper.length > 12000)
        paper = JSON.stringify({
          ...context,
          pendingFiles: [],
          diagnostics: [],
          source: { partial: true },
          partial: true,
        })
    }
    return { ...gate, paper }
  }

  private async tool(f: Frame, r: Request, connected: () => boolean): Promise<ToolReply> {
    const args = r.args ?? {}
    const root = f.stage.root
    const id = snapshot(f)
    const same = () =>
      connected() &&
      this.current?.project.id === f.project.id &&
      this.current.stage.root === root &&
      snapshot(this.current) === id
    if (!same()) return stale()
    if (r.tool === 'latex_git') {
      if (r.edit || !r.threadId || Object.keys(args).length)
        throw Error('Git status requires an active read-only request without arguments.')
      const info = await agentGit(f.project, f.files)
      if (!same()) return stale()
      return { ...info, snapshot: id, workingCopyPending: pending(f) || blocked(f) }
    }
    if (r.tool === 'latex_compile') return this.status(root, connected, 10500, true)
    if (r.tool === 'latex_packages') {
      const names = args.names
      if (
        !Array.isArray(names) ||
        !names.length ||
        names.length > 48 ||
        !names.every((n) => typeof n === 'string' && /^[a-z0-9_.+-]{1,100}$/i.test(n))
      )
        throw Error('Use 1 to 48 package names.')
      const manager = packageManager(this.tools)
      if (manager) {
        const info = await manager.describe(names, Object.keys(sourceView(f)))
        if (!same()) return stale()
        return { ok: true, snapshot: id, ...info }
      }
      const catalog = await this.packages
      return {
        ok: true,
        snapshot: id,
        installed: Object.fromEntries(
          names.map((name) => [name, catalog.includes(name.replace(/\.sty$/i, ''))]),
        ),
      }
    }
    if (r.tool === 'latex_preview') {
      const page = args.page ?? f.focus.page ?? 1
      if (typeof page !== 'number' || !Number.isSafeInteger(page) || page <= 0 || !this.inspectPage)
        throw Error('Specify a valid one-based page.')
      const report = await this.status(root, connected, 3500)
      if (!report.ok) return report
      if (!same()) return stale()
      if (!report.complete)
        return {
          ok: false,
          status: 'pending',
          error: 'Only a partial PDF is available. Wait until the whole document is rendered.',
        }
      const result = await this.inspectPage(
        f.project.id,
        f.focus.revision,
        page,
        args.image === true,
      )
      if (!same()) return stale()
      await this.stage.accept(f.project, f.files, f.stage.token)
      return same() ? { ...report, ...result } : stale()
    }
    if (blocked(f))
      return { ok: false, status: 'blocked', error: 'Resolve pending conflicts in Studio first.' }
    const files = sourceView(f)
    if (['latex_outline', 'latex_read', 'latex_search'].includes(r.tool!)) {
      const data = documentTool(
        r.tool!.slice(6),
        args,
        files,
        f.project.main,
        f.project.assets,
      ) as Record<string, unknown>
      return { ok: true, snapshot: id, build: state(f), ...data }
    }
    if (r.tool !== 'latex_edit') throw Error('Unknown document tool.')
    if (!r.edit || !r.threadId || !r.authorize)
      throw Error('This turn has no document edit permission.')
    if (args.snapshot !== id) return stale()
    if (!f.focus.ready && !this.editing && !pending(f)) {
      // A just-dismissed dialog may have left a not-ready frame in flight.
      // Wait for a fresh acknowledgement only while the snapshot is identical.
      for (let i = 0; i < 10 && same() && !this.current?.focus.ready; i++) await delay(30)
      if (!same()) return stale()
    }
    if (
      !this.current?.focus.ready ||
      this.editing ||
      pending(f) ||
      pending(this.current) ||
      blocked(this.current)
    )
      throw Error('A review or another edit is pending. Check the working copy first.')
    if (this.processed.has(r.id))
      throw Error('This edit was already attempted. Read the current state.')
    const checks = readChecks(args.checks)
    let changes: Files
    try {
      changes = prepareEdits(args, files)
    } catch (error) {
      return {
        ok: false,
        status: 'invalid_edit',
        changed: false,
        snapshot: id,
        error: safe(error instanceof Error ? error.message : 'Check the source anchors.'),
      }
    }
    const failed = checkSource(files, changes, checks, f.memory?.protectedPhrases ?? [])
    if (failed)
      return { ok: false, status: 'check_failed', changed: false, snapshot: id, error: failed }
    this.processed.add(r.id)
    if (this.processed.size > 256) this.processed.delete(this.processed.values().next().value!)
    this.editing = true
    try {
      return await this.apply(
        f,
        changes,
        () => same() && !!this.current?.focus.ready,
        connected,
        r.authorize,
        checks.pdf ?? proseCheck(files, changes, f.focus),
      )
    } finally {
      this.editing = false
    }
  }

  private async apply(
    f: Frame,
    changes: Files,
    current: () => boolean,
    connected: () => boolean,
    authorize: () => Promise<boolean>,
    page?: PageCheck,
  ): Promise<ToolReply> {
    const { project: p, files, stage, focus } = f
    const before = sourceView(f)
    const after = { ...before, ...changes }
    const compiler = new Compiler(this.tools, true)
    const started = Date.now()
    let allowance = 12600
    const expired = () => Date.now() - started >= allowance
    const valid = () => current() && !expired()
    const timeout = () => ({
      ok: false,
      changed: false,
      status: 'timeout',
      snapshot: snapshot(f),
      error:
        'The draft took too long to verify. No changes were published. Do not repeat this edit automatically.',
    })
    const watchdog = setInterval(() => {
      if (!valid()) compiler.cancel()
    }, 75)
    try {
      if (!valid()) return stale()
      const proof = await compiler
        .build({
          root: p.root,
          main: p.main,
          buffers: new Map(Object.entries(after)),
          assetBuffers: this.stage.buffers(p, p.figureEdits),
          mode: 'fast',
          resolvePackages: true,
          onPackages: () => { allowance = 57_600 },
        })
        .catch((e) => {
          if (!valid()) return undefined
          throw e
        })
      if (expired()) return timeout()
      if (!proof || !current()) return stale()
      if (!proof.ok || !proof.pdf) {
        return {
          ok: false,
          status: 'failed',
          changed: false,
          snapshot: snapshot(f),
          error:
            'Proposed source did not compile. Nothing was published. Correct the edit against the original text and retry.',
          diagnostics: proof.diagnostics.slice(0, 8).map((d) => {
            const name = relative(p.root, d.file).replaceAll('\\', '/')
            return {
              file: Object.hasOwn(after, name) ? name : p.main,
              line: d.line,
              severity: d.severity,
              message: safe(d.message),
            }
          }),
        }
      }
      await this.stage.edit(p, files, stage.token, changes, valid, authorize)
      if (compiler.bufferedInputsOnly) {
        this.trial.publish(f, changes, memoryKey(f), proof)
        this.trial.update(this.current, this.current ? memoryKey(this.current) : '')
      }
      this.receipt = {
        project: p.id,
        root: stage.root,
        memory: memoryKey(f),
        before: focus,
        after,
        page,
      }
      if (this.current) this.advance(this.current)
    } finally {
      clearInterval(watchdog)
      await compiler.dispose().catch(() => {})
    }
    this.published?.(p.id)
    const edited = Object.keys(changes)
    const until = Math.min(started + allowance + 2800, Date.now() + 5800)
    while (connected() && Date.now() < until) {
      const next = this.current
      if (next && next.stage.root !== stage.root) break
      if (next && (blocked(next) || (retryable(next) && snapshot(next) !== snapshot(f)))) {
        return {
          ok: false,
          status: state(next),
          snapshot: snapshot(next),
          diagnostics: diagnostics(next),
          error: 'Working copy requires attention.',
        }
      }
      if (next && next.focus.revision > focus.revision && !pending(next)) {
        if (
          memoryKey(next) !== memoryKey(f) ||
          Object.keys(after).length !== Object.keys(next.files).length ||
          !Object.keys(after).every((n) => next.files[n] === after[n])
        )
          return stale()
        if (state(next) === 'failed')
          return {
            ok: false,
            status: 'failed',
            diagnostics: diagnostics(next),
            snapshot: snapshot(next),
          }
        if (next.focus.ready && ['quick', 'resolved'].includes(next.focus.build)) {
          const result = await this.status(stage.root, connected, 650)
          if (result.ok && result.snapshot === snapshot(next))
            return { ...result, changed: true, files: edited, saved: false }
        }
      }
      await delay(35)
    }
    return {
      ok: false,
      status: 'pending',
      workingCopyChanged: true,
      files: edited,
      error:
        'The working copy was updated. Check latex_compile before retrying. Do not repeat the edit.',
    }
  }
}
// One random, locally scoped Windows pipe per T3 process. The separate one-use
// launch credential is stripped from the server environment before provider startup.
// No TCP listener, renderer bridge, chat inspection or background content upload.
export class PaperChannel {
  private server?: Server
  private readonly id = randomUUID()
  private readonly secret = randomUUID()
  private readonly checkKey = randomUUID()
  get previewLink() {
    return this.id + ':' + this.checkKey
  }
  constructor(
    private answer: (req: Request, connected: () => boolean) => Promise<Response | undefined>,
    private checkPreview?: (connected: () => boolean) => Promise<string>,
  ) {}
  async start() {
    const pipe = '\\\\.\\pipe\\latex-studio-' + this.id
    const server = (this.server = createServer((socket) => {
      let input = ''
      socket.on('error', () => {}).setTimeout(4800, () => socket.destroy())
      socket.setEncoding('utf8')
      socket.on('data', function receive(chunk) {
        input += chunk
        if (Buffer.byteLength(input) > 131072) {
          socket.destroy()
          return
        }
        if (!input.includes('\n')) return
        socket.removeListener('data', receive)
        respond(input)
      })
      const respond = (line: string) => {
        try {
          const req = JSON.parse(line)
          if (req.check === this.checkKey && this.checkPreview) {
            void this.checkPreview(() => !socket.destroyed && this.server === server)
              .then((status) => socket.end(status + '\n'))
              .catch(() => socket.destroy())
            return
          }
          if (
            req.secret !== this.secret ||
            (req.tool !== undefined
              ? typeof req.tool !== 'string' ||
                !req.args ||
                typeof req.args !== 'object' ||
                Array.isArray(req.args)
              : typeof req.text !== 'string') ||
            typeof req.id !== 'string' ||
            typeof req.cwd !== 'string' ||
            typeof req.edit !== 'boolean'
          ) {
            socket.destroy()
            return
          }
          if (req.tool) socket.setTimeout(req.tool === 'latex_edit' ? 63_000 : 18_000)
          // Bind reauthorization to this request, process and launch. Only the
          // originating server can answer the one-time challenge on this pipe.
          delete req.authorize
          if (req.tool === 'latex_edit' && req.edit && typeof req.threadId === 'string') {
            let used = false
            req.authorize = () =>
              new Promise<boolean>((resolve) => {
                if (used || socket.destroyed || this.server !== server) return resolve(false)
                used = true
                const expected = JSON.stringify({ authorized: req.id }) + '\n'
                let answer = ''
                const close = () => finish(false)
                const timer = setTimeout(close, 1500)
                const receive = (chunk: string) => {
                  answer += chunk
                  if (!expected.startsWith(answer)) finish(false)
                  else if (answer === expected) finish(!socket.destroyed && this.server === server)
                }
                const finish = (ok: boolean) => {
                  clearTimeout(timer)
                  socket.removeListener('data', receive)
                  socket.removeListener('close', close)
                  resolve(ok)
                }
                socket.once('close', close)
                socket.on('data', receive)
                socket.write(JSON.stringify({ authorize: req.id }) + '\n')
              })
          }
          void this.answer(req, () => !socket.destroyed && this.server === server)
            .then((result) => socket.end(JSON.stringify(result || {}) + '\n'))
            .catch(() => socket.end('{}\n'))
        } catch {
          socket.destroy()
        }
      }
    }))
    server.maxConnections = 6
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(pipe, () => resolve())
    })
    server.unref()
    return this.id + ':' + this.secret
  }
  close() {
    this.server?.close()
    this.server = undefined
  }
}
