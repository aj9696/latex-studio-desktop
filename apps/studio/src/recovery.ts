import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Files } from './bridge'
import type { JournalStatus } from './snapshot-types'
import { CheckpointStore, verifiedWrite } from './checkpoint-store.ts'
import { trackedInputs } from './git-reader.ts'
import {
  createCapture,
  digest,
  draftSnapshot,
  mib,
  supported,
  validPath,
  type Capture,
} from './snapshot.ts'

type Change = { name: string; before: string | null; after: string | null }
type RecordV1 = {
  proposed?: boolean
  project: string
  state: JournalStatus['state']
  main: string
  ops: Change[]
  dirty: Files
}
const changed = (name: string) =>
  Error(name + ' changed since review. Save a separate copy before trying again.')
const equal = (a: Buffer | null, b: Buffer | null) => a === b || (!!a && !!b && a.equals(b))
const decode = (text: string | null) => (text === null ? null : Buffer.from(text, 'base64'))
const encode = (data?: Buffer | null) => data?.toString('base64') ?? null
const normalized = (data: Buffer | null) => data?.toString().replace(/\r\n/g, '\n')

export function combine(draft: Capture, target: Capture, paths: string[]) {
  if (
    !draft.diskId ||
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > 5000 ||
    new Set(paths).size !== paths.length
  )
    throw Error('Select the files to restore.')
  const raw = new Map(draft.raw)
  const folders = new Set(draft.view.folders)
  for (const name of paths) {
    validPath(name)
    if (!supported(name) || (!draft.raw.has(name) && !target.raw.has(name)))
      throw Error('Unknown input.')
    if (target.view.tracked && draft.raw.has(name) && !target.view.tracked.includes(name))
      throw Error('Leave untracked files unchanged.')
    const replacement = target.raw.get(name)
    if (replacement) {
      raw.set(name, replacement)
      let dir = path.posix.dirname(name)
      while (dir !== '.') {
        folders.add(dir)
        dir = path.posix.dirname(dir)
      }
    } else {
      if (name === draft.view.main) throw Error('Keep the active root document.')
      raw.delete(name)
    }
  }
  return createCapture(raw, [...folders], draft.view.main, 'Restore preview')
}

async function destination(root: string, name: string, mkdir = false) {
  if (!supported(validPath(name)) || (await fs.realpath(root)) !== root) throw changed(name)
  const parts = name.split('/')
  let dir = root
  for (const part of parts.slice(0, -1)) {
    dir = path.join(dir, part)
    if (mkdir)
      await fs.mkdir(dir).catch((e) => {
        if (e.code !== 'EEXIST') throw e
      })
    const stat = await fs.lstat(dir)
    if (!stat.isDirectory() || stat.isSymbolicLink() || (await fs.realpath(dir)) !== dir)
      throw changed(name)
  }
  return path.join(root, name)
}
async function bytes(root: string, name: string) {
  try {
    const file = await destination(root, name)
    const s = await fs.lstat(file)
    if (
      !s.isFile() ||
      s.isSymbolicLink() ||
      s.size > 24 * mib ||
      (await fs.realpath(file)) !== file
    )
      throw changed(name)
    return await fs.readFile(file)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

type Callbacks = { afterWrite?: (n: number) => void; available?: number }
export class Recovery {
  private readonly root: string
  private readonly store: CheckpointStore
  private readonly file: string
  constructor(root: string, store: CheckpointStore) {
    this.root = root
    this.store = store
    this.file = path.join(store.home, 'recovery.dpapi')
  }
  private async read(): Promise<RecordV1 | undefined> {
    const data = await fs.readFile(this.file).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (!data) return
    const record: RecordV1 = JSON.parse(this.store.cipher.decryptString(data))
    if (
      record.project !== digest(this.root) ||
      !Array.isArray(record.ops) ||
      record.ops.some((op) => !supported(validPath(op.name)))
    )
      throw Error('The recovery record cannot be verified.')
    return record
  }
  private async write(record: RecordV1) {
    const data = this.store.cipher.encryptString(JSON.stringify(record))
    await verifiedWrite(this.file, data)
  }
  async status(): Promise<JournalStatus | undefined> {
    const record = await this.read()
    if (!record) return
    const { state, ops } = record
    const paths = ops.map((o) => o.name)
    const done: string[] = []
    if (state === 'applied') return { state, paths, done: paths, proposed: record.proposed }
    for (const op of ops) {
      const disk = await bytes(this.root, op.name)
      if (equal(disk, decode(state === 'reverting' ? op.before : op.after))) done.push(op.name)
    }
    return { state, paths, done }
  }
  async finalize() {
    if ((await this.read())?.state === 'applied') await fs.unlink(this.file)
  }
  async start(
    draft: Capture,
    target: Capture,
    paths: string[],
    files: Files,
    disk: Files,
    hooks: Callbacks = {},
  ) {
    const existing = await this.read()
    if (existing && existing.state !== 'applied')
      throw Error('Finish the interrupted restore first.')
    const check = await draftSnapshot(this.root, draft.view.main, files, disk)
    if (check.view.hash !== draft.view.hash || check.diskId !== draft.diskId) throw changed('Draft')
    const preview = combine(draft, target, paths)
    if (target.view.tracked) {
      const tracked = new Set(await trackedInputs(this.root))
      if (paths.some((n) => draft.raw.has(n) && !tracked.has(n)))
        throw Error('Tracked files changed. Compare again.')
    }
    const ops: Change[] = []
    for (const name of paths) {
      const before = await bytes(this.root, name)
      const expected = Object.hasOwn(disk, name)
        ? Buffer.from(disk[name])
        : (draft.raw.get(name) ?? null)
      if (!equal(before, expected)) throw changed(name)
      const after = preview.raw.get(name) ?? null
      if (equal(after ?? null, draft.raw.get(name) ?? null)) continue
      ops.push({ name, before: encode(before), after: encode(after) })
    }
    if (!ops.length) throw Error('Selected paths already match.')
    // A much shorter dirty buffer can hide the size of an untouched source
    // on disk. Check the final disk layout against the editor's open limits.
    const onDisk = new Map(preview.raw)
    const selected = new Set(paths)
    for (const [file, raw] of Object.entries(disk))
      if (!selected.has(file)) onDisk.set(file, Buffer.from(raw))
    createCapture(onDisk, preview.view.folders, preview.view.main, 'Disk after restore')
    const dirty = Object.fromEntries(
      Object.entries(files).filter(([p, text]) => text !== disk[p]?.replace(/\r\n/g, '\n')),
    )
    const record: RecordV1 = {
      project: digest(this.root),
      state: 'pending',
      main: draft.view.main,
      ops,
      dirty,
      proposed: target.proposed,
    }
    const space = await fs.statfs(this.root)
    if ((hooks.available ?? space.bavail * space.bsize) < preview.size + mib)
      throw Error('Not enough free space to stage this restore.')
    await this.store.save(
      draft,
      (target.proposed ? 'Before proposal · ' : 'Before restore · ') + new Date().toLocaleString(),
    )
    await this.write(record)
    return this.execute(record, files, false, hooks)
  }
  async continue(action: 'undo' | 'resume' | 'rollback', files: Files) {
    const record = await this.read()
    if (!record || !['undo', 'resume', 'rollback'].includes(action))
      throw Error('No recoverable restore.')
    if ((action === 'undo') !== (record.state === 'applied'))
      throw Error('Check the current restore status first.')
    const reverse = action !== 'resume'
    if (!reverse && record.state === 'reverting') throw Error('Finish rolling back first.')
    return this.execute(record, files, reverse)
  }
  private async execute(record: RecordV1, files: Files, reverse: boolean, hooks: Callbacks = {}) {
    const pending = new Map<string, { to: Buffer | null; from: Buffer | null }>()
    // Detect conflicts in the entire group before touching even its first path.
    for (const op of record.ops) {
      const { name } = op
      const onDisk = await bytes(this.root, name)
      const before = decode(op.before),
        after = decode(op.after)
      const from = reverse ? after : before,
        to = reverse ? before : after
      const buffer = Object.hasOwn(files, name) ? files[name] : undefined
      const wasDirty = Object.hasOwn(record.dirty, name) && record.dirty[name] === buffer
      if (record.state === 'applied') {
        if (!equal(onDisk, after) || (buffer !== undefined && buffer !== normalized(after)))
          throw changed(name)
      } else if (
        buffer !== undefined &&
        buffer !== normalized(before) &&
        buffer !== normalized(after) &&
        !wasDirty
      )
        throw changed(name)
      if (equal(onDisk, to)) continue
      if (!equal(onDisk, from)) throw changed(name)
      pending.set(name, { from, to })
    }
    if (reverse && record.state !== 'reverting') {
      record.state = 'reverting'
      await this.write(record)
    }
    const staged = new Map<string, string>()
    try {
      for (const [name, { to }] of pending) {
        if (to === null) continue
        const file = await destination(this.root, name, true)
        const temp = path.join(path.dirname(file), '.studio-' + randomUUID() + '.tmp')
        const h = await fs.open(temp, 'wx')
        staged.set(name, temp)
        try {
          await h.writeFile(to)
          await h.sync()
        } finally {
          await h.close()
        }
        if (!(await fs.readFile(temp)).equals(to)) throw Error('Incomplete staged file.')
      }
      let applied = 0
      for (const [name, { from, to }] of pending) {
        const file = await destination(this.root, name)
        if (!equal(await bytes(this.root, name), from)) throw changed(name)
        if (to === null) await fs.unlink(file)
        else if (from === null) await fs.link(staged.get(name)!, file)
        else await fs.rename(staged.get(name)!, file)
        if (!equal(await bytes(this.root, name), to)) throw changed(name)
        hooks.afterWrite?.(++applied)
      }
      if (reverse) await fs.unlink(this.file)
      else {
        record.state = 'applied'
        await this.write(record)
      }
      return {
        main: record.main,
        paths: record.ops.map((op) => op.name),
        dirty: record.dirty,
        reverse,
      }
    } finally {
      for (const file of staged.values()) await fs.unlink(file).catch(() => {})
    }
  }
}
