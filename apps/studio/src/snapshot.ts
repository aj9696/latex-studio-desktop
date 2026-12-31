import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { Compiler, inputFile, skippedDirs } from './compiler.ts'
import { revisionInputs, trackedInputs } from './git-reader.ts'
import type { Files, Result } from './bridge'
import type { Frozen } from './snapshot-types'

export const mib = 1024 * 1024
const source = /\.(tex|ltx|bib|sty|cls|bst|tikz|txt|md)$/i
export const digest = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')
const output = (main: string) => main.replace(/\.(tex|ltx)$/i, '.pdf').toLowerCase()
export const supported = (name: string) =>
  (inputFile.test(name) || source.test(name)) &&
  !name.split('/').some((p) => p.startsWith('.') || skippedDirs.has(p.toLowerCase()))
export function validPath(name: string) {
  if (
    typeof name !== 'string' ||
    !name ||
    name.length > 4096 ||
    name
      .split('/')
      .some(
        (part) =>
          !part ||
          part.startsWith('.') ||
          skippedDirs.has(part.toLowerCase()) ||
          /[\\:*?"<>|\x00-\x1f\uFFFD]|[. ]$/.test(part) ||
          /^(?:aux|con|prn|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part),
      )
  )
    throw Error('Invalid project path.')
  return name
}
export type Capture = {
  proposed?: boolean
  view: Frozen
  raw: Map<string, Buffer>
  size: number
  diskId?: string
}
export function createCapture(
  raw: Map<string, Buffer>,
  folders: string[],
  main: string,
  label: string,
  pdf?: Uint8Array,
): Capture {
  if (!raw.has(main) || !/\.(tex|ltx)$/i.test(main))
    throw Error('This snapshot has no matching root document.')
  const files: Files = Object.create(null)
  const assets: Record<string, Uint8Array> = Object.create(null)
  const inputs: Record<string, string> = Object.create(null)
  const hash = createHash('sha256').update(JSON.stringify([main, folders.slice().sort()]))
  const names = new Set<string>()
  let size = 0,
    text = 0,
    sources = 0
  if (raw.size > 5000 || folders.length > 5000) throw Error('Too many project inputs.')
  for (const name of [...folders, ...[...raw.keys()].sort()]) {
    const lower = validPath(name).toLowerCase()
    if (names.has(lower)) throw Error('Paths collide on Windows.')
    names.add(lower)
    const data = raw.get(name)
    if (!data) continue
    if (!supported(name) || lower === output(main)) throw Error('Unexpected document input.')
    if (data.length > 24 * mib || (size += data.length) > 48 * mib)
      throw Error('A project checkpoint supports 48 MiB of inputs and 24 MiB per individual asset.')
    if (source.test(name)) {
      const value = data.toString('utf8')
      if (
        ++sources > 1000 ||
        (text += data.length) > 12 * mib ||
        /[\0\uFFFD]/.test(value) ||
        !Buffer.from(value).equals(data)
      )
        throw Error('Expected up to 1,000 UTF-8 source files and 12 MiB of text.')
      files[name] = value.replace(/\r\n/g, '\n')
    } else assets[name] = data
    inputs[name] = digest(data)
    hash.update(JSON.stringify([name, inputs[name]]))
  }
  if (pdf && (pdf.length > 24 * mib || Buffer.from(pdf).toString('ascii', 0, 5) !== '%PDF-'))
    throw Error('Cannot retain this PDF. Save the project inputs alone.')
  const view: Frozen = {
    token: randomUUID(),
    hash: hash.digest('hex'),
    main,
    label,
    folders,
    files,
    assets,
    pdf,
    inputs,
  }
  return { view, raw, size: size + (pdf?.length ?? 0) }
}

export async function gitSnapshot(root: string, commit: string, preferred?: string) {
  const raw = await revisionInputs(root, commit, supported)
  const roots = [...raw.keys()]
    .filter((n) => /\.(tex|ltx)$/i.test(n))
    .sort((a, b) => a.length - b.length)
  const main =
    roots.find((n) => n === preferred) ??
    roots.find((n) => /^main\.tex$/i.test(n)) ??
    roots.find((n) => /^\s*\\documentclass/m.test(raw.get(n)!.toString())) ??
    roots[0]
  if (!main) throw Error('No LaTeX root in this revision.')
  const folders = new Set<string>()
  for (const name of raw.keys()) {
    if (name.toLowerCase() === output(main)) {
      raw.delete(name)
      continue
    }
    let dir = path.posix.dirname(name)
    while (dir !== '.') {
      folders.add(dir)
      dir = path.posix.dirname(dir)
    }
  }
  const captured = createCapture(raw, [...folders], main, commit.slice(0, 8))
  captured.view.tracked = await trackedInputs(root)
  return captured
}

const moved = () =>
  Error('The project changed during capture. Reopen any changed files and try again.')
async function inventory(root: string, main: string) {
  const items = new Map<string, string>()
  const identities: Record<string, string> = Object.create(null)
  const folders: string[] = []
  let bytes = 0
  const stamp = async (name: string, folder = false) => {
    const full = path.join(root, name)
    const s = await fs.lstat(full, { bigint: true })
    if (
      s.isSymbolicLink() ||
      folder !== s.isDirectory() ||
      (!folder && !s.isFile()) ||
      (await fs.realpath(full)) !== full
    )
      throw moved()
    if (!folder && ((bytes += Number(s.size)) > 48 * mib || s.size > BigInt(24 * mib)))
      throw Error('Too many input bytes for a project checkpoint.')
    items.set(name, [s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':'))
    if (!folder) identities[name] = digest([s.dev, s.ino, s.birthtimeNs].join(':'))
    if (items.size > 10000) throw Error('Too many project inputs.')
  }
  await stamp('', true)
  async function walk(dir: string) {
    const children = await fs.readdir(path.join(root, dir), { withFileTypes: true })
    for (const f of children.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (f.name.startsWith('.') || skippedDirs.has(f.name.toLowerCase()) || f.isSymbolicLink())
        continue
      const name = dir ? dir + '/' + f.name : f.name
      if (f.isDirectory()) {
        folders.push(validPath(name))
        await stamp(name, true)
        await walk(name)
      } else if (f.isFile() && supported(name) && name.toLowerCase() !== output(main)) {
        await stamp(validPath(name))
      }
    }
  }
  await walk('')
  return { items, folders, identities, id: digest(JSON.stringify([...items])) }
}

export async function draftSnapshot(
  root: string,
  main: string,
  files: Files,
  expected?: Files,
  afterRead?: (name: string) => Promise<void>,
) {
  const before = await inventory(root, main)
  const raw = new Map<string, Buffer>()
  const dirs = new Set(['', ...before.folders])
  for (const name of before.items.keys()) {
    if (dirs.has(name)) continue
    const full = path.join(root, name)
    if ((await fs.realpath(full)) !== full) throw moved()
    const bytes = await fs.readFile(full)
    if (source.test(name)) {
      if (
        !Object.hasOwn(files, name) ||
        typeof files[name] !== 'string' ||
        (expected && (!Object.hasOwn(expected, name) || !Buffer.from(expected[name]).equals(bytes)))
      )
        throw moved()
      const saved = bytes.toString('utf8')
      const content = files[name]
      raw.set(
        name,
        content === saved.replace(/\r\n/g, '\n')
          ? bytes
          : Buffer.from(saved.includes('\r\n') ? content.replace(/\r?\n/g, '\r\n') : content),
      )
    } else raw.set(name, bytes)
    if (afterRead) await afterRead(name)
  }
  if (Object.keys(files).some((n) => !raw.has(n) || !source.test(n))) throw moved()
  if (before.id !== (await inventory(root, main)).id) throw moved()
  const draft = createCapture(raw, before.folders, main, 'Working draft')
  draft.view.identities = before.identities
  draft.diskId = before.id
  return draft
}

export async function renderCapture(capture: Capture, tools: string): Promise<Result> {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'studio-revision-'))
  const engine = new Compiler(tools)
  try {
    for (const [name, data] of capture.raw) {
      const full = path.join(root, validPath(name))
      await fs.mkdir(path.dirname(full), { recursive: true })
      await fs.writeFile(full, data, { flag: 'wx' })
    }
    const result = await engine.build({
      root,
      main: capture.view.main,
      buffers: new Map(),
      mode: 'full',
    })
    const relative = (file: string) => path.relative(root, file).split(path.sep).join('/')
    return {
      ...result,
      log: result.log.slice(-10000),
      sync: result.sync.map((p) => ({ ...p, file: relative(p.file) })),
      diagnostics: result.diagnostics.map((d) => ({ ...d, file: relative(d.file) })),
    }
  } finally {
    await engine.dispose()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
}
