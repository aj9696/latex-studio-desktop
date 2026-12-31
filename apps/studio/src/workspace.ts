import { EditorView } from '@codemirror/view'
import type { EditorState } from '@codemirror/state'
import { isolateHistory, undo } from '@codemirror/commands'
import type { Project, Files, Result, Review, PdfVersion, FigureChanges } from './bridge'
import { completePdf } from './file-actions'
import { runChecks, type Evidence } from './checks'
import { starterFiles, starterText } from './templates'
import type { TemplateStart } from './template-model'
import { defaultBrand } from './brand'
import { Transaction } from '@codemirror/state'
import type { Proposal } from './local-fix'
import { state, showPaperBlock } from './editor'
import { BuildQueue } from './queue'
import { PdfPreview, type PdfStatus } from './preview'
import { unpack } from './sync-wire'
import { projectIndex } from './context'
import type { PaperState, Snapshot } from './bridge'
import { sourceBlock, sourceHit } from './source-block'
import type { LeavePrompt } from './save-changes'

const api = window.studio
async function build(request: Parameters<typeof api.build>[0]) {
  const data = await api.build(request)
  if (data.packed) {
    data.sync = unpack(data.packed)
    delete data.packed
  }
  return data
}
export const base = (name: string) => name.split('/').pop()!
function pdfStatus(result: Result, trial: boolean, failed: boolean): PdfStatus {
  if (failed) return { kind: 'error', label: 'Last good PDF' }
  if (trial) return { kind: 'document', label: 'Proposed' }
  if (result.opening) return { kind: 'preview', label: 'Opening pages' }
  if (result.restored) return { kind: 'preview', label: 'Saved preview' }
  if (result.chapter) {
    const prefix = result.focus ? 'Partial preview · ' : 'Chapter only · '
    return { kind: 'preview', label: prefix + base(result.chapter) }
  }
  if (result.mode !== 'full') return { kind: 'preview', label: 'Quick preview' }
  if (!completePdf(result)) return { kind: 'unresolved', label: 'Check references' }
  return { kind: 'live', label: 'Live' }
}
export type Suggestion = Review & {
  file: string
  rev: number
  proposal?: Proposal
  restoring?: boolean
  pending?: boolean
  failed?: boolean
  issue?: { file: string; line: number; message: string }
  info?: string
  stageToken?: string
  figures?: FigureChanges
  automatic?: boolean
}
export type Region = {
  page: number
  rect: number[]
  dataUrl: string
  rev: number
  file: string
  start: number
  selection: string
}
export class Workspace {
  brand = defaultBrand()
  brandLoaded = false
  agentOpen = false
  agentExpanded = false
  agentStarted = false
  sharePdfImages = false
  agentDraft?: PaperState
  agentRevision = -1
  agentPending = false
  agentRefresh?: (immediate?: boolean) => void
  region?: Region
  toggleAgent(open = !this.agentOpen) {
    this.agentOpen = open
    if (!open) {
      this.agentExpanded = false
      this.editor.focus()
    }
    this.notify()
  }
  versions: Snapshot[] = []
  private versionGeneration = ''
  clearingCheckpoints = false
  listVersions = false
  async snapshots(entry?: Snapshot) {
    const p = this.project!
    try {
      const { entries, generation } = await api.versions(p.id, entry)
      if (this.project !== p) return false
      this.versions = entries
      this.versionGeneration = generation
      this.notify()
      return true
    } catch {
      this.flash('Checkpoint unavailable. Check file size and Windows storage.')
      return false
    }
  }
  async clearFileCheckpoints() {
    const p = this.project
    if (!p || !this.versionGeneration || this.clearingCheckpoints) return
    this.clearingCheckpoints = true
    this.notify()
    try {
      const removed = await api.clearFileCheckpoints(p.id, this.versionGeneration)
      if (removed && this.project === p) {
        this.versions = []
        this.versionGeneration = ''
      }
    } catch {
      if (this.project === p && (await this.snapshots()))
        this.flash('No checkpoints deleted. Review the refreshed list and try again.')
    } finally {
      this.clearingCheckpoints = false
      this.notify()
    }
  }
  checkpoint() {
    return this.snapshots({
      file: this.active,
      time: Date.now(),
      text: this.project!.files[this.active],
      label: 'Manual checkpoint',
    })
  }
  // Replace only affected buffers after a verified multi-file restore. Keep the
  // project id, untouched tab history and local pane settings.
  recovered(p: Project, buffers: Files) {
    if (!this.project || p.id !== this.project.id) throw Error('The project changed.')
    const previous = this.project
    const active = this.active
    const initial = Object.hasOwn(buffers, active) ? active : p.main
    for (const file of this.states.keys())
      if (buffers[file] !== previous.files[file]) this.states.delete(file)
    this.figureDisk = {}
    this.disk = { ...p.files }
    this.project = { ...p, files: buffers }
    this.tabs = this.tabs.filter((f) => Object.hasOwn(buffers, f))
    if (!this.tabs.includes(initial)) this.tabs.push(initial)
    this.endReview()
    this.cached = undefined
    this.completed =
      this.visiblePdf =
      this.last =
      this.live =
      this.whole =
      this.trial =
      this.presentation =
        undefined
    this.preview.clear()
    if (initial !== active || buffers[initial] !== previous.files[active]) {
      this.active = ''
      this.states.delete(initial)
      this.go(initial, initial === active ? this.line : 1)
    } else this.editor.focus()
    api.dirty(this.unsaved.length > 0)
    this.rememberPosition()
    this.invalidate(true)
  }
  reviewVersion(v: Snapshot & { projectRestore?: boolean }) {
    if (
      !this.project ||
      !Object.hasOwn(this.project.files, v.file) ||
      this.trialBusy ||
      this.review?.pending
    )
      return
    const text = this.project.files[v.file]
    if (v.bundle) {
      if (Object.keys(v.bundle).some((name) => !Object.hasOwn(this.project!.files, name))) {
        this.flash('Some files from this checkpoint are missing.')
        return
      }
      const changes = Object.fromEntries(
        Object.entries(v.bundle).filter(([file, value]) => value !== this.project!.files[file]),
      )
      const first = Object.keys(changes)[0]
      if (!first) {
        this.flash('The project already matches these edits.')
        return
      }
      this.endReview()
      this.listVersions = this.log = false
      const original = this.project.files[first]
      this.review = {
        file: first,
        text: original,
        start: 0,
        selection: '',
        line: 1,
        rev: this.queue.revision,
        restoring: true,
        proposal: {
          reason: 'Restore ' + Object.keys(changes).length + ' files from this turn.',
          changes,
          from: 0,
          to: original.length,
          replacement: changes[first],
        },
      }
      void this.toggleTrial()
      return
    }
    if (text === v.text) {
      this.flash('This file already matches the checkpoint.')
      return
    }
    let from = 0,
      to = text.length,
      end = v.text.length
    while (from < Math.min(to, end) && text[from] === v.text[from]) from++
    while (to > from && end > from && text[to - 1] === v.text[end - 1]) {
      to--
      end--
    }
    const line = text.slice(0, from).split('\n').length
    this.endReview()
    this.listVersions = this.log = false
    this.go(v.file, line)
    this.review = {
      file: v.file,
      text,
      selection: text.slice(from, to),
      start: from,
      line,
      rev: this.queue.revision,
      restoring: true,
      proposal: {
        from,
        to,
        replacement: v.text.slice(from, end),
        reason:
          'Restore ' +
          v.file +
          ' from ' +
          (v.projectRestore ? v.label : new Date(v.time).toLocaleString()) +
          '. Only this file changes.',
      },
    }
    void this.toggleTrial()
  }
  private cached?: { rev: number; index: ReturnType<typeof projectIndex> }
  index() {
    if (this.cached?.rev !== this.queue.revision)
      this.cached = { rev: this.queue.revision, index: projectIndex(this.project!) }
    return this.cached.index
  }
  project?: Project
  disk: Files = {}
  active = ''
  tabs: string[] = []
  editor: EditorView
  preview: PdfPreview
  queue = new BuildQueue((rev, mode) => this.compile(rev, mode))
  private states = new Map<string, { state: EditorState; top: number }>()
  private cursors = new Map<string, { line: number; column: number }>()
  private live?: Result
  private whole?: Result
  private trial?: Result
  get hasTrial() {
    return !!this.trial
  }
  private presentation?: Result
  last?: Result
  checks?: Evidence
  paintedRev = -1
  private paintRev = -1
  private exporting = -1
  private writingPdf = false
  private completed?: Result
  private visiblePdf?: Result
  get proposedPreview() {
    return this.showingTrial && this.trial && this.trial === this.visiblePdf
      ? this.preview
      : undefined
  }
  creating?: string
  private initialRevision = -1
  private measuredRevision = -1
  private openingRevision = -1
  switching = false
  leavePrompt?: LeavePrompt
  private messageTimer?: number
  private hintTimer?: number
  private positionTimer?: number
  line = 1
  column = 1
  review?: Suggestion
  log = false
  showingTrial = false
  trialBusy = false
  message = ''
  elapsed = 0
  private figureDisk: Files = {}
  accepted?: {
    file: string
    rev: number
    before?: Files
    background?: boolean
    fromAgent?: boolean
    figures?: FigureChanges
  }
  private setFigures(figures: FigureChanges | undefined, which: 'before' | 'after') {
    if (!figures) return
    const edits = { ...this.project!.figureEdits }
    for (const [name, change] of Object.entries(figures)) {
      if (!Object.hasOwn(edits, name))
        this.figureDisk[name] = which === 'after' ? change.before : change.after
      if (change[which] === this.figureDisk[name]) delete edits[name]
      else edits[name] = change[which]
    }
    this.project!.figureEdits = edits
  }
  constructor(
    source: HTMLElement,
    viewer: HTMLElement,
    public notify: () => void,
  ) {
    this.editor = new EditorView({ parent: source })
    window.addEventListener('beforeunload', () => this.rememberPosition())
    api.onRequestClose(() => {
      const project = this.project
      if (!project || this.switching) return
      void this.perform(async () => {
        this.switching = true
        try {
          const choice = await this.confirmLeave(true)
          if (choice && project === this.project) api.finishClose(project.id, choice.discardRevision)
        } finally {
          this.switching = false
          this.notify()
        }
      })
    })
    this.preview = new PdfPreview(viewer, {
      notify: (message) => this.flash(message),
      jumpToDiagnostic: (f, l) => this.go(f, l),
      region: (page, x, y, dataUrl, bottom, rect) => {
        if (!this.canCapture || this.review?.pending || this.trialBusy || this.review?.proposal) {
          this.flash('Wait for the current PDF or close the proposed change first.')
          return
        }
        // SyncTeX often maps a graphic only at the caption below it.
        let hit: Result['sync'][number] | undefined,
          best = Infinity
        const lines = new Map<string, string[]>()
        for (const pt of this.presentation?.sync || []) {
          if (pt.page !== page || !this.project?.files[pt.file]) continue
          let score = Math.abs(pt.y - y) + Math.abs(pt.x - x) / 10
          if (bottom - y > 22 && pt.y >= y && pt.y <= bottom + 54) {
            if (!lines.has(pt.file)) lines.set(pt.file, this.project.files[pt.file].split('\n'))
            if (/\\(caption|includegraphics)\b/.test(lines.get(pt.file)![pt.line - 1] || ''))
              score = Math.min(score, Math.abs(pt.y - bottom) * 0.5 + 10)
          }
          if (score < best) {
            best = score
            hit = pt
          }
        }
        if (!hit) return this.selectRegion(page, dataUrl, rect)
        this.go(hit.file, hit.line)
        const { from, to } = sourceBlock(this.editor.state.doc, hit.line)
        this.editor.dispatch({ effects: showPaperBlock.of({ from, to }) })
        this.selectRegion(page, dataUrl, rect)
      },
      jumpToSource: (page, x, y, word) => {
        if (this.showingTrial || this.paintedRev !== this.queue.revision) {
          this.flash('Return to the current PDF to locate its source.')
          return
        }
        const hit = sourceHit(this.presentation?.sync || [], this.project?.files || {}, page, x, y)
        if (hit && this.project && Object.hasOwn(this.project.files, hit.file)) {
          this.go(hit.file, hit.line)
          const { from, to } = sourceBlock(this.editor.state.doc, hit.line)
          let anchor = this.editor.state.selection.main.head
          if (word) {
            const block = this.editor.state.doc.sliceString(from, to)
            const index = block.indexOf(word.text)
            if (index >= 0 && index === block.lastIndexOf(word.text) && block[index - 1] !== '\\') {
              anchor = from + index + word.offset
            }
          }
          this.editor.dispatch({
            selection: { anchor },
            effects: [
              showPaperBlock.of({ from, to }),
              EditorView.scrollIntoView(anchor, { y: 'nearest', yMargin: 50 }),
            ],
          })
        } else this.flash('No matching source on this page.')
      },
      reviewError: () => void this.fixDiagnostic(),
      painted: () => {
        this.visiblePdf = this.presentation
        if (!this.showingTrial && this.error) {
          this.showFailure()
          this.notify()
          return
        }
        if (this.showingTrial) this.notify()
        if (!this.showingTrial && this.presentation === this.live) {
          this.paintedRev = this.paintRev
          this.elapsed = this.queue.elapsed()
          if (this.paintRev === this.queue.revision && this.paintRev !== this.measuredRevision) {
            this.measuredRevision = this.paintRev
            api.signal(this.paintRev === this.openingRevision ? 'firstPage' : 'editToPage', this.elapsed)
          }
          console.info('PDF visible', this.paintedRev, this.live?.mode, this.elapsed)
          this.notify()
        }
      },
    })
    api.progress((id, rev, data) => {
      if (
        this.project?.id !== id ||
        rev !== this.queue.revision ||
        rev !== this.initialRevision ||
        !data.pdf
      )
        return
      if (data.packed) {
        data.sync = unpack(data.packed)
        delete data.packed
      }
      this.last = this.live = data
      if (!data.opening) this.whole = data
      if (!this.showingTrial) this.display(data, rev)
      this.notify()
    })
    void this.perform(async () => this.load(await api.sample()))
  }
  async perform(task: () => Promise<unknown>) {
    try {
      await task()
    } catch (err) {
      this.flash(String(err).replace(/^Error: Error invoking remote method .*?: Error: /, ''))
    }
  }
  flash(msg: string) {
    clearTimeout(this.messageTimer)
    this.message = msg
    this.notify()
    this.messageTimer = window.setTimeout(() => {
      this.message = ''
      this.notify()
    }, 5700)
  }
  private load(p: Project, starter?: TemplateStart) {
    clearTimeout(this.positionTimer)
    this.sharePdfImages = false
    this.agentExpanded = this.agentStarted = this.agentOpen = this.agentPending = false
    this.agentDraft = undefined
    this.agentRevision = -1
    this.region = undefined
    this.completed = undefined
    this.visiblePdf = undefined
    this.creating = undefined
    this.preview.clear()
    this.states.clear()
    this.cursors.clear()
    this.last = this.live = this.whole = this.trial = this.presentation = undefined
    this.review = this.accepted = undefined
    this.showingTrial = this.trialBusy = this.log = false
    this.project = p
    this.brand = defaultBrand()
    this.brandLoaded = false
    void api
      .brand(p.id)
      .then((brand) => {
        if (this.project?.id !== p.id) return
        this.brand = brand
        this.brandLoaded = true
        this.notify()
      })
      .catch(() => {
        if (this.project?.id === p.id) this.flash('Could not read the local brand profile.')
      })
    this.message = ''
    this.listVersions = false
    this.versions = []
    this.versionGeneration = ''
    void this.snapshots()
    void api
      .recover(p.id, { kind: 'inspect' })
      .then(({ status }) => {
        if (this.project === p && status && status.state !== 'applied')
          this.flash(
            'Interrupted restore. Open History → Project checkpoints to resume or roll back.',
          )
      })
      .catch(() => {})
    this.cached = undefined
    this.figureDisk = {}
    this.disk = { ...p.files }
    this.active = ''
    const position = p.position
    if (position && Object.hasOwn(p.files, position.main)) p.main = position.main
    this.tabs = position?.tabs.filter((f) => Object.hasOwn(p.files, f)) || []
    if (!this.tabs.length) this.tabs.push(p.main)
    if (p.sample)
      this.tabs.push(...['sections/methods.tex', 'references.bib'].filter((f) => f in p.files))
    if (position && Object.hasOwn(p.files, position.active)) {
      for (const { file, line, column } of position.cursors ?? [])
        this.cursors.set(file, { line, column })
      this.cursors.set(position.active, { line: position.line, column: position.column })
      this.go(position.active)
    } else this.go(p.main, p.sample ? 11 : 1)
    if (starter && typeof starter === 'string') {
      const { opening, start } = starterFiles(starter, p.name)
      if (p.files[opening]?.slice(start, start + starterText.length) === starterText) {
        this.go(opening)
        this.editor.dispatch({
          selection: { anchor: start, head: start + starterText.length },
          scrollIntoView: true,
        })
      }
    }
    if (starter && typeof starter !== 'string' && p.opening) {
      const { file, start, text } = p.opening
      if (p.files[file]?.slice(start, start + text.length) === text) {
        this.go(file)
        this.editor.dispatch({
          selection: { anchor: start, head: start + text.length },
          scrollIntoView: true,
        })
      }
    }
    this.invalidate(true)
    if (p.startupNotice) this.flash(p.startupNotice)
  }
  open(create = false) {
    if (this.switching || this.creating || this.review?.pending || this.agentPending) return
    void this.perform(async () => {
      if (create) {
        const parent = await api.projectLocation(false)
        if (parent) {
          this.creating = parent
          this.notify()
        }
      } else await this.changeProject()
    })
  }
  private async confirmLeave(closing: boolean): Promise<{ discardRevision?: number } | null> {
    const project = this.project
    if (!project || !this.unsaved.length) return {}
    const revision = await api.leaveRevision(project.id)
    if (this.project !== project) return null
    if (!this.unsaved.length) return {}
    return new Promise((resolve) => {
      this.leavePrompt = {
        closing,
        project: project.name,
        files: this.unsaved.map(([file]) => file),
        save: () => this.saveChanges(),
        finish: (choice) => {
          this.leavePrompt = undefined
          this.notify()
          resolve(choice === 'cancel' ? null : choice === 'discard' ? { discardRevision: revision } : {})
        },
      }
      this.notify()
    })
  }
  async changeProject(name?: string, starter: TemplateStart = 'blank') {
    if (this.switching) return
    this.switching = true
    this.editor.dom.inert = true
    this.notify()
    try {
      const choice = await this.confirmLeave(false)
      if (!choice) return
      const next =
        name !== undefined
          ? await api.newProject(name, this.creating!, starter, choice.discardRevision)
          : await api.open(choice.discardRevision)
      if (next) this.load(next, name !== undefined ? starter : undefined)
    } finally {
      this.editor.dom.inert = false
      this.switching = false
      if (!this.creating) this.editor.focus()
      this.notify()
    }
  }
  async create(folder: string, name: string) {
    const p = this.project!
    const file = await api.create(p.id, folder, name)
    if (p !== this.project) return
    this.disk[file] = p.files[file] = ''
    this.go(file)
  }
  get unsaved() {
    return Object.entries(this.project?.files || {})
      .filter(([n, v]) => this.disk[n] !== v)
      .concat(Object.entries(this.project?.figureEdits ?? {}))
  }
  save() {
    if (this.switching || !this.unsaved.length) return
    void this.perform(async () => {
      const issue = await this.saveChanges()
      if (issue) this.flash(issue)
      else this.notify()
    })
  }
  async saveChanges() {
    const p = this.project!,
      files = Object.fromEntries(this.unsaved.filter(([name]) => Object.hasOwn(p.files, name)))
    const figures = Object.fromEntries(
      Object.entries(p.figureEdits ?? {}).map(([name, after]) => [
        name,
        { before: this.figureDisk[name], after },
      ]),
    )
    const result = await api.save(p.id, files, figures)
    if (this.project !== p) return 'The project has changed.'
    for (const name of result.saved) {
      if (Object.hasOwn(figures, name)) {
        const change = figures[name]
        const current = p.figureEdits?.[name] ?? this.figureDisk[name]
        this.figureDisk[name] = change.after
        p.figureEdits ??= {}
        if (current === change.after) delete p.figureEdits[name]
        else p.figureEdits[name] = current
      } else this.disk[name] = files[name]
    }
    if (Object.keys(figures).length) this.agentRefresh?.()
    api.dirty(this.unsaved.length > 0)
    return (
      result.error || (this.unsaved.length ? 'Snapshot saved. Newer edits remain unsaved.' : '')
    )
  }
  go(file: string, line?: number, focus = true) {
    const p = this.project
    if (!p || !Object.hasOwn(p.files, file)) return
    if (file !== this.active) {
      if (this.active) {
        this.cursors.set(this.active, { line: this.line, column: this.column })
        this.states.set(this.active, {
          state: this.editor.state,
          top: this.editor.scrollDOM.scrollTop,
        })
      }
      this.active = file
      if (!this.tabs.includes(file)) this.tabs.push(file)
      const cache = this.states.get(file)
      this.editor.setState(
        cache?.state ||
          state(
            p.files[file],
            (changed) => this.edit(changed),
            () => this.index(),
          ),
      )
      this.editor.scrollDOM.scrollTop = cache?.top || 0
      // Create editor states lazily. An explicit jump or a live tab takes precedence.
      const cursor = this.cursors.get(file)
      if (!cache && !line && cursor) {
        const doc = this.editor.state.doc
        const row = doc.line(Math.min(doc.lines, Math.max(1, cursor.line)))
        const anchor = Math.min(row.to, row.from + Math.max(0, cursor.column - 1))
        this.editor.dispatch({
          selection: { anchor },
          effects: EditorView.scrollIntoView(anchor, { y: 'center' }),
        })
      }
    }
    if (line) {
      const row = this.editor.state.doc.line(
        Math.min(Math.max(1, line), this.editor.state.doc.lines),
      )
      this.editor.dispatch({
        selection: { anchor: row.from },
        effects: EditorView.scrollIntoView(row.from, { y: 'nearest', yMargin: 35 }),
      })
    }
    this.position()
    if (focus) this.editor.focus()
    this.notify()
  }
  close(file: string) {
    if (this.tabs.length === 1) {
      this.flash('Keep one source tab open.')
      return
    }
    const i = this.tabs.indexOf(file)
    this.tabs.splice(i, 1)
    if (file === this.active) this.go(this.tabs[Math.min(i, this.tabs.length - 1)])
    this.rememberPosition()
    this.notify()
  }
  rememberPosition() {
    clearTimeout(this.positionTimer)
    const p = this.project
    if (!p || p.sample || !this.active) return
    api.rememberPosition(p.id, {
      main: p.main,
      active: this.active,
      tabs: this.tabs,
      line: this.line,
      column: this.column,
      cursors: this.tabs.flatMap((file) => {
        const cursor = this.cursors.get(file)
        return cursor && file !== this.active ? [{ file, ...cursor }] : []
      }),
    })
  }
  position() {
    const s = this.editor.state,
      head = s.selection.main.head,
      line = s.doc.lineAt(head)
    this.line = line.number
    this.column = head - line.from + 1
    clearTimeout(this.positionTimer)
    if (this.project && !this.project.sample)
      this.positionTimer = window.setTimeout(() => this.rememberPosition(), 600)
    clearTimeout(this.hintTimer)
    const project = this.project,
      file = this.active
    if (project && head > 8000 && file !== project.main)
      this.hintTimer = window.setTimeout(() => api.anticipate(project.id, file, head), 450)
  }
  edit(changed: boolean) {
    this.position()
    if (changed && this.project) {
      this.project.files[this.active] = this.editor.state.doc.toString()
      api.dirty(this.unsaved.length > 0)
      this.invalidate()
    }
    this.notify()
  }
  retryPackages() {
    if (this.project && this.error && !this.review && !this.switching) this.invalidate()
  }
  private invalidate(first = false) {
    if (first) this.checks = undefined
    this.region = undefined
    this.endReview()
    api.cancelBuild()
    if (this.exporting >= 0) this.flash('Export cancelled because the source changed.')
    this.exporting = -1
    this.accepted = undefined
    this.trial = undefined
    this.showingTrial = this.trialBusy = false
    this.paintedRev = -1
    this.last = undefined
    const pages = this.preview.pageCount
    const shortPaper =
      !first &&
      pages > 0 &&
      pages <= 4 &&
      !!this.live?.ok &&
      !this.live.chapter &&
      !this.live.opening &&
      !this.live.focus &&
      !this.live.restored
    const rev = this.queue.change(first, !!this.live?.focus, shortPaper)
    this.initialRevision = first ? rev : -1
    this.openingRevision = this.initialRevision
    if (this.preview.currentDocumentLabel === 'Proposed') this.restore()
    else this.preview.updating()
    this.notify()
  }
  root(name: string) {
    if (name === this.project!.main) return
    this.completed = undefined
    this.project!.main = name
    this.go(name)
    this.rememberPosition()
    this.invalidate(true)
  }
  private async compile(rev: number, mode: 'fast' | 'full') {
    const p = this.project!
    if (mode === 'full' && this.last?.ok === false && this.exporting !== rev) return
    try {
      const data = await build({
        id: p.id,
        files: p.files,
        figureEdits: p.figureEdits,
        main: p.main,
        mode,
        initialRevision: rev === this.initialRevision ? rev : undefined,
      })
      if (rev !== this.queue.revision) return
      this.initialRevision = -1
      if (data.mode === 'full') this.queue.resolved(rev)
      this.last = data
      if (!this.checks || !data.ok || data.mode === 'full')
        this.checks = runChecks(p.main, p.files, data, rev)
      if (data.restored && this.exporting !== rev) this.queue.restored()
      if (data.ok && data.pdf) {
        this.live = data
        if (completePdf(data)) this.completed = data
        if (!data.chapter) this.whole = data
        if (!this.showingTrial) this.display(data, rev)
        if (data.mode === 'full' && this.exporting === rev) {
          this.exporting = -1
          if (!completePdf(data))
            this.flash('Resolve the missing references before export. See the build log.')
          else this.writePdf(data, 'current')
        }
      } else {
        this.exporting = -1
        if (!this.showingTrial) this.showFailure()
      }
    } catch (e) {
      if (rev !== this.queue.revision) return
      this.exporting = -1
      this.paintedRev = -1
      this.preview.failed(String(e))
    }
    this.notify()
  }
  get error() {
    return this.last?.diagnostics.find((d) => d.severity === 'error')
  }
  private showFailure() {
    this.paintedRev = -1
    if (this.completed && this.live !== this.completed) {
      this.live = this.completed
      this.display(this.completed, -1)
      return
    }
    if (this.live?.chapter && this.whole) {
      this.live = this.whole
      this.display(this.whole, -1)
      return
    }
    if (this.preview.currentDocumentLabel === 'Proposed') {
      if (this.live) {
        this.display(this.live, -1)
        return
      }
      this.preview.clear()
    }
    const d = this.error
    const action = d?.packageAction
    this.preview.failed(d?.message || 'Typesetting failed.', d?.file, d?.line,
      !action ? undefined : action === 'manual' ? null : {
        label: action === 'enable' ? 'Enable downloads' : 'Retry',
        invoke: async () => {
          try {
            await api.texPackages(action === 'enable' ? true : 'retry')
            if (d === this.error) this.retryPackages()
          } catch { this.flash('Could not update the package setting.') }
        },
      })
  }
  private display(result: Result, rev: number, trial = false) {
    this.presentation = result
    this.visiblePdf = undefined
    this.paintRev = rev
    this.paintedRev = -1
    this.preview.update(result.pdf!, pdfStatus(result, trial, rev < 0), result.pageOffset)
  }
  restore() {
    this.showingTrial = false
    if (this.live) {
      this.display(this.live, this.last?.ok ? this.queue.revision : -1)
      // A failed source keeps the old PDF until its replacement has actually painted.
    } else {
      this.presentation = undefined
      this.preview.clear()
      if (this.error) this.showFailure()
    }
  }
  get exportLabel() {
    if (this.showingTrial) return 'Export proposed PDF'
    if (this.last?.ok === false) return 'Export last good PDF'
    return 'Export PDF'
  }
  get exportIssue() {
    if (this.switching || this.trialBusy) return 'Wait for the preview to finish.'
    if (this.showingTrial) {
      if (!this.trial || this.trial !== this.visiblePdf || this.review?.rev !== this.queue.revision)
        return 'Wait for the proposed PDF to appear.'
      if (!completePdf(this.trial)) return 'Resolve the references in this proposal before export.'
    } else if (this.last?.ok === false) {
      if (!this.completed) return 'No complete PDF is available yet. Fix the build error first.'
      if (this.completed !== this.visiblePdf) return 'Wait for the last good PDF to appear.'
    }
    return ''
  }
  export() {
    if (this.isExporting) return
    if (this.exportIssue) return this.flash(this.exportIssue)
    if (this.showingTrial) return this.writePdf(this.trial!, 'proposed')
    if (this.last?.ok === false) return this.writePdf(this.completed!, 'last-good')
    if (completePdf(this.last)) return this.writePdf(this.last, 'current')
    this.exporting = this.queue.revision
    this.queue.full()
    this.notify()
  }
  private writePdf(data: Result, version: PdfVersion) {
    if (!completePdf(data)) return this.flash('A complete PDF is required for export.')
    const project = this.project!
    this.writingPdf = true
    this.notify()
    void this.perform(async () => {
      try {
        const dest = await api.exportPdf(project.id, data.pdf, project.main, version)
        if (dest && this.project === project) this.flash('Exported ' + dest)
      } finally {
        this.writingPdf = false
        this.notify()
      }
    })
  }
  get isExporting() {
    return this.writingPdf || this.exporting >= 0
  }
  sync() {
    let best,
      min = Infinity
    for (const pt of this.presentation?.sync || []) {
      if (pt.file === this.active && Math.abs(pt.line - this.line) < min) {
        best = pt
        min = Math.abs(pt.line - this.line)
      }
    }
    if (!best) {
      this.flash('No PDF position for this source yet.')
      return
    }
    this.preview.reveal(best.page, best.x, best.y)
    if (min) this.flash('Nearest mapped line ' + best.line + ' on page ' + best.page + '.')
  }
  selectRegion(page: number, dataUrl: string, rect: number[]) {
    const { file, start, selection, rev } = this.target()
    this.region = { page, dataUrl, rect, file, start, selection, rev }
    window.dispatchEvent(new Event('studio-pin'))
  }
  target(): Suggestion {
    const s = this.editor.state,
      sel = s.selection.main,
      ln = s.doc.lineAt(sel.from)
    const selection = s.sliceDoc(sel.from, sel.to)
    return {
      file: this.active,
      text: this.project!.files[this.active],
      start: sel.from,
      selection,
      line: ln.number,
      rev: this.queue.revision,
    }
  }
  async fixDiagnostic() {
    const issue = this.error
    if (!issue || this.trialBusy || this.review?.pending) return
    if (this.review?.proposal) return this.flash('Finish reviewing the current change first.')
    this.go(issue.file, issue.line)
    this.endReview()
    this.log = this.listVersions = false
    const q = this.target()
    this.review = q
    q.pending = true
    this.notify()
    try {
      const result = await api.suggest({
        text: q.text,
        file: q.file,
        selection: q.selection,
        start: q.start,
        line: q.line,
        diagnostic: issue.message,
      })
      if (this.review !== q || q.rev !== this.queue.revision) return
      if (!result.proposal) {
        this.flash(
          result.failure || 'No local repair available. See Build log for the error location.',
        )
        this.review = undefined
        return
      }
      q.proposal = result.proposal
      q.pending = false
      void this.toggleTrial()
    } catch {
      if (this.review === q) {
        this.review = undefined
        this.log = true
        this.flash('Local repair unavailable. Check the marked line in Build log.')
      }
    } finally {
      q.pending = false
      this.notify()
    }
  }
  previewAgentEdits(stage: PaperState, automatic = false) {
    if (
      !this.project ||
      this.trialBusy ||
      this.review ||
      !stage.token ||
      stage.conflicts.length ||
      stage.unsupported.length
    )
      return
    const files = Object.keys(stage.changes)
    if (
      (!files.length && !stage.figures) ||
      files.some((f) => !Object.hasOwn(this.project!.files, f))
    )
      return
    const file = files[0] ?? this.project.main
    const text = this.project.files[file]
    if (!automatic) {
      this.log = this.listVersions = false
      this.agentExpanded = false
    }
    this.review = {
      automatic,
      file,
      text,
      start: 0,
      selection: '',
      line: 1,
      rev: this.queue.revision,
      stageToken: stage.token,
      figures: stage.figures,
      proposal: {
        from: 0,
        to: text.length,
        replacement: stage.changes[file] ?? text,
        changes: stage.changes,
        reason: stage.figures
          ? 'Review figure changes to ' + Object.keys(stage.figures).join(', ')
          : files.length === 1
            ? 'Review edits to ' + file
            : 'Review changes across ' + files.length + ' files.',
      },
    }
    void this.toggleTrial()
  }
  get canCapture() {
    return (
      !this.showingTrial &&
      !this.last?.chapter &&
      !this.last?.restored &&
      !this.last?.opening &&
      this.paintedRev === this.queue.revision &&
      this.last?.ok === true
    )
  }
  async toggleTrial() {
    const q = this.review,
      d = q?.proposal
    if (!q || !d || q.pending || this.trialBusy || q.rev !== this.queue.revision) return
    if (this.showingTrial) {
      this.restore()
      this.notify()
      return
    }
    this.trialBusy = true
    q.failed = false
    q.issue = undefined
    q.info = ''
    this.notify()
    try {
      const p = this.project!,
        text = q.text.slice(0, d.from) + d.replacement + q.text.slice(d.to)
      const data =
        this.trial ||
        (await build({
          id: p.id,
          files: { ...p.files, [q.file]: text, ...d.changes },
          figureEdits: {
            ...p.figureEdits,
            ...Object.fromEntries(Object.entries(q.figures ?? {}).map(([n, v]) => [n, v.after])),
          },
          main: p.main,
          mode: q.automatic ? 'fast' : 'full',
          trial: true,
          agentTrial:
            q.automatic && q.stageToken && !q.figures
              ? { revision: q.rev, token: q.stageToken }
              : undefined,
        }))
      if (q !== this.review || q.rev !== this.queue.revision || d !== q.proposal || q.pending)
        return
      if (!data.ok || !data.pdf) {
        q.failed = true
        const issue = data.diagnostics.find((d) => d.severity === 'error') ?? data.diagnostics[0]
        q.issue = issue
          ? { file: issue.file, line: issue.line, message: issue.message.slice(0, 320) }
          : { file: q.file || p.main, line: 1, message: 'The proposed source did not compile.' }
        q.info =
          (q.automatic ? 'Draft unchanged. ' : 'Proposal did not compile. ') +
          (data.diagnostics[0]?.message || 'TeX build failed.')
        return
      }
      if (q.figures && Object.keys(q.figures).some((n) => !data.usedFigures?.includes(n))) {
        q.failed = true
        q.info = 'The preview did not use every changed figure. Your draft is unchanged.'
        return
      }
      this.trial = data
      if (q.automatic) {
        this.trialBusy = false
        await this.accept()
        return
      }
      this.showingTrial = true
      this.display(data, q.rev, true)
    } catch (error) {
      q.failed = true
      q.info = String(error)
    } finally {
      if (this.review === q && q.proposal === d) this.trialBusy = false
      this.notify()
    }
  }
  endReview() {
    this.trialBusy = false
    if (this.showingTrial) this.restore()
    this.review = this.trial = undefined
    this.notify()
  }
  async accept() {
    const q = this.review,
      d = q?.proposal
    if (
      !q ||
      !d ||
      q.failed ||
      q.pending ||
      this.trialBusy ||
      !this.trial ||
      q.rev !== this.queue.revision ||
      q.text !== this.project!.files[q.file]
    )
      return
    q.pending = true
    this.notify()
    const time = Date.now()
    const batch = d.changes && Object.keys(d.changes).length > 1 ? d.changes : undefined
    const before = batch
      ? Object.fromEntries(Object.keys(batch).map((file) => [file, this.project!.files[file]]))
      : undefined
    const saved =
      !!(q.figures && !Object.keys(d.changes ?? {}).length) ||
      (await this.snapshots({
        bundle: before,
        file: q.file,
        text: q.text,
        time,
        label: q.restoring
          ? 'Before restore'
          : q.stageToken
            ? 'Before agent edits'
            : 'Before local repair',
      }))
    if (saved && q.stageToken && this.review === q && q.rev === this.queue.revision) {
      // Check the exact reviewed bytes again immediately before replacing buffers.
      const project = this.project!
      try {
        const verified = await api.paperAccept(
          project.id,
          project.files,
          project.main,
          q.stageToken,
          project.figureEdits,
        )
        if (
          !d.changes ||
          Object.keys(verified).length !== Object.keys(d.changes).length ||
          Object.entries(d.changes).some(([file, after]) => verified[file] !== after)
        )
          throw Error('Draft changed')
      } catch {
        q.pending = false
        if (this.review === q) {
          this.endReview()
          if (q.automatic) this.agentRefresh?.()
          else this.flash('The working copy changed. Review the latest changes before applying.')
        }
        return
      }
    }
    q.pending = false
    if (!saved && q.automatic) {
      q.failed = true
      q.info = 'Draft unchanged. Could not save an undo checkpoint.'
      this.trial = undefined
    }
    this.notify()
    if (
      !saved ||
      this.review !== q ||
      this.queue.revision !== q.rev ||
      this.project?.files[q.file] !== q.text ||
      q.proposal !== d
    )
      return
    if ((q.automatic || q.figures) && d.changes && this.trial) {
      this.applyAgentBatch(d.changes, this.trial, q.figures)
      return
    }
    if (this.active !== q.file) this.go(q.file, q.line)
    else this.editor.focus()
    this.endReview()
    if (batch) this.setOtherBuffers(batch)
    // A project proposal contains complete files. Leave the caret by the first
    // real change instead of taking the writer to the end of a long document.
    let anchor = d.from + d.replacement.length
    if (d.changes) {
      let first = 0
      while (first < q.text.length && q.text[first] === d.replacement[first]) first++
      anchor = Math.min(first, d.replacement.length)
      if (anchor > 0 && /[\uDC00-\uDFFF]/.test(d.replacement[anchor] || '')) anchor--
    }
    this.editor.dispatch({
      changes: [{ from: d.from, to: d.to, insert: d.replacement }],
      annotations: isolateHistory.of('full'),
      selection: { anchor },
      scrollIntoView: true,
    })
    if (q.stageToken) {
      // Publish these exact bytes before even a synchronous follow-up edit or Undo.
      const p = this.project!
      void api
        .paperSync(p.id, p.files, p.main, undefined, p.figureEdits)
        .catch(() => this.agentRefresh?.())
      this.agentDraft = undefined
      this.agentRevision = -1
      this.agentRefresh?.()
    }
    this.accepted = { file: q.file, rev: this.queue.revision, before, fromAgent: !!q.stageToken }
    this.revealCaret()
    this.notify()
  }
  // The editor and T3 own different focus targets. Never jump to a different
  // tab, scroll the writer or steal keyboard focus during a background import.
  private applyAgentBatch(changes: Files, result: Result, figures?: FigureChanges) {
    const p = this.project!
    const before = Object.fromEntries(Object.keys(changes).map((f) => [f, p.files[f]]))
    this.endReview()
    this.setFigures(figures, 'after')
    this.setOtherBuffers(changes)
    const background = !Object.hasOwn(changes, this.active)
    if (background) {
      api.dirty(this.unsaved.length > 0)
      this.invalidate()
    } else {
      const old = this.editor.state.doc.toString()
      const next = changes[this.active]
      let start = 0,
        tail = 0
      while (start < old.length && old[start] === next[start]) start++
      while (
        tail < Math.min(old.length, next.length) - start &&
        old[old.length - tail - 1] === next[next.length - tail - 1]
      )
        tail++
      // A localized change lets CodeMirror map the current selection naturally.
      this.editor.dispatch({
        changes: {
          from: start,
          to: old.length - tail,
          insert: next.slice(start, next.length - tail),
        },
        annotations: isolateHistory.of('full'),
      })
    }
    const rev = this.queue.revision
    this.accepted = { file: this.active, rev, before, background, figures, fromAgent: true }
    // This PDF is already from the exact bytes just verified by paperAccept.
    // Reuse it immediately, then let the normal full pass settle references.
    const pages = this.preview.pageCount
    this.queue.previewReady(
      rev,
      pages > 0 &&
        pages <= 4 &&
        !result.chapter &&
        !result.opening &&
        !result.focus &&
        !this.live?.chapter &&
        !this.live?.opening,
    )
    this.live = this.last = result
    if (!result.chapter) this.whole = result
    this.display(result, rev)
    this.agentDraft = undefined
    this.agentRevision = -1
    void api
      .paperSync(p.id, p.files, p.main, undefined, p.figureEdits)
      .catch(() => this.agentRefresh?.())
    this.agentRefresh?.()
    this.notify()
  }
  // React can change the space available to CodeMirror after the edit, e.g. for Undo.
  // Respect subsequent navigation and move only as far as needed to see the insertion point.
  revealCaret() {
    const { selection, doc } = this.editor.state
    requestAnimationFrame(() => {
      if (doc !== this.editor.state.doc || !selection.eq(this.editor.state.selection)) return
      this.editor.dispatch({
        effects: EditorView.scrollIntoView(selection.main.head, { y: 'nearest', yMargin: 16 }),
      })
    })
  }
  // Install a complete proposed turn before the active CodeMirror dispatch.
  // That dispatch publishes a single revision, so TeX never sees half an edit.
  private setOtherBuffers(files: Files) {
    for (const [file, text] of Object.entries(files)) {
      if (file === this.active) continue
      this.project!.files[file] = text
      const cached = this.states.get(file)
      if (cached)
        cached.state = cached.state.update({
          changes: { from: 0, to: cached.state.doc.length, insert: text },
          annotations: Transaction.addToHistory.of(false),
        }).state
    }
  }
  undo(focusSource = true) {
    if (this.accepted?.rev !== this.queue.revision) return
    if (this.accepted.fromAgent) api.signal('agentUndo')
    const { before, background, file, figures } = this.accepted
    this.setFigures(figures, 'before')
    if (background && before) {
      this.setOtherBuffers(before)
      if (Object.hasOwn(before, this.active)) {
        this.editor.dispatch({
          changes: { from: 0, to: this.editor.state.doc.length, insert: before[this.active] },
          annotations: isolateHistory.of('full'),
        })
      } else {
        api.dirty(this.unsaved.length > 0)
        this.invalidate()
      }
      this.notify()
      return
    }
    // Restoring a batch from the PDF must not open the hidden source pane.
    this.go(file, undefined, focusSource)
    if (before) this.setOtherBuffers(before)
    undo(this.editor)
    this.notify()
  }
}
