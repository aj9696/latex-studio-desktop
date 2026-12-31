import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Files, Project, WorkspacePosition } from './bridge'
import { inputFile, skippedDirs } from './compiler.ts'
import { readProject } from './project.ts'

type Protector = { encryptString(text: string): Buffer; decryptString(bytes: Buffer): string }
type ProjectData = Awaited<ReturnType<typeof readProject>>
type RecordV1 = {
  version: 1
  root: string
  folder: string
  inputs: string
  position: WorkspacePosition
}
const limit = 256 * 1024
const local = (root: string) =>
  path.isAbsolute(root) && (process.platform !== 'win32' || /^[A-Za-z]:\\/.test(root))

async function folderId(root: string) {
  if (!local(root) || (await fs.realpath(root)) !== root) throw Error('Folder moved.')
  const s = await fs.lstat(root, { bigint: true })
  if (!s.isDirectory()) throw Error('Not a project folder.')
  return [s.dev, s.ino, s.birthtimeNs].join(':')
}

const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
function fingerprint(parts: Map<string, string>) {
  const h = createHash('sha256')
  for (const name of [...parts.keys()].sort()) h.update(JSON.stringify([name, parts.get(name)]))
  return h.digest('hex')
}

// Match the compiler's accepted inputs, including non-editor data and class dependencies.
// Hash each asset once on opening. Saving a file never grants trust to unrelated disk edits.
async function inspect({ project: { root }, disk }: ProjectData) {
  const parts = new Map(Object.entries(disk).map(([name, raw]) => [name, hash(raw)]))
  const pending: string[] = []
  async function walk(dir: string) {
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      if (item.isSymbolicLink() || item.name.startsWith('.')) continue
      const file = path.join(dir, item.name)
      if (item.isDirectory() && !skippedDirs.has(item.name.toLowerCase())) await walk(file)
      else if (item.isFile() && inputFile.test(item.name)) {
        const name = path.relative(root, file).split(path.sep).join('/')
        if (!parts.has(name)) pending.push(name)
        if (parts.size + pending.length > 5000) throw Error('Too many project inputs.')
      }
    }
  }
  await walk(root)
  async function scan() {
    let name: string | undefined
    while ((name = pending.pop()) !== undefined) {
      const h = createHash('sha256')
      for await (const buf of createReadStream(path.join(root, name), {
        highWaterMark: 512 * 1024,
      }))
        h.update(buf)
      parts.set(name, h.digest('hex'))
    }
  }
  await Promise.all(Array.from({ length: Math.min(pending.length, 4) }, scan))
  return parts
}

function positionValid(p: WorkspacePosition, files: Files) {
  const present = (name: string) => typeof name === 'string' && Object.hasOwn(files, name)
  const number = (n: number) => Number.isSafeInteger(n) && n > 0 && n <= 12 * 1024 * 1024 + 1
  if (
    !p ||
    !present(p.main) ||
    !/\.(tex|ltx)$/i.test(p.main) ||
    !number(p.line) ||
    !number(p.column) ||
    !Array.isArray(p.tabs) ||
    p.tabs.length > 1000 ||
    !p.tabs.every(present)
  )
    return false
  const remaining = new Set(p.tabs)
  if (remaining.size !== p.tabs.length || !remaining.delete(p.active)) return false
  if (p.cursors === undefined) return true
  if (!Array.isArray(p.cursors) || p.cursors.length > remaining.size) return false
  for (const c of p.cursors) {
    if (!c || !remaining.delete(c.file) || !number(c.line) || !number(c.column)) return false
  }
  return true
}

export class LastProject {
  private file: string
  private protector: Protector
  private state?: { id: string; record: RecordV1; parts: Map<string, string> }
  constructor(file: string, protector: Protector) {
    this.file = file
    this.protector = protector
  }

  private async forget() {
    this.state = undefined
    await fs.unlink(this.file).catch(() => {})
  }

  // No record means first launch or a profile from a version without auto-reopen.
  async restore(): Promise<{ data?: ProjectData; notice?: string }> {
    try {
      const stat = await fs.lstat(this.file).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
      if (!stat) return {}
      if (!stat.isFile() || stat.size > limit) throw Error('Invalid profile.')
      const r: RecordV1 = JSON.parse(this.protector.decryptString(await fs.readFile(this.file)))
      if (r.version !== 1 || (await folderId(r.root)) !== r.folder) throw Error('Project changed.')
      const data = await readProject(r.root)
      if (data.project.root !== r.root || !positionValid(r.position, data.disk))
        throw Error('Invalid workspace.')
      const parts = await inspect(data)
      if (fingerprint(parts) !== r.inputs) throw Error('Inputs changed.')
      const { position } = r
      data.project.main = position.main
      data.project.position = position
      this.state = { id: data.project.id, record: r, parts }
      return { data }
    } catch {
      await this.forget()
      return {
        notice:
          'The last project changed or is unavailable. Showing the example. Use Open folder to reopen it.',
      }
    }
  }

  async remember(data: ProjectData) {
    const { root, id, main } = data.project
    try {
      const folder = await folderId(root)
      const parts = await inspect(data)
      this.state = {
        id,
        parts,
        record: {
          version: 1,
          root,
          folder,
          inputs: fingerprint(parts),
          position: { main, active: main, tabs: [main], line: 1, column: 1 },
        },
      }
      return await this.write()
    } catch {
      await this.forget()
      return false
    }
  }

  async position(project: Project, p: WorkspacePosition) {
    if (!this.state || this.state.id !== project.id || !positionValid(p, project.files)) return
    const { main, active, tabs, line, column } = p
    const next: WorkspacePosition = { main, active, tabs: [...tabs], line, column }
    if (p.cursors?.length)
      next.cursors = p.cursors.map(({ file, line, column }) => ({ file, line, column }))
    const record = this.state.record
    if (JSON.stringify(record.position) === JSON.stringify(next)) return
    project.main = main
    project.position = next
    record.position = next
    await this.write()
  }

  async saved(data: ProjectData, names: string[], pdf?: { file: string; bytes: Uint8Array }) {
    if (!this.state || this.state.id !== data.project.id) return
    const { record, parts } = this.state
    for (const name of names) parts.set(name, hash(data.disk[name]))
    if (pdf) {
      const rel = path.relative(record.root, pdf.file)
      const dirs = rel.split(path.sep)
      if (
        path.isAbsolute(rel) ||
        dirs.some((d) => d.startsWith('.') || skippedDirs.has(d.toLowerCase()))
      )
        return
      parts.set(dirs.join('/'), hash(pdf.bytes))
    }
    record.inputs = fingerprint(parts)
    await this.write()
  }

  private async write() {
    const temp = this.file + '.' + randomUUID()
    try {
      const encrypted = this.protector.encryptString(JSON.stringify(this.state!.record))
      if (encrypted.length > limit) throw Error('Workspace metadata too large.')
      await fs.writeFile(temp, encrypted, { flag: 'wx', mode: 0o600 })
      await fs.rename(temp, this.file)
      return true
    } catch {
      await this.forget()
      return false
    } finally {
      await fs.unlink(temp).catch(() => {})
    }
  }
}
