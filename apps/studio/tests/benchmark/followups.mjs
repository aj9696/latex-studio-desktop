import assert from 'node:assert/strict'
import test from 'node:test'
import { ContextEngine } from '../../paper/agent-context.ts'

// Protocol assertions only. No model chooses the tools, and the supplied
// preview represents a page that the renderer already confirmed.
const main = 'main.tex'
const asset = 'figures/packet.pdf'
const root = 'in-memory/stage'
const link = '\\includegraphics[width=.63\\linewidth]{figures/packet}'
const article = [
  '\\documentclass{article}',
  '\\usepackage{graphicx,xcolor}',
  '\\title{Wave packet}',
  '\\begin{document}',
  '\\maketitle',
  link,
  '\\end{document}',
].join('\n')
const drawing = [
  '\\begin{tikzpicture}',
  '\\draw plot (\\x,{sin(\\x r)});',
  '\\draw plot (\\x,{cos(\\x r)});',
  '\\end{tikzpicture}',
].join('\n')

function session(t, text = article) {
  let frame = {
    project: { id: 'paper', root: 'in-memory/article', main, assets: [asset] },
    files: { [main]: text },
    focus: {
      ready: true,
      build: 'resolved',
      revision: 1,
      active: main,
      line: 6,
      completePreview: true,
      pages: 2,
    },
    stage: { root, token: 'initial', changes: {}, conflicts: [], unsupported: [] },
  }
  const attempts = []
  function unexpected() {
    attempts.push('unexpected mutation')
    throw Error('This session never authorizes a publication.')
  }
  t.after(() => assert.deepEqual(attempts, []))
  const previews = []
  const engine = new ContextEngine(
    {
      accept: async () => ({}),
      buffers: unexpected,
      edit: unexpected,
      graphic: unexpected,
      format: unexpected,
    },
    'in-memory/no-toolchain',
    unexpected,
    async (project, revision, page, image) => {
      previews.push({ project, revision, page, image })
      return { page, text: page === 1 ? 'Wave packet' : 'Numerical method' }
    },
  )
  engine.update(frame)
  let id = 0
  const query = (options) =>
    engine.query(root, {
      id: 'request-' + ++id,
      cwd: root,
      threadId: 'thread',
      edit: true,
      authorize: async () => true,
      ...options,
    })
  return {
    previews,
    update({ files = frame.files, focus = {}, stage = {} }) {
      frame = {
        ...frame,
        files,
        focus: { ...frame.focus, ...focus },
        stage: { ...frame.stage, ...stage },
      }
      engine.update(frame)
    },
    tool: (tool, args = {}) => query({ tool, args }),
    async ask(text, expectedBlock) {
      const before = structuredClone(frame)
      const result = await query({ text })
      const expected = expectedBlock === undefined ? ['paper'] : ['blocked', 'paper']
      assert.deepEqual(Object.keys(result).sort(), expected)
      assert.equal(result.blocked, expectedBlock)
      assert.deepEqual(frame, before)
      return JSON.parse(result.paper)
    },
  }
}

test('plot and ambiguous follow-up prompts only describe the current editor context', async (t) => {
  const s = session(t)
  const first = await s.ask('make the plot green')
  assert.deepEqual(first.source.graphics, [asset])
  const { matches } = await s.tool('latex_search', { query: '\\includegraphics' })
  assert.deepEqual(matches, [{ file: main, line: 6, column: 1, text: link }])
  const ambiguous = await s.ask('make one of the dashed')
  assert.equal(ambiguous.snapshot, first.snapshot)
  s.update({
    files: { [main]: article.replace('Wave packet', '\\textcolor{green}{Wave packet}') },
    focus: { revision: 2, line: 3, selection: 'Wave packet' },
  })
  const moved = await s.ask('make it blue again')
  assert.notEqual(moved.snapshot, first.snapshot)
  assert.equal(moved.source.selection, 'Wave packet')
  assert.match(moved.source.nearby.text, /\\textcolor\{green\}/)
})

test('the selected drawing stays addressable alongside the other PDF in either source layout', async (t) => {
  for (const extension of ['tex', 'tikz']) {
    const s = session(t)
    const file = 'plots/curves.' + extension
    s.update({
      files: { [main]: article.replace(link, link + '\n\\input{' + file + '}'), [file]: drawing },
      focus: { revision: 2, active: file, line: 2, selection: drawing },
    })
    const context = await s.ask('make the plot red')
    assert.equal(context.source.active, file)
    assert.equal(context.source.selection, drawing)
    const outline = await s.tool('latex_outline', { file })
    assert.deepEqual(outline.assets, [asset])
    assert(
      outline.locations.some(
        (row) => row.file === file && row.command === 'begin' && row.value === 'tikzpicture',
      ),
    )
    const search = await s.tool('latex_search', { query: '\\draw' })
    assert.deepEqual(
      search.matches.map((item) => [item.file, item.line]),
      [
        [file, 2],
        [file, 3],
      ],
    )
    const read = await s.tool('latex_read', { file, start: 2, end: 3 })
    assert.equal(read.text, drawing.split('\n').slice(1, 3).join('\n'))
    for (const result of [outline, search, read]) assert.equal(result.snapshot, context.snapshot)
  }
})

test('preview is bound to the requested page and snapshot and cannot expose a partial page as current', async (t) => {
  const s = session(t)
  const before = await s.tool('latex_read', { file: main })
  const page = await s.tool('latex_preview', { page: 2 })
  assert.equal(page.snapshot, before.snapshot)
  assert.equal(page.text, 'Numerical method')
  assert.equal(page.status, 'rendered')
  s.update({ focus: { revision: 2, build: 'quick', completePreview: false } })
  const partial = await s.tool('latex_preview', { page: 2 })
  assert.equal(partial.status, 'pending')
  assert(!partial.ok && !partial.text)
  assert.deepEqual(s.previews, [{ project: 'paper', revision: 1, page: 2, image: false }])
})

test('pending external edits reject stale and current writes even when their private trial failed', async (t) => {
  const s = session(t)
  const first = await s.ask('Add a DRAFT watermark')
  const mark = '\\SetWatermarkText{DRAFT}'
  const applied = article.replace(
    '\\begin{document}',
    '\\usepackage{draftwatermark}\n' + mark + '\n\\begin{document}',
  )
  s.update({ files: { [main]: applied }, focus: { revision: 2 }, stage: { token: 'accepted' } })
  const prior = await s.ask('Change the watermark to “社外秘” in Japanese')
  assert.notEqual(prior.snapshot, first.snapshot)
  assert.equal(prior.source.preamble.split(mark).length, 2)
  const color = '\\SetWatermarkColor[rgb]{1,0,0}'
  const changes = { [main]: applied.replace(mark, mark + '\n' + color) }
  const edit = (snapshot) =>
    s.tool('latex_edit', {
      snapshot,
      edits: [{ file: main, oldText: color, newText: '\\SetWatermarkColor{red}' }],
    })
  s.update({ stage: { token: 'external', changes } })
  assert.equal((await edit(prior.snapshot)).status, 'stale')
  const pending = await s.tool('latex_read', { file: main })
  assert.equal(pending.text, changes[main])
  assert.equal(pending.build, 'pending')
  assert.equal((await edit(pending.snapshot)).status, 'rejected')
  const problem = { file: main, line: 6, message: 'Package keyval Error: 0 undefined.' }
  s.update({ focus: { trialError: { token: 'external', ...problem } } })
  const context = await s.ask('make it 50% more transparent', 'failed')
  assert.equal(context.build, 'failed')
  assert.deepEqual(context.pendingFiles, [main])
  assert.deepEqual(context.diagnostics, [problem])
  for (const tool of ['latex_compile', 'latex_preview']) {
    const failed = await s.tool(tool)
    assert(!failed.ok && !failed.text)
    assert.equal(failed.status, 'failed')
    assert.deepEqual(failed.diagnostics, [problem])
    assert.equal(failed.snapshot, context.snapshot)
  }
  assert.deepEqual(s.previews, [])
  const rejected = await edit(context.snapshot)
  assert.equal(rejected.status, 'rejected')
  assert.match(rejected.error, /pending/i)
  s.update({ stage: { token: 'another-write', changes: { [main]: applied + '\n' } } })
  const next = await s.ask('make it red')
  assert.equal(next.build, 'pending')
  assert.deepEqual(next.diagnostics, [])
  assert.notEqual(next.snapshot, context.snapshot)
})
