import type { Files, Project, Result } from './bridge'
import type { FreezeInput, PointAction } from './snapshot-types'
import { CheckpointStore, type Protector } from './checkpoint-store.ts'
import { draftSnapshot, gitSnapshot, renderCapture, mib, type Capture } from './snapshot.ts'
import { combine } from './recovery.ts'
import { assembleProposal } from './proposal.ts'
import { completePdf } from './file-actions.ts'

type Current = { project: Project; disk: Files }
type Held = {
  id: string
  item: Capture
  rebuilt?: Uint8Array
  selection?: string
  reviewed?: boolean
}
const ticket = (draft: string, target: string, paths: string[]) =>
  JSON.stringify([draft, target, paths.slice().sort()])
export class SnapshotSession {
  private held = new Map<string, Held>()
  private profile: string
  private tools: string
  private protect: () => Protector
  private rendering = 0
  constructor(profile: string, tools: string, protect: () => Protector) {
    this.profile = profile
    this.tools = tools
    this.protect = protect
  }
  clear() {
    this.held.clear()
  }
  store(current: Current) {
    return new CheckpointStore(this.profile, current.project.root, this.protect())
  }
  get(id: string, token: string) {
    const held = this.held.get(token)
    if (!held || held.id !== id) throw Error('This comparison expired. Select the version again.')
    this.held.delete(token)
    this.held.set(token, held)
    return held
  }
  private trim() {
    const size = () =>
      [...this.held.values()].reduce((s, h) => s + h.item.size + (h.rebuilt?.length || 0), 0)
    // Disposable rebuilt PDFs live only in memory and are reclaimed before
    // dropping any frozen comparison. Never evict a saved artifact here.
    for (const entry of this.held.values()) {
      if (size() <= 200 * mib) break
      delete entry.rebuilt
    }
    while (this.held.size > 6 || size() > 200 * mib)
      this.held.delete(this.held.keys().next().value!)
  }
  async freeze(current: Current, input: FreezeInput) {
    const { root, id, main } = current.project
    const item =
      input.kind === 'draft'
        ? await draftSnapshot(root, input.main, input.files, current.disk)
        : input.kind === 'proposal'
          ? assembleProposal(this.get(id, input.draft).item, input.plan, input.paths)
          : input.kind === 'preview'
            ? combine(this.get(id, input.draft).item, this.get(id, input.target).item, input.paths)
            : input.kind === 'git'
              ? await gitSnapshot(root, input.commit, input.main || main)
              : input.kind === 'checkpoint'
                ? await this.store(current).open(input.key)
                : undefined
    if (!item) throw Error('Select a snapshot source.')
    const selection =
      input.kind === 'preview'
        ? ticket(input.draft, input.target, input.paths)
        : input.kind === 'proposal'
          ? ticket(input.draft, item.view.token, input.paths)
          : undefined
    this.held.set(item.view.token, { id, item, selection })
    this.trim()
    return item.view
  }
  requireReview(id: string, draft: string, target: string, paths: string[]) {
    const key = ticket(draft, target, paths)
    if (
      ![...this.held.values()].some(
        (item) => item.id === id && item.selection === key && item.reviewed,
      )
    )
      throw Error('Rebuild the selected files before saving them.')
    this.get(id, draft)
    this.get(id, target)
  }
  async render(id: string, token: string): Promise<Result> {
    const held = this.get(id, token)
    if (this.rendering >= 2) throw Error('Wait for the current comparisons to finish.')
    this.rendering++
    try {
      held.reviewed = false
      const result = await renderCapture(held.item, this.tools)
      held.reviewed = held.item.proposed
        ? completePdf(result)
        : !!(result.ok && result.pdf && result.mode === 'full')
      if (result.ok && result.pdf && result.pdf.length <= 24 * mib) held.rebuilt = result.pdf
      this.trim()
      return result
    } finally {
      this.rendering--
    }
  }
  async points(current: Current, action?: PointAction) {
    const store = this.store(current)
    if (action?.kind === 'save') {
      const held = this.get(current.project.id, action.token)
      const pdf = action.includePdf ? held.rebuilt || held.item.view.pdf : undefined
      if (action.includePdf && !pdf) throw Error('Rebuild this checkpoint first to retain its PDF.')
      await store.save(held.item, action.label, pdf)
    } else if (action?.kind === 'pin') await store.pin(action.key, action.pinned)
    else if (action?.kind === 'delete') await store.delete(action.key)
    return store.list()
  }
}
