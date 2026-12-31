import { createHash, randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { identify } from '../src/assets.ts'
import type { FigureChanges } from '../src/bridge'

type Files = Record<string, string>
type Project = {
  id?: string
  figureEdits?: Files
  root: string
  main: string
  files: Files
  assets: readonly string[]
}
export type StageView = {
  root: string
  token: string
  changes: Files
  figures?: FigureChanges
  conflicts: string[]
  unsupported: string[]
  conflictSources?: Files
  recovery?: string
  hasBackups?: boolean
}

const source = /\.(?:tex|ltx|sty|cls|bib|bst|tikz)$/i
const artwork = /\.(?:pdf|png|jpe?g)$/i
const maxText = 12 * 1024 * 1024
const maxFigure = 24 * 1024 * 1024
const maxAsset = 128 * 1024 * 1024
const maxFiles = 5000
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
const failure = () => Error('The working copy changed. Check the changes again.')
const unsafe = () =>
  Error('This working copy contains an unsafe path or link. Open a project without links.')
const tooLarge = () => Error('This project exceeds the limits for a private working copy.')
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'
const key = (s: string) => (process.platform === 'win32' ? s.toLowerCase() : s)
const same = (a: string, b: string) => key(a) === key(b)
// Deriving the path for an early connection must never create or reconcile
// files. Only inspect() may initialize the private copy.
export async function workingCopyLocation(store: string, project: Pick<Project, 'root'>) {
  const author = await fs.realpath(project.root)
  if (!same(path.resolve(project.root), author)) throw unsafe()
  if (contains(author, store) || contains(store, author)) throw unsafe()
  const id = hash(key(author)).slice(0, 24)
  const vault = path.join(store, id)
  const label = path.basename(author)
  const root = path.join(vault, label.startsWith('.') || !label ? 'Paper' : label)
  return { author, id, vault, root, manifest: path.join(vault, '.base.json') }
}
function contains(parent: string, child: string) {
  const relative = path.relative(parent, child)
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
}
function checkName(name: string) {
  if (
    typeof name !== 'string' ||
    /[\\:<>"|?*\x00-\x1f]/.test(name) ||
    name
      .split('/')
      .some(
        (part) =>
          !part ||
          part !== part.trim() ||
          part.startsWith('.') ||
          part.endsWith('.') ||
          /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part),
      )
  )
    throw unsafe()
}

async function folder(dir: string): Promise<void> {
  let info = await fs.lstat(dir).catch((e) => {
    if (!missing(e)) throw e
  })
  if (!info) {
    if (path.dirname(dir) === dir) throw unsafe()
    await folder(path.dirname(dir))
    await fs.mkdir(dir, { mode: 0o700 }).catch((e) => {
      if (e.code !== 'EEXIST') throw e
    })
    info = await fs.lstat(dir)
  }
  if (!info.isDirectory() || info.isSymbolicLink() || !same(await fs.realpath(dir), dir))
    throw unsafe()
}
function regular(info: BigIntStats) {
  if (!info.isFile() || info.nlink !== 1n || info.isSymbolicLink()) throw unsafe()
  return [info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
}
async function checkedRead(file: string, limit: number, known?: BigIntStats) {
  const info = known ?? (await fs.lstat(file, { bigint: true }))
  const stamp = regular(info)
  if (info.size > BigInt(limit)) throw tooLarge()
  if (!same(file, await fs.realpath(file))) throw unsafe()
  const handle = await fs.open(file, 'r')
  try {
    if (regular(await handle.stat({ bigint: true })) !== stamp) throw failure()
    const buf = Buffer.alloc(Number(info.size))
    let offset = 0
    while (offset < buf.length) {
      const { bytesRead } = await handle.read(buf, offset, buf.length - offset, offset)
      if (!bytesRead) throw failure()
      offset += bytesRead
    }
    if (regular(await handle.stat({ bigint: true })) !== stamp) throw failure()
    return buf
  } finally {
    await handle.close()
  }
}

// A writer can open a handle before our rename and finish writing to that
// old handle after the replacement. Check displaced source files on subsequent
// polls, including after restart. Keep this grace period short and bounded.
type Capacity = { files: number; bytes: number }
async function checkWriters(vault: string, root: string): Promise<Capacity> {
  const room = { files: 16, bytes: maxText }
  for (const name of await fs.readdir(vault)) {
    const hit = /^\.hold-(\d{13})-([a-f0-9]{64})-([a-f0-9]{8})-([\w. -]{1,48})$/.exec(name)
    if (!hit || !source.test(hit[4])) continue
    const prior = path.join(vault, name)
    const bytes = await checkedRead(prior, maxText)
    if (hash(bytes) !== hit[2]) {
      // Link, then unlink, preserving later writes to this same handle. The
      // recovered file is a new working-copy source and needs manual review.
      const recovery = 'Recovered-' + hit[3] + '-' + hit[4]
      if (!same(await fs.realpath(root), root)) throw unsafe()
      await fs.link(prior, path.join(root, recovery))
    } else if (Date.now() - Number(hit[1]) < 3000 && room.files > 0 && room.bytes >= bytes.length) {
      room.files--
      room.bytes -= bytes.length
      continue
    }
    await fs.unlink(prior)
  }
  return room
}

// No in-place writes. Detach the actual old file, verify it, then publish by
// creating a new directory entry. Never replace an intervening editor save.
// Both names live in the private store. No file is linked to the author folder.
async function publish(
  vault: string,
  file: string,
  expected: string | undefined,
  bytes: Buffer | undefined,
  room: Capacity,
) {
  const dir = path.dirname(file)
  await folder(dir)
  const temp = path.join(vault, randomUUID() + '.tmp')
  const previous = path.join(vault, randomUUID() + '.previous')
  let retain: string | undefined
  if (bytes) await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o600 })
  let detached = false
  try {
    if (expected !== undefined) {
      regular(await fs.lstat(file, { bigint: true }))
      await fs.rename(file, previous)
      detached = true
      const displaced = await checkedRead(previous, maxAsset)
      if (hash(displaced) !== expected) throw failure()
      if (source.test(file) && room.files > 0 && room.bytes >= displaced.length) {
        room.files--
        room.bytes -= displaced.length
        const name = path
          .basename(file)
          .replace(/[^\w. -]/g, '_')
          .slice(-48)
        const held =
          '.hold-' + Date.now() + '-' + expected + '-' + randomUUID().slice(0, 8) + '-' + name
        retain = path.join(vault, held)
      }
    }
    if (bytes) {
      if (!same(await fs.realpath(dir), dir)) throw unsafe()
      await fs.link(temp, file)
    }
    detached = false
    if (retain) await fs.rename(previous, retain)
    else if (expected !== undefined) await fs.unlink(previous)
  } catch (e) {
    if (detached) {
      // If a second writer took the path, keep the displaced copy for recovery.
      if (!same(await fs.realpath(dir), dir)) throw unsafe()
      await fs
        .link(previous, file)
        .then(() => fs.unlink(previous))
        .catch(() => {
          throw Error('Concurrent edits were preserved in ' + previous + '. Check both copies.')
        })
    }
    if ((e as NodeJS.ErrnoException).code === 'EEXIST' || missing(e)) throw failure()
    throw e
  } finally {
    if (bytes) await fs.unlink(temp).catch(() => {})
  }
}

type Saved = { stamp: string; digest: string; text?: string }
type Draft = { digest: string; text?: string; asset?: string }

// This service synchronizes files only. T3 owns the project UI, conversation,
// provider, permissions and editing tools. Its directory is not a sandbox.
export class PaperStage {
  private store: string
  // The renderer only handles opaque revision hashes. Keep before and after bytes
  // isolated by open project and filename. A renderer cannot submit new bytes here.
  private figureBank = new Map<string, Buffer>()
  private figureBytes = 0
  private scope = ''
  private figureKey(project: Project, name: string, digest: string) {
    return JSON.stringify([project.id, project.root, name, digest])
  }
  figure(project: Project, name: string, digest: string) {
    const bytes = this.figureBank.get(this.figureKey(project, name, digest))
    if (
      !project.assets.includes(name) ||
      !bytes ||
      !artwork.test(name) ||
      same(name, project.main.replace(/\.(tex|ltx)$/i, '.pdf'))
    )
      throw failure()
    return bytes
  }
  buffers(project: Project, edits?: Files) {
    if (!edits || !Object.keys(edits).length) return
    return new Map(Object.entries(edits).map(([n, d]) => [n, this.figure(project, n, d)]))
  }
  private remember(project: Project, name: string, digest: string, bytes: Buffer) {
    const key = this.figureKey(project, name, digest)
    if (this.figureBank.has(key)) return
    if (this.figureBytes + bytes.length > 192 * 1024 * 1024)
      throw Error('Figure edit memory limit reached. Save and reopen this project.')
    this.figureBank.set(key, bytes)
    this.figureBytes += bytes.length
  }
  private lastRoot = ''
  private cache = new Map<string, Saved>()
  private pending: Promise<void> = Promise.resolve()
  // A hidden T3 surface can keep writing while another paper is open. Only the
  // first sync of a canonical root in this desktop process qualifies for recovery.
  private readonly opened = new Set<string>()
  private readonly prior = new Map<string, boolean>()
  private readonly recoveries = new Map<string, string>()
  constructor(
    privateFolder: string,
    private readonly startedAt = Date.now() - process.uptime() * 1000,
  ) {
    this.store = path.resolve(privateFolder)
  }
  private enqueue(
    project: Project,
    files: Files,
    mode: 'sync' | 'accept' | 'reject' | 'keep',
    token?: string,
  ) {
    // Pin the exact revision before entering the queue. The next keystroke can
    // arrive while an earlier refresh is still copying artwork.
    const snapshot = {
      root: project.root,
      id: project.id,
      figureEdits: { ...project.figureEdits },
      main: project.main,
      files: { ...project.files },
      assets: [...project.assets],
    }
    const buffers = { ...files }
    const result = this.pending.then(async () => {
      const scope = key(path.resolve(snapshot.root))
      const first = mode === 'sync' && !this.opened.has(scope)
      this.opened.add(scope)
      const view = await this.inspect(snapshot, buffers, mode === 'keep' ? 'accept' : mode, token)
      if (mode === 'keep') return this.backupAndReset(snapshot, buffers, view, false)
      if (
        first &&
        view.conflicts.length === 1 &&
        !view.figures &&
        !view.unsupported.length &&
        !Object.keys(view.changes).length &&
        view.conflictSources?.[view.conflicts[0]] !== undefined
      ) {
        // A failing backup, changing writer or unsupported operation leaves the
        // normal conflict UI available. Never silently retry on a later poll.
        try {
          return await this.backupAndReset(snapshot, buffers, view, true)
        } catch {
          return this.inspect(snapshot, buffers, 'sync')
        }
      }
      return view
    })
    this.pending = result.then(
      () => {},
      () => {},
    )
    return result
  }
  sync(project: Project, files: Files = project.files): Promise<StageView> {
    return this.enqueue(project, files, 'sync')
  }
  async keepDraft(project: Project, files: Files, token: string) {
    await this.enqueue(project, files, 'keep', token)
  }

  async recoveryFolder(project: Project) {
    const id = hash(key(path.resolve(project.root))).slice(0, 24)
    const dir =
      this.recoveries.get(id) ??
      (this.prior.get(id) ? path.join(this.store, id, '.recovery') : undefined)
    if (!dir) throw failure()
    const info = await fs.lstat(dir)
    if (!info.isDirectory() || info.isSymbolicLink() || !same(await fs.realpath(dir), dir))
      throw unsafe()
    return dir
  }

  private async backupAndReset(
    project: Project,
    files: Files,
    view: StageView,
    automatic: boolean,
  ) {
    const entries = { ...view.changes, ...view.conflictSources }
    const names = Object.keys(entries)
    if (
      !names.length ||
      view.unsupported.length ||
      view.figures ||
      view.conflicts.some((name) => !Object.hasOwn(entries, name))
    )
      throw failure()
    const vault = path.dirname(view.root)
    const parent = path.join(vault, '.recovery')
    const archive = path.join(parent, randomUUID())
    const pending = new Map<string, Buffer>()
    let remaining = maxText
    for (const name of names) {
      checkName(name)
      if (!source.test(name) || !Object.hasOwn(project.files, name)) throw unsafe()
      const sourceFile = path.join(view.root, name)
      const info = await fs.lstat(sourceFile, { bigint: true })
      if (
        automatic &&
        [info.birthtimeMs, info.ctimeMs, info.mtimeMs].some((t) => Number(t) >= this.startedAt)
      )
        throw failure()
      const bytes = await checkedRead(sourceFile, remaining, info)
      if (bytes.toString('utf8').replace(/\r\n/g, '\n') !== entries[name]) throw failure()
      remaining -= bytes.length
      pending.set(name, bytes)
    }
    // Never store recovery sources in the working directory or in the paper.
    // Check raw bytes, including the previous line endings, before publication.
    await folder(parent)
    await fs.mkdir(archive, { mode: 0o700 })
    for (const [name, bytes] of pending) {
      const target = path.join(archive, name)
      await folder(path.dirname(target))
      await fs.writeFile(target, bytes, { flag: 'wx', mode: 0o600, flush: true })
      if (!(await checkedRead(target, maxText)).equals(bytes)) throw failure()
    }
    // A competing writer can still interrupt the reset. Keep the verified
    // backup discoverable even if there is no success notice for this batch.
    this.prior.set(path.basename(vault), true)
    // The revision includes all source, baseline and figure hashes. The existing
    // reject path also checks each displaced file against the authorized digest.
    await this.inspect(project, files, 'reject', view.token)
    this.recoveries.set(path.basename(vault), archive)
    return this.inspect(project, files, 'sync')
  }

  async graphic(
    project: Project,
    files: Files,
    token: string,
    name: string,
    convert: (bytes: Buffer) => Promise<Buffer | undefined>,
    current: () => boolean,
  ) {
    const task = this.pending.then(async () => {
      const view = await this.inspect(project, files, 'accept', token)
      if (
        !current() ||
        !project.assets.includes(name) ||
        !/\.pdf$/i.test(name) ||
        same(name, project.main.replace(/\.(tex|ltx)$/i, '.pdf')) ||
        view.conflicts.length ||
        view.unsupported.length ||
        view.figures ||
        Object.keys(view.changes).length
      )
        return
      const file = path.join(view.root, name)
      const prior = await checkedRead(file, maxFigure)
      const next = await convert(prior)
      if (!next || next.length > maxFigure || !current()) return
      await this.inspect(project, files, 'accept', token)
      if (!current()) return
      if (next.equals(prior)) return 'unchanged'
      await publish(path.dirname(view.root), file, hash(prior), next, {
        files: 1,
        bytes: maxFigure,
      })
      this.cache.delete(file)
      return hash(next)
    })
    this.pending = task.then(
      () => {},
      () => {},
    )
    return task
  }
  // Publish a checked batch to the private copy while holding the same
  // serialization queue used by sync/accept. Revalidate every old file and
  // roll back only bytes still owned by this operation on writer conflict.
  edit(
    project: Project,
    files: Files,
    token: string,
    edits: Files,
    current: () => boolean,
    authorize: () => Promise<boolean>,
  ) {
    const task = this.pending.then(async () => {
      const view = await this.inspect(project, files, 'accept', token)
      if (
        !current() ||
        Object.keys(view.changes).length ||
        view.conflicts.length ||
        view.unsupported.length ||
        view.figures
      )
        throw failure()
      const batch = []
      const vault = path.dirname(view.root)
      const room = { files: 16, bytes: maxText }
      const merged = { ...files, ...view.changes }
      for (const [name, text] of Object.entries(edits)) {
        checkName(name)
        if (
          !source.test(name) ||
          !Object.hasOwn(project.files, name) ||
          !Object.hasOwn(merged, name) ||
          typeof text !== 'string' ||
          /[\0\uFFFD]/.test(text) ||
          Buffer.byteLength(text) > maxText
        )
          throw failure()
        const file = path.join(view.root, name)
        const before = await checkedRead(file, maxText)
        if (before.toString('utf8').replace(/\r\n/g, '\n') !== merged[name].replace(/\r\n/g, '\n'))
          throw failure()
        batch.push({ file, before, after: Buffer.from(text) })
      }
      if (!batch.length || batch.length > 32) throw failure()
      if (
        Object.entries({ ...merged, ...edits }).reduce(
          (n, [file, text]) => n + (source.test(file) ? Buffer.byteLength(text) : 0),
          0,
        ) > maxText
      )
        throw tooLarge()
      if (!current() || !(await authorize()))
        throw Error('The turn or its permissions changed. No changes were published.')
      const written: typeof batch = []
      try {
        for (const item of batch) {
          if (!current()) throw failure()
          await publish(vault, item.file, hash(item.before), item.after, room)
          written.push(item)
          this.cache.delete(item.file)
        }
        if (!current()) throw failure()
      } catch (err) {
        let conflict = false
        for (const item of written.reverse()) {
          try {
            await publish(vault, item.file, hash(item.after), item.before, room)
          } catch {
            conflict = true
          }
          this.cache.delete(item.file)
        }
        if (conflict)
          throw Error('A concurrent write prevented rollback. Inspect the private working copy.')
        throw err
      }
    })
    this.pending = task.catch(() => {})
    return task
  }
  async accept(project: Project, files: Files, token: string): Promise<Files> {
    const view = await this.enqueue(project, files, 'accept', token)
    if (view.conflicts.length || view.unsupported.length) throw failure()
    // The renderer also checks its live revision before applying the group.
    // Only a subsequent sync that sees the new buffers advances the baseline.
    return view.changes
  }
  async reject(project: Project, files: Files, token: string): Promise<void> {
    await this.enqueue(project, files, 'reject', token)
  }

  private async snapshot(file: string, asText: boolean, fresh: boolean): Promise<Saved> {
    const info = await fs.lstat(file, { bigint: true })
    const stamp = regular(info)
    const cached = this.cache.get(file)
    if (!fresh && cached?.stamp === stamp) return cached
    const bytes = await checkedRead(file, asText ? maxText : maxAsset, info)
    const text = asText ? bytes.toString('utf8') : undefined
    const entry: Saved = { stamp, digest: hash(bytes) }
    if (text !== undefined && !/[\0\uFFFD]/.test(text)) entry.text = text.replace(/\r\n/g, '\n')
    this.cache.set(file, entry)
    return entry
  }

  private async inspect(
    project: Project,
    files: Files,
    mode: 'sync' | 'accept' | 'reject',
    token?: string,
  ): Promise<StageView> {
    const scope = JSON.stringify([project.id, project.root])
    if (scope !== this.scope) {
      this.figureBank.clear()
      this.figureBytes = 0
      this.scope = scope
    }
    const { author, id, vault, root, manifest } = await workingCopyLocation(this.store, project)
    await folder(vault)
    await folder(root)
    if (!this.prior.has(id)) {
      const backup = path.join(vault, '.recovery')
      const exists = await fs.lstat(backup).then(
        (info) => info.isDirectory() && !info.isSymbolicLink(),
        () => false,
      )
      this.prior.set(id, exists)
    }
    const room = await checkWriters(vault, root)
    if (root !== this.lastRoot) {
      this.lastRoot = root
      this.cache.clear()
    }
    const saved = await checkedRead(manifest, 8 * 1024 * 1024).catch((e) => {
      if (!missing(e)) throw e
    })
    const base = new Map<string, string>(saved ? JSON.parse(saved.toString('utf8')) : [])
    for (const [name, digest] of base) {
      checkName(name)
      if (
        !(source.test(name) || artwork.test(name)) ||
        typeof digest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(digest)
      )
        throw unsafe()
    }
    const draft = new Map<string, Draft>()
    const staged = new Map<string, Saved>()
    const seen = new Map<string, string>()
    const register = (name: string) => {
      checkName(name)
      if (seen.get(key(name)) !== undefined && seen.get(key(name)) !== name) throw unsafe()
      seen.set(key(name), name)
      if (seen.size > maxFiles) throw tooLarge()
    }
    const fresh = mode !== 'sync'
    let total = 0
    // The main-process Project is the allowlist. Never treat an IPC-supplied
    // filename, source path from an agent, or generated output as an input.
    for (const name of Object.keys(project.files)) {
      if (!source.test(name)) continue
      register(name)
      if (!Object.hasOwn(files, name) || typeof files[name] !== 'string') throw failure()
      const text = files[name].replace(/\r\n/g, '\n')
      if (/[\0\uFFFD]/.test(text)) throw Error('Use UTF-8 project sources.')
      total += Buffer.byteLength(text)
      if (total > maxText) throw tooLarge()
      draft.set(name, { digest: hash(text), text })
    }
    if (!draft.has(project.main) || !/\.(?:tex|ltx)$/i.test(project.main)) throw failure()
    const output = project.main.replace(/\.(?:tex|ltx)$/i, '.pdf')
    for (const name of project.assets) {
      if (!artwork.test(name) || same(name, output)) continue
      register(name)
      const asset = path.join(author, name)
      const { digest } = await this.snapshot(asset, false, fresh)
      const override = project.figureEdits?.[name]
      if (override) this.figure(project, name, override)
      draft.set(name, { digest: override || digest, asset })
    }
    let stagedSize = 0
    let entries = 0
    const visit = async (dir: string, relative = ''): Promise<void> => {
      for (const item of await fs.readdir(dir, { withFileTypes: true })) {
        if (item.name.startsWith('.')) continue
        if (++entries > maxFiles * 3) throw tooLarge()
        if (item.isSymbolicLink()) throw unsafe()
        const name = relative + item.name
        const file = path.join(dir, item.name)
        if (item.isDirectory()) {
          checkName(name)
          if (!same(file, await fs.realpath(file))) throw unsafe()
          await visit(file, name + '/')
          continue
        }
        if (!source.test(name) && !(artwork.test(name) && !same(name, output))) continue
        register(name)
        const data = await this.snapshot(file, source.test(name), fresh)
        if (data.text !== undefined) stagedSize += Buffer.byteLength(data.text)
        if (stagedSize > maxText) throw tooLarge()
        staged.set(name, data)
      }
    }
    await visit(root)
    const active = new Set([...staged.keys()].map((name) => path.join(root, name)))
    for (const file of draft.values()) if (file.asset) active.add(file.asset)
    for (const file of this.cache.keys()) if (!active.has(file)) this.cache.delete(file)
    const names = Array.from(new Set([...base.keys(), ...staged.keys(), ...draft.keys()])).sort()
    const revision = () =>
      hash(
        JSON.stringify([
          id,
          project.main,
          names
            .filter((n) => draft.has(n) || staged.has(n) || base.has(n))
            .map((n) => [n, draft.get(n)?.digest, staged.get(n)?.digest, base.get(n)]),
        ]),
      )
    if (fresh && token !== revision()) throw failure()
    const conflictSources: Files = Object.create(null)
    const figures: FigureChanges = Object.create(null)
    const changes: Files = Object.create(null),
      conflicts: string[] = [],
      unsupported: string[] = []
    const next = new Map<string, string>()
    for (const name of names) {
      const before = base.get(name),
        latest = draft.get(name),
        actual = staged.get(name)
      if (
        latest &&
        actual &&
        (actual.digest === latest.digest ||
          (latest.text !== undefined && latest.text === actual.text))
      ) {
        // In particular, accepted bytes are visible in the editor now.
        // Buffer text uses LF. Keep the hash of the raw bytes in the revision
        // token but compare the baseline to the normalized editor contents.
        next.set(name, latest.digest)
      } else if (!latest && !actual) {
        continue
      } else if (
        mode === 'reject' ||
        (mode === 'sync' &&
          (actual?.digest === before ||
            (actual?.text !== undefined && hash(actual.text) === before)))
      ) {
        const file = path.join(root, name)
        const bytes = latest?.asset
          ? project.figureEdits?.[name]
            ? this.figure(project, name, latest.digest)
            : await checkedRead(latest.asset, maxAsset)
          : latest?.text !== undefined
            ? Buffer.from(latest.text)
            : undefined
        if (bytes && hash(bytes) !== latest!.digest) throw failure()
        await publish(vault, file, actual?.digest, bytes, room)
        this.cache.delete(file)
        if (latest) {
          staged.set(name, { stamp: '', digest: latest.digest, text: latest.text })
          next.set(name, latest.digest)
        } else staged.delete(name)
      } else {
        if (before !== undefined) next.set(name, before)
        if (actual && latest?.asset && before !== undefined && artwork.test(name)) {
          if (before !== latest.digest) {
            conflicts.push(name)
            continue
          }
          const prior = project.figureEdits?.[name]
            ? this.figure(project, name, latest.digest)
            : await checkedRead(latest.asset, maxAsset)
          const nextBytes = await checkedRead(path.join(root, name), maxAsset)
          if (hash(nextBytes) !== actual.digest || hash(prior) !== latest.digest) throw failure()
          try {
            if (
              Math.max(nextBytes.length, prior.length) > maxFigure ||
              Math.min(prior.length, nextBytes.length) < 12
            )
              throw tooLarge()
            identify(name, prior)
            identify(name, nextBytes)
            if (/\.pdf$/i.test(name) && !nextBytes.subarray(-2048).includes('%%EOF'))
              throw failure()
          } catch {
            unsupported.push(name)
            continue
          }
          this.remember(project, name, latest.digest, prior)
          this.remember(project, name, actual.digest, nextBytes)
          figures[name] = { before: latest.digest, after: actual.digest }
        } else if (actual?.text === undefined || latest?.text === undefined || !source.test(name))
          unsupported.push(name)
        else if (before !== latest.digest) {
          conflicts.push(name)
          // Additions without a known common baseline always require review.
          if (before !== undefined) conflictSources[name] = actual.text
        } else changes[name] = actual.text
      }
    }
    if (mode !== 'accept') {
      const content = Buffer.from(JSON.stringify([...next]))
      if (!saved?.equals(content)) {
        const file = path.join(vault, randomUUID() + '.tmp')
        await fs.writeFile(file, content, { flag: 'wx', mode: 0o600 })
        await fs.rename(file, manifest)
      }
      base.clear()
      for (const [name, digest] of next) base.set(name, digest)
    }
    return {
      root,
      token: revision(),
      hasBackups: this.prior.get(id) || this.recoveries.has(id),
      ...(Object.keys(conflictSources).length ? { conflictSources } : {}),
      ...(this.recoveries.has(id) ? { recovery: path.basename(this.recoveries.get(id)!) } : {}),
      changes,
      conflicts,
      unsupported,
      ...(Object.keys(figures).length ? { figures } : {}),
    }
  }
}

// The CLI runs inside the provider's own process permissions. Limit it further
// to a PDF already mirrored into this exact working copy, and never overwrite
// an unreviewed edit. No separate service accepts arbitrary write commands.
export async function editWorkingFigure(
  root: string,
  name: string,
  transform: (b: Buffer) => Promise<Buffer | undefined>,
) {
  checkName(name)
  if (!/\.pdf$/i.test(name) || !same(root, await fs.realpath(root))) throw unsafe()
  const folder = path.dirname(root)
  if (
    !/^[a-f\d]{24}$/.test(path.basename(folder)) ||
    path.basename(path.dirname(folder)) !== 'writing-copies'
  )
    throw unsafe()
  const manifest = path.join(folder, '.base.json')
  const base = new Map<string, string>(
    JSON.parse((await checkedRead(manifest, 8 * 1024 * 1024)).toString('utf8')),
  )
  const file = path.join(root, name)
  if (!contains(root, file) || !base.has(name)) throw unsafe()
  const input = await checkedRead(file, maxFigure)
  const digest = hash(input)
  if (base.get(name) !== digest) throw failure()
  const next = await transform(input)
  if (!next || next.length > maxFigure) return 'unsupported'
  if (next.equals(input)) return 'unchanged'
  await publish(root, file, digest, next, { files: 1, bytes: maxFigure })
  return 'changed'
}
