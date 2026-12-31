import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type { TexCatalog, TexPackage } from './tex-catalog.ts'
import {
  archiveName,
  canInstall,
  download,
  fontMaps,
  unpack,
  verified,
} from './tex-store-archive.ts'

export { canInstall }
interface InstallOptions {
  offline?: boolean
  signal?: AbortSignal
}
const mapPath = 'fonts/map/pdftex/updmap/pdftex.map'
const treeName = /^tree-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/
const marker = '.studio-texmf'
const stores = new Map<string, Promise<unknown>>()

async function directory(path: string) {
  await fs.mkdir(path, { recursive: true })
  const st = await fs.lstat(path)
  if (
    !st.isDirectory() ||
    st.isSymbolicLink() ||
    (await fs.realpath(path)).toLowerCase() !== path.toLowerCase()
  )
    throw Error('Invalid TeX package storage folder.')
}

async function read(path: string, limit: number) {
  const st = await fs.lstat(path).catch(() => undefined)
  if (!st) return
  if (!st.isFile() || st.nlink !== 1 || st.size > limit)
    throw Error('Invalid cached TeX package file.')
  return fs.readFile(path)
}

async function publish(path: string, bytes: Buffer | string, signal: AbortSignal) {
  const temp = join(dirname(path), 'new-' + randomUUID())
  try {
    await fs.writeFile(temp, bytes, { flag: 'wx', signal })
    signal.throwIfAborted()
    await fs.rename(temp, path)
  } finally {
    await fs.unlink(temp).catch(() => {})
  }
}

// A batch is a transaction. Running compilers keep reading the last immutable
// tree while we assemble the next one. A single rename makes it visible.
export class TeXStore {
  private readonly root: string
  private readonly texRoot: string
  private readonly catalog: TexCatalog
  private packages = new Set<string>()
  private tree?: string

  constructor(texRoot: string, userData: string, catalog: TexCatalog) {
    if (!/^\d{4}$/.test(String(catalog.release))) throw Error('Invalid TeX Live release.')
    this.root = resolve(userData, 'tex-packages', String(catalog.release))
    this.texRoot = resolve(texRoot)
    this.catalog = catalog
  }

  get installed(): ReadonlySet<string> {
    return this.packages
  }
  get texmfHome() {
    return this.tree?.replaceAll('\\', '/')
  }

  canResolve(name: string) {
    try {
      this.plan([name])
      return true
    } catch {
      return false
    }
  }

  async open() {
    const bytes = await read(join(this.root, 'active.json'), 1024 * 1024).catch(() => undefined)
    if (!bytes) return
    try {
      const { tree, packages } = JSON.parse(bytes.toString('utf8'))
      if (typeof tree !== 'string' || !treeName.test(tree) || !Array.isArray(packages)) return
      const names = new Set<string>()
      for (const [name, checksum] of packages) {
        const pkg = this.catalog.packages.get(name)
        if (!pkg || pkg.checksum !== checksum || !canInstall(pkg)) return
        names.add(name)
      }
      const path = join(this.root, tree)
      const stat = await fs.lstat(path)
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        (await fs.realpath(path)).toLowerCase() !== path.toLowerCase()
      )
        return
      if ((await read(join(path, marker), 128))?.toString() !== tree) return
      this.tree = path
      this.packages = names
    } catch {
      /* A missing or incompatible generation can be rebuilt from verified archives. */
    }
  }

  // Only at application startup, before spawning any TeX workers. Never retire
  // a generation under an existing compiler, or traverse links in the cache.
  async collectGarbage() {
    if (!this.tree || stores.has(this.root.toLowerCase())) return
    const current = basename(this.tree)
    const dirs = await fs.readdir(this.root, { withFileTypes: true })
    for (const dir of dirs) {
      if (!dir.isDirectory() || !treeName.test(dir.name) || dir.name === current) continue
      const path = join(this.root, dir.name)
      try {
        if ((await fs.realpath(path)).toLowerCase() !== path.toLowerCase()) continue
        if ((await read(join(path, marker), 128))?.toString() !== dir.name) continue
        const active = await read(join(this.root, 'active.json'), 1024 * 1024)
        if (
          !active ||
          JSON.parse(active.toString()).tree !== current ||
          stores.has(this.root.toLowerCase())
        )
          return
        await fs.rm(path, { recursive: true, force: true })
      } catch {
        /* Cleanup can wait until the next launch. */
      }
    }
  }

  private plan(names: readonly string[]) {
    const queue = new Map<string, TexPackage>()
    let total = 0
    const add = (name: string) => {
      if (this.catalog.installed.has(name) || this.packages.has(name) || queue.has(name)) return
      const pkg = this.catalog.packages.get(name)
      if (!pkg || !canInstall(pkg))
        throw Error('This package needs features outside the bundled TeX runtime.')
      total += pkg.size
      if (queue.size >= 32 || total > 64 * 1024 * 1024)
        throw Error('This package request exceeds the download limit.')
      queue.set(name, pkg)
      for (const dep of pkg.dependencies) add(dep)
    }
    names.forEach(add)
    return [...queue.values()]
  }

  private async archive(pkg: TexPackage, offline: boolean, signal: AbortSignal) {
    const filename = archiveName(pkg)
    const cache = join(this.root, 'archives', filename)
    let corrupt = false
    for (const path of [cache, join(this.texRoot, 'tlpkg', 'studio-archives', filename)]) {
      const bytes = await read(path, pkg.size).catch(() => {
        corrupt = true
        return undefined
      })
      if (!bytes) continue
      if (verified(pkg, bytes)) return bytes
      corrupt = true
    }
    if (offline) {
      if (corrupt) throw Error('The cached copy of ' + pkg.name + ' failed verification.')
      throw Error('Connect to the internet once to download ' + pkg.name + '.')
    }
    const bytes = await download(pkg, this.catalog.release, signal)
    await publish(cache, bytes, signal)
    return bytes
  }

  // Serialize updates even when several compilers use the same profile.
  async install(names: readonly string[], options: InstallOptions = {}): Promise<string[]> {
    const key = this.root.toLowerCase()
    const last = stores.get(key)
    const pending = Promise.resolve(last)
      .catch(() => {})
      .then(() => this.installBatch(names, options))
    stores.set(key, pending)
    try {
      return await pending
    } finally {
      if (stores.get(key) === pending) stores.delete(key)
    }
  }

  private async installBatch(names: readonly string[], options: InstallOptions) {
    const deadline = AbortSignal.timeout(45_000)
    const controller = new AbortController()
    const signal = AbortSignal.any([
      controller.signal,
      deadline,
      ...(options.signal ? [options.signal] : []),
    ])
    signal.throwIfAborted()
    await this.open()
    const batch = this.plan(names)
    if (!batch.length) return []
    await directory(dirname(this.root))
    await directory(this.root)
    await directory(join(this.root, 'archives'))
    const stage = join(this.root, 'tree-' + randomUUID())
    await fs.mkdir(stage)
    try {
      if (this.tree) {
        await fs.cp(this.tree, stage, {
          recursive: true,
          filter: async (path) => {
            signal.throwIfAborted()
            if (basename(path) === marker) return false
            const st = await fs.lstat(path)
            if (!(st.isDirectory() || (st.isFile() && st.nlink === 1)))
              throw Error('Invalid TeX package cache.')
            return true
          },
        })
      }
      const namesAfter = new Set(this.packages)
      const maps: Buffer[] = []
      let expanded = 0
      // Bound downloads independently from decompression and disk writes.
      for (let start = 0; start < batch.length; start += 4) {
        const group = batch.slice(start, start + 4)
        const data = await Promise.all(
          group.map((pkg) => this.archive(pkg, !!options.offline, signal)),
        )
        for (const [index, pkg] of group.entries()) {
          signal.throwIfAborted()
          const files = await unpack(this.texRoot, pkg, data[index], signal)
          for (const [relative, content] of files) {
            expanded += content.length
            if (expanded > 192 * 1024 * 1024) throw Error('This TeX package request is too large.')
            const path = join(stage, relative)
            await fs.mkdir(dirname(path), { recursive: true })
            await fs.writeFile(path, content, { flag: 'wx', signal })
          }
          for (const entry of fontMaps(pkg)) maps.push(files.get(entry)!)
          namesAfter.add(pkg.name)
        }
      }
      // pdfTeX reads one master map. Extend a private copy instead of running
      // updmap, which would modify a shared TeX configuration.
      if (maps.length) {
        const target = join(stage, mapPath)
        const initial =
          (await read(target, 16 * 1024 * 1024)) ??
          (await fs.readFile(join(this.texRoot, 'texmf-var', mapPath)))
        await fs.mkdir(dirname(target), { recursive: true })
        await fs.writeFile(
          target,
          Buffer.concat([initial, ...maps.flatMap((map) => [Buffer.from('\n'), map])]),
          { signal },
        )
      }
      const packages = Array.from(namesAfter, (name) => [
        name,
        this.catalog.packages.get(name)!.checksum,
      ])
      await fs.writeFile(join(stage, marker), basename(stage), { flag: 'wx', signal })
      await publish(
        join(this.root, 'active.json'),
        JSON.stringify({ tree: basename(stage), packages }),
        signal,
      )
      this.tree = stage
      this.packages = namesAfter
      return batch.map((pkg) => pkg.name)
    } catch (error) {
      controller.abort()
      await fs.rm(stage, { recursive: true, force: true }).catch(() => {})
      if (deadline.aborted) throw Error('Downloading TeX packages took too long. Please retry.')
      throw error
    }
  }
}
