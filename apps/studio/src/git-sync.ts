import path from 'node:path'
import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { Project, Files } from './bridge'
import type { SyncFile, Choice } from './git-actions'
import type { Exchange, GitProfile } from './git-remote'
import { confirmTip } from './git-remote.ts'
import { repoMeta, indexContents, parseEntries } from './git-local.ts'
import { gitText, ordinaryInput } from './git-operations.ts'
import { createCapture, draftSnapshot, gitSnapshot, supported, type Capture } from './snapshot.ts'
import { Recovery } from './recovery.ts'
import type { CheckpointStore } from './checkpoint-store'
type Source = { project: Project; disk: Files }
const same = (a?: Buffer, b?: Buffer) => a === b || (!!a && !!b && a.equals(b))
export type Prepared = Awaited<ReturnType<typeof planSync>>
export async function planSync(current: Source, range: Exchange) {
  const { project: p, disk } = current
  const { git, head, branch, dir } = await repoMeta(p.root)
  if (
    !['behind', 'diverged'].includes(range.status) ||
    !range.base ||
    head !== range.local ||
    (await gitText(git, ['rev-parse', range.tracking])) !== range.remote
  )
    throw Error('Check the destination and ancestry again.')
  const mode = range.status
  const read = async (sha: string) => parseEntries(await git(['ls-tree', '-r', '-z', sha]))
  const [tree, index, next, raw, base, local, incoming, draft] = await Promise.all([
    read(head),
    git(['ls-files', '--stage', '-z']).then(parseEntries),
    read(range.remote),
    indexContents(dir),
    gitSnapshot(p.root, range.base, p.main),
    gitSnapshot(p.root, head, p.main),
    gitSnapshot(p.root, range.remote, p.main),
    draftSnapshot(p.root, p.main, p.files, disk),
  ])
  const ids = new Set([...tree.keys(), ...next.keys()])
  if (
    tree.size !== index.size ||
    [...tree].some(([n, v]) => index.get(n)?.oid !== v.oid || index.get(n)?.mode !== v.mode)
  )
    throw Error('Commit or unstage all changes first.')
  if (
    local.raw.size !== draft.raw.size ||
    [...draft.raw].some(([name, bytes]) => !same(bytes, local.raw.get(name)))
  )
    throw Error('Update requires a clean project including all manuscript inputs.')
  const rows: SyncFile[] = []
  const result = new Map(draft.raw)
  for (const name of ids) {
    const a = tree.get(name),
      b = next.get(name)
    if (a?.oid === b?.oid && a?.mode === b?.mode) continue
    if (
      !ordinaryInput(name) ||
      !supported(name) ||
      [a, b].some((e) => e && e.mode !== '100644') ||
      (!local.raw.has(name) && !incoming.raw.has(name))
    )
      throw Error('Review this non-document or special path in Git first: ' + name)
    const old = base.raw.get(name),
      ours = local.raw.get(name),
      theirs = incoming.raw.get(name)
    if (same(old, theirs)) continue
    const conflict = !same(old, ours)
    if (!conflict) {
      if (theirs) result.set(name, theirs)
      else result.delete(name)
    }
    const row: SyncFile = {
      file: name,
      conflict,
      before: base.view.files[name],
      local: local.view.files[name],
      incoming: incoming.view.files[name],
    }
    if (/\.(png|jpe?g)$/i.test(name)) {
      const image = (data?: Buffer) =>
        data
          ? 'data:image/' +
            (/\.png$/i.test(name) ? 'png' : 'jpeg') +
            ';base64,' +
            data.toString('base64')
          : ''
      row.art = [image(ours), image(theirs)]
    }
    rows.push(row)
  }
  return { raw, draft, branch, mode, range, result, rows, local, incoming }
}
export function resolveSync(plan: Prepared, choices: Record<string, Choice>) {
  const result = new Map(plan.result)
  for (const row of plan.rows.filter((r) => r.conflict)) {
    const selection = Object.hasOwn(choices, row.file) ? choices[row.file] : undefined
    if (!selection || !['local', 'incoming', 'edit', 'both'].includes(selection.side))
      throw Error('Choose a resolution for ' + row.file)
    const { side, text } = selection
    if (side === 'both') {
      const incoming = plan.incoming.raw.get(row.file)
      if (
        !row.art ||
        !incoming ||
        !plan.local.raw.has(row.file) ||
        !text ||
        !ordinaryInput(text) ||
        !supported(text) ||
        path.posix.extname(text).toLowerCase() !== path.posix.extname(row.file).toLowerCase() ||
        path.posix.dirname(text) !== path.posix.dirname(row.file) ||
        [...result.keys(), ...plan.local.raw.keys(), ...plan.incoming.raw.keys()].some(
          (f) => f.toLowerCase() === text.toLowerCase(),
        )
      )
        throw Error('Choose a new image name with the same folder and extension.')
      result.set(text, incoming)
      continue
    }
    if (
      side === 'edit' &&
      (typeof text !== 'string' ||
        text.length > 2_000_000 ||
        row.local === undefined ||
        row.incoming === undefined)
    )
      throw Error('Only existing text files can be edited.')
    const value = side === 'edit' ? Buffer.from(text!) : plan[side].raw.get(row.file)
    if (value) result.set(row.file, value)
    else result.delete(row.file)
  }
  return createCapture(
    result,
    [...new Set([...plan.draft.view.folders, ...plan.incoming.view.folders])],
    plan.draft.view.main,
    'Reviewed branch update',
  )
}
export async function applySync(
  current: Source,
  plan: Prepared,
  target: Capture,
  profile: GitProfile,
  store: CheckpointStore,
  fixture = false,
  guard = () => {},
) {
  const { project: p, disk } = current
  const { git, head, branch, dir } = await repoMeta(p.root)
  if (
    plan.range.local !== head ||
    branch !== plan.branch ||
    !plan.raw.equals(await indexContents(dir))
  )
    throw Error('Your branch or index changed. Start over.')
  await confirmTip(profile, plan.range, fixture)
  const before = await draftSnapshot(p.root, p.main, p.files, disk)
  if (before.diskId !== plan.draft.diskId || before.view.hash !== plan.draft.view.hash)
    throw Error('Your manuscript changed. Start over.')
  const paths = Array.from(new Set([...before.raw.keys(), ...target.raw.keys()])).filter(
    (name) => !same(before.raw.get(name), target.raw.get(name)),
  )
  const index = path.join(dir, 'studio-' + randomUUID())
  const lock = path.join(dir, 'index.lock')
  const recovery = new Recovery(p.root, store)
  const ref = 'refs/heads/' + branch
  let held = false
  try {
    await git(['read-tree', head], { index })
    let updates = ''
    for (const file of paths) {
      const data = target.raw.get(file)
      const id = data
        ? await gitText(git, ['hash-object', '-w', '--no-filters', '--stdin'], { input: data })
        : '0'.repeat(head.length)
      updates += (data ? '100644' : '0') + ' ' + id + '\t' + file + '\0'
    }
    if (updates) await git(['update-index', '-z', '--index-info'], { index, input: updates })
    const tree = await gitText(git, ['write-tree'], { index })
    const fast = plan.mode === 'behind'
    if (fast && tree !== (await gitText(git, ['rev-parse', plan.range.remote + '^{tree}'])))
      throw Error('Incoming tree has additional changes. Review in Git.')
    const commit = fast
      ? plan.range.remote
      : await gitText(git, ['commit-tree', tree, '-p', head, '-p', plan.range.remote], {
          input: 'Merge reviewed changes from ' + profile.branch + '\n',
          identity: profile.author,
        })
    await fs.writeFile(lock, await fs.readFile(index), { flag: 'wx' })
    held = true
    if (
      (await gitText(git, ['symbolic-ref', 'HEAD'])) !== ref ||
      !plan.raw.equals(await indexContents(dir))
    )
      throw Error('Git changed. Review again.')
    guard()
    const pending = await recovery.status()
    if (pending && pending.state !== 'applied') throw Error('Finish the interrupted restore first.')
    if (paths.length) {
      try {
        await recovery.start(before, target, paths, p.files, disk)
      } catch (e) {
        if ((await recovery.status())?.state === 'pending') {
          try {
            await recovery.continue('rollback', p.files)
          } catch {
            throw Error(
              'Branch unchanged. Open Project checkpoints and roll back the incomplete file update. Recovery only affects files.',
            )
          }
        }
        throw e
      }
    } else await store.save(before, 'Before branch update')
    try {
      await git(['update-ref', ref, commit, head])
      try {
        await fs.rename(lock, path.join(dir, 'index'))
        held = false
      } catch {
        await git(['update-ref', ref, head, commit])
        throw Error('Index update failed. Branch restored.')
      }
    } catch (e) {
      if (paths.length) await recovery.continue('undo', target.view.files)
      throw e
    }
    if (paths.length) await recovery.finalize()
    return commit
  } finally {
    if (held) await fs.unlink(lock).catch(() => {})
    await fs.unlink(index).catch(() => {})
  }
}
