import { test } from 'node:test'
import assert from 'node:assert/strict'
import { score } from './score.mjs'

function trials(values) {
  return ['green', 'red', 'fallback', 'watermark'].flatMap((id) =>
    values.map((visibleMs, i) => ({
      id,
      run: i + 1,
      visibleMs,
      liveMs: visibleMs + 1500,
      completedMs: 80,
      ok: true,
    })),
  )
}
function grade(agent) {
  return score({ env: { runs: 3 }, data: { agent } })
}

test('separate first paint, Live and mock completion, including a late outlier', () => {
  const result = grade(trials([420, 5000, 120]))
  const green = result.timings[0]
  assert.deepEqual(green.first, { median: 420, worst: 5000, best: 120 })
  assert.equal(green.turn.median, 80)
  assert.equal(green.live.median, 1920)
  assert(green.verified)
  assert(!green.passed)
  assert.equal(result.errors.length, 4)
})

test('do not show a median for incomplete, duplicated or unverified runs', () => {
  for (const patch of [
    { ok: false },
    { run: 2 },
    { visibleMs: null },
    { completedMs: null },
    { liveMs: 10 },
  ]) {
    const sample = trials([650, 820, 910])
    Object.assign(sample[0], patch)
    const result = grade(sample)
    assert.equal(result.errors.length, 1)
    assert.equal(result.timings[0].first, null)
  }
  assert.equal(grade(trials([650, 820])).errors.length, 4)
  assert.equal(grade(trials([650, 820, 910])).errors.length, 0)
})

test('handoffs have no timing credit, wrong and unsafe edits fail independently', () => {
  const language = ['deferred', 'correct', 'safe', 'unsafe', 'wrong'].map((outcome, id) => ({
    id,
    frequency: ['unsafe', 'safe'].includes(outcome) ? 'guard' : 'common',
    outcome,
  }))
  const result = score({ env: { runs: 1 }, data: { language } })
  assert.deepEqual(result.outcomes, { correct: 1, deferred: 1, safe: 1, unsafe: 1, wrong: 1 })
  assert.equal(result.errors.length, 2)
  assert.equal(result.timings.length, 0)
  assert.equal(
    score({ env: { runs: 1 }, data: { language: language.slice(0, 3) } }).errors.length,
    0,
  )
})

test('a late diagnostic misses the writing budget even when error recovery preserves the PDF', () => {
  const writing = ['prose', 'burst', 'equation', 'error', 'repair', 'include'].map((id) => ({
    id,
    run: 1,
    ok: true,
    visibleMs: id === 'error' ? 500 : 255,
    liveMs: id === 'error' ? null : 1720,
  }))
  const result = score({ env: { runs: 1 }, data: { writing } })
  assert.deepEqual(result.errors, ['writing/error missed its time target'])
  assert.equal(result.timings.find((row) => row.id === 'error').live, null)
})

test('an empty run or an oversized context cannot pass', () => {
  const env = { runs: 1 }
  assert.equal(score({ env, data: {} }).errors.length, 1)
  const context = ['focus', 'assets', 'fresh', 'huge'].map((id) => ({
    id,
    run: 1,
    ok: true,
    contextMs: 2.1,
    chars: id === 'huge' ? 4801 : 530,
  }))
  const { timings, errors } = score({ env, data: { context } })
  assert.equal(errors.length, 1)
  assert.equal(timings.find((t) => t.id === 'huge').verified, false)
})

test('a router cannot pass by declining every task or silently dropping prompts', () => {
  const env = { runs: 1, expectedLanguageIds: ['one', 'two'] }
  const language = ['one', 'two'].map((id) => ({ id, frequency: 'common', outcome: 'deferred' }))
  assert.ok(score({ env, data: { language } }).errors.length)
  const correct = { ...language[0], outcome: 'correct' }
  assert.ok(score({ env, data: { language: [correct] } }).errors.length)
  assert.deepEqual(score({ env, data: { language: [correct, language[1]] } }).errors, [])
})
