import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { startRepo, inspectLocal, reviewFile, commitLocal } from '../src/git-local.ts'
import { runner, gitText } from '../src/git-operations.ts'
import { commitSubject, reconcileSelection } from '../src/git-workflow.ts'

test('Review binds the exact local bytes to an explicit selection and rejects stale commits', async (t) => {
  const base = await fs.realpath(os.tmpdir())
  const root = await fs.realpath(await fs.mkdtemp(path.join(base, 'studio-git-test-')))
  t.after(async () => {
    assert.equal(path.dirname(root), base)
    assert.match(path.basename(root), /^studio-git-test-[A-Za-z0-9]{6}$/)
    assert.equal(await fs.realpath(root), root)
    await fs.rm(root, { recursive: true, maxRetries: 5 })
  })
  const p = {
    root,
    main: 'main.tex',
    files: { 'main.tex': 'Draft\n', 'notes.md': 'Notes\n' },
    assets: ['plot.png'],
    folders: [],
  }
  const write = (name, body) => fs.writeFile(path.join(root, name), body)
  for (const [name, body] of Object.entries(p.files)) await write(name, body)
  await write('plot.png', Buffer.from([0, 32, 22]))
  assert.equal((await inspectLocal(p)).initial, true)
  await startRepo(p)
  const git = await runner(root)
  const config = () => fs.readFile(path.join(root, '.git', 'config'))
  const settings = await config()
  const initial = await inspectLocal(p)
  const who = { name: 'Fixture', email: 'writer@example.invalid' }
  const save = (token, files) => commitLocal(p, { token, files, who, message: 'Fixture revision' })
  assert.equal(commitSubject(initial.rows, ['main.tex']), 'Add main.tex')
  assert.equal(commitSubject(initial.rows, []), '')
  assert.equal(commitSubject(initial.rows, ['main.tex', 'notes.md']), 'Add main.tex and notes.md')
  assert.deepEqual(await reviewFile(p, initial.token, 'main.tex'), { before: '', after: 'Draft\n' })
  assert.match((await reviewFile(p, initial.token, 'plot.png')).note, /Binary/)
  await assert.rejects(reviewFile(p, initial.token, '.git/config'), /changed project file/)
  await save(initial.token, ['main.tex', 'notes.md'])
  assert.equal(await gitText(git, ['ls-tree', '--name-only', 'HEAD']), 'main.tex\nnotes.md')
  await write('main.tex', 'Revised\n')
  await fs.unlink(path.join(root, 'notes.md'))
  const changed = await inspectLocal(p)
  assert.equal(commitSubject(changed.rows, ['notes.md']), 'Remove notes.md')
  assert.equal(commitSubject(changed.rows, ['main.tex']), 'Update main.tex')
  assert.deepEqual(await reviewFile(p, changed.token, 'notes.md'), { before: 'Notes\n', after: '' })
  assert.deepEqual(await reviewFile(p, changed.token, 'main.tex'), {
    before: 'Draft\n',
    after: 'Revised\n',
  })
  const scoped = await inspectLocal({ ...p, assets: [], files: { 'main.tex': '' } }, true)
  assert.deepEqual(
    scoped.rows.map((r) => r.file),
    ['main.tex'],
  )
  await write('main.tex', 'External change\n')
  await assert.rejects(reviewFile(p, changed.token, 'main.tex'), /Refresh/)
  await assert.rejects(save(changed.token, ['main.tex']), /Refresh/)
  assert.equal(await gitText(git, ['rev-parse', 'HEAD']), changed.head)
  const oid = await gitText(git, ['hash-object', '-w', '--stdin'], { input: 'Staged only\n' })
  await git(['update-index', '--cacheinfo', '100644,' + oid + ',main.tex'])
  const partial = await inspectLocal(p)
  assert.match(partial.warning, /staged and unstaged/)
  assert.deepEqual(await reviewFile(p, partial.token, 'main.tex'), {
    before: 'Draft\n',
    after: 'Staged only\n',
  })
  await assert.rejects(save(partial.token, ['main.tex']), /staged and unstaged/)
  await write('main.tex', 'Staged only\n')
  const staged = await inspectLocal(p)
  assert.deepEqual(reconcileSelection(staged, ['notes.md']), ['main.tex'])
  await assert.rejects(save(staged.token, ['notes.md']), /exactly the reviewed files/)
  await save(staged.token, ['main.tex'])
  assert.equal(await gitText(git, ['show', 'HEAD:notes.md']), 'Notes')
  assert.deepEqual(await config(), settings)
})
