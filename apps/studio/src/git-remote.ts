import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import {
  branchName,
  gitText,
  runner,
  validIdentity,
  type Identity,
  type Run,
  type GitOptions,
} from './git-operations.ts'
import { digest, repoMeta } from './git-local.ts'

export type GitProfile = {
  label: string
  author: Identity
  account: string
  url: string
  branch: string
}
export type Exchange = {
  local: string
  remote: string
  target: string
  incoming: string
  outgoing: string
  status: 'new' | 'ahead' | 'behind' | 'same' | 'diverged'
  base: string
  checked: number
  profile: string
  tracking: string
}
const id = (s: string) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s)
const account = (s: string) =>
  typeof s === 'string' &&
  /^[a-zA-Z0-9_@.+-]{0,130}$/.test(s) &&
  !/^(?:gh[pousr]_|github_pat_|glpat-|sk-|AIza)/i.test(s)
export const profileKey = (p: GitProfile) =>
  digest(JSON.stringify([p.label, p.author.name, p.author.email, p.account, p.url, p.branch]))
export function validateProfile(p: GitProfile, allowFile = false) {
  if (
    !p ||
    typeof p.label !== 'string' ||
    !/^[^\0-\x1f]{1,60}$/.test(p.label) ||
    !account(p.account) ||
    typeof p.url !== 'string' ||
    p.url.length > 1024
  )
    throw Error('Use a short profile name and account handle.')
  validIdentity(p.author)
  branchName(p.branch)
  if (!p.url) return
  if (allowFile && path.isAbsolute(p.url)) return
  if (
    !/^(https:\/\/|ssh:\/\/git@)[a-z0-9][a-z0-9.-]*(?::\d{1,5})?\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(
      p.url,
    ) ||
    p.url.match(/\/\.{1,2}(?:\/|$)/) ||
    new URL(p.url).href !== p.url
  )
    throw Error(
      'Use an exact HTTPS or ssh://git@host/path URL without credentials, query or URL rewrites.',
    )
  if (p.url.startsWith('ssh:') && p.account)
    throw Error('SSH uses the existing key agent. Leave the HTTPS account empty.')
}
const trackingName = (p: GitProfile) =>
  'refs/studio/' +
  createHash('sha256')
    .update(p.url + '#' + p.branch)
    .digest('hex')
    .slice(0, 32)
const ref = (p: GitProfile) => 'refs/heads/' + p.branch
function transport(p: GitProfile, fixture = false): GitOptions {
  validateProfile(p, fixture)
  if (!p.url) throw Error('Choose a destination first.')
  return {
    network: fixture ? 'file' : p.url.startsWith('ssh:') ? 'ssh' : 'https',
    account: p.account,
  }
}
async function tip(git: Run, p: GitProfile, opts: GitOptions) {
  const result = await gitText(git, ['ls-remote', '--refs', p.url, ref(p)], opts)
  if (!result) return ''
  const [oid, branch] = result.split('\t')
  if (!id(oid) || branch !== ref(p)) throw Error('Git returned an unexpected branch.')
  return oid
}
export async function confirmTip(p: GitProfile, exchange: Exchange, fixture = false) {
  if (
    profileKey(p) !== exchange.profile ||
    !exchange.remote ||
    (await isolated((git) => tip(git, p, transport(p, fixture)))) !== exchange.remote
  )
    throw Error('Destination changed. Check the remote again.')
}
// All public transport runs in a fresh Git directory, with no project config,
// remotes, aliases, URL rewriting, hooks, helpers or submodule recursion inherited.
async function isolated<T>(task: (git: Run, dir: string) => Promise<T>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-transport-'))
  try {
    const git = await runner(dir)
    await git(['init', '--bare', '--template=', '--quiet'])
    return await task(git, dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 4 })
  }
}
export async function transferNotes(git: Run) {
  const fields = (
    await gitText(
      git,
      [
        'config',
        '--local',
        '--no-includes',
        '--name-only',
        '--get-regexp',
        '^(url\\.|remote\\..*\\.(url|pushurl|promisor|uploadpack|receivepack|vcs)$|core\\.alternaterefscommand)',
      ],
      { optional: true },
    )
  )
    .split('\n')
    .filter(Boolean)
  const urls = fields.filter((k) => /^remote\..*\.url$/i.test(k))
  return [
    fields.some((k) => /^url\./i.test(k))
      ? 'Repository URL rewrites detected. Review them in Git before syncing.'
      : '',
    fields.some((k) => /\.pushurl$/i.test(k))
      ? 'Git lists a separate push endpoint. Studio uses the displayed profile URL for both directions.'
      : '',
    urls.length !== new Set(urls).size
      ? 'A Git remote has multiple URLs. Studio ignores these remote entries.'
      : '',
  ].filter(Boolean)
}
async function guardTransfer(git: Run) {
  const rewrites = await gitText(
    git,
    [
      'config',
      '--name-only',
      '--get-regexp',
      '^(url\\.|remote\\..*\\.(promisor|uploadpack|receivepack|vcs)$|core\\.alternateRefsCommand)',
    ],
    { optional: true },
  )
  if (rewrites)
    throw Error(
      'This repository has transfer overrides. Use Git to review the effective destination first.',
    )
}
const receive = [
  'fetch',
  '--no-tags',
  '--no-recurse-submodules',
  '--no-write-fetch-head',
  '--no-auto-maintenance',
]
async function changes(git: Run, range: string) {
  const text = await gitText(git, [
    'log',
    '--no-ext-diff',
    '--no-textconv',
    '--no-show-signature',
    '--no-notes',
    '--no-decorate',
    '--no-renames',
    '--name-status',
    '--format=%h %s',
    range,
    '--',
  ])
  if (text.length > 150000)
    throw Error(
      'Too many outgoing or incoming changes to review here. Use Git to inspect the entire range.',
    )
  return text
}
export async function checkRemote(root: string, p: GitProfile, fixture = false): Promise<Exchange> {
  const options = transport(p, fixture)
  const { git, head } = await repoMeta(root)
  await guardTransfer(git)
  if (!head) throw Error('Create a first commit or clone the existing project into a new folder.')
  const tracking = trackingName(p)
  const remote = await isolated(async (remoteGit, dir) => {
    const value = await tip(remoteGit, p, options)
    if (value) {
      await remoteGit([...receive, p.url, ref(p) + ':refs/heads/received'], options)
      if ((await gitText(remoteGit, ['rev-parse', 'refs/heads/received'])) !== value)
        throw Error('Remote changed. Check again.')
      // Import the objects only, then atomically refresh a private tracking ref.
      await git([...receive, dir, 'refs/heads/received'], { network: 'file' })
      await git(['update-ref', tracking, value])
    }
    return value
  })
  const common = remote
    ? await gitText(git, ['merge-base', '--all', head, remote], { optional: true })
    : ''
  const base = id(common) ? common : ''
  const outgoing = await changes(git, remote ? remote + '..' + head : head)
  const incoming = remote ? await changes(git, head + '..' + remote) : ''
  return {
    local: head,
    remote,
    target: ref(p),
    base,
    profile: profileKey(p),
    tracking,
    incoming,
    outgoing,
    checked: Date.now(),
    status: !remote
      ? 'new'
      : remote === head
        ? 'same'
        : base === head
          ? 'behind'
          : base === remote
            ? 'ahead'
            : 'diverged',
  }
}
export async function publish(root: string, p: GitProfile, state: Exchange, fixture = false) {
  const options = transport(p, fixture)
  const { head, git } = await repoMeta(root)
  if (
    head !== state.local ||
    !head ||
    state.profile !== profileKey(p) ||
    !['new', 'ahead'].includes(state.status)
  )
    throw Error('Check the destination and review outgoing commits again.')
  await guardTransfer(git)
  const expected = state.remote
  return isolated(async (remoteGit) => {
    const current = await tip(remoteGit, p, options)
    if (current === head) return 'already'
    if (current !== expected) throw Error('The remote branch changed. Review it again.')
    await remoteGit([...receive, root, head + ':refs/heads/reviewed'], { network: 'file' })
    if ((await gitText(remoteGit, ['rev-parse', 'refs/heads/reviewed'])) !== head)
      throw Error('Unexpected local tip.')
    if ((await gitText(git, ['rev-parse', 'HEAD'])) !== head) throw Error('Local branch changed.')
    try {
      await remoteGit(
        ['push', '--no-verify', '--porcelain', p.url, 'refs/heads/reviewed:' + ref(p)],
        options,
      )
    } catch {
      if ((await tip(remoteGit, p, options).catch(() => undefined)) === head) return 'confirmed'
      throw Error('Publication unconfirmed. Check the remote before trying again.')
    }
    if ((await tip(remoteGit, p, options).catch(() => undefined)) !== head)
      throw Error('Publication unconfirmed. Check the remote again.')
    return 'confirmed'
  })
}

export async function cloneProject(parent: string, name: string, p: GitProfile, fixture = false) {
  const opts = transport(p, fixture)
  if (
    !name ||
    name.includes('/') ||
    name.includes('\\') ||
    name.startsWith('.') ||
    /[. ]$|[:*?<>"|\0-\x1f]/.test(name)
  )
    throw Error('Choose a simple folder name.')
  const dest = path.join(parent, name)
  if (
    await fs.lstat(dest).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
  )
    throw Error('Folder already exists.')
  const temp = await fs.mkdtemp(path.join(parent, '.studio-clone-'))
  try {
    const git = await runner(temp)
    await git(['init', '--template=', '--quiet', '--initial-branch=' + p.branch])
    const head = await tip(git, p, opts)
    if (!head) throw Error('No matching remote branch.')
    await git([...receive, p.url, ref(p) + ':refs/remotes/studio/selected'], opts)
    if ((await gitText(git, ['rev-parse', 'refs/remotes/studio/selected'])) !== head)
      throw Error('Remote changed during clone.')
    await git(['update-ref', ref(p), head])
    await git(['-c', 'core.symlinks=false', 'read-tree', '--reset', '-u', head])
    await fs.rename(temp, dest)
    return dest
  } catch (e) {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4 })
    throw e
  }
}
export async function separateDraft(
  root: string,
  parent: string,
  name: string,
  base: string,
  branch: string,
) {
  const { git } = await repoMeta(root)
  branchName(branch)
  if (!id(base) || !name || !/^[-\w ]{1,70}$/.test(name) || name.endsWith(' '))
    throw Error('Choose a commit, branch and simple new folder name.')
  if (
    !path.relative(root, parent).startsWith('..') &&
    !path.isAbsolute(path.relative(root, parent))
  )
    throw Error('Choose a folder outside the project.')
  const dest = path.join(parent, name)
  if (
    await fs.lstat(dest).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
  )
    throw Error('Folder already exists.')
  const rel = path.relative(root, parent)
  if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep))
    throw Error('Choose a parent outside the project.')
  try {
    await git(['worktree', 'add', '--no-checkout', '-b', branch, dest, base])
    const work = await runner(dest)
    await work(['-c', 'core.symlinks=false', 'read-tree', '--reset', '-u', base])
  } catch {
    throw Error(
      'Could not isolate the draft. Inspect ' +
        branch +
        ' and ' +
        dest +
        ' for a partially created copy. The original files are unchanged.',
    )
  }
  return dest
}
