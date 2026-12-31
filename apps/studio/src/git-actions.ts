import type { WorkState, CommitInput, FileDiff } from './git-local'
import type { Exchange, GitProfile } from './git-remote'
import type { Project } from './bridge'

export type GitAction =
  | { kind: 'hostReview'; input: import('./host-review').HostRequest }
  | { kind: 'inspect' | 'init' | 'check' | 'publish' | 'forget' }
  | { kind: 'commit'; input: CommitInput }
  | { kind: 'diff'; file: string; token: string }
  | { kind: 'folder'; folder: string }
  | { kind: 'profile'; profile: GitProfile }
  | { kind: 'clone'; profile: GitProfile; name: string }
  | { kind: 'variant'; name: string; branch: string; base: string }
  | { kind: 'variantView' | 'variantRemove'; branch: string }
  | { kind: 'prepareSync' }
  | { kind: 'sync' | 'trial'; choices: Record<string, Choice> }
export type Choice = { side: 'local' | 'incoming' | 'edit' | 'both'; text?: string }
export type SyncFile = {
  file: string
  conflict: boolean
  before?: string
  local?: string
  incoming?: string
  art?: [string, string]
}
export type GitState = {
  profiles?: GitProfile[]
  variants?: import('./variants').Variant[]
  point?: string
  notes?: string[]
}
export type GitResult = GitState & {
  state?: WorkState
  diff?: FileDiff
  profile?: GitProfile
  exchange?: Exchange
  notice?: string
  folder?: string
  created?: string
  project?: Project
  plan?: SyncFile[]
  pdf?: Uint8Array
  updated?: boolean
  host?: import('./host-review').HostReply
}
export const newProfile = (branch = 'main'): GitProfile => ({
  label: 'Local',
  author: { name: '', email: '' },
  url: '',
  account: '',
  branch: branch || 'main',
})
