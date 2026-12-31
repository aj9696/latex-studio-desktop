import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { PaperStage } from './staging.ts'

const read = (file) => fs.readFile(file, 'utf8')
const m = 'main.tex',
  ch = 'sections/intro.tex',
  fig = 'figures/packet.pdf'
const sample = fileURLToPath(new URL('../sample/', import.meta.url))
async function fixture(t) {
  const tmp = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'studio-paper-stage-'))
  t.after(() => fs.rm(tmp, { recursive: true, force: true }))
  const root = path.join(tmp, 'Author', 'Research paper')
  const store = path.join(tmp, 'Storage', 'Agent papers')
  const files = {
    [m]: 'First\n\\input{sections/intro}\n',
    [ch]: 'Introduction\n',
    'notes.md': 'Keep private',
    'key.txt': 'Keep private too',
  }
  const assets = [fig, 'main.pdf']
  const project = { root, main: m, files, assets }
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, text)
  }
  await fs.mkdir(path.join(root, 'figures'))
  await fs.copyFile(path.join(sample, fig), path.join(root, fig))
  await fs.writeFile(path.join(root, 'main.pdf'), 'derived')
  await fs.writeFile(path.join(root, '.env'), 'private')
  const paper = new PaperStage(store)
  const buffers = { ...files, [m]: 'New draft\n', 'not-open.tex': 'unauthorized' }
  return { tmp, project, paper, buffers, store }
}
test('an isolated folder holds the reviewed TeX buffers and graphics, never neighboring files or the output PDF', async (t) => {
  const { paper, project, buffers, store } = await fixture(t)
  const result = await paper.sync(project, buffers)
  const p = result.root
  assert(p.startsWith(store + path.sep))
  assert.equal(path.basename(p), 'Research paper')
  assert.deepEqual((await fs.readdir(p)).sort(), ['figures', m, 'sections'])
  assert.equal(await read(path.join(p, m)), buffers[m])
  assert.equal(await read(path.join(p, ch)), buffers[ch])
  assert.deepEqual(
    await fs.readFile(path.join(p, fig)),
    await fs.readFile(path.join(project.root, fig)),
  )
  assert.equal((await fs.stat(path.join(p, fig))).nlink, 1)
  assert.equal((await paper.sync(project, buffers)).token, result.token)
  assert.deepEqual(Object.keys(result.changes), [])
  buffers[m] = 'Updated\n'
  await paper.sync(project, buffers)
  assert.equal(await read(path.join(p, m)), buffers[m])
  assert.equal(await read(path.join(project.root, m)), project.files[m])
})
test('reopening an edited project preserves unsaved proposals, and acceptance waits for the renderer', async (t) => {
  const { paper, project, buffers, store } = await fixture(t)
  const original = await paper.sync(project, buffers)
  await fs.writeFile(path.join(original.root, m), 'A revised draft\r\n')
  await fs.writeFile(path.join(original.root, ch), 'Chapter revised\n')
  const stage = new PaperStage(store)
  const pending = await stage.sync(project, buffers)
  assert.equal(pending.root, original.root)
  assert.deepEqual({ ...pending.changes }, { [m]: 'A revised draft\n', [ch]: 'Chapter revised\n' })
  assert.notEqual(pending.token, original.token)
  const edits = await stage.accept(project, buffers, pending.token)
  assert.deepEqual(edits, pending.changes)
  assert.equal((await stage.sync(project, buffers)).token, pending.token)
  for (const name of [m, ch])
    assert.equal(await read(path.join(project.root, name)), project.files[name])
  Object.assign(buffers, edits)
  const applied = await stage.sync(project, buffers)
  assert.deepEqual(Object.keys(applied.changes), [])
  assert.deepEqual(applied.conflicts, [])
  await fs.writeFile(path.join(original.root, m), 'Follow-up\n')
  assert.equal((await stage.sync(project, buffers)).changes[m], 'Follow-up\n')
})
test('revision checks cover simultaneous author edits, new agent writes and graphics', async (t) => {
  const { paper, project, buffers } = await fixture(t)
  const { root } = await paper.sync(project, buffers)
  const file = path.join(root, m)
  await fs.writeFile(file, 'Staged')
  const first = await paper.sync(project, buffers)
  buffers[ch] = 'Typed since review'
  await assert.rejects(paper.accept(project, buffers, first.token), /changed/)
  const second = await paper.sync(project, buffers)
  assert.equal(await read(path.join(root, ch)), buffers[ch])
  assert.equal(second.changes[m], 'Staged')
  await fs.writeFile(file, 'Edited')
  await assert.rejects(paper.reject(project, buffers, second.token), /changed/)
  assert.equal(await read(file), 'Edited')
  buffers[m] = 'Local text'
  const conflict = await paper.sync(project, buffers)
  assert.deepEqual(conflict.conflicts, [m])
  await assert.rejects(paper.accept(project, buffers, conflict.token), /changed/)
  await paper.reject(project, buffers, conflict.token)
  assert.equal(await read(file), 'Local text')
  await fs.writeFile(file, 'Proposed')
  const checked = await paper.sync(project, buffers)
  await fs.writeFile(path.join(project.root, fig), 'Different graphic')
  await assert.rejects(paper.accept(project, buffers, checked.token), /changed/)
  assert.equal(await read(file), 'Proposed')
})
test('unsupported operations can be rejected without applying or touching the author project', async (t) => {
  const { paper, project, buffers } = await fixture(t)
  const { root } = await paper.sync(project, buffers)
  await fs.writeFile(path.join(root, 'new.tex'), 'Created')
  await fs.writeFile(path.join(root, fig), 'Modified graphic')
  await fs.unlink(path.join(root, ch))
  const result = await paper.sync(project, buffers)
  assert.deepEqual(result.unsupported, [ch, fig, 'new.tex'].sort())
  await assert.rejects(paper.accept(project, buffers, result.token), /changed/)
  await paper.reject(project, buffers, result.token)
  await assert.rejects(fs.access(path.join(root, 'new.tex')))
  assert.deepEqual(
    await fs.readFile(path.join(root, fig)),
    await fs.readFile(path.join(project.root, fig)),
  )
  assert.equal(await read(path.join(root, ch)), buffers[ch])
  assert.deepEqual((await paper.sync(project, buffers)).unsupported, [])
})
test('disallow traversal, overlap, hidden inputs, links and replacement of a parent directory', async (t) => {
  const { paper, project, buffers } = await fixture(t)
  for (const invalid of [
    '../outside.tex',
    '/root.tex',
    'C:/root.tex',
    'a\\x.tex',
    '.git/note.tex',
    'a/../x.tex',
    'a:stream.tex',
  ]) {
    const files = { ...project.files, [invalid]: 'Outside' }
    await assert.rejects(paper.sync({ ...project, files }), /unsafe/)
  }
  await assert.rejects(new PaperStage(path.join(project.root, 'private')).sync(project), /unsafe/)
  const { root } = await paper.sync(project, buffers)
  const link = path.join(root, m)
  await fs.unlink(link)
  await fs.link(path.join(project.root, m), link)
  await assert.rejects(paper.sync(project, buffers), /unsafe/)
  await fs.unlink(link)
  await fs.rename(path.join(root, 'sections'), path.join(root, 'original'))
  await fs.symlink(path.join(project.root, 'sections'), path.join(root, 'sections'), 'junction')
  await assert.rejects(paper.sync(project, buffers), /unsafe/)
  assert.equal(await read(path.join(project.root, ch)), project.files[ch])
})
test('no cross-project carryover for identically named papers and no collapsed revisions', async (t) => {
  const { paper, project, buffers, tmp } = await fixture(t)
  const first = paper.sync(project, buffers)
  buffers[m] = 'Rapid edit\n'
  const next = paper.sync(project, buffers)
  const start = await first,
    end = await next
  assert.notEqual(start.token, end.token)
  assert.equal(await read(path.join(end.root, m)), buffers[m])
  await fs.writeFile(path.join(end.root, ch), 'Pending suggestion')
  const pending = await paper.sync(project, buffers)
  const root = path.join(tmp, 'Different', 'Research paper')
  await fs.mkdir(root, { recursive: true })
  const other = await paper.sync({ root, main: m, files: { [m]: buffers[m] }, assets: [] })
  assert.notEqual(end.root, other.root)
  assert.deepEqual(Object.keys(other.changes), [])
  assert.equal((await paper.sync(project, buffers)).token, pending.token)
})
test('file creation and removal by the author preserve an unrelated T3 edit and a stable token', async (t) => {
  const { paper, project, buffers } = await fixture(t)
  const { root } = await paper.sync(project, buffers)
  await fs.writeFile(path.join(root, m), 'Pending')
  project.files['new.tex'] = ''
  buffers['new.tex'] = 'New text'
  delete project.files[ch]
  delete buffers[ch]
  const status = await paper.sync(project, buffers)
  assert.equal(await read(path.join(root, 'new.tex')), 'New text')
  await assert.rejects(fs.access(path.join(root, ch)))
  assert.deepEqual({ ...(await paper.accept(project, buffers, status.token)) }, { [m]: 'Pending' })
})
test('same-length competing editor and T3 writes never silently replace a proposed change', async (t) => {
  const { paper, project, buffers } = await fixture(t)
  const { root } = await paper.sync(project, buffers)
  const state = await paper.sync(project, buffers)
  const file = path.join(root, m)
  const previous = await fs.stat(file)
  await fs.writeFile(file, 'T3 draft!\n')
  await fs.utimes(file, previous.atime, previous.mtime)
  buffers[m] = 'My draft!\n'
  await assert.rejects(paper.reject(project, buffers, state.token), /changed/)
  const pending = await paper.sync(project, buffers)
  assert.deepEqual(pending.conflicts, [m])
  assert.equal(await read(file), 'T3 draft!\n')
})
test('warm sync reuses stable snapshots in a multi-file report without rewriting unchanged files', async (t) => {
  const { paper, project, buffers } = await fixture(t)
  for (let i = 0; i < 20; i++) {
    const name = 'sections/chapter-' + i + '.tex'
    buffers[name] = project.files[name] =
      'Chapter ' + i + '\n' + 'Body text and equations.\n'.repeat(1000)
  }
  const start = performance.now()
  const { root } = await paper.sync(project, buffers)
  const cold = performance.now() - start
  const last = path.join(root, 'sections/chapter-19.tex')
  const before = await fs.stat(last, { bigint: true })
  const timings = []
  for (let i = 0; i < 11; i++) {
    buffers[m] = 'Another edit ' + i
    const now = performance.now()
    await paper.sync(project, buffers)
    timings.push(performance.now() - now)
  }
  const after = await fs.stat(last, { bigint: true })
  assert.equal(before.ino, after.ino)
  assert.equal(before.mtimeNs, after.mtimeNs)
  assert.equal(await read(path.join(root, m)), buffers[m])
  t.diagnostic(
    '20 chapters, one real PDF, initial copy ' +
      cold.toFixed(1) +
      ' ms, median editor update ' +
      timings.sort((a, b) => a - b)[5].toFixed(1) +
      ' ms',
  )
})

test('a displaced open writer is recovered across restart and blocks stale import', async (t) => {
  const { paper, project, buffers, store } = await fixture(t)
  const { root } = await paper.sync(project, buffers)
  const file = path.join(root, m)
  const writer = await fs.open(file, 'r+')
  try {
    buffers[m] = 'Edit from the author'
    const status = await paper.sync(project, buffers)
    await writer.write('Late write from an open handle', 0, 'utf8')
    const next = new PaperStage(store)
    await assert.rejects(next.accept(project, buffers, status.token), /changed/)
    const latest = await next.sync(project, buffers)
    assert.equal(latest.unsupported.length, 1)
    assert.match(latest.unsupported[0], /^Recovered-[a-f0-9]+-main\.tex$/)
    assert.equal(
      await read(path.join(root, latest.unsupported[0])),
      'Late write from an open handle',
    )
    assert.equal(await read(file), buffers[m])
    assert.equal(await read(path.join(project.root, m)), project.files[m])
  } finally {
    await writer.close()
  }
})

test('grace copies stay outside the worktree, are bounded, and expire on the next sync', async (t) => {
  const { paper, project, buffers } = await fixture(t)
  const { root } = await paper.sync(project, buffers)
  const held = async () =>
    (await fs.readdir(path.dirname(root))).filter((f) => f.startsWith('.hold-'))
  for (let i = 0; i < 23; i++) {
    buffers[m] = 'Revision ' + i
    await paper.sync(project, buffers)
  }
  assert((await held()).length <= 16)
  assert.deepEqual((await fs.readdir(root)).sort(), ['figures', m, 'sections'])
  const later = Date.now() + 4000
  t.mock.method(Date, 'now', () => later)
  await paper.sync(project, buffers)
  assert.deepEqual(await held(), [])
})

test('figure revision pins original and new bytes, scopes them by project and rechecks the file', async (t) => {
  const { project, paper, buffers } = await fixture(t)
  const { recolorGraph } = await import('./graph-tool.ts')
  const start = await paper.sync(project, buffers)
  const file = path.join(start.root, fig)
  const before = await fs.readFile(file)
  const next = await recolorGraph(before, 'green')
  assert.ok(next)
  await fs.writeFile(file, next)
  await fs.appendFile(path.join(start.root, ch), 'Proposed caption')
  const pending = await paper.sync(project, buffers)
  const pair = pending.figures[fig]
  assert.equal(pending.unsupported.length, 0)
  assert.ok(pending.changes[ch].includes('Proposed caption'))
  assert.deepEqual(paper.figure(project, fig, pair.before), before)
  assert.deepEqual(paper.figure(project, fig, pair.after), next)
  assert.throws(() => paper.figure({ ...project, id: 'elsewhere' }, fig, pair.after))
  assert.throws(() => paper.figure(project, 'main.pdf', pair.after))
  assert.deepEqual(await fs.readFile(path.join(project.root, fig)), before)
  await fs.writeFile(file, before)
  await assert.rejects(paper.accept(project, buffers, pending.token), /changed/)
  await fs.writeFile(file, next)
  const updated = await paper.sync(project, buffers)
  const changes = await paper.accept(project, buffers, updated.token)
  const newDraft = { ...project, figureEdits: { [fig]: pair.after } }
  const current = await paper.sync(newDraft, { ...buffers, ...changes })
  assert.equal(current.figures, undefined)
  assert.equal(Object.keys(current.changes).length, 0)
  await paper.sync(project, buffers)
  assert.deepEqual(await fs.readFile(file), before)
  assert.deepEqual(await read(path.join(start.root, ch)), buffers[ch])
})
test('externally edited graphics prevent the source and figure save together', async (t) => {
  const { project, buffers } = await fixture(t)
  const { saveFiles } = await import('../src/project.ts')
  const file = path.join(project.root, fig)
  const before = await fs.readFile(file)
  const newer = Buffer.from('External revision')
  await fs.writeFile(file, newer)
  const result = await saveFiles(project.root, { ...project.files }, { [m]: buffers[m] }, [
    { name: fig, before, after: Buffer.from('Do not overwrite') },
  ])
  assert.deepEqual(result.saved, [])
  assert.match(result.error, /outside Studio/)
  assert.deepEqual(await fs.readFile(file), newer)
  assert.equal(await read(path.join(project.root, m)), project.files[m])
})

test('the agent graphics command only accepts a stable, mirrored PDF in its own working copy', async (t) => {
  const { tmp, project, buffers } = await fixture(t)
  const { editWorkingFigure } = await import('./staging.ts')
  const { prepareGraph } = await import('./graph-tool.ts')
  const paper = new PaperStage(path.join(tmp, 'writing-copies'))
  const { root } = await paper.sync(project, buffers)
  const convert = (input) => prepareGraph(input, 'red')
  const original = await fs.readFile(path.join(project.root, fig))
  for (const name of [
    '../figures/packet.pdf',
    'main.tex',
    'main.pdf',
    'missing.pdf',
    'figures/../packet.pdf',
  ])
    await assert.rejects(editWorkingFigure(root, name, convert))
  await assert.rejects(editWorkingFigure(project.root, fig, convert))
  assert.equal(await editWorkingFigure(root, fig, convert), 'changed')
  const after = await fs.readFile(path.join(root, fig))
  assert.notDeepEqual(after, original)
  await assert.rejects(editWorkingFigure(root, fig, convert), /changed/)
  assert.deepEqual(await fs.readFile(path.join(root, fig)), after)
  assert.deepEqual(await fs.readFile(path.join(project.root, fig)), original)
})

test('reopen preserves a conflicting previous source outside the working tree and starts clean', async (t) => {
  const { paper, project, buffers, store } = await fixture(t)
  const initial = await paper.sync(project, buffers)
  const privateFile = path.join(initial.root, m)
  const old = 'Earlier proposal\r\n\\broken\r\n'
  await fs.writeFile(privateFile, old)
  const next = new PaperStage(store, Date.now() + 1000)
  const result = await next.sync(project)
  assert.deepEqual(result.conflicts, [])
  assert.equal(await read(privateFile), project.files[m])
  assert.equal(await read(path.join(project.root, m)), project.files[m])
  assert.deepEqual(Object.keys(result.changes), [])
  const prior = await next.recoveryFolder(project)
  assert.equal(path.dirname(path.dirname(prior)), path.dirname(initial.root))
  assert.equal(await read(path.join(prior, m)), old)
  assert.equal(result.recovery, path.basename(prior))
  const repeated = await next.sync(project)
  assert.equal(repeated.token, result.token)
  assert.equal(repeated.recovery, result.recovery)
  await next.accept(project, project.files, result.token)
  // A subsequent edit in the same run, even on project reattach, needs explicit review.
  await fs.writeFile(privateFile, 'Edit during the current run')
  const active = await next.sync({ ...project, id: 'different' }, buffers)
  assert.deepEqual(active.conflicts, [m])
  assert.equal(active.conflictSources[m], 'Edit during the current run')
  assert.equal(await read(privateFile), 'Edit during the current run')
  await next.keepDraft(project, buffers, active.token)
  assert.equal(await read(privateFile), buffers[m])
  assert.equal(
    await read(path.join(await next.recoveryFolder(project), m)),
    'Edit during the current run',
  )
  assert.equal(await read(path.join(prior, m)), old)
})
test('restart only archives a previous single-source conflict, never a live writer or mixed proposal', async (t) => {
  const { paper, project, buffers, store } = await fixture(t)
  const initial = await paper.sync(project, buffers)
  const root = initial.root
  const live = new PaperStage(store, Date.now() - 20000)
  await fs.writeFile(path.join(root, m), 'Concurrent')
  const a = await live.sync(project)
  assert.deepEqual(a.conflicts, [m])
  await fs.writeFile(path.join(root, ch), 'Related change')
  await assert.rejects(live.keepDraft(project, project.files, a.token))
  const other = new PaperStage(store, Date.now() + 1000)
  const blocked = await other.sync(project)
  assert.deepEqual(blocked.conflicts, [m])
  assert.equal(blocked.changes[ch], 'Related change')
  assert.equal(await read(path.join(root, m)), 'Concurrent')
  assert.equal(blocked.recovery, undefined)
  await other.keepDraft(project, project.files, blocked.token)
  const dir = await other.recoveryFolder(project)
  assert.equal(await read(path.join(dir, ch)), 'Related change')
  assert.equal(await read(path.join(dir, m)), 'Concurrent')
})
test('a failed backup must never reset the divergent source', async (t) => {
  const { paper, project, buffers, store } = await fixture(t)
  const { root } = await paper.sync(project, buffers)
  await fs.writeFile(path.join(root, m), 'Do not lose')
  await fs.writeFile(path.join(path.dirname(root), '.recovery'), 'occupied')
  const next = new PaperStage(store, Date.now() + 1000)
  const blocked = await next.sync(project)
  assert.deepEqual(blocked.conflicts, [m])
  await assert.rejects(next.keepDraft(project, project.files, blocked.token))
  assert.equal(await read(path.join(root, m)), 'Do not lose')
})

test('a writer superseding a verified backup leaves both versions accessible', async (t) => {
  const { paper, project, buffers } = await fixture(t)
  const { root } = await paper.sync(project, buffers)
  const file = path.join(root, m)
  await fs.writeFile(file, 'Private edit')
  const blocked = await paper.sync(project)
  const realWrite = fs.writeFile.bind(fs)
  let superseded = false
  t.mock.method(fs, 'writeFile', async (name, ...args) => {
    await realWrite(name, ...args)
    if (String(name).includes(path.sep + '.recovery' + path.sep) && !superseded) {
      superseded = true
      await realWrite(file, 'Typed after backup')
    }
  })
  await assert.rejects(paper.keepDraft(project, project.files, blocked.token), /changed/)
  const view = await paper.sync(project)
  assert.equal(view.recovery, undefined)
  assert.equal(view.hasBackups, true)
  const parent = await paper.recoveryFolder(project)
  const dirs = await fs.readdir(parent)
  assert.equal(await read(path.join(parent, dirs[0], m)), 'Private edit')
  assert.equal(await read(file), 'Typed after backup')
  assert.equal(await read(path.join(project.root, m)), project.files[m])
})
