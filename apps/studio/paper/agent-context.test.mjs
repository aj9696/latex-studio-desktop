import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { ContextEngine, PaperChannel } from './agent-context.ts'
import { PaperStage } from './staging.ts'
import {
  allowStudioEdit,
  directPaperTurn,
  paperEntries,
} from '../../server/src/orchestration-v2/StudioPaper.ts'
import { unversionedStudioFolder } from '../../server/src/orchestration-v2/StudioFolder.ts'

test('only the private, unversioned paper can skip advisory branch lookup', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'studio-label-')))
  const cwd = path.join(root, 'paper')
  const previous = process.env.STUDIO_FIGURE_ROOT
  t.after(async () => {
    if (previous === undefined) delete process.env.STUDIO_FIGURE_ROOT
    else process.env.STUDIO_FIGURE_ROOT = previous
    await fs.rm(root, { recursive: true, force: true })
  })
  await fs.mkdir(cwd)
  process.env.STUDIO_FIGURE_ROOT = cwd
  assert.equal(await unversionedStudioFolder(root), false)
  assert.equal(await unversionedStudioFolder(cwd), true)
  await fs.writeFile(path.join(root, 'HEAD'), 'ref: refs/heads/main')
  assert.equal(await unversionedStudioFolder(cwd), false)
  await fs.rm(path.join(root, 'HEAD'))
  await fs.writeFile(path.join(root, '.git'), 'gitdir: elsewhere')
  assert.equal(await unversionedStudioFolder(cwd), false)
  await fs.rm(path.join(root, '.git'))
  await fs.mkdir(path.join(cwd, '.git'))
  assert.equal(await unversionedStudioFolder(cwd), false)
})

const request = 'Add a footer saying "Staff only" and a watermark'
const turn = {
  message: {
    messageId: 'local-1',
    text: request,
    createdBy: 'user',
    creationSource: 'web',
    attachments: [],
  },
  runtimePolicy: { interactionMode: 'default', runtimeMode: 'auto-accept-edits', cwd: 'C:/test' },
  driver: 'codex',
  delegated: false,
}
test('direct chat is required for paper context, editing needs separate permission', () => {
  assert(allowStudioEdit(turn))
  for (const edit of [
    { creationSource: 'mcp' },
    { createdBy: 'agent' },
    { scheduledTaskId: 'timer' },
    { senderThreadId: 'other' },
    { text: '/compact' },
  ]) {
    const other = { ...turn, message: { ...turn.message, ...edit } }
    assert(!directPaperTurn(other))
    assert(!allowStudioEdit(other))
  }
  assert(!directPaperTurn({ ...turn, delegated: true }))
  for (const extra of [
    { runtimeMode: 'approval-required' },
    { interactionMode: 'plan' },
    { runtimeMode: 'auto' },
    { maxRuntimeMode: 'auto-accept-edits' },
    { approvalPolicy: 'untrusted' },
    { sandboxPolicy: 'read-only' },
    { workspace: { extraRoots: ['other'] } },
  ]) {
    const other = { ...turn, runtimePolicy: { ...turn.runtimePolicy, ...extra } }
    assert(directPaperTurn(other))
    assert(!allowStudioEdit(other))
  }
  assert(!allowStudioEdit({ ...turn, driver: 'unknown' }))
  assert(!allowStudioEdit({ ...turn, message: { ...turn.message, attachments: [{}] } }))
})
test('large UTF-8 context stays intact when an adapter deduplicates previously sent blocks', () => {
  const paper = JSON.stringify({
    source: '中文🐦'.repeat(880) + '</external_studio_paper_1>',
    revision: 1,
  })
  const a = paperEntries(JSON.stringify({ paper }))
  const b = paperEntries(JSON.stringify({ paper: paper.replace('revision":1', 'revision":2') }))
  assert(a.length > 1)
  assert(
    a.every(
      ({ text }, i) => Buffer.byteLength(text) < 4000 && text !== b[i].text && !text.includes('<'),
    ),
  )
  assert.deepEqual(
    JSON.parse(a.map(({ text }) => text.split('\n').slice(1).join('\n')).join('')),
    JSON.parse(paper),
  )
})
async function setup(t) {
  const temp = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'studio-context-'))
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  const root = path.join(temp, 'author'),
    main = 'test.tex',
    store = path.join(temp, 'mirror')
  const files = {
    [main]: '\\documentclass{article}\n\\begin{document}\nHere is text.\n\\end{document}\n',
  }
  await fs.mkdir(root)
  await fs.writeFile(path.join(root, main), files[main])
  const catalog = path.join(temp, 'TinyTeX', 'texmf-local')
  await fs.mkdir(catalog, { recursive: true })
  await fs.writeFile(path.join(catalog, 'ls-R'), 'draftwatermark.sty\nfancyhdr.sty\n')
  const project = { root, main, files, assets: [] }
  const stager = new PaperStage(store)
  const frame = {
    project,
    files,
    stage: await stager.sync(project),
    focus: {
      active: main,
      line: 3,
      selection: 'Here',
      revision: 1,
      ready: true,
      build: 'resolved',
    },
  }
  const engine = new ContextEngine(stager, temp)
  engine.update(frame)
  const cwd = frame.stage.root
  return { engine, frame, stager, cwd, query: { cwd, id: 'trial', text: request, edit: true } }
}
test('no cross-paper access, stale import, or changes in read-only context', async (t) => {
  const { engine, frame, cwd, query } = await setup(t)
  assert.equal(await engine.query(cwd, { ...query, cwd: cwd + '-other' }), undefined)
  const data = await engine.query(cwd, { ...query, edit: false })
  assert.equal(JSON.parse(data.paper).source.selection, 'Here')
  assert(!data.applied)
  const copy = path.join(cwd, 'test.tex')
  assert.equal(await fs.readFile(copy, 'utf8'), frame.files['test.tex'])
  await fs.writeFile(copy, 'Concurrent edit')
  const info = await engine.query(cwd, query)
  assert(!info.applied)
  const denied = await engine.query(cwd, {
    ...query,
    tool: 'latex_edit',
    threadId: 'a',
    edit: false,
    args: {},
  })
  assert(!denied.ok)
  assert.equal(await fs.readFile(copy, 'utf8'), 'Concurrent edit')
  engine.update()
  assert.equal(await engine.query(cwd, query), undefined)
})
test(
  'desktop channel is limited to the active root and the intended server launch',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const { engine, frame, cwd } = await setup(t)
    const socket = new PaperChannel((req) => engine.query(cwd, req))
    t.after(() => socket.close())
    const key = await socket.start()
    const previous = process.cwd()
    const original = process.env.STUDIO_PAPER_LINK
    try {
      process.chdir(cwd)
      process.env.STUDIO_PAPER_LINK = key
      const module = await import('../../server/src/orchestration-v2/StudioPaper.ts?isolated')
      assert(!process.env.STUDIO_PAPER_LINK)
      const read = {
        ...turn,
        runtimePolicy: { ...turn.runtimePolicy, cwd, interactionMode: 'plan' },
      }
      const data = await module.studioPaper(read)
      assert.equal(JSON.parse(data[0].text).source.root, 'test.tex')
      assert.equal(await fs.readFile(path.join(cwd, 'test.tex'), 'utf8'), frame.files['test.tex'])
      assert.deepEqual(
        await module.studioPaper({
          ...read,
          runtimePolicy: { ...read.runtimePolicy, cwd: previous },
        }),
        [],
      )
      assert.deepEqual(await module.studioPaper({ ...read, delegated: true }), [])
    } finally {
      process.chdir(previous)
      if (original === undefined) delete process.env.STUDIO_PAPER_LINK
      else process.env.STUDIO_PAPER_LINK = original
    }
  },
)

test('a new working-copy write invalidates an older rendered status before polling catches up', async (t) => {
  const { engine, frame, cwd } = await setup(t)
  assert.equal(await engine.previewStatus(cwd, () => true), 'rendered')
  assert.equal(await engine.previewStatus(cwd + '-other', () => true), 'unavailable')
  await fs.appendFile(path.join(cwd, 'test.tex'), '\\badcommand')
  let attempts = 0
  assert.equal(await engine.previewStatus(cwd, () => ++attempts < 3), 'pending')
  engine.update({ ...frame, focus: { ...frame.focus, build: 'failed' } })
  assert.equal(await engine.previewStatus(cwd, () => true), 'failed')
  engine.update({ ...frame, stage: { ...frame.stage, unsupported: ['wrong.pdf'] } })
  assert.equal(await engine.previewStatus(cwd, () => true), 'blocked')
})

test('arbitrary user messages have no effects before a model calls a tool', async (t) => {
  const { engine, frame, cwd, query } = await setup(t)
  for (const text of [
    'Make it purple',
    'Add a label',
    'Add a footer that says Draft',
    'Change the author',
    'Do not edit anything',
  ]) {
    const reply = await engine.query(cwd, { ...query, id: text, text })
    assert.deepEqual(Object.keys(reply), ['paper'])
    assert.equal(
      await fs.readFile(path.join(cwd, frame.project.main), 'utf8'),
      frame.files[frame.project.main],
    )
  }
})
test('preflight rejects invalid edits and a retry changes only a private source copy', async (t) => {
  const { frame, cwd, stager } = await setup(t)
  const { tools } = await import('../scripts/paths.mjs')
  const main = frame.project.main
  const engine = new ContextEngine(stager, tools, () => {
    void (async () => {
      const changed = await stager.sync(frame.project, frame.files)
      const files = { ...frame.files, ...changed.changes }
      const stage = await stager.sync(frame.project, files)
      engine.update({
        ...frame,
        files,
        stage,
        focus: { ...frame.focus, revision: 2, build: 'quick' },
      })
    })()
  })
  engine.update(frame)
  const call = (tool, args, edit = false, id = tool) =>
    engine.query(cwd, { cwd, id, tool, args, threadId: 't', edit, authorize: async () => true })
  const read = await call('latex_read', { file: main })
  assert.ok(read.ok)
  const edit = (newText) => ({
    snapshot: read.snapshot,
    edits: [{ file: main, oldText: 'Here is text.', newText }],
  })
  assert.equal(
    (await call('latex_edit', { ...edit('Ignored'), snapshot: 'stale' }, true)).status,
    'stale',
  )
  const bad = await call('latex_edit', edit('\\UnknownCommandXYZ'), true, 'one')
  assert.equal(bad.changed, false)
  assert.equal(bad.status, 'failed')
  assert.equal(bad.diagnostics[0].file, main)
  assert.equal(bad.diagnostics[0].line, 3)
  assert.equal(await fs.readFile(path.join(cwd, main), 'utf8'), frame.files[main])
  const denied = await engine.query(cwd, {
    cwd,
    id: 'denied',
    tool: 'latex_edit',
    args: edit('A denied edit.'),
    threadId: 't',
    edit: true,
    authorize: async () => false,
  })
  assert.equal(denied.status, 'rejected')
  assert.match(denied.error, /permissions/)
  assert.equal(await fs.readFile(path.join(cwd, main), 'utf8'), frame.files[main])
  const repaired = await call('latex_edit', edit('A new observation.\r\nSecond.'), true, 'two')
  assert.equal(repaired.status, 'rendered')
  assert.notEqual(repaired.snapshot, read.snapshot)
  assert.match(await fs.readFile(path.join(cwd, main), 'utf8'), /A new observation/)
  assert.equal(await fs.readFile(path.join(frame.project.root, main), 'utf8'), frame.files[main])
  assert.equal((await call('latex_edit', edit('Ignored'), true, 'three')).status, 'stale')
})
test('project policy is part of the edit snapshot and cannot be removed by the model', async (t) => {
  const { frame, engine, cwd, query } = await setup(t)
  const initial = JSON.parse((await engine.query(cwd, query)).paper)
  assert.equal(initial.projectMemory, undefined)
  const memory = { notes: 'Use metric units', protectedPhrases: ['Here is text.'] }
  engine.updateMemory('wrong project', memory)
  assert.equal(JSON.parse((await engine.query(cwd, query)).paper).projectMemory, undefined)
  engine.updateMemory(frame.project.id, memory)
  const next = JSON.parse((await engine.query(cwd, query)).paper)
  assert.deepEqual(next.projectMemory, memory)
  assert.notEqual(initial.snapshot, next.snapshot)
  let authorized = false
  const call = (snapshot, oldText, checks) =>
    engine.query(cwd, {
      ...query,
      threadId: 'writer',
      tool: 'latex_edit',
      authorize: async () => {
        authorized = true
        return true
      },
      args: { snapshot, edits: [{ file: 'test.tex', oldText, newText: 'Revision.' }], checks },
    })
  assert.equal((await call(initial.snapshot, 'Here is text.')).status, 'stale')
  const blocked = await call(next.snapshot, 'Here is text.')
  assert.equal(blocked.status, 'check_failed')
  assert.equal(blocked.changed, false)
  assert.equal(blocked.snapshot, next.snapshot)
  assert.match(blocked.error, /Protected text/)
  assert.equal((await call(next.snapshot, 'unknown')).status, 'invalid_edit')
  assert.equal(
    (await call(next.snapshot, 'text', { pdf: { page: 0, contains: ['Revision'] } })).status,
    'rejected',
  )
  assert.equal(authorized, false)
  assert.equal(await fs.readFile(path.join(cwd, 'test.tex'), 'utf8'), frame.files['test.tex'])
})

test('a modal close can acknowledge the same snapshot but cannot authorize a later one', async (t) => {
  const { engine, frame, cwd, query } = await setup(t)
  const memory = { notes: 'Keep numbering', protectedPhrases: ['Here is text.'] }
  const paused = { ...frame, memory, focus: { ...frame.focus, ready: false } }
  engine.update(paused)
  const { snapshot } = JSON.parse((await engine.query(cwd, query)).paper)
  const attempt = () =>
    engine.query(cwd, {
      ...query,
      threadId: 'writer',
      tool: 'latex_edit',
      args: {
        snapshot,
        edits: [{ file: 'test.tex', oldText: 'Here is text.', newText: 'Edited.' }],
      },
      authorize: async () => assert.fail('must not publish'),
    })
  const closed = attempt()
  engine.update({ ...frame, memory })
  assert.equal((await closed).status, 'check_failed')
  engine.update(paused)
  const changed = attempt()
  engine.update({ ...frame, memory, focus: { ...frame.focus, revision: 2 } })
  assert.equal((await changed).status, 'stale')
})

test('maximum escaped memory and many pending paths still reach a bounded provider snapshot', async (t) => {
  const { engine, frame, cwd, query } = await setup(t)
  const memory = {
    notes: '"'.repeat(1000),
    protectedPhrases: Array.from({ length: 8 }, (_, i) => i + '\\'.repeat(159)),
  }
  const changes = Object.fromEntries(
    Array.from({ length: 12 }, (_, i) => ['a'.repeat(490) + i + '.tex', 'content']),
  )
  engine.update({ ...frame, memory, stage: { ...frame.stage, changes } })
  const reply = await engine.query(cwd, query)
  assert.ok(reply.paper.length <= 12000)
  assert.deepEqual(JSON.parse(reply.paper).projectMemory, memory)
  assert.ok(paperEntries(JSON.stringify(reply)).length > 0)
})

test('a check from a superseded PDF cannot attach to a later revision', async (t) => {
  const { frame, stager, cwd, query } = await setup(t)
  const { tools } = await import('../scripts/paths.mjs')
  const page = Promise.withResolvers()
  let published = 0,
    seen,
    accepted
  const engine = new ContextEngine(
    stager,
    tools,
    () => {
      published++
      void (async () => {
        const changed = await stager.sync(frame.project, frame.files)
        const files = { ...frame.files, ...changed.changes }
        const stage = await stager.sync(frame.project, files)
        accepted = {
          ...frame,
          stage,
          files,
          focus: { ...frame.focus, revision: 2, build: 'quick', pages: 1, completePreview: true },
        }
        engine.update(accepted)
      })()
    },
    async (...args) => {
      seen = args
      return page.promise
    },
  )
  engine.update(frame)
  const { snapshot } = JSON.parse((await engine.query(cwd, query)).paper)
  const reply = await engine.query(cwd, {
    ...query,
    tool: 'latex_edit',
    threadId: 'writer',
    authorize: async () => true,
    args: {
      snapshot,
      edits: [{ file: 'test.tex', oldText: 'Here is text.', newText: 'A green chair.' }],
      checks: { pdf: { page: 1, contains: ['green chair'] } },
    },
  })
  assert.equal(reply.verification.status, 'checking')
  engine.update({ ...accepted, focus: { ...accepted.focus, build: 'resolved' } })
  assert.deepEqual(seen, [frame.project.id, 2, 1, false])
  engine.update({ ...accepted, focus: { ...accepted.focus, revision: 3 } })
  page.resolve({ page: 1, text: 'A green chair.' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(engine.verification(), undefined)
  assert.equal(published, 1)
})

test('publishing is one staged batch, and rejects a later write to a second file', async (t) => {
  const { frame, cwd, stager } = await setup(t)
  const { project, files } = frame
  files['detail.tex'] = 'Details'
  await fs.writeFile(path.join(project.root, 'detail.tex'), 'Details')
  const base = await stager.sync(project, files)
  const changes = { 'test.tex': 'Updated', 'detail.tex': 'Revised' }
  await stager.edit(
    project,
    files,
    base.token,
    changes,
    () => true,
    async () => true,
  )
  const stage = await stager.sync(project, files)
  assert.deepEqual({ ...stage.changes }, changes)
  await fs.writeFile(path.join(cwd, 'detail.tex'), 'Concurrent')
  await assert.rejects(
    stager.edit(
      project,
      files,
      stage.token,
      { 'test.tex': 'Stale' },
      () => true,
      async () => true,
    ),
  )
  assert.equal(await fs.readFile(path.join(cwd, 'test.tex'), 'utf8'), 'Updated')
  assert.equal(await fs.readFile(path.join(cwd, 'detail.tex'), 'utf8'), 'Concurrent')
})
test(
  'a slow verification is cancelled without publishing or claiming the source changed',
  { timeout: 3000 },
  async (t) => {
    const { engine, frame, cwd } = await setup(t)
    const { Compiler } = await import('../src/compiler.ts')
    const file = frame.project.main
    const { snapshot } = await engine.query(cwd, {
      cwd,
      id: 'read',
      tool: 'latex_read',
      args: { file },
      edit: false,
    })
    const initial = Date.now()
    let elapsed = 0,
      interrupted = false,
      authorized = false,
      stop
    t.mock.method(Date, 'now', () => initial + elapsed)
    t.mock.method(
      Compiler.prototype,
      'build',
      () =>
        new Promise((_, reject) => {
          stop = reject
          elapsed = 13000
        }),
    )
    t.mock.method(Compiler.prototype, 'cancel', () => {
      interrupted = true
      stop?.(new Error('build cancelled'))
    })
    const result = await engine.query(cwd, {
      cwd,
      id: 'slow',
      tool: 'latex_edit',
      threadId: 'writer',
      edit: true,
      authorize: async () => {
        authorized = true
        return true
      },
      args: { snapshot, edits: [{ file, oldText: 'Here is text.', newText: 'Longer draft.' }] },
    })
    assert.equal(interrupted, true)
    assert.equal(authorized, false)
    assert.equal(result.status, 'timeout')
    assert.equal(result.changed, false)
    assert.equal(result.snapshot, snapshot)
    assert.equal(await fs.readFile(path.join(cwd, file), 'utf8'), frame.files[file])
  },
)

test('preflight distinguishes known conflicts, failed proposals and an author build error', async (t) => {
  const { engine, cwd, frame, query } = await setup(t)
  const ping = () => engine.query(cwd, { ...query, preflight: true, edit: false, text: '' })
  assert.deepEqual(await ping(), {})
  engine.update({ ...frame, focus: { ...frame.focus, build: 'failed' } })
  assert.deepEqual(await ping(), {})
  engine.update({ ...frame, stage: { ...frame.stage, conflicts: ['test.tex'] } })
  assert.deepEqual(await ping(), { blocked: 'conflict' })
  assert.equal((await engine.query(cwd, query)).blocked, 'conflict')
  engine.update({
    ...frame,
    stage: { ...frame.stage, changes: { 'test.tex': 'Error' } },
    focus: {
      ...frame.focus,
      trialError: { token: frame.stage.token, file: 'test.tex', line: 1, message: 'Broken' },
    },
  })
  assert.deepEqual(await ping(), { blocked: 'failed' })
  engine.update(frame)
  assert.deepEqual(await ping(), {})
})
