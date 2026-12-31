import path from 'node:path'
import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { Files, Project } from './bridge'
import { invalidProjectName } from './file-actions.ts'
import { starterFiles, type Starter } from './templates.ts'
import { instantiate, type Recipe } from './template-model.ts'
const source = /\.(tex|ltx|bib|sty|cls|bst|tikz|txt|md)$/i
const media = /\.(pdf|png|jpe?g|eps|svg)$/i
const excluded = new Set([
  'node_modules',
  'tinytex',
  'release',
  'dist',
  'out',
  'target',
  'build',
  '__pycache__',
])
const ignored = (part: string) => part.startsWith('.') || excluded.has(part.toLowerCase())
const maxSources = 1000
export const relative = (root: string, name: string) =>
  path.relative(root, name).split(path.sep).join('/')

export async function createProject(folder: string, starter: Starter | Recipe = 'blank') {
  const name = path.basename(folder)
  const parent = await fs.realpath(path.dirname(folder))
  const target = path.join(parent, name)
  const recipe =
    typeof starter === 'string' ? starterFiles(starter, name) : instantiate(starter, name)
  const collision = () => Error('That folder already exists. Choose a new project name.')
  const exists = () =>
    fs.lstat(target).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return null
    })
  if (await exists()) throw collision()
  const stage = await fs.mkdtemp(path.join(parent, '.studio-project-'))
  const owned: string[] = []
  try {
    for (const dir of recipe.folders) await fs.mkdir(path.join(stage, dir))
    const inputs: Record<string, string | Buffer> = { ...recipe.files }
    for (const file of recipe.assets) {
      const assets = typeof __dirname === 'string' ? __dirname : 'src'
      inputs[file] = await fs.readFile(path.join(assets, path.basename(file)))
    }
    for (const [file, bytes] of Object.entries(inputs)) {
      const output = path.join(stage, file)
      const handle = await fs.open(output, 'wx')
      owned.push(output)
      try {
        await handle.writeFile(bytes)
      } finally {
        await handle.close()
      }
    }
    // Reopen from disk before publishing so a failed read leaves the old project intact.
    const result = await readProject(stage)
    for (const [file, bytes] of Object.entries(inputs)) {
      const matches =
        typeof bytes === 'string'
          ? result.disk[file] === bytes
          : (await fs.readFile(path.join(stage, file))).equals(bytes)
      if (!matches) throw Error('Could not verify ' + file)
    }
    // A directory rename on Windows cannot replace another directory, even an
    // empty one that appeared after the initial check. Never merge or retry.
    try {
      await fs.rename(stage, target)
    } catch (e) {
      if (await exists()) throw collision()
      throw e
    }
    result.project.root = target
    result.project.name = name
    if ('root' in recipe) {
      result.project.main = recipe.root
      result.project.opening = recipe.opening
    }
    return result
  } catch (e) {
    for (const file of owned) await fs.unlink(file).catch(() => {})
    for (const dir of [...recipe.folders].reverse())
      await fs.rmdir(path.join(stage, dir)).catch(() => {})
    await fs.rmdir(stage).catch(() => {})
    throw e
  }
}

export async function createFolder(project: Project, parent: string, name: string) {
  if (typeof name !== 'string' || invalidProjectName(name) || ignored(name))
    throw Error('Choose a visible folder name without paths or build directories.')
  if (parent !== '' && !project.folders.includes(parent))
    throw Error('Choose a folder in this project.')
  const base = path.join(project.root, parent)
  const leaf = parent ? parent + '/' + name : name
  if ((await fs.realpath(base)) !== base)
    throw Error('The parent folder changed. Reopen the project.')
  try {
    await fs.mkdir(path.join(base, name))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw Error('That name is already in use.')
    throw Error('Studio could not create that folder.')
  }
  project.folders.push(leaf)
  return leaf
}
export async function createSource(root: string, disk: Files, destination: string) {
  const file = path.join(await fs.realpath(path.dirname(destination)), path.basename(destination))
  const name = relative(root, file)
  if (
    path.isAbsolute(name) ||
    name.includes(':') ||
    name.split('/').some(ignored) ||
    !/\.(tex|bib|sty)$/i.test(name)
  ) {
    throw Error(
      'Choose a new .tex, .bib or .sty file inside a visible source folder in this project.',
    )
  }
  if (Object.hasOwn(disk, name)) throw Error('This file is already open in the project.')
  if (Object.keys(disk).length >= maxSources)
    throw Error('This project already has 1,000 source files.')
  await fs.writeFile(file, '', { flag: 'wx' })
  disk[name] = ''
  return name
}

export async function readProject(root: string, sample = false) {
  const disk: Files = Object.create(null)
  const files: Files = Object.create(null)
  const assets: string[] = []
  const folders: string[] = []
  root = await fs.realpath(root)
  let size = 0,
    count = 0
  async function walk(dir: string) {
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      if (item.isSymbolicLink() || ignored(item.name)) continue
      const abs = path.join(dir, item.name)
      if (item.isDirectory()) {
        folders.push(relative(root, abs))
        await walk(abs)
        continue
      }
      if (!item.isFile()) continue
      const name = relative(root, abs)
      if (media.test(name)) assets.push(name)
      if (!source.test(name)) continue
      size += (await fs.stat(abs)).size
      if (++count > maxSources || size > 12 * 1024 * 1024)
        throw Error('Open a smaller paper folder (up to 1,000 sources and 12 MB of text).')
      const text = await fs.readFile(abs, 'utf8')
      if (text.includes('\uFFFD') || text.includes('\0'))
        throw Error('Expected UTF-8 text in ' + name)
      disk[name] = text
      files[name] = text.replace(/\r\n/g, '\n')
    }
  }
  await walk(root)
  const tex = Object.keys(files)
    .filter((f) => /\.(tex|ltx)$/i.test(f))
    .sort((a, b) => a.length - b.length)
  const main =
    tex.find((f) => /^main\.tex$/i.test(f)) ||
    tex.find((f) => /^\s*\\documentclass/m.test(files[f])) ||
    tex[0]
  if (!main) throw Error('Choose a project folder that contains a .tex file.')
  const project: Project = {
    id: randomUUID(),
    root,
    files,
    assets,
    folders,
    main,
    name: path.basename(root),
    sample,
  }
  return { project, disk }
}
// Stage a complete sibling first. A failed write must never truncate the destination.
async function replaceFile(file: string, data: string | Uint8Array, verify: () => Promise<void>) {
  const tmp = path.join(path.dirname(file), '.studio-' + randomUUID() + '.tmp')
  const handle = await fs.open(tmp, 'wx')
  try {
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await verify()
    await fs.rename(tmp, file)
  } finally {
    await fs.unlink(tmp).catch(() => {})
  }
}

export async function exportPdf(file: string, bytes: Uint8Array) {
  if (
    path.extname(file).toLowerCase() !== '.pdf' ||
    Buffer.from(bytes.subarray(0, 5)).toString() !== '%PDF-'
  ) {
    throw Error('Export requires a PDF and a .pdf filename.')
  }
  async function fingerprint() {
    const stat = await fs.lstat(file).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return null
    })
    if (!stat) return null
    if (!stat.isFile()) throw Error('Choose a regular PDF file.')
    return [stat.ino, stat.size, stat.mtimeMs].join(':')
  }
  const original = await fingerprint()
  await replaceFile(file, bytes, async () => {
    if ((await fingerprint()) !== original)
      throw Error('The destination changed during export. Choose another filename.')
  })
}

export async function saveFiles(
  root: string,
  disk: Files,
  updates: Files,
  figures: { name: string; before: Buffer; after: Buffer }[] = [],
): Promise<{ saved: string[]; error?: string }> {
  const saved: string[] = []
  try {
    const files = Object.entries(updates).map(([name, text]) => {
      if (!Object.hasOwn(disk, name) || typeof text !== 'string')
        throw Error('Unknown source file.')
      const file = path.join(root, name)
      const original = disk[name]
      const raw = original.includes('\r\n') ? text.replace(/\r?\n/g, '\r\n') : text
      const verify = async () => {
        if ((await fs.realpath(file)) !== file || (await fs.readFile(file, 'utf8')) !== original) {
          throw Error(
            name + ' changed outside Studio. Copy your edits before reopening the folder.',
          )
        }
      }
      return { name, file, raw, verify }
    })
    const graphics = figures.map(({ name, before, after }) => {
      const file = path.join(root, name)
      const verify = async () => {
        const stat = await fs.lstat(file)
        if (
          !stat.isFile() ||
          stat.nlink !== 1 ||
          stat.size !== before.length ||
          (await fs.realpath(file)) !== file ||
          !(await fs.readFile(file)).equals(before)
        )
          throw Error(name + ' changed outside Studio. Your figure edit is still unsaved.')
      }
      return { name, file, after, verify }
    })
    for (const graphic of graphics) await graphic.verify()
    // Ordinary conflicts abort the batch. Recheck before each rename in case a
    // different editor saved during staging, and report any completed writes.
    for (const file of files) await file.verify()
    for (const file of files) {
      await replaceFile(file.file, file.raw, file.verify)
      disk[file.name] = file.raw
      saved.push(file.name)
    }
    for (const { name, file, after, verify } of graphics) {
      await replaceFile(file, after, verify)
      saved.push(name)
    }
    return { saved }
  } catch (e) {
    return { saved, error: e instanceof Error ? e.message : String(e) }
  }
}
