import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { Compiler } from './compiler.ts'
import { invalidProjectName } from './file-actions.ts'
import { createProject, relative } from './project.ts'
import {
  type Recipe,
  type Edition,
  type TemplateAction,
  type TemplateResult,
  validateRecipe,
} from './template-model.ts'
import { checkMaterial } from './capture-template.ts'

type Protector = {
  isEncryptionAvailable(): boolean
  encryptString(input: string): Buffer
  decryptString(data: Buffer): string
}
const limit = 24 * 1024 * 1024

export class TemplateLibrary {
  private readonly file: string
  private readonly protect: Protector
  private readonly tools: string
  private checked?: { token: string; recipe: Recipe; name: string }
  constructor(file: string, protect: Protector, tools: string) {
    this.file = file
    this.protect = protect
    this.tools = tools
  }
  async list(): Promise<Edition[]> {
    if (!this.protect.isEncryptionAvailable())
      throw Error('Windows encryption is unavailable. Your library stays closed.')
    const stat = await fs.lstat(this.file).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (!stat) return []
    if (!stat.isFile() || stat.size > limit) throw Error('Invalid template library.')
    const data = JSON.parse(this.protect.decryptString(await fs.readFile(this.file)))
    if (!Array.isArray(data)) throw Error('Template library cannot be read.')
    for (const entry of data) validateRecipe(entry.recipe)
    return data
  }
  private async store(editions: Edition[]) {
    const encrypted = this.protect.encryptString(JSON.stringify(editions))
    if (encrypted.length > limit)
      throw Error('Template library is full. Delete unused templates first.')
    const tmp = this.file + '.' + randomUUID() + '.tmp'
    const handle = await fs.open(tmp, 'wx')
    try {
      try {
        await handle.writeFile(encrypted)
        await handle.sync()
      } finally {
        await handle.close()
      }
      await fs.rename(tmp, this.file)
    } finally {
      await fs.unlink(tmp).catch(() => {})
    }
  }
  approved(token: string, name: string) {
    if (!this.checked || this.checked.token !== token || this.checked.name !== name)
      throw Error('The project changed. Preview it again.')
    return this.checked.recipe
  }
  async preview(recipe: Recipe, name: string): Promise<TemplateResult> {
    this.checked = undefined
    const problem = invalidProjectName(name)
    if (problem) throw Error(problem)
    validateRecipe(recipe)
    checkMaterial(recipe)
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-template-'))
    const compiler = new Compiler(this.tools)
    try {
      const { project } = await createProject(path.join(parent, name), recipe)
      const result = await compiler.build({
        root: project.root,
        main: project.main,
        buffers: new Map(Object.entries(project.files)),
        mode: 'full',
      })
      const problem = result.diagnostics.find(
        (d) => d.severity === 'error' || /undefined|rerun/i.test(d.message),
      )
      if (!result.ok || !result.pdf || problem) {
        const missing = result.log.match(
          /(?:File |Missing input file )[^\r\n]{1,200}(?:not found|\.sty|\.cls)/i,
        )
        const location = problem
          ? relative(project.root, problem.file) + ' · ' + problem.line
          : recipe.root
        throw Error(
          location +
            ' · ' +
            (missing?.[0] ??
              problem?.message ??
              'Preview failed. Check the root and its dependencies.'),
        )
      }
      const token = randomUUID()
      this.checked = { token, recipe: structuredClone(recipe), name }
      return { token, pdf: result.pdf }
    } finally {
      await compiler.dispose()
      await fs.rm(parent, { recursive: true, force: true, maxRetries: 5 })
    }
  }
  async run(action: TemplateAction): Promise<TemplateResult> {
    if (action.type === 'preview') return this.preview(action.recipe, action.name)
    const editions = await this.list()
    if (action.type === 'list') return { editions }
    if (action.type === 'save') {
      const { id, recipe, token } = action
      validateRecipe(recipe)
      checkMaterial(recipe)
      const versions = editions.filter((e) => e.id === id)
      if (id !== undefined && !versions.length)
        throw Error('This template is no longer in your library.')
      const ready = !!(
        token &&
        this.checked?.token === token &&
        JSON.stringify(this.checked.recipe) === JSON.stringify(recipe)
      )
      const edition: Edition = {
        id: id ?? randomUUID(),
        version: versions.length + 1,
        recipe,
        ready,
        archived: false,
      }
      versions.forEach((v) => (v.archived = false))
      editions.unshift(edition)
      await this.store(editions)
      return { editions, edition }
    }
    if (action.type === 'archive' || action.type === 'delete') {
      const selected = editions.filter((e) => e.id === action.id)
      if (!selected.length) throw Error('This template is no longer in your library.')
      if (action.type === 'archive') selected.forEach((e) => (e.archived = !e.archived))
      const next = action.type === 'delete' ? editions.filter((e) => e.id !== action.id) : editions
      await this.store(next)
      return { editions: next }
    }
    throw Error('Unsupported template action.')
  }
}
