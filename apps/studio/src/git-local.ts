import fs from 'node:fs/promises'
import { folderNote } from './folder-note.ts'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { readHistory, installedGit } from './git-reader.ts'
import {
  runner,
  localFile,
  desktopIgnore,
  ordinaryInput,
  branchName,
  gitText,
  validIdentity,
  type Identity,
  type Run,
} from './git-operations.ts'
import type { Project } from './bridge'

export type WorkRow = { file: string; stage: string; saved: string; blocked?: string }
export type WorkState = {
  branch: string
  head: string
  rows: WorkRow[]
  token: string
  staged: boolean
  warning?: string
  initial?: boolean
  ignore: string[]
  empty: string[]
}
export type CommitInput = { token: string; message: string; who: Identity; files: string[] }
export type FileDiff = { note: string } | { before: string; after: string }
type Entry = { mode: string; oid: string }
export const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const compare = (a?: Entry, b?: Entry) =>
  !a && !b
    ? ''
    : !a
      ? 'New'
      : !b
        ? 'Deleted'
        : a.oid === b.oid && a.mode === b.mode
          ? ''
          : 'Modified'
export function parseEntries(bytes: Buffer) {
  const result = new Map<string, Entry>()
  for (const record of bytes.toString().split('\0')) {
    if (!record) continue
    const tab = record.indexOf('\t')
    const [mode, kind, more] = record.slice(0, tab).split(' ')
    const file = record.slice(tab + 1)
    if (
      tab < 0 ||
      file.includes('\uFFFD') ||
      result.has(file) ||
      !['blob', 'commit', '0'].includes(kind === 'blob' || kind === 'commit' ? kind : more)
    )
      throw Error('Resolve the unfinished merge or unsupported paths in Git first.')
    result.set(file, { mode, oid: kind === 'blob' || kind === 'commit' ? more : kind })
  }
  return result
}
export async function repoMeta(root: string) {
  return checkedRepo(root, await readHistory(root))
}
async function checkedRepo(root: string, h: Awaited<ReturnType<typeof readHistory>>) {
  if ((h.status !== 'ready' && h.status !== 'empty') || h.prefix || h.linked || !h.branch)
    throw Error(
      'Open the repository root on a named branch. Parent repositories, linked worktrees and detached revisions are read-only here.',
    )
  const git = await runner(root)
  branchName(h.branch)
  const dir = path.join(root, '.git')
  for (const name of [
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-merge',
    'rebase-apply',
    'sequencer',
    'BISECT_START',
    'info/sparse-checkout',
    'index.lock',
  ]) {
    if (
      await fs.lstat(path.join(dir, name)).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
    )
      throw Error('Finish the active Git operation or sparse checkout before changing history.')
  }
  return { branch: h.branch, head: h.head, git, dir }
}
export async function indexContents(dir: string) {
  const name = path.join(dir, 'index')
  const info = await fs.lstat(name).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (!info) return Buffer.alloc(0)
  if (!info.isFile() || info.size > 16 * 1024 * 1024 || (await fs.realpath(name)) !== name)
    throw Error('Unsupported Git index.')
  return fs.readFile(name)
}
export async function startRepo(p: Project) {
  if ((await readHistory(p.root)).status !== 'no-repo')
    throw Error('This folder already belongs to a repository. Reopen History.')
  const git = await runner(p.root)
  await fs.mkdir(path.join(p.root, '.git'))
  await git(['init', '--quiet', '--template=', '--initial-branch=main'])
  await fs.mkdir(path.join(p.root, '.git/info'), { recursive: true })
  await fs.writeFile(path.join(p.root, '.git/info/exclude'), desktopIgnore.join('\n') + '\n', {
    flag: 'wx',
  })
}
export async function keepFolder(p: Project, folder: string) {
  if (!p.folders.includes(folder)) throw Error('Select a project folder.')
  const dir = path.join(p.root, folder)
  if ((await fs.realpath(dir)) !== dir || (await fs.readdir(dir)).length)
    throw Error('The folder is no longer empty.')
  await fs.writeFile(path.join(dir, 'README.md'), folderNote, { flag: 'wx' })
}
const treeFor = (git: Run, id: string) =>
  id ? git(['ls-tree', '-r', '-z', id]).then(parseEntries) : new Map<string, Entry>()
export async function inspectLocal(p: Project, projectOnly = false): Promise<WorkState> {
  const h = await readHistory(p.root)
  const base = {
    branch: h.branch,
    head: h.head,
    rows: [],
    staged: false,
    token: '',
    ignore: desktopIgnore,
    empty: [],
  }
  if (h.status === 'no-repo')
    return (await installedGit())
      ? { ...base, initial: true }
      : { ...base, warning: 'Git for Windows was not found.' }
  if (h.status === 'missing-git' || h.status === 'error')
    return { ...base, warning: h.message || 'Git for Windows is unavailable.' }
  if (h.prefix || h.linked || !h.branch)
    return {
      ...base,
      warning:
        'Read only. Open the repository root on a named branch to commit. Repository · ' + h.root,
    }
  return (await inspect(p, h, projectOnly)).state
}
async function inspect(
  p: Project,
  history?: Awaited<ReturnType<typeof readHistory>>,
  projectOnly = false,
) {
  const { head, branch, dir, git } = await checkedRepo(
    p.root,
    history ?? (await readHistory(p.root)),
  )
  const [tree, index, raw, others, format] = await Promise.all([
    treeFor(git, head),
    git(['ls-files', '-z', '--stage']).then(parseEntries),
    indexContents(dir),
    gitText(git, ['ls-files', '-z', '--others', '--exclude-standard']),
    gitText(git, ['rev-parse', '--show-object-format']),
  ])
  if (format !== 'sha1' && format !== 'sha256') throw Error('Unsupported Git object format.')
  const listed = new Set(others.split('\0'))
  const allowed = new Set(
    [...Object.keys(p.files), ...p.assets].filter(
      (n) => ordinaryInput(n) && n !== p.main.replace(/\.[^.]+$/, '.pdf'),
    ),
  )
  const records = new Map<string, Buffer | undefined>()
  let warning = ''
  const rows: WorkRow[] = []
  const stamp: string[] = [branch, head, digest(raw)]
  let total = 0
  const names = Array.from(new Set([...tree.keys(), ...index.keys(), ...allowed])).sort()
  if (names.length > 4000) throw Error('Review repositories above 4,000 paths with Git.')
  for (const file of names) {
    if (projectOnly && !allowed.has(file)) continue
    const prev = tree.get(file),
      staged = index.get(file)
    const stage = compare(prev, staged)
    if (!prev && !staged && !listed.has(file)) continue
    if (
      !ordinaryInput(file) ||
      [prev, staged].some((e) => e && !['100644', '100755'].includes(e.mode)) ||
      (!prev && !allowed.has(file))
    ) {
      if (stage)
        warning = 'The index includes unsupported paths. Review them in Git before committing.'
      if (stage) rows.push({ file, stage, saved: '', blocked: warning })
      continue
    }
    const bytes = await localFile(p.root, file)
    if ((total += bytes?.length ?? 0) > 128 * 1024 * 1024)
      throw Error('Review projects over 128 MiB in Git.')
    const entry = bytes
      ? {
          mode: staged?.mode || '100644',
          oid: createHash(format)
            .update('blob ' + bytes.length + '\0')
            .update(bytes)
            .digest('hex'),
        }
      : undefined
    const saved = compare(staged, entry)
    if (!saved && !stage) continue
    if (saved && stage)
      warning =
        'The same path has staged and unstaged changes. Reconcile partial staging in Git first.'
    rows.push({ file, stage, saved })
    records.set(file, bytes)
    stamp.push(file, entry?.oid ?? 'absent')
  }
  const empty: string[] = []
  for (const folder of p.folders.slice(0, 300)) {
    const rel = path.join(p.root, folder)
    if ((await fs.realpath(rel)) === rel && !(await fs.readdir(rel)).length) empty.push(folder)
  }
  const state: WorkState = {
    head,
    branch,
    ignore: desktopIgnore,
    staged: rows.some((r) => !!r.stage),
    rows,
    token: digest(JSON.stringify(stamp)),
    warning,
    empty,
  }
  return { state, records, git, dir, raw, index, tree }
}

export async function reviewFile(p: Project, token: string, file: string): Promise<FileDiff> {
  const { state, records, git, tree, index } = await inspect(p)
  if (state.token !== token) throw Error('Files changed. Refresh changes and review again.')
  const row = state.rows.find((r) => r.file === file)
  if (!row || row.blocked || !records.has(file)) throw Error('Choose a changed project file.')
  const limit = 200_000
  const binary = { note: 'Binary file. Text comparison is unavailable.' }
  const large = { note: 'This file is too large for an inline comparison.' }
  if (/\.(png|jpe?g|pdf|eps)$/i.test(file)) return binary
  const blob = async (entry?: Entry) => {
    if (!entry) return Buffer.alloc(0)
    if (Number(await gitText(git, ['cat-file', '-s', entry.oid])) > limit) return
    return git(['cat-file', 'blob', entry.oid])
  }
  // Compare the exact staged bytes, even when a newer edit exists on disk.
  const [old, next] = await Promise.all([
    blob(tree.get(file)),
    row.stage ? blob(index.get(file)) : (records.get(file) ?? Buffer.alloc(0)),
  ])
  if (!old || !next || next.length > limit) return large
  const before = old.toString('utf8')
  const after = next.toString('utf8')
  if (
    before.includes('\0') ||
    after.includes('\0') ||
    !Buffer.from(before).equals(old) ||
    !Buffer.from(after).equals(next)
  )
    return binary
  if (before === after)
    return { note: !before ? 'Empty file. No text to compare.' : 'Only file metadata changed.' }
  if (before.replaceAll('\r\n', '\n') === after.replaceAll('\r\n', '\n'))
    return { note: 'Only the line endings changed.' }
  return { before, after }
}
export async function commitLocal(p: Project, q: CommitInput) {
  validIdentity(q.who)
  if (
    typeof q.message !== 'string' ||
    !q.message.trim() ||
    q.message.length > 500 ||
    q.message.includes('\0')
  )
    throw Error('Enter a short commit message.')
  const { state, records, dir, raw, index, git } = await inspect(p)
  if (state.warning || q.token !== state.token)
    throw Error(state.warning || 'The branch, index or files changed. Refresh to review.')
  const selected = new Set(q.files)
  if (
    !selected.size ||
    selected.size !== q.files.length ||
    q.files.some((n) => !records.has(n)) ||
    (state.staged && state.rows.some((r) => !!r.stage !== selected.has(r.file)))
  )
    throw Error('Select exactly the reviewed files.')
  const candidate = path.join(dir, 'studio-' + randomUUID())
  const options = { index: candidate }
  const lock = path.join(dir, 'index.lock')
  try {
    if (raw.length) await fs.writeFile(candidate, raw, { flag: 'wx' })
    else await git(['read-tree', '--empty'], options)
    if (!state.staged) {
      let entries = ''
      for (const file of selected) {
        const bytes = records.get(file)
        const oid = bytes
          ? await gitText(git, ['hash-object', '-w', '--no-filters', '--stdin'], { input: bytes })
          : '0'.repeat(state.head.length || 40)
        entries +=
          (bytes ? (index.get(file)?.mode ?? '100644') : '0') + ' ' + oid + '\t' + file + '\0'
      }
      await git(['update-index', '-z', '--index-info'], { ...options, input: entries })
    }
    const tree = await gitText(git, ['write-tree'], options)
    const commit = await gitText(
      git,
      ['commit-tree', tree, ...(state.head ? ['-p', state.head] : [])],
      { identity: q.who, input: q.message.trim() + '\n' },
    )
    const file = await fs.open(lock, 'wx')
    let owned = true
    const branch = 'refs/heads/' + state.branch
    const old = state.head || '0'.repeat(commit.length)
    try {
      if (
        !raw.equals(await indexContents(dir)) ||
        (await gitText(git, ['symbolic-ref', 'HEAD'])) !== branch
      )
        throw Error('Git changed during review.')
      for (const name of selected) {
        const disk = await localFile(p.root, name)
        if (disk ? !records.get(name)?.equals(disk) : records.get(name))
          throw Error('A reviewed file changed.')
      }
      await file.writeFile(await fs.readFile(candidate))
      await file.sync()
      await file.close()
      await git(['update-ref', branch, commit, old])
      try {
        await fs.rename(lock, path.join(dir, 'index'))
        owned = false
      } catch {
        await git(['update-ref', branch, old, commit])
        throw Error('The index could not be saved. The commit was rolled back.')
      }
      return commit
    } finally {
      await file.close().catch(() => {})
      if (owned) await fs.unlink(lock).catch(() => {})
    }
  } finally {
    await fs.unlink(candidate).catch(() => {})
  }
}
