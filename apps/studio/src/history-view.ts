import { diffLines } from 'diff'
import type { HistoryCommit } from './history-types'

// A lane holds the next ancestor expected on that branch. The first parent
// continues in the current lane unless another branch is already waiting for it.
export function layoutHistory(commits: HistoryCommit[]) {
  const ids = new Set(commits.map((c) => c.id))
  let lanes: string[] = []
  const rows = commits.map((c) => {
    const before = lanes
    const index = before.indexOf(c.id)
    const lane = index === -1 ? before.length : index
    const after = before.filter((id) => id !== c.id)
    let insert = lane
    for (const parent of c.parents) {
      if (ids.has(parent) && !after.includes(parent)) after.splice(insert++, 0, parent)
    }
    const through = before.flatMap((id, i) =>
      id === c.id ? [] : [{ from: i, to: after.indexOf(id) }],
    )
    const parents = c.parents.map((id) => after.indexOf(id)).filter((i) => i >= 0)
    lanes = after
    return {
      lane,
      incoming: index >= 0,
      through,
      parents,
      width: Math.max(before.length, after.length, lane + 1),
    }
  })
  return { rows, width: Math.max(1, ...rows.map((r) => r.width)) }
}

export type CompareLine = {
  left?: number
  right?: number
  content: string
  change?: 'removed' | 'added'
}

// Include line endings so the last newline and empty lines remain distinguishable.
// The editor's text is LF-normalized, so compare source lines on the same basis.
export function comparison(before: string, after?: string) {
  const old = before.replace(/\r\n/g, '\n')
  const next = after?.replace(/\r\n/g, '\n')
  if (old.length + (next?.length ?? 0) > 400000) return
  const split = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  if (next === undefined || next === old) {
    const lines = split(old)
    if (lines.length > 7000) return
    return {
      rows: lines.map((content, i): CompareLine => ({ left: i + 1, content })),
      added: 0,
      removed: 0,
    }
  }
  const chunks = diffLines(old, next, { timeout: 80, maxEditLength: 4000 })
  if (!chunks) return
  let left = 0,
    right = 0,
    added = 0,
    removed = 0
  const rows: CompareLine[] = []
  for (const chunk of chunks) {
    const change = chunk.added ? 'added' : chunk.removed ? 'removed' : undefined
    for (const content of split(chunk.value)) {
      if (rows.length >= 7000) return
      if (chunk.added) added++
      if (chunk.removed) removed++
      rows.push({
        left: chunk.added ? undefined : ++left,
        right: chunk.removed ? undefined : ++right,
        content,
        change,
      })
    }
  }
  return { rows, added, removed }
}
