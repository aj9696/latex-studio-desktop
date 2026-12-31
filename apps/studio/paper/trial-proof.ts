import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Files, Project, Request } from '../src/bridge'
import { inputFile, mirrorOutput, skippedDirs, type BuildResult } from '../src/compiler.ts'
import type { PaperStage, StageView } from './staging.ts'

type Source = {
  project: Project
  files: Files
  focus: { revision: number }
  stage: StageView
}
type Entry = {
  original: Source
  changes: Files
  memory: string
  proof: BuildResult
  token?: string
  expires: number
  timer: NodeJS.Timeout
}
const equal = (a: Files, b: Files) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([name, text]) => Object.hasOwn(b, name) && b[name] === text)

const plain = (p: Project) =>
  !Object.keys(p.figureEdits ?? {}).length &&
  p.assets.every((name) => name.toLowerCase() === mirrorOutput(p.main))

// The fast proof was made in an isolated compiler. A new disk-only input
// appearing after it finished would change what a second mirror sees.
async function stillSourceOnly({ root, main }: Project, files: Files) {
  const output = mirrorOutput(main)
  const names = new Set(Object.keys(files))
  // Match Mirror.prepare's output and exclusions. Bound the extra I/O on
  // large projects and fall back to the normal trial on any uncertainty.
  const dirs = ['']
  let entries = 0
  for (const dir of dirs) {
    const items = await readdir(join(root, dir), { withFileTypes: true })
    entries += items.length
    if (entries > 2000) return false
    for (const item of items) {
      if (item.name.startsWith('.')) continue
      const name = dir + item.name
      if (item.isDirectory()) {
        if (skippedDirs.has(item.name.toLowerCase())) continue
        if (dirs.length >= 32) return false
        dirs.push(name + '/')
      } else if (!item.isFile()) return false
      else if (name.toLowerCase() !== output && inputFile.test(name) && !names.delete(name))
        return false
    }
  }
  return names.size === 0
}

// One handoff from an authorized edit to the corresponding automatic trial.
// The normal checkpoint and paperAccept still guard the actual editor import.
export class TrialProof {
  private entry?: Entry

  clear() {
    if (this.entry) clearTimeout(this.entry.timer)
    this.entry = undefined
  }

  publish(original: Source, changes: Files, memory: string, proof: BuildResult) {
    this.clear()
    if (
      !plain(original.project) ||
      !proof.ok ||
      proof.mode !== 'fast' ||
      !proof.pdf?.length ||
      proof.chapter ||
      proof.focus ||
      proof.restored ||
      proof.opening ||
      proof.usedFigures ||
      Object.keys(original.files).some((n) => !/\.(tex|ltx|sty|cls|bib|bst|tikz)$/i.test(n))
    )
      return
    const ttl = 3000
    const timer = setTimeout(() => this.clear(), ttl)
    timer.unref()
    this.entry = { original, changes, memory, proof, timer, expires: performance.now() + ttl }
  }

  update(current: Source | undefined, memory: string) {
    const e = this.entry
    if (!e) return
    const { project, stage, focus, files } = e.original
    if (
      !current ||
      e.memory !== memory ||
      !plain(current.project) ||
      current.project.id !== project.id ||
      current.project.root !== project.root ||
      current.project.main !== project.main ||
      current.stage.root !== stage.root ||
      current.focus.revision !== focus.revision ||
      !equal(files, current.files) ||
      current.stage.conflicts.length ||
      current.stage.unsupported.length ||
      current.stage.figures ||
      performance.now() >= e.expires
    )
      return this.clear()
    // A sync of the original revision can finish before the publish notification.
    if (!e.token && current.stage.token === stage.token) return
    if ((e.token && e.token !== current.stage.token) || !equal(e.changes, current.stage.changes))
      return this.clear()
    e.token = current.stage.token
  }

  async take(project: Project, q: Request, stage: PaperStage, current: () => Source | undefined) {
    const e = this.entry
    if (!e || !q.trial || q.mode !== 'fast' || !q.agentTrial) return
    this.clear()
    const f = current()
    if (
      !f ||
      !e.token ||
      e.token !== q.agentTrial.token ||
      f.stage.token !== e.token ||
      q.agentTrial.revision !== e.original.focus.revision ||
      !plain(project) ||
      project.root !== e.original.project.root ||
      project.id !== e.original.project.id ||
      q.id !== project.id ||
      q.main !== project.main ||
      q.main !== e.original.project.main ||
      Object.keys(q.figureEdits ?? {}).length ||
      !equal({ ...e.original.files, ...e.changes }, q.files) ||
      performance.now() >= e.expires
    )
      return
    try {
      if (!(await stillSourceOnly(project, q.files))) return
      const actual = await stage.accept(f.project, f.files, e.token)
      if (current() === f && equal(e.changes, actual) && performance.now() < e.expires)
        return e.proof
    } catch {
      // If the fast path is uncertain, let the ordinary trial handle the draft.
    }
  }
}
