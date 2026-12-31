import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { installedGit } from './git-reader.ts'

export type Identity = { name: string; email: string }
export function validIdentity(person: Identity) {
  if (
    !person ||
    typeof person.name !== 'string' ||
    !person.name.trim() ||
    person.name.length > 120 ||
    /[<>\0-\x1f]/.test(person.name) ||
    typeof person.email !== 'string' ||
    person.email.length > 240 ||
    !/^[^\s<>\0-\x1f@]+@[^\s<>\0-\x1f@]+$/.test(person.email)
  )
    throw Error('Enter the name and email to use for this commit.')
}
export function branchName(s: string) {
  if (
    typeof s !== 'string' ||
    s.length > 220 ||
    !/^[a-z0-9][a-z0-9_.\/-]*$/i.test(s) ||
    s.includes('..') ||
    s.includes('//') ||
    s.includes('/.') ||
    /[./]$|\.lock(\/|$)/i.test(s) ||
    s === 'HEAD'
  )
    throw Error('Choose a valid branch name.')
  return s
}
export const desktopIgnore = [
  '*.aux',
  '*.bbl',
  '*.bcf',
  '*.blg',
  '*.log',
  '*.run.xml',
  '*.fls',
  '*.fdb_latexmk',
  '*.synctex.gz',
  '*.toc',
  '*.out',
  '*.nav',
  '*.snm',
  '*.vrb',
  '.studio-*',
  '.env*',
  '*.dpapi',
  '*.key',
  '*.pem',
  '*.pfx',
  '/build/',
  '/out/',
  '/dist/',
  '/node_modules/',
]
export const safePath = (s: string) =>
  typeof s === 'string' &&
  s.length < 1024 &&
  s
    .split('/')
    .every(
      (p) =>
        p &&
        !p.startsWith('.') &&
        !/[\\:*?"<>|\0-\x1f]|[. ]$|\uFFFD/.test(p) &&
        !/^(con|prn|nul|aux|com[1-9]|lpt[1-9])(\.|$)/i.test(p),
    )
export const ordinaryInput = (s: string) =>
  safePath(s) && /\.(tex|ltx|bib|sty|cls|bst|tikz|txt|md|png|jpg|jpeg|pdf|eps|svg)$/i.test(s)
export type GitOptions = {
  input?: Buffer | string
  index?: string
  identity?: Identity
  network?: 'https' | 'ssh' | 'file'
  account?: string
  optional?: boolean
}
export async function runner(root: string) {
  const exe = await installedGit()
  if (!exe)
    throw Error(
      'Install Git for Windows to use version control. Writing and checkpoints remain available.',
    )
  if ((await fs.realpath(root)) !== root || !(/^[a-z]:[\\/]/i.test(root) || root.startsWith('/')))
    throw Error('Choose a local project directly.')
  const env: NodeJS.ProcessEnv = {
    SystemRoot: process.env.SystemRoot,
    PATH: path.dirname(exe),
    LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_ALLOW_PROTOCOL: 'none',
    GIT_TERMINAL_PROMPT: '0',
    GIT_LFS_SKIP_SMUDGE: '1',
  }
  const flags = [
    '--no-pager',
    '--literal-pathspecs',
    '--no-optional-locks',
    '--no-lazy-fetch',
    '--no-replace-objects',
    '-C',
    root,
    ...[
      'core.fsmonitor=false',
      'core.untrackedCache=false',
      'core.splitIndex=false',
      'core.sparseCheckout=false',
      'core.autocrlf=false',
      'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
      'log.showSignature=false',
      'color.ui=false',
      'gc.auto=0',
      'maintenance.auto=false',
      'commit.gpgSign=false',
      'push.gpgSign=false',
      'push.followTags=false',
      'push.recurseSubmodules=no',
      'fetch.recurseSubmodules=false',
      'submodule.recurse=false',
      'credential.helper=',
      'http.followRedirects=false',
      'http.sslVerify=true',
    ].flatMap((s) => ['-c', s]),
  ]
  return (args: string[], opts: GitOptions = {}) =>
    new Promise<Buffer>((resolve, reject) => {
      const vars = { ...env }
      const additional: string[] = []
      if (opts.index) vars.GIT_INDEX_FILE = opts.index
      if (opts.identity) {
        validIdentity(opts.identity)
        vars.GIT_AUTHOR_NAME = vars.GIT_COMMITTER_NAME = opts.identity.name.trim()
        vars.GIT_AUTHOR_EMAIL = vars.GIT_COMMITTER_EMAIL = opts.identity.email
      }
      if (opts.network) {
        vars.GIT_ALLOW_PROTOCOL = opts.network
        vars.USERPROFILE = process.env.USERPROFILE
        vars.HOME = process.env.USERPROFILE
        vars.LOCALAPPDATA = process.env.LOCALAPPDATA
        vars.APPDATA = process.env.APPDATA
        vars.GCM_INTERACTIVE = 'Never'
        if (opts.network === 'https') {
          additional.push('-c', 'credential.helper=manager', '-c', 'credential.useHttpPath=true')
          if (opts.account) additional.push('-c', 'credential.username=' + opts.account)
        }
        if (opts.network === 'ssh') {
          vars.GIT_SSH_COMMAND =
            '"' +
            path.resolve(path.dirname(exe), '../usr/bin/ssh.exe').replaceAll('\\', '/') +
            '" -F none -o BatchMode=yes -o StrictHostKeyChecking=yes'
          vars.GIT_SSH_VARIANT = 'ssh'
          vars.SSH_AUTH_SOCK = process.env.SSH_AUTH_SOCK
        }
      }
      const child = execFile(
        exe,
        [...flags, ...additional, ...args],
        {
          cwd: path.dirname(exe),
          env: vars,
          encoding: 'buffer',
          windowsHide: true,
          timeout: opts.network ? 45000 : 16000,
          maxBuffer: 8 * 1024 * 1024,
        },
        (err, out) => {
          if (!err) resolve(out)
          else if (opts.optional && err.code === 1) resolve(Buffer.alloc(0))
          else
            reject(
              Error(
                opts.network
                  ? 'Git could not confirm the remote operation. Check access, connectivity and branch history.'
                  : 'Git could not complete ' +
                      args[0] +
                      '. Check the repository, permissions and locks.',
              ),
            )
        },
      )
      child.stdin?.on('error', () => {})
      child.stdin?.end(opts.input)
    })
}
export type Run = Awaited<ReturnType<typeof runner>>
export async function gitText(run: Run, args: string[], options?: GitOptions) {
  return (await run(args, options)).toString('utf8').trimEnd()
}
export async function localFile(root: string, name: string) {
  if (!safePath(name)) throw Error('Unsupported path.')
  const file = path.join(root, name)
  try {
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.size > 24 * 1024 * 1024 || (await fs.realpath(file)) !== file)
      throw Error('Unsupported or oversized input. Review ' + name + ' outside Studio.')
    const fd = await fs.open(file, 'r')
    try {
      const identity = await fd.stat()
      if (identity.ino !== stat.ino || identity.size !== stat.size)
        throw Error('Project changed. Refresh to review.')
      const b = Buffer.alloc(stat.size + 1)
      let offset = 0
      while (offset < b.length) {
        const { bytesRead } = await fd.read(b, offset, b.length - offset, offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      if (offset !== stat.size) throw Error('Project changed. Refresh to review.')
      return b.subarray(0, offset)
    } finally {
      await fd.close()
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
    throw e
  }
}
