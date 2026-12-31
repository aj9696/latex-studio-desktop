import type { Frozen } from './snapshot-types'

export type PlanAction =
  | { kind: 'load' | 'clear' }
  | { kind: 'save'; token: string; plan: RevisionPlan }
export type Step = { name: string; intent: string; base: string }
export type Edit = { name: string; text: string } | { name: string; asset: Uint8Array }
export type RevisionPlan = { base: string; goal: string; scope: Step[]; edits: Edit[] }

export function blankPlan(draft: Frozen): RevisionPlan {
  return { base: draft.hash, goal: '', scope: [], edits: [] }
}
export const imagePath = (name: string) => /\.(png|jpe?g|pdf)$/i.test(name)
export const choices = (draft: Frozen) =>
  [...Object.keys(draft.files), ...Object.keys(draft.assets).filter(imagePath)].sort()

export function addStep(plan: RevisionPlan, draft: Frozen, name: string) {
  const base = draft.inputs?.[name]
  if (
    !base ||
    !choices(draft).includes(name) ||
    plan.scope.some((s) => s.name === name) ||
    plan.scope.length >= 40
  )
    throw Error('Choose another input. Plans support up to 40 files.')
  return { ...plan, scope: [...plan.scope, { name, base, intent: '' }] }
}

export function removeStep(plan: RevisionPlan, name: string) {
  return {
    ...plan,
    scope: plan.scope.filter((s) => s.name !== name),
    edits: plan.edits.filter((s) => s.name !== name),
  }
}

export function putEdit(plan: RevisionPlan, edit: Edit, draft: Frozen) {
  if (!plan.scope.some((s) => s.name === edit.name))
    throw Error('This file is outside the approved scope.')
  const edits = plan.edits.filter((s) => s.name !== edit.name)
  if ('asset' in edit || draft.files[edit.name] !== edit.text) edits.push(edit)
  return { ...plan, edits }
}

// A plan reopens against the exact frozen bytes, including figures. A changed
// draft needs explicit review even when it only affects an out-of-scope file.
export function reviewScope(plan: RevisionPlan, draft: Frozen) {
  const affected = plan.scope.filter((s) => draft.inputs?.[s.name] !== s.base).map((s) => s.name)
  const next: RevisionPlan = {
    ...plan,
    base: draft.hash,
    scope: plan.scope.flatMap((s) => {
      const base = draft.inputs?.[s.name]
      return base ? [{ ...s, base }] : []
    }),
    edits: plan.edits.filter((s) => !affected.includes(s.name)),
  }
  return { stale: plan.base !== draft.hash || !!affected.length, affected, next }
}
