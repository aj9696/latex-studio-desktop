import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Files, Project } from '../src/bridge'
import { inspectLocal } from '../src/git-local.ts'
import { ordinaryInput } from '../src/git-operations.ts'

const source = /\.(?:tex|ltx|sty|cls|bib|bst|tikz)$/i
const artwork = /\.(?:pdf|png|jpe?g)$/i
const sensitive = (name: string) =>
  /(?:^|[./_\s-])(?:private|secrets?|credentials?|passwords?|tokens?|api[_-]?key|env)(?:[./_\s-]|$)|[\u202a-\u202e\u2066-\u2069]|[a-z0-9_-]{36,}/i.test(name)
const permitted = (name: string) =>
  ordinaryInput(name) && !sensitive(name) && Buffer.byteLength(name) <= 300

type Change = { file: string; staged?: string; saved?: string; unsaved?: true }

// Only the desktop knows the author's root and last saved editor buffers. The
// provider works in an unversioned copy, and cannot supply paths or Git options.
export async function agentGit(project: Project, editor: Files) {
  const files = Object.fromEntries(
    Object.entries(project.files).filter(([file]) => source.test(file) && permitted(file)),
  )
  const output = project.main.replace(/\.(?:tex|ltx)$/i, '.pdf').toLowerCase()
  const assets = project.assets.filter(
    (file) => artwork.test(file) && permitted(file) && file.toLowerCase() !== output,
  )
  const allowed = new Set([...Object.keys(files), ...assets])
  const changes = new Map<string, Change>()
  for (const file of allowed) {
    const unsaved = Object.hasOwn(files, file)
      ? Object.hasOwn(editor, file) && files[file] !== editor[file]
      : !!project.figureEdits?.[file]
    if (unsaved) changes.set(file, { file, unsaved: true })
  }
  const summary = () => ({
    scope: 'Open paper sources and input figures only. Staged compares index to HEAD, saved compares disk to index. Unsaved editor changes are excluded from Git.',
    changes: [...changes.values()].slice(0, 80),
    truncated: changes.size > 80,
  })
  const unavailable = () => ({
    ok: false,
    status: 'unavailable',
    error: 'Local Git status is unavailable. Check Git changes in Studio. Only unsaved editor changes are shown.',
    ...summary(),
  })
  try {
    // Never discover a parent repository or follow a .git link for an agent.
    const marker = await lstat(join(project.root, '.git')).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!marker) return { ok: true, status: 'no-repository-at-project-root', ...summary() }
    if (!marker.isDirectory()) return unavailable()
    const state = await inspectLocal({ ...project, files, assets, folders: [] }, true)
    if (!state.token) return unavailable()
    for (const row of state.rows) {
      if (!allowed.has(row.file) || row.blocked) continue
      changes.set(row.file, {
        file: row.file,
        ...changes.get(row.file),
        ...(row.stage && { staged: row.stage }),
        ...(row.saved && { saved: row.saved }),
      })
    }
    // Never spread WorkState or surface raw errors. They can include absolute
    // paths, unrelated files and internal commit authorization tokens.
    return {
      ok: true,
      status: 'ready',
      ...(!sensitive(state.branch) && { branch: state.branch }),
      hasCommits: !!state.head,
      ...(state.warning && { warning: 'Review the index in Git changes before committing.' }),
      ...summary(),
    }
  } catch {
    return unavailable()
  }
}
