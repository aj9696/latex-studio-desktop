import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  HistoryCommit,
  HistoryContents,
  HistoryFile,
  HistoryState,
  HistoryText,
  HistoryQuery,
} from './history-types'

const maxCommits = 250
const maxFiles = 3000
const maxBytes = 1024 * 1024
const windows = process.platform === 'win32'
const fullId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const local = (file: string) => (windows ? /^[A-Za-z]:[\\/]/.test(file) : file.startsWith('/'))

// The desktop process never accepts an executable or a command from the renderer.
export async function installedGit(executable?: string) {
  const locations = executable
    ? [executable]
    : windows
      ? [
          path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'cmd', 'git.exe'),
          path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Git', 'cmd', 'git.exe'),
        ]
      : ['/usr/bin/git', '/usr/local/bin/git']
  for (const exe of locations) {
    if (local(exe) && (await fs.stat(exe).catch(() => undefined))?.isFile()) return exe
  }
}

function client(exe: string, project: string) {
  const env: NodeJS.ProcessEnv = {
    SystemRoot: process.env.SystemRoot,
    PATH: path.dirname(exe),
    LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null',
    GIT_ALLOW_PROTOCOL: '',
    GIT_TERMINAL_PROMPT: '0',
  }
  // Never run status/diff, external filters, editors or network commands.
  const flags = [
    '--no-pager',
    '--literal-pathspecs',
    '--no-optional-locks',
    '--no-lazy-fetch',
    '--no-replace-objects',
    '-c',
    'core.fsmonitor=false',
    '-c',
    windows ? 'core.hooksPath=NUL' : 'core.hooksPath=/dev/null',
    '-c',
    'core.untrackedCache=false',
    '-c',
    'log.showSignature=false',
    '-c',
    'color.ui=false',
    '-C',
    project,
  ]
  return (args: string[], allowMissing = false, batch?: string[]) =>
    new Promise<Buffer>((resolve, reject) => {
      const child = execFile(
        exe,
        [...flags, ...args],
        {
          cwd: path.dirname(exe),
          env,
          encoding: 'buffer',
          windowsHide: true,
          timeout: 8000,
          maxBuffer: (batch ? 50 : 2) * maxBytes,
        },
        (error, data) => {
          if (!error) resolve(data)
          else if (allowMissing && error.code === 1) resolve(Buffer.alloc(0))
          else if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
            reject(Error('This history is too large to inspect in Studio.'))
          else
            reject(
              Error('Git could not read this local history. Check the repository and Git version.'),
            )
        },
      )
      if (batch) {
        child.stdin?.on('error', () => reject(Error('Could not read revision inputs.')))
        child.stdin?.end(batch.join('\n') + '\n')
      }
    })
}

type Git = ReturnType<typeof client>

// Find the nearest repository, including standard linked worktrees. Never fall
// through a broken nested .git marker and accidentally open a parent project.
async function locate(project: string) {
  if (!local(project) || (await fs.realpath(project)) !== project)
    throw Error('Choose the local project folder directly.')
  let root = project
  while (true) {
    const marker = path.join(root, '.git')
    const info = await fs.lstat(marker).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (info) {
      if (info.isFile() && info.size < 4096) {
        const target = (await fs.readFile(marker, 'utf8')).trim().match(/^gitdir: (.+)$/)?.[1]
        if (!target || !local(target) || !/[\\/]worktrees[\\/][^\\/]+$/.test(target))
          throw Error('This repository layout is not supported.')
        const backlink = path.join(target, 'gitdir')
        const stat = await fs.lstat(backlink)
        if (!stat.isFile() || stat.size >= 4096) throw Error('Invalid worktree link.')
        const back = (await fs.readFile(backlink, 'utf8')).trim()
        if (!local(back) || path.relative(marker, back)) throw Error('Invalid linked worktree.')
      } else if (!info.isDirectory()) throw Error('This Git directory is unavailable.')
      const prefix = path.relative(root, project).split(path.sep).join('/')
      return { root, prefix, linked: info.isFile() }
    }
    const parent = path.dirname(root)
    if (parent === root) return
    root = parent
  }
}

async function repository(project: string, executable?: string) {
  const location = await locate(project)
  if (!location) return { status: 'no-repo' } as const
  const exe = await installedGit(executable)
  if (!exe) return { status: 'missing-git' } as const
  const git = client(exe, project)
  const top = (await git(['rev-parse', '--show-toplevel'])).toString().trimEnd()
  if (!local(top) || path.relative(location.root, top)) throw Error('Unexpected repository root.')
  return { status: 'ready', ...location, git } as const
}

async function graph(git: Git, head: string, nested: boolean, query: HistoryQuery) {
  const skip = query.skip ?? 0
  if (!Number.isSafeInteger(skip) || skip < 0 || skip > 1000000)
    throw Error('Invalid revision offset.')
  if (query.path && !safeName(query.path)) throw Error('Choose a project-relative path.')
  if (
    query.branch &&
    (typeof query.branch !== 'string' ||
      query.branch.length > 512 ||
      /[\0-\x20:*?\[~^\\]/.test(query.branch) ||
      query.branch.includes('..') ||
      query.branch.includes('@{'))
  )
    throw Error('Choose a local branch.')
  const [refs, log] = await Promise.all([
    git(['for-each-ref', '--format=%(objectname)%00%(refname:strip=2)', 'refs/heads/']),
    git([
      'log',
      ...(query.branch ? ['refs/heads/' + query.branch] : ['--branches', ...(head ? [head] : [])]),
      '--topo-order',
      '--no-notes',
      '--no-patch',
      '--no-show-signature',
      '--no-decorate',
      '--no-mailmap',
      '--encoding=UTF-8',
      '-z',
      '--skip=' + skip,
      '--max-count=' + (maxCommits + 1),
      '--format=%H%x00%P%x00%an%x00%aI%x00%s',
      ...(nested || query.path ? ['--full-history', '--', query.path || '.'] : []),
    ]),
  ])
  const branches = new Map<string, string[]>()
  for (const ref of refs.toString().split('\n')) {
    const [id, name] = ref.split('\0')
    if (!name) continue
    const names = branches.get(id) ?? []
    names.push(name)
    branches.set(id, names)
  }
  const fields = log.toString().split('\0')
  const commits: HistoryCommit[] = []
  for (let i = 0; i + 4 < fields.length; i += 5) {
    const [id, p, author, date, subject] = fields.slice(i, i + 5)
    const parents = p ? p.split(' ') : []
    if (!fullId.test(id) || !parents.every((x) => fullId.test(x)))
      throw Error('Could not read local revision identifiers.')
    commits.push({ id, parents, author, date, subject, branches: branches.get(id) ?? [] })
  }
  return { commits, branches: Array.from(branches.values()).flat().sort() }
}

export async function readHistory(
  project: string,
  executable?: string,
  query: HistoryQuery = {},
): Promise<HistoryState> {
  const empty: HistoryState = {
    status: 'empty',
    root: '',
    prefix: '',
    head: '',
    branch: '',
    linked: false,
    commits: [],
    truncated: false,
  }
  try {
    const repo = await repository(project, executable)
    if (repo.status !== 'ready') return { ...empty, status: repo.status }
    const { git, root, prefix, linked } = repo
    const [symbolic, current, depth] = await Promise.all([
      git(['symbolic-ref', '-q', 'HEAD'], true),
      git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], true),
      git(['rev-parse', '--is-shallow-repository']),
    ])
    const head = current.toString().trim()
    const branch = symbolic
      .toString()
      .trim()
      .replace(/^refs\/heads\//, '')
    const { commits, branches } = await graph(git, head, !!prefix, query)
    return {
      status: commits.length ? 'ready' : 'empty',
      root,
      prefix,
      linked,
      branches,
      shallow: depth.toString().trim() === 'true',
      branch,
      head,
      commits: commits.slice(0, maxCommits),
      truncated: commits.length > maxCommits,
    }
  } catch {
    return {
      ...empty,
      status: 'error',
      message: 'Could not open this local repository. Check that its files and Git are available.',
    }
  }
}

export async function commonRevision(project: string, left: string, right: string) {
  if (![left, right].every((id) => typeof id === 'string' && fullId.test(id)))
    throw Error('Select two valid revisions.')
  const repo = await repository(project)
  if (repo.status !== 'ready') throw Error('Local history unavailable.')
  if ((await repo.git(['rev-parse', '--is-shallow-repository'])).toString().trim() !== 'false')
    throw Error('Incomplete ancestry. Use a direct comparison.')
  const id = (await repo.git(['merge-base', '--all', left, right], true)).toString().trim()
  if (!fullId.test(id)) throw Error('No unique common ancestor. Use a direct comparison.')
  return id
}

function safeName(name: string) {
  return (
    typeof name === 'string' &&
    name.length <= 4096 &&
    name
      .split('/')
      .every(
        (part) =>
          !!part &&
          !/[\\:*?"<>|\x00-\x1f\uFFFD]|[. ]$/.test(part) &&
          !/^(?:\.git|git~\d+)$/i.test(part) &&
          !/^(?:aux|con|prn|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part),
      )
  )
}

async function revision(project: string, id: string) {
  if (typeof id !== 'string' || !fullId.test(id)) throw Error('Select a full revision ID.')
  const repo = await repository(project).catch(() => undefined)
  if (!repo || repo.status !== 'ready') throw Error('Local history is unavailable.')
  // Reject object IDs for trees or arbitrary blobs even if well-formed.
  if ((await repo.git(['cat-file', '-t', id])).toString().trim() !== 'commit')
    throw Error('Select a commit.')
  return repo.git
}

type Entry = HistoryFile & { oid: string }

async function listFiles(git: Git, id: string, file?: string): Promise<Entry[]> {
  const raw = await git(['ls-tree', '-z', ...(file ? [] : ['-r']), id, '--', file ?? '.'])
  const entries: Entry[] = []
  for (const record of raw.toString().split('\0')) {
    if (!record) continue
    const [info, name] = record.split('\t')
    const [mode, type, oid] = info.split(' ')
    if (!safeName(name) || record !== info + '\t' + name || !fullId.test(oid))
      throw Error('This revision includes paths that Studio cannot open safely.')
    if (type === 'tree') continue
    const kind = type === 'commit' ? 'submodule' : mode === '120000' ? 'link' : 'file'
    entries.push({ path: name, kind, oid })
    if (entries.length > maxFiles) throw Error('This revision has more than 3,000 files.')
  }
  return entries
}

export async function readHistoryTree(project: string, id: string): Promise<HistoryFile[]> {
  const git = await revision(project, id)
  return (await listFiles(git, id)).map(({ path, kind }) => ({ path, kind }))
}

function decode(buffer: Buffer): HistoryText {
  if (buffer.length > maxBytes) return { kind: 'large' }
  const text = buffer.toString('utf8')
  return text.includes('\0') || !Buffer.from(text).equals(buffer)
    ? { kind: 'binary' }
    : { kind: 'text', text }
}

async function blob(git: Git, oid: string): Promise<HistoryText> {
  if (!fullId.test(oid)) throw Error('Invalid file identifier.')
  const size = Number((await git(['cat-file', '-s', oid])).toString())
  if (size > maxBytes) return { kind: 'large' }
  return decode(await git(['cat-file', 'blob', oid]))
}

async function indexed(git: Git, file: string): Promise<HistoryText> {
  const result = await git(['ls-files', '--stage', '-z', '--', file])
  for (const record of result.toString().split('\0')) {
    if (!record) continue
    const [info, name] = record.split('\t')
    if (name !== file) continue
    const [mode, oid, stage] = info.split(' ')
    if (stage !== '0') return { kind: 'conflict' }
    if (mode === '120000' || mode === '160000') return { kind: 'link' }
    return blob(git, oid)
  }
  return { kind: 'missing' }
}

async function saved(project: string, file: string): Promise<HistoryText> {
  let current = project
  try {
    let info
    for (const part of file.split('/')) {
      current = path.join(current, part)
      info = await fs.lstat(current)
      if (info.isSymbolicLink()) return { kind: 'link' }
    }
    if (!info?.isFile()) return { kind: 'missing' }
    if (info.size > maxBytes) return { kind: 'large' }
    if ((await fs.realpath(current)) !== current) return { kind: 'link' }
    const handle = await fs.open(current, 'r')
    try {
      const opened = await handle.stat()
      // On Windows lstat can report a zero device number even on local NTFS.
      if (
        (info.dev && opened.dev !== info.dev) ||
        opened.ino !== info.ino ||
        opened.size !== info.size
      )
        throw Error('Saved file changed while opening it.')
      const data = Buffer.alloc(info.size + 1)
      let bytes = 0
      while (bytes < data.length) {
        const { bytesRead } = await handle.read(data, bytes, data.length - bytes)
        if (!bytesRead) break
        bytes += bytesRead
      }
      if (bytes !== info.size) throw Error('Saved file changed while reading it.')
      return decode(data.subarray(0, bytes))
    } finally {
      await handle.close()
    }
  } catch (e) {
    if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code || ''))
      return { kind: 'missing' }
    throw Error('Unable to read the saved file.')
  }
}

export async function readHistoryFile(
  project: string,
  id: string,
  file: string,
): Promise<HistoryContents> {
  if (!safeName(file)) throw Error('Invalid project path.')
  const git = await revision(project, id)
  const [entry] = await listFiles(git, id, file)
  if (!entry || entry.path !== file) throw Error('File not found in this revision.')
  if (entry.kind !== 'file') throw Error('Links and submodules cannot be opened.')
  const [historical, index, disk] = await Promise.all([
    blob(git, entry.oid),
    indexed(git, file),
    saved(project, file),
  ])
  return { revision: historical, index, saved: disk }
}

// Read raw objects once, without checkout, filters, attributes or working files.
export async function trackedInputs(project: string) {
  const repo = await repository(project)
  if (repo.status !== 'ready') throw Error('Local history is unavailable.')
  return (await repo.git(['ls-files', '--cached', '-z', '--', '.']))
    .toString()
    .split('\0')
    .filter(safeName)
}

export async function revisionInputs(
  project: string,
  id: string,
  accept: (name: string) => boolean,
) {
  const git = await revision(project, id)
  const entries = (await listFiles(git, id)).filter((e) => accept(e.path))
  if (entries.some((e) => e.kind !== 'file')) throw Error('This revision includes a linked input.')
  const files = new Map<string, Buffer>()
  if (!entries.length) return files
  const data = await git(
    ['cat-file', '--batch'],
    false,
    entries.map((e) => e.oid),
  )
  let offset = 0
  for (const entry of entries) {
    const end = data.indexOf(10, offset)
    const [id, kind, length] = data.toString('ascii', offset, end).split(' ')
    const size = Number(length)
    if (
      end < 0 ||
      id !== entry.oid ||
      kind !== 'blob' ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      data[end + 1 + size] !== 10
    )
      throw Error('Missing Git object for ' + entry.path)
    files.set(entry.path, data.subarray(end + 1, end + 1 + size))
    offset = end + 2 + size
  }
  return files
}
