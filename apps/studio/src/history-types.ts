export type HistoryQuery = { path?: string; branch?: string; skip?: number }
export type HistoryState = {
  status: 'ready' | 'empty' | 'no-repo' | 'missing-git' | 'error'
  message?: string
  root: string
  prefix: string
  branch: string
  head: string
  linked: boolean
  commits: HistoryCommit[]
  truncated: boolean
  shallow?: boolean
  branches?: string[]
}

export type HistoryCommit = {
  id: string
  parents: string[]
  author: string
  date: string
  subject: string
  branches: string[]
}

export type HistoryFile = { path: string; kind: 'file' | 'link' | 'submodule' }

export type HistoryText =
  | { kind: 'text'; text: string }
  | { kind: 'missing' | 'binary' | 'large' | 'link' | 'conflict'; text?: undefined }

export type HistoryContents = {
  revision: HistoryText
  index: HistoryText
  saved: HistoryText
}
