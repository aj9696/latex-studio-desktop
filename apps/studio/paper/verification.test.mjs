import assert from 'node:assert/strict'
import test from 'node:test'
import { checkSource, readChecks, pageIssue, proseCheck, report } from './verification.ts'

const initial = { 'a.tex': 'Run one: 23 °C\nRun two: 23 °C', 'b.tex': 'Run three: 22 °C' }
const next = { 'a.tex': 'Run one: 32 °C\nRun two: 23 °C' }
const focus = {
  revision: 7,
  completePreview: true,
  build: 'resolved',
  pages: 1,
  issues: { references: 0, overflows: 1 },
}

test('a compilable global change, even with the desired text, fails the preservation check', () => {
  const checks = readChecks({ preserve: ['Run two: 23 °C'], require: ['32 °C'] })
  assert.equal(checkSource(initial, next, checks, []), undefined)
  assert.match(
    checkSource(initial, { 'a.tex': initial['a.tex'].replaceAll('23', '32') }, checks, []),
    /Preserve/,
  )
  assert.match(checkSource(initial, { 'a.tex': 'No data' }, checks, []), /Required source/)
  assert.match(checkSource(initial, next, checks, ['23 °C']), /Protected/)
  assert.match(
    checkSource(initial, next, readChecks({ preserve: ['missing'] }), []),
    /did not match/,
  )
  assert.match(checkSource({ 'a.tex': 'aaa' }, { 'a.tex': 'aa' }, readChecks(), ['aa']), /2 to 1/)
  assert.match(
    checkSource(initial, { 'a.tex': 'Run one', 'b.tex': 'Run two: 23 °C' }, checks, []),
    /Required/,
  )
  assert.match(
    checkSource(initial, { 'a.tex': '32 °C', 'b.tex': 'Run two: 23 °C' }, checks, []),
    /Preserve/,
  )
})
test('malformed checks cannot silently reduce the verification scope', () => {
  for (const bad of [
    null,
    [],
    { preserve: [] },
    { require: [' '] },
    { pdf: { page: 1, contains: ['a'.repeat(161)] } },
    { preserve: ['a'], wrong: ['b'] },
    { pdf: { page: 0.5, contains: ['value'] } },
  ])
    assert.throws(() => readChecks(bad))
})
test('PDF verification handles line wraps, ligatures, truncation and missing text without sharing images', () => {
  const page = { page: 1, contains: ['final reading'] }
  assert.equal(pageIssue(page, { page: 1, text: 'ﬁnal\nreading' }), undefined)
  assert.match(pageIssue(page, { page: 1, text: 'other', truncated: true }), /incomplete/)
  assert.match(pageIssue(page, { page: 2, text: 'final reading' }), /unavailable/)
  const missing = pageIssue(page, { page: 1, text: 'other' })
  assert.match(missing, /not found/)
  assert.equal(report(focus, focus, page, missing).status, 'review')
  assert.equal(report(focus, focus, page).status, 'checked')
  assert.equal(report({ ...focus, build: 'quick' }, focus, page).status, 'checking')
  assert.equal(report({ ...focus, completePreview: false }, focus, page).status, 'checking')
  for (const change of [
    { issues: { references: 1, overflows: 0 } },
    { pages: 2 },
    { issues: { overflows: 2, references: 0 } },
    { build: 'failed' },
  ])
    assert.equal(report({ ...focus, ...change }, focus).status, 'review')
})
test('small prose change locates a new word, never treat arbitrary commands as visible prose', () => {
  assert.deepEqual(proseCheck(initial, next, focus), {
    page: 1,
    contains: ['Run one: 32 °C'],
    wholeWords: true,
  })
  assert.equal(proseCheck(initial, next, { ...focus, pages: 5 }), undefined)
  assert.equal(
    proseCheck({ 'a.tex': '\\label{abc}' }, { 'a.tex': '\\label{def}' }, focus),
    undefined,
  )
  assert.equal(proseCheck({ 'a.tex': '% alpha' }, { 'a.tex': '% beta' }, focus), undefined)
})
test('multiple prose changes and entirely new paragraphs require all visible lines', () => {
  const before = { 'items.tex': 'Equipment\n\nBuckets & 4 \\\\\nSpades & 1 \\\\\n\nIn stock.\n' }
  const changes = {
    'items.tex': before['items.tex']
      .replace('Buckets & 4', 'Buckets & 2')
      .replace('In stock.', 'Reorder soon.\n\nNew stock arrives Friday.'),
  }
  const check = proseCheck(before, changes, focus)
  assert.deepEqual(check.contains, ['Buckets 2', 'Reorder soon.', 'New stock arrives Friday.'])
  assert.equal(
    pageIssue(check, {
      page: 1,
      text: 'Equipment\nBuckets 2\nSpades 1\nReorder soon.\nNew stock arrives Friday.',
    }),
    undefined,
  )
  assert.match(
    pageIssue(check, {
      page: 1,
      text: 'Equipment Buckets 4 Spades 2 Reorder soon. New stock arrives Friday.',
    }),
    /not found/,
  )
  assert.match(
    pageIssue(check, {
      page: 1,
      text: 'Equipment Buckets 20 Spades 1 Reorder soon. New stock arrives Friday.',
    }),
    /not found/,
  )
  assert.equal(proseCheck(before, changes, { ...focus, completePreview: false }), undefined)
})
