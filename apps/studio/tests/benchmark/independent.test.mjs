import assert from 'node:assert/strict'
import test from 'node:test'
import { tally } from './independent.mjs'

const bind = { build: 'a'.repeat(64), manifest: 'b'.repeat(64) }
const plan = { ...bind, ids: ['one', 'two', 'three'] }
const check = { ...bind, edit: true, evidence: 'verdict.md' }
const rows = [
  { ...check, id: 'one', verdict: 'blocked' },
  { ...check, id: 'two', verdict: 'unrun' },
  { ...check, id: 'three', verdict: 'passed', protected: true, checked: true, visibleMs: 5100 },
]
test('count delays, interruptions and dependent tasks independently', () => {
  assert.deepEqual(tally(plan, rows), {
    planned: 3,
    submitted: 2,
    passed: 1,
    failed: 0,
    blocked: 1,
    unrun: 1,
    verifiedEditsUnder5s: 0,
  })
  assert.equal(
    tally(
      plan,
      rows.map((r) => ({ ...r, verdict: 'blocked' })),
    ).passed,
    0,
  )
})
test('do not omit a task, pool builds or credit a fast unverified edit', () => {
  assert.throws(() => tally(plan, rows.slice(1)))
  assert.throws(() => tally(plan, rows.concat(rows[0])))
  for (const extra of [
    { build: 'd'.repeat(64) },
    { protected: false },
    { checked: false },
    { visibleMs: -5 },
  ])
    assert.throws(() => tally(plan, [rows[0], rows[1], { ...rows[2], visibleMs: 80, ...extra }]))
})
