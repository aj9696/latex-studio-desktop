import type { Files, Project } from './bridge'
export type FreezeInput =
  | {
      kind: 'proposal'
      draft: string
      plan: import('./revision-plan').RevisionPlan
      paths: string[]
    }
  | { kind: 'preview'; draft: string; target: string; paths: string[] }
  | { kind: 'draft'; main: string; files: Files }
  | { kind: 'git'; commit: string; main?: string }
  | { kind: 'checkpoint'; key: string }
export type Frozen = {
  token: string
  hash: string
  main: string
  files: Files
  assets: Record<string, Uint8Array>
  inputs?: Record<string, string>
  identities?: Record<string, string>
  folders: string[]
  label: string
  pdf?: Uint8Array
  tracked?: string[]
}
export type Point = {
  unavailable?: boolean
  key: string
  label: string
  at: number
  pinned: boolean
  pdf: boolean
  hash: string
  bytes: number
}
export type PointAction =
  | { kind: 'save'; token: string; label: string; includePdf?: boolean }
  | { kind: 'pin'; key: string; pinned: boolean }
  | { kind: 'delete'; key: string }
export type JournalStatus = {
  proposed?: boolean
  state: 'pending' | 'applied' | 'reverting'
  paths: string[]
  done: string[]
}
export type RecoveryInput =
  | { kind: 'inspect' }
  | { kind: 'apply'; draft: string; target: string; paths: string[]; files: Files }
  | { kind: 'undo' | 'rollback' | 'resume'; files: Files }
export type RecoveryReply = {
  status?: JournalStatus
  project?: Project
  buffers?: Files
}
