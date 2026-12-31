export type Adapter = 'github' | 'gitlab' | 'self'
export type Destination = {
  url: string
  adapter: Adapter
  head: string
  base: string
  sha: string
  checked: number
}
export type HostRequest = Destination & ({ kind: 'check' } | { kind: 'open'; token: string })
export type Inspection = {
  visibility: string
  files: string[]
  partial: boolean
  existing?: number
  url: string
  token?: string
}
export type HostReply = { notice: string; inspection?: Inspection }
type Remote = { url: string; branch: string; sha: string; checked: number }
export type HostActions = {
  confirm: (message: string, detail: string, action: string) => boolean
  get: (url: string) => Promise<unknown>
  open: (url: string) => Promise<void>
  random: () => string
}
const unsupported =
  'This destination supports standard Git only. Prepare a review directly on your host.'
const segment = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/
const branch = (s: string) =>
  typeof s === 'string' &&
  s.length <= 220 &&
  /^[a-z0-9][a-z0-9_.\/-]*$/i.test(s) &&
  !s.includes('..') &&
  !s.includes('//') &&
  !s.includes('/.') &&
  !/[./]$|\.lock(\/|$)/i.test(s) &&
  s !== 'HEAD'

// Never infer a review API for an arbitrary SSH endpoint. For other HTTPS
// instances the author explicitly opts into the GitLab adapter.
export function destination(url: string) {
  if (typeof url !== 'string' || url.length > 1024 || !/^https:\/\/|^ssh:\/\/git@/.test(url)) return
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return
  }
  if (
    u.href !== url ||
    /[?#]/.test(url) ||
    u.password ||
    u.search ||
    u.hash ||
    u.pathname.includes('%') ||
    (u.protocol === 'https:' && u.username) ||
    (u.protocol === 'ssh:' && u.username !== 'git')
  )
    return
  const parts = u.pathname
    .slice(1)
    .replace(/\.git$/, '')
    .split('/')
  if (parts.length < 2 || !parts.every((s) => segment.test(s))) return
  const adapter: Adapter =
    u.host === 'github.com' ? 'github' : u.host === 'gitlab.com' ? 'gitlab' : 'self'
  if (adapter === 'github' && parts.length !== 2) return
  if (
    adapter === 'self' &&
    (u.protocol !== 'https:' ||
      !u.hostname.includes('.') ||
      !u.hostname.split('.').every((s) => /^[a-z0-9][a-z0-9-]*[a-z0-9]$|^[a-z0-9]$/.test(s)) ||
      /^\d+(\.\d+)+$/.test(u.hostname) ||
      ['github.com', 'gitlab.com'].includes(u.hostname))
  )
    return
  const path = parts.join('/')
  const web = 'https://' + u.host + '/' + path
  const api =
    adapter === 'github'
      ? 'https://api.github.com/repos/' + path
      : 'https://' + u.host + '/api/v4/projects/' + encodeURIComponent(path)
  return { adapter, web, api, path, owner: parts[0], host: u.host }
}
export function reviewTarget(input: Destination) {
  const remote = destination(input.url)
  if (!remote || remote.adapter !== input.adapter) throw Error(unsupported)
  if (!branch(input.head) || !branch(input.base) || input.base === input.head)
    throw Error('Choose a different, valid base branch.')
  if (
    typeof input.sha !== 'string' ||
    !/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(input.sha) ||
    !Number.isSafeInteger(input.checked)
  )
    throw Error('Check the published branch again.')
  const { api, web, owner } = remote
  const github = input.adapter === 'github'
  const base = encodeURIComponent(input.base),
    head = encodeURIComponent(input.head)
  const requests = github
    ? api +
      '/pulls?state=open&head=' +
      encodeURIComponent(owner + ':' + input.head) +
      '&base=' +
      base +
      '&per_page=100'
    : api +
      '/merge_requests?state=opened&scope=all&source_branch=' +
      head +
      '&target_branch=' +
      base +
      '&per_page=100'
  const changes = github
    ? api + '/compare/' + base + '...' + head
    : api + '/repository/compare?from=' + base + '&to=' + head
  const create = github
    ? web + '/compare/' + base + '...' + head + '?expand=1'
    : web +
      '/-/merge_requests/new?merge_request[source_branch]=' +
      head +
      '&merge_request[target_branch]=' +
      base
  return { ...remote, requests, changes, create, github }
}
function object(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw Error('Unsupported host reply.')
  return data as Record<string, unknown>
}
const integer = (x: unknown): x is number =>
  typeof x === 'number' && Number.isSafeInteger(x) && x > 0
function file(value: unknown) {
  if (
    typeof value !== 'string' ||
    !value.length ||
    value.length > 1024 ||
    /[\0-\x1f\u202a-\u202e\u2066-\u2069]/.test(value)
  )
    throw Error('Unsupported filename.')
  return value
}
// Only numeric IDs enter navigation URLs. Never follow a URL returned by
// the host, including a URL attached to an otherwise matching request.
export async function inspectHosted(
  input: Destination,
  get: HostActions['get'],
): Promise<Inspection> {
  const target = reviewTarget(input)
  const { api, requests, changes, github, path, web } = target
  const repo = object(await get(api))
  if (!integer(repo.id) || (github ? repo.full_name : repo.path_with_namespace) !== path)
    throw Error('Unexpected destination.')
  const visibility = String(repo.visibility)
  if (!['public', 'private', 'internal'].includes(visibility)) throw Error('Unknown visibility.')
  const matches = await get(requests)
  if (!Array.isArray(matches)) throw Error('Unsupported review API.')
  for (const item of matches) {
    const row = object(item)
    const same = github
      ? row.state === 'open' &&
        object(row.head).ref === input.head &&
        object(row.base).ref === input.base &&
        object(object(row.head).repo).id === repo.id &&
        object(object(row.base).repo).id === repo.id
      : row.state === 'opened' &&
        row.source_branch === input.head &&
        row.target_branch === input.base &&
        row.source_project_id === repo.id &&
        row.target_project_id === repo.id
    const id = github ? row.number : row.iid
    if (same && integer(id))
      return {
        visibility,
        files: [],
        partial: false,
        existing: id,
        url: web + (github ? '/pull/' : '/-/merge_requests/') + id,
      }
  }
  if (matches.length) throw Error('Ambiguous duplicate check.')
  const branch = object(
    await get(
      api + (github ? '/branches/' : '/repository/branches/') + encodeURIComponent(input.head),
    ),
  )
  const commit = object(branch.commit)
  if (branch.name !== input.head || (github ? commit.sha : commit.id) !== input.sha)
    throw Error('Published branch changed. Check the remote again.')
  const diff = object(await get(changes))
  const paths = github ? diff.files : diff.diffs
  if (!Array.isArray(paths)) throw Error('No comparison available.')
  const changed = paths.slice(0, 100).map((entry) => {
    const row = object(entry)
    const name = file(github ? row.filename : row.new_path)
    const old = github ? row.previous_filename : row.old_path
    const before = old && old !== name ? file(old) + ' → ' : ''
    const status = github
      ? row.status
      : row.new_file
        ? 'added'
        : row.deleted_file
          ? 'removed'
          : row.renamed_file
            ? 'renamed'
            : 'modified'
    return (
      (typeof status === 'string' && /^[a-z]+$/.test(status) ? status : 'changed') +
      ' · ' +
      before +
      name
    )
  })
  if (!changed.length || diff.compare_timeout === true) throw Error('No verified comparison.')
  // The signed-in host is authoritative at submission. Large or truncated
  // diffs must never be described as complete by this anonymous preview.
  return { visibility, files: changed, partial: paths.length > 100 || !github, url: target.create }
}
export class HostReview {
  private session?: { key: string; inspection: Inspection }
  async run(remote: Remote, input: HostRequest, actions: HostActions): Promise<HostReply> {
    if (
      input.url !== remote.url ||
      input.head !== remote.branch ||
      input.sha !== remote.sha ||
      input.checked !== remote.checked
    )
      throw Error('Published branch changed. Check the destination again.')
    const target = reviewTarget(input)
    const key = JSON.stringify([
      input.url,
      input.head,
      input.base,
      input.adapter,
      input.sha,
      input.checked,
    ])
    const detail =
      target.web + '\n' + input.head + ' → ' + input.base + '\nLast checked commit ' + input.sha
    if (input.kind === 'check') {
      this.session = undefined
      if (
        !actions.confirm(
          'Check for an existing review?',
          detail +
            '\n\nAnonymous HTTPS requests to ' +
            new URL(target.api).host +
            ' will include the repository path and branches. No title, body or credentials.',
          'Check reviews',
        )
      )
        return { notice: 'Canceled before contacting the review API.' }
      try {
        const inspection = await inspectHosted(input, actions.get)
        inspection.token = actions.random()
        this.session = { key, inspection }
        return {
          inspection,
          notice: inspection.existing
            ? 'An open request already exists.'
            : 'No matching open request returned. Verify branch tips and all files on the host.',
        }
      } catch {
        return {
          notice:
            'Review unavailable. The host may be offline, private, unsupported or unable to verify this comparison. Check existing requests and open the comparison manually. Standard Git still works.',
        }
      }
    }
    const session = this.session
    if (
      input.kind !== 'open' ||
      !session ||
      session.key !== key ||
      session.inspection.token !== input.token
    )
      throw Error('Check existing reviews for these branches first.')
    const { inspection } = session
    if (
      !actions.confirm(
        inspection.existing ? 'Open existing request?' : 'Continue in the browser?',
        detail +
          '\n' +
          inspection.visibility +
          ' repository\n\n' +
          inspection.url +
          '\n\nYour browser may be signed in. Studio sends no title or description. Verify the account and content there before submitting.',
        inspection.existing ? 'View request' : 'Open review form',
      )
    )
      return { inspection, notice: 'Canceled. No browser opened and no request created.' }
    await actions.open(inspection.url)
    return { inspection, notice: 'Opened in the browser. No request was submitted by Studio.' }
  }
}
