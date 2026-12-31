import type { BuildDiagnostic, SyncPoint } from './compiler'
import type { Proposal } from './local-fix'
import type { Passage, TemplateAction, TemplateResult, TemplateStart } from './template-model'
import type { Brand } from './brand'
import type { HistoryState, HistoryFile, HistoryContents } from './history-types'
import type {
  FreezeInput,
  Frozen,
  Point,
  PointAction,
  RecoveryInput,
  RecoveryReply,
} from './snapshot-types'
export type Files = Record<string, string>
export type FigureChange = { before: string; after: string }
export type FigureChanges = Record<string, FigureChange>
export type PdfVersion = 'current' | 'proposed' | 'last-good' | 'plan'
export type ProjectAsset = {
  mime: 'application/pdf' | 'image/png' | 'image/jpeg'
  bytes: Uint8Array
}
export type WorkspacePosition = {
  main: string
  active: string
  tabs: string[]
  line: number
  column: number
  // The active tab keeps its original fields so existing profiles still restore.
  cursors?: { file: string; line: number; column: number }[]
}
export interface Project {
  opening?: Passage
  startupNotice?: string
  position?: WorkspacePosition
  name: string
  id: string
  root: string
  main: string
  files: Files
  assets: string[]
  figureEdits?: Files
  folders: string[]
  sample: boolean
}
export type Request = {
  agentTrial?: { revision: number; token: string }
  figureEdits?: Files
  initialRevision?: number
  id: string
  main: string
  files: Files
  mode: 'fast' | 'full'
  trial?: boolean
}
export type Result = {
  overflows?: number
  opening?: boolean
  usedFigures?: string[]
  packed?: import('./sync-wire').Packed
  restored?: boolean
  chapter?: string
  focus?: boolean
  pageOffset?: number
  ok: boolean
  pdf?: Uint8Array
  diagnostics: BuildDiagnostic[]
  sync: SyncPoint[]
  durationMs: number
  mode: Request['mode']
  log: string
}
export type Snapshot = { bundle?: Files; file: string; text: string; time: number; label: string }
export type ReviewResult = { proposal?: Proposal; failure?: string }
export type Review = {
  file?: string
  text: string
  line: number
  selection: string
  start: number
  diagnostic?: string
}
export type PaperRect = { x: number; y: number; width: number; height: number }
export type ProjectMemory = { notes: string; protectedPhrases: string[] }
export type PaperFocus = {
  revision: number
  active: string
  line: number
  selection?: string
  page?: number
  completePreview?: boolean
  issues?: { references: number; overflows: number }
  renderedFigures?: string[]
  pages?: number
  trialError?: { token: string; file: string; line: number; message: string }
  warnings?: Array<{ file: string; line: number; message: string }>
  ready: boolean
  build: 'resolved' | 'quick' | 'updating' | 'failed'
  error?: { file: string; line: number; message: string }
}
export type EditVerification = {
  revision: number
  status: 'checking' | 'checked' | 'review'
  label: string
  detail: string
}
export type PaperState = {
  verification?: EditVerification
  token: string
  changes: Files
  figures?: FigureChanges
  conflicts: string[]
  unsupported: string[]
  conflictSources?: Files
  recovery?: string
  hasBackups?: boolean
  status: 'starting' | 'ready' | 'error'
  message?: string
}
export type PackageState = { enabled: boolean; installing: string; installed: number }
export interface Studio {
  diagnostics(action: import('./diagnostic-schema').DiagnosticAction): Promise<import('./diagnostic-schema').DiagnosticView>
  signal(name: import('./diagnostic-schema').RendererSignal, elapsed?: number): void
  texPackages(enabled?: boolean | 'retry'): Promise<PackageState>
  onPackages(fn: (state: PackageState) => void): () => void
  onInspectPdf(
    handler: (
      id: string,
      revision: number,
      page: number,
      image: boolean,
    ) => Promise<Record<string, unknown>>,
  ): () => void
  onPaperChanged(fn: (id: string, published: boolean) => void): () => void
  projectMemory(id: string): Promise<ProjectMemory>
  paperPreparePreference(id: string, enabled?: boolean): Promise<boolean>
  paperPrepare(id: string): Promise<void>
  saveProjectMemory(id: string, expected: ProjectMemory, next: ProjectMemory): Promise<ProjectMemory>
  paperSync(
    id: string,
    files: Files,
    main: string,
    focus?: PaperFocus,
    figures?: Files,
  ): Promise<PaperState>
  paperAccept(
    id: string,
    files: Files,
    main: string,
    token: string,
    figures?: Files,
  ): Promise<Files>
  paperReject(id: string, files: Files, main: string, token: string, figures?: Files): Promise<void>
  paperBounds(id: string, rect: PaperRect | null, focus?: boolean): void
  keepPaperDraft(
    id: string,
    files: Files,
    main: string,
    token: string,
    figures?: Files,
  ): Promise<void>
  revealPaperBackup(id: string): Promise<void>
  paperRetry(id: string): Promise<void>
  pins(id: string, action?: import('./pins').PinAction): Promise<import('./pins').Pin[]>
  gitCommand(
    id: string,
    action: import('./git-actions').GitAction,
  ): Promise<import('./git-actions').GitResult>
  freeze(id: string, input: FreezeInput): Promise<Frozen>
  renderFrozen(id: string, token: string): Promise<Result | null>
  checkpoints(id: string, action?: PointAction): Promise<Point[]>
  recover(id: string, input: RecoveryInput): Promise<RecoveryReply>
  revisions(id: string, query?: import('./history-types').HistoryQuery): Promise<HistoryState>
  revisionLabels(id: string, commit?: string, label?: string): Promise<Record<string, string>>
  commonRevision(id: string, left: string, right: string): Promise<string>
  revisionTree(id: string, commit: string): Promise<HistoryFile[]>
  revisionFile(id: string, commit: string, file: string): Promise<HistoryContents>
  rememberPosition(id: string, position: WorkspacePosition): void
  asset(id: string, name: string, version?: string): Promise<ProjectAsset>
  versions(id: string, entry?: Snapshot): Promise<{ entries: Snapshot[]; generation: string }>
  clearFileCheckpoints(id: string, generation: string): Promise<boolean>
  progress(callback: (id: string, revision: number, result: Result) => void): void
  anticipate(id: string, file: string, offset: number): void
  cancelBuild(): void
  sample(): Promise<Project>
  open(discardRevision?: number): Promise<Project | null>
  projectLocation(browse: boolean): Promise<string | null>
  newProject(
    name: string,
    parent: string,
    starter: TemplateStart,
    discardRevision?: number,
  ): Promise<Project | null>
  template(action: TemplateAction): Promise<TemplateResult>
  brand(id: string, value?: Brand): Promise<Brand>
  leaveRevision(id: string): Promise<number>
  onRequestClose(callback: () => void): void
  finishClose(id: string, discardRevision?: number): void
  save(
    id: string,
    files: Files,
    figures?: FigureChanges,
  ): Promise<{ saved: string[]; error?: string }>
  create(id: string, folder: string, file: string): Promise<string>
  createFolder(id: string, parent: string, name: string): Promise<string>
  exportPdf(
    id: string,
    bytes: Uint8Array,
    main: string,
    version: PdfVersion,
  ): Promise<string | null>
  build(request: Request): Promise<Result>
  suggest(q: Review): Promise<ReviewResult>
  theme(night: boolean): void
  dirty(changed: boolean): void
}
declare global {
  interface Window {
    studio: Studio
  }
}
