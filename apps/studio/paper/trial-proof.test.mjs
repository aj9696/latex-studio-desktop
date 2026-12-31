import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { tools } from '../scripts/paths.mjs'
import { ContextEngine } from './agent-context.ts'
import { PaperStage } from './staging.ts'
import { TrialProof } from './trial-proof.ts'

async function fixture(t, nested = false) {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'studio-proof-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const temp = join(base, 'author')
  await mkdir(temp)
  const main = 'article.tex'
  const words = nested ? 'chapters/words.tex' : 'words.tex'
  const assets = []
  if (nested) {
    await mkdir(join(temp, 'chapters'))
    assets.push('Article.pdf')
    await writeFile(join(temp, 'Article.pdf'), 'previous export')
  }
  const files = {
    [main]:
      '\\documentclass{article}\n\\begin{document}\n\\input{' + words + '}\n\\end{document}\n',
    [words]: 'Earlier statement.\n',
  }
  for (const [name, text] of Object.entries(files)) await writeFile(join(temp, name), text)
  const project = { id: 'session', main, files, root: temp, assets }
  const stage = new PaperStage(join(base, 'mirror'))
  const frame = {
    project,
    files,
    stage: await stage.sync(project),
    focus: { revision: 4, active: main, line: 1, ready: true, build: 'resolved' },
  }
  const changes = { [words]: 'Later statement.\n' }
  const next = { ...files, ...changes }
  const trial = {
    trial: true,
    mode: 'fast',
    id: project.id,
    main,
    files: next,
    figureEdits: {},
    agentTrial: { revision: 4, token: 'pending' },
  }
  return { project, stage, frame, changes, next, trial, words }
}

test('a native publication hands its own complete quick PDF and source map to one matching trial', async (t) => {
  const { project, stage, frame, next, trial, words } = await fixture(t, true)
  const published = Promise.withResolvers()
  const engine = new ContextEngine(stage, tools, () => published.resolve())
  engine.update(frame)
  const cwd = frame.stage.root
  const { snapshot } = await engine.query(cwd, {
    cwd,
    id: 'read',
    tool: 'latex_read',
    args: { file: words },
    edit: false,
  })
  const edit = engine.query(cwd, {
    cwd,
    id: 'write',
    tool: 'latex_edit',
    edit: true,
    threadId: 'test',
    authorize: async () => true,
    args: { snapshot, edits: [{ file: words, oldText: 'Earlier', newText: 'Later' }] },
  })
  assert.equal(await Promise.race([published.promise, edit]), undefined)
  const pending = await stage.sync(project)
  engine.update({ ...frame, stage: pending })
  trial.agentTrial.token = pending.token
  assert.equal(await engine.takeTrial(project, { ...trial, mode: 'full' }), undefined)
  const result = await engine.takeTrial(project, trial)
  assert(result?.ok)
  assert.equal(result.mode, 'fast')
  assert.equal(result.pdf.subarray(0, 5).toString(), '%PDF-')
  assert(result.sync.some((p) => p.file === join(project.root, words)))
  assert.equal(await engine.takeTrial(project, trial), undefined)
  const verified = await stage.accept(project, frame.files, pending.token)
  assert.deepEqual({ ...frame.files, ...verified }, next)
  const synced = await stage.sync(project, next)
  engine.update({
    ...frame,
    stage: synced,
    files: next,
    focus: { ...frame.focus, revision: 5, build: 'quick' },
  })
  assert.equal((await edit).status, 'rendered')
  assert.equal(await readFile(join(project.root, words), 'utf8'), frame.files[words])
  assert.equal(await readFile(join(project.root, 'Article.pdf'), 'utf8'), 'previous export')
})

test('proof handoff fails closed on changes to any input, revision, staged token or project', async (t) => {
  const { project, frame, changes, trial } = await fixture(t)
  const pending = { ...frame, stage: { ...frame.stage, token: 'pending', changes } }
  const proof = { ok: true, pdf: Buffer.from('%PDF-'), mode: 'fast' }
  const stage = { accept: async () => changes }
  const make = (result = proof) => {
    const handoff = new TrialProof()
    handoff.publish(frame, changes, 'memory', result)
    handoff.update(pending, 'memory')
    return handoff
  }
  const take = (handoff, request = trial, p = project, check = stage) =>
    handoff.take(p, request, check, () => pending)
  assert.equal(await take(make()), proof)
  for (const patch of [
    { trial: false },
    { id: 'other' },
    { main: 'words.tex' },
    { mode: 'full' },
    { agentTrial: undefined },
    { files: { ...trial.files, 'article.tex': 'other root' } },
    { files: changes },
    { files: { ...trial.files, 'extra.tex': 'other' } },
    { agentTrial: { revision: 5, token: 'pending' } },
    { agentTrial: { revision: 4, token: 'old' } },
    { figureEdits: { 'fig.pdf': 'revision' } },
  ])
    assert.equal(await take(make(), { ...trial, ...patch }), undefined)
  for (const patch of [
    { root: join(project.root, 'other') },
    { assets: ['fig.pdf'] },
    { figureEdits: { 'fig.pdf': 'new' } },
  ])
    assert.equal(await take(make(), trial, { ...project, ...patch }), undefined)
  for (const patch of [
    { ok: false },
    { mode: 'full' },
    { chapter: 'words.tex' },
    { opening: true },
    { restored: true },
    { usedFigures: [] },
  ])
    assert.equal(await take(make({ ...proof, ...patch })), undefined)
  for (const [current, key] of [
    [undefined, 'memory'],
    [pending, 'new'],
    [{ ...pending, focus: { revision: 6 } }, 'memory'],
    [{ ...pending, stage: { ...pending.stage, token: 'new' } }, 'memory'],
    [{ ...pending, stage: { ...pending.stage, conflicts: ['words.tex'] } }, 'memory'],
    [{ ...pending, stage: { ...pending.stage, changes: { 'words.tex': 'else' } } }, 'memory'],
  ]) {
    const handoff = make()
    handoff.update(current, key)
    assert.equal(await take(handoff), undefined)
  }
  assert.equal(await take(make(), trial, project, { accept: async () => ({}) }), undefined)
  assert.equal(
    await take(make(), trial, project, {
      accept: async () => {
        throw Error('stale')
      },
    }),
    undefined,
  )
  for (const dir of ['build', '.hidden', 'nested']) await mkdir(join(project.root, dir))
  await writeFile(join(project.root, 'build', 'new.csv'), 'ignored')
  await writeFile(join(project.root, '.hidden', 'new.csv'), 'ignored')
  assert.equal(await take(make()), proof)
  await writeFile(join(project.root, 'nested', 'article.pdf'), 'figure sharing the output filename')
  assert.equal(await take(make()), undefined)
  await rm(join(project.root, 'nested', 'article.pdf'))
  await writeFile(join(project.root, 'nested', 'new.csv'), 'untracked input')
  assert.equal(await take(make()), undefined)
})

test('an expiring proof cannot race an editor update, a second trial or a slow recheck', async (t) => {
  const { project, frame, changes, trial } = await fixture(t)
  const pending = { ...frame, stage: { ...frame.stage, token: 'pending', changes } }
  const proof = { ok: true, pdf: Buffer.from('%PDF-'), mode: 'fast' }
  const handoff = new TrialProof()
  let now = 0
  t.mock.method(performance, 'now', () => now)
  for (const invalidate of ['revision', 'expired']) {
    let current = pending
    handoff.publish(frame, changes, 'memory', proof)
    handoff.update(current, 'memory')
    const entered = Promise.withResolvers()
    const checked = Promise.withResolvers()
    const stage = {
      accept: async () => {
        entered.resolve()
        return checked.promise
      },
    }
    const take = () => handoff.take(project, trial, stage, () => current)
    const first = take()
    await entered.promise
    assert.equal(await take(), undefined)
    if (invalidate === 'expired') now += 3001
    else current = { ...pending, focus: { ...pending.focus, revision: 5 } }
    checked.resolve(changes)
    assert.equal(await first, undefined)
  }
})
