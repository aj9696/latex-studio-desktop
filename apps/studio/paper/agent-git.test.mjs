import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { ContextEngine } from './agent-context.ts'
import { agentGit } from './agent-git.ts'
import { installedGit } from '../src/git-reader.ts'
import { runner } from '../src/git-operations.ts'

const needsGit = { skip: !(await installedGit()) && 'Git unavailable' }
async function fixture(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'studio-git-agent-')))
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 4 }))
  const root = path.join(dir, 'author')
  const cwd = path.join(dir, 'working copy')
  await fs.mkdir(root)
  await fs.mkdir(cwd)
  const project = {
    id: 'paper',
    root,
    main: 'main.tex',
    files: { 'main.tex': 'original text' },
    assets: [],
    folders: [],
  }
  const write = (file, text) => fs.writeFile(path.join(root, file), text)
  await write(project.main, project.files[project.main])
  const frame = {
    project,
    files: { ...project.files },
    stage: { root: cwd, token: 'first', changes: {}, unsupported: [], conflicts: [] },
    focus: { revision: 1, active: project.main, line: 1, ready: true, build: 'resolved' },
  }
  const engine = new ContextEngine({}, dir)
  engine.update(frame)
  const request = { cwd, tool: 'latex_git', args: {}, threadId: 'direct', id: 'read', edit: false }
  const ask = (overrides = {}) => engine.query(cwd, { ...request, ...overrides })
  return { project, frame, engine, write, ask }
}

test('Git status requires the matching active paper, thread and zero arguments', async (t) => {
  const { ask, engine, frame, project } = await fixture(t)
  assert.equal(await ask({ cwd: project.root }), undefined)
  for (const invalid of [
    { args: { cwd: project.root } },
    { args: { command: 'push' } },
    { args: { file: '.env' } },
    { threadId: '' },
    { edit: true },
  ]) {
    assert.equal((await ask(invalid)).status, 'rejected')
  }
  const pending = ask()
  engine.update({ ...frame, focus: { ...frame.focus, revision: 2 } })
  assert.equal((await pending).status, 'stale')
  const closed = ask()
  engine.update()
  assert.equal((await closed).status, 'stale')
})

test('an absent root repo never falls through to parent history or linked repositories', needsGit, async (t) => {
  const { project, frame, ask, write } = await fixture(t)
  const parent = path.dirname(project.root)
  const git = await runner(parent)
  await git(['init', '--quiet', '--template=', '--initial-branch=parent-only'])
  frame.files['main.tex'] = 'draft text'
  const summary = await ask()
  assert.equal(summary.status, 'no-repository-at-project-root')
  assert.deepEqual(summary.changes, [{ file: 'main.tex', unsaved: true }])
  assert.doesNotMatch(JSON.stringify(summary), /parent-only|draft text|original text|studio-git-agent/)
  await write('.git', 'gitdir: ' + path.join(parent, '.git'))
  const linked = await ask()
  assert.equal(linked.status, 'unavailable')
  assert.doesNotMatch(JSON.stringify(linked), /parent-only|studio-git-agent/)
})

test('author Git status separates HEAD, index, disk and editor without disclosing unrelated data', needsGit, async (t) => {
  const { project, frame, write, ask } = await fixture(t)
  const git = await runner(project.root)
  await git(['init', '--quiet', '--template=', '--initial-branch=fixture'])
  await git(['config', '--local', 'remote.origin.url', 'https://hidden.example.invalid/paper.git'])
  await write('other.tex', 'outside author project')
  await git(['add', '--', 'main.tex', 'other.tex'])
  await git(['commit', '-q', '-m', 'hidden title'], {
    identity: { name: 'Hidden Author', email: 'hidden@example.invalid' },
  })
  await write('main.tex', 'index text')
  await git(['add', '--', 'main.tex'])
  await write('other.tex', 'unrelated edit')
  await write('main.tex', 'disk text')
  project.files['main.tex'] = 'disk text'
  frame.files['main.tex'] = 'editor text'
  project.assets.push('figure.png', 'main.pdf', 'private.jpg')
  project.figureEdits = { 'figure.png': 'unsaved-digest' }
  for (const file of ['.env', '.env.tex', 'private.tex', 'README.md', 'tokens.bib']) {
    project.files[file] = 'hidden text'
    frame.files[file] = 'working text'
    await write(file, 'hidden text')
  }
  for (const file of project.assets) await write(file, 'fixture image')
  await git(['add', '--force', '--', '.env', 'private.tex'])
  const before = await fs.readFile(path.join(project.root, '.git/index'))
  const head = await git(['rev-parse', 'HEAD'])
  const summary = await ask()
  assert.equal(summary.ok, true)
  assert.equal(summary.branch, 'fixture')
  assert.deepEqual(summary.changes, [
    { file: 'main.tex', unsaved: true, staged: 'Modified', saved: 'Modified' },
    { file: 'figure.png', unsaved: true, saved: 'New' },
  ])
  assert(summary.warning)
  assert.doesNotMatch(
    JSON.stringify(summary),
    /hidden|@|\.env|README|private|other\.tex|main\.pdf|token|text|digest|\.git|https|studio-git-agent/i,
  )
  assert.deepEqual(await fs.readFile(path.join(project.root, '.git/index')), before)
  assert.deepEqual(await git(['rev-parse', 'HEAD']), head)
  assert.equal(await fs.readFile(path.join(project.root, 'main.tex'), 'utf8'), 'disk text')
  await write('.git/index.lock', '')
  const unavailable = await ask()
  assert.equal(unavailable.status, 'unavailable')
  assert.doesNotMatch(JSON.stringify(unavailable), /studio-git-agent|\.git|index\.lock/)
})

test('a large unsaved project reports truncation and omits generated outputs and unsafe paths', async (t) => {
  const { project } = await fixture(t)
  const files = {
    '../outside.tex': '',
    '.local/hidden.tex': '',
    'ordinary.txt': '',
    'private/letter.tex': '',
  }
  for (let i = 0; i < 150; i++) files['section-' + i + '.tex'] = 'old'
  const result = await agentGit(
    { ...project, files },
    Object.fromEntries(Object.keys(files).map((file) => [file, 'new'])),
  )
  assert.equal(result.truncated, true)
  assert.equal(result.changes.length, 80)
  assert(result.changes.every(({ file, unsaved }) => unsaved && /^section-\d+\.tex$/.test(file)))
})
