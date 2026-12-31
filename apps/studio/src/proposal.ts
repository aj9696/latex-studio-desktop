import fs from 'node:fs/promises'
import path from 'node:path'
import { type CheckpointStore, verifiedWrite } from './checkpoint-store.ts'
import { createCapture, mib, validPath, type Capture } from './snapshot.ts'
import { imagePath, reviewScope, type PlanAction, type RevisionPlan } from './revision-plan.ts'

function replacement(name: string, data: Uint8Array) {
  if (!(data instanceof Uint8Array) || !data.length || data.length > 24 * mib || !imagePath(name))
    throw Error('Choose a PNG, JPEG or PDF up to 24 MiB.')
  const blob = Buffer.from(data)
  const signature = /\.png$/i.test(name)
    ? '89504e470d0a1a0a'
    : /\.pdf$/i.test(name)
      ? '255044462d'
      : 'ffd8ff'
  if (!blob.toString('hex', 0, signature.length / 2).startsWith(signature))
    throw Error('Use the same image format as ' + name + '.')
  return blob
}

function inspect(draft: Capture, plan: RevisionPlan) {
  if (
    !draft.diskId ||
    !plan ||
    typeof plan.goal !== 'string' ||
    plan.goal.length > 1000 ||
    !Array.isArray(plan.scope) ||
    !Array.isArray(plan.edits) ||
    plan.scope.length > 40 ||
    plan.edits.length > plan.scope.length
  )
    throw Error('Invalid revision plan.')
  const names = new Set<string>()
  for (const step of plan.scope) {
    const name = validPath(step.name)
    if (
      names.has(name) ||
      !draft.raw.has(name) ||
      (!Object.hasOwn(draft.view.files, name) && !imagePath(name)) ||
      typeof step.intent !== 'string' ||
      step.intent.length > 1000
    )
      throw Error('Invalid plan input.')
    names.add(name)
  }
  if (reviewScope(plan, draft.view).stale) throw Error('Inputs changed. Review the scope again.')
  const changes = new Map<string, Buffer>()
  let size = 0
  for (const edit of plan.edits) {
    const name = validPath(edit.name)
    if (!names.has(name) || changes.has(name))
      throw Error('Only one change per approved path is allowed.')
    const old = draft.raw.get(name)!
    let data: Buffer
    if (Object.hasOwn(draft.view.files, name)) {
      if (
        !('text' in edit) ||
        'asset' in edit ||
        typeof edit.text !== 'string' ||
        edit.text.includes('\0') ||
        edit.text.length > 12 * mib
      )
        throw Error('Expected replacement source text.')
      const text = edit.text.replace(/\r\n/g, '\n')
      data = Buffer.from(old.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text)
    } else {
      if (!('asset' in edit) || 'text' in edit) throw Error('Expected a local replacement graphic.')
      data = replacement(name, edit.asset)
    }
    if ((size += data.length) > 48 * mib) throw Error('Plan exceeds 48 MiB.')
    if (old.equals(data))
      throw Error(name + ' has no change. Remove it or choose another replacement.')
    changes.set(name, data)
  }
  return changes
}

export function assembleProposal(draft: Capture, plan: RevisionPlan, paths: string[]) {
  const edits = inspect(draft, plan)
  if (
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > edits.size ||
    new Set(paths).size !== paths.length
  )
    throw Error('Select the changes to preview.')
  const raw = new Map(draft.raw)
  for (const name of paths) {
    const data = edits.get(name)
    if (!data) throw Error('Selected file is outside the proposed changes.')
    raw.set(name, data)
  }
  return {
    ...createCapture(raw, draft.view.folders, draft.view.main, 'Proposed edits'),
    proposed: true,
  }
}

export async function editPlan(
  store: CheckpointStore,
  action: PlanAction,
  draft?: Capture,
): Promise<RevisionPlan | undefined> {
  const file = path.join(store.home, 'revision-plan.dpapi')
  if (action.kind === 'clear') {
    await fs.unlink(file).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    return
  }
  if (action.kind === 'load') {
    const result = await fs.stat(file).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (!result) return
    if (result.size > 80 * mib) throw Error('Saved plan is too large.')
    const { project, plan } = JSON.parse(store.cipher.decryptString(await fs.readFile(file)))
    if (project !== store.project) throw Error('This plan belongs to another project.')
    plan.edits = plan.edits.map((s: { name: string; asset?: string; text?: string }) =>
      s.asset ? { name: s.name, asset: Buffer.from(s.asset, 'base64') } : s,
    )
    return plan
  }
  if (action.kind !== 'save' || !draft || action.token !== draft.view.token)
    throw Error('Select the current draft.')
  const { plan } = action
  inspect(draft, plan)
  const edits = plan.edits.map((s) =>
    'asset' in s
      ? { name: s.name, asset: Buffer.from(s.asset).toString('base64') }
      : { name: s.name, text: s.text },
  )
  const content = JSON.stringify({
    project: store.project,
    plan: { base: plan.base, goal: plan.goal, scope: plan.scope, edits },
  })
  const body = store.cipher.encryptString(content)
  if (body.length > 80 * mib) throw Error('Saved plan is too large.')
  await verifiedWrite(file, body)
  return plan
}
