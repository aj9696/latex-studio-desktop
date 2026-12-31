import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { safeStorage } from 'electron'
import type { Project, ProjectMemory } from '../src/bridge'
import { hasMemory, validateMemory } from '../src/project-memory.ts'

type Folder = Pick<Project, 'id' | 'root'>
type Protector = Pick<
  typeof safeStorage,
  'isEncryptionAvailable' | 'encryptString' | 'decryptString'
>

// A replacement folder at the same path must not inherit the former author's notes.
export async function projectIdentity(root: string) {
  const folder = await lstat(root, { bigint: true })
  if (!folder.isDirectory()) throw Error('Reopen the project folder.')
  return createHash('sha256')
    .update([root, folder.dev, folder.ino, folder.birthtimeNs].join('\0'))
    .digest('hex')
}

export class ProjectMemoryStore {
  private cached?: { project: string; key: string; memory: ProjectMemory }
  private pending = Promise.resolve()
  constructor(
    private directory: string,
    private storage: Protector,
  ) {}

  // Serialized per Studio window. The steady-state editor sync never reads disk.
  private sequence<T>(operation: () => Promise<T>) {
    const result = this.pending.then(operation)
    this.pending = result.then(
      () => {},
      () => {},
    )
    return result
  }

  private path(key: string) {
    return join(this.directory, 'paper-memory-' + key + '.bin')
  }

  private async read(key: string): Promise<ProjectMemory> {
    try {
      const file = this.path(key)
      const stat = await lstat(file).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (!stat) return { notes: '', protectedPhrases: [] }
      if (!stat.isFile() || stat.size > 32768 || !this.storage.isEncryptionAvailable())
        throw Error()
      const saved = JSON.parse(this.storage.decryptString(await readFile(file)))
      if (saved.key !== key || saved.version !== 1) throw Error()
      return validateMemory(saved.memory)
    } catch {
      // Don't expose parse fragments, decrypted text or profile paths through IPC.
      throw Error('Studio could not read this project’s memory. Native agent edits are paused.')
    }
  }

  load(project: Folder) {
    return this.sequence(async () => {
      if (this.cached?.project === project.id) return this.cached.memory
      const key = await projectIdentity(project.root)
      const memory = await this.read(key)
      this.cached = { project: project.id, key, memory }
      return memory
    })
  }

  save(project: Folder, expected: ProjectMemory, next: ProjectMemory, check: () => void) {
    return this.sequence(async () => {
      const memory = validateMemory(next)
      const key = await projectIdentity(project.root)
      if (key !== this.cached?.key || project.id !== this.cached.project)
        throw Error('Reopen memory for this project.')
      const saved = await this.read(key)
      if (JSON.stringify(saved) !== JSON.stringify(validateMemory(expected))) {
        this.cached = undefined
        throw Error('Memory changed. Copy your edits and reopen memory before saving.')
      }
      const file = this.path(key)
      if (!hasMemory(memory)) {
        check()
        if (hasMemory(saved)) await unlink(file)
      } else {
        if (!this.storage.isEncryptionAvailable()) throw Error('Windows encryption is unavailable.')
        const tmp = file + '.' + randomUUID() + '.tmp'
        try {
          const data = this.storage.encryptString(JSON.stringify({ version: 1, key, memory }))
          await writeFile(tmp, data, { flag: 'wx', flush: true })
          check()
          await rename(tmp, file)
        } finally {
          await unlink(tmp).catch(() => {})
        }
      }
      this.cached = { project: project.id, key, memory }
      return memory
    })
  }
}
