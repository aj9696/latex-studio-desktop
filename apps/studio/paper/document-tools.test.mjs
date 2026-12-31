import test from 'node:test'
import assert from 'node:assert/strict'
import { documentTool, prepareEdits } from './document-tools.ts'

test('unique multi-file replacements use the original snapshot and preserve unrelated bytes', () => {
  const files = Object.freeze({
    'chapter/a.tex': 'West\r\nNorth\r\nSouth\r\n',
    'drawing.tikz': '\\node {bird}; % 🐦',
    'atlas.cls': '\\ProvidesClass{atlas}',
  })
  const changes = prepareEdits(
    {
      edits: [
        { file: 'chapter/a.tex', oldText: 'South', newText: 'North' },
        { file: 'drawing.tikz', oldText: 'bird', newText: '$& $$ 🐦' },
        { file: 'chapter/a.tex', oldText: 'North', newText: 'South' },
        { file: 'chapter/a.tex', oldText: 'West\r\n', newText: '' },
        { file: 'atlas.cls', oldText: 'atlas', newText: 'atlas' },
      ],
    },
    files,
  )
  assert.deepEqual(changes, {
    'chapter/a.tex': 'South\r\nNorth\r\n',
    'drawing.tikz': '\\node {$& $$ 🐦}; % 🐦',
  })
})

test('rejects an entire batch on stale, ambiguous, unsafe or overlapping anchors', () => {
  const file = 'draft.tex'
  const files = Object.freeze({ [file]: 'title   aaa end' })
  const edit = (oldText, newText = 'new') => ({ file, oldText, newText })
  const run = (edits) => prepareEdits({ edits }, files)
  assert.throws(() => run([edit('title'), edit('missing')]), /exact/)
  assert.throws(() => run([edit('aa')]), /Multiple/)
  assert.throws(() => run([edit('aaa end'), edit('title   aa')]), /Overlap/)
  assert.throws(() => run([edit('  ')]), /nonblank/)
  assert.throws(() => run([edit('end', '\0')]), /valid text/)
  assert.throws(() => run([edit('title', 'title')]), /not change/)
  assert.throws(() => run([edit('title', 'x'.repeat(140000))]), /smaller/)
  assert.equal(files[file], 'title   aaa end')
})

test('line reads preserve exact source and searches locate literal TeX across visible sources', () => {
  const files = {
    'root.tex': 'α\n\\input{chapters/row}\n',
    'chapters/row.tex': 'A\r\n  \\item[+1] needle % B\r\nC',
    'plot.tikz': '\\item[+1] second',
    'notes.md': '\\item[+1] hidden',
  }
  const run = (name, args) => documentTool(name, args, files, 'root.tex', [])
  const file = 'chapters/row.tex'
  const read = run('read', { file, start: 2, end: 3 })
  assert.deepEqual(read, {
    file,
    start: 2,
    end: 3,
    totalLines: 3,
    text: '  \\item[+1] needle % B\r\nC',
    truncated: false,
  })
  const query = '\\ITEM[+1]'
  assert.deepEqual(run('search', { query, caseSensitive: true }).matches, [])
  assert.deepEqual(run('search', { query, limit: 1 }), {
    matches: [{ file, line: 2, column: 3, text: '  \\item[+1] needle % B' }],
    truncated: true,
  })
  assert.equal(run('search', { query, file: 'plot.tikz' }).matches.length, 1)
  assert.equal(run('search', { query }).matches.length, 2)
  assert.throws(() => run('read', { file, start: 5 }), /only 3/)
  assert.throws(() => run('search', { query, limit: -1 }), /limit/)
})

test('hidden, unrelated, traversal, device and asset paths cannot be read, searched or edited', () => {
  const names = [
    '../chapter.tex',
    'x//foo.tex',
    'aux.tex',
    'C:/src/a.tex',
    'dir\\a.tex',
    '.git/out.tex',
    'project/settings.json',
    'lab/.hidden/notes.tex',
    'out/trace.tex',
    'x/.draft.tex',
    'figure.pdf',
    'a.tex:note.tex',
  ]
  const files = Object.fromEntries(names.map((file) => [file, 'secret']))
  files['root.tex'] = 'ready'
  for (const file of names) {
    assert.throws(() => documentTool('read', { file }, files, 'root.tex', []), /existing/)
    assert.throws(
      () => prepareEdits({ edits: [{ file, oldText: 'secret', newText: 'revision' }] }, files),
      /existing/,
    )
  }
  assert.deepEqual(documentTool('search', { query: 'secret' }, files, 'root.tex', []).matches, [])
})

test('outline indexes custom classes, styles, citations and drawings without confusing a linked asset with an inline plot', () => {
  const files = {
    'paper.tex': [
      '\\documentclass{atlas}',
      '\\usepackage{shapes}',
      '\\begin{document}',
      '\\section{Trail map}',
      '\\input{plot.tikz}',
      '\\includegraphics{map}',
      '\\cite{field}',
      '\\ref{m:route}',
      '\\bibliography{refs}',
      '\\end{document}',
    ].join('\n'),
    'atlas.cls': '\\newcommand{\\terrain}{Forest}',
    'shapes.sty': '\\DeclareMathOperator{\\proj}{project}',
    'plot.tikz':
      '% \\label{fake}\n\\begin{tikzpicture}\n\\draw (0,0)--(1,1);\n\\label{m:route}\n\\end{tikzpicture}',
    'refs.bib': '@article{field, title={Study}}',
    '.tmp/metadata.tex': '\\label{secret}',
    'generated.md': '\\label{secret}',
  }
  const outline = (args) =>
    documentTool('outline', args, files, 'paper.tex', ['paper.pdf', 'map.pdf', '.tmp/trace.pdf'])
  const result = outline({})
  assert.deepEqual(result.assets, ['map.pdf'])
  assert.equal(result.class, 'atlas')
  assert.match(result.preamble, /usepackage/)
  assert.match(result.outline.join(' '), /Trail map/)
  assert.deepEqual(result.includes, ['plot.tikz'])
  assert.deepEqual(result.bibliography, ['refs.bib'])
  assert(result.citations.includes('field'))
  assert(result.locations.some((l) => l.file === 'atlas.cls' && l.value === '\\terrain'))
  assert(result.locations.some((l) => l.file === 'shapes.sty' && l.value === '\\proj'))
  assert(
    result.locations.some(
      (l) => l.file === 'paper.tex' && l.command === 'ref' && l.value === 'm:route',
    ),
  )
  assert(!/fake|secret|generated\.md|\.tmp/.test(JSON.stringify(result)))
  assert.deepEqual(outline({ file: 'plot.tikz' }).locations, [
    { file: 'plot.tikz', line: 2, command: 'begin', value: 'tikzpicture' },
    { file: 'plot.tikz', line: 4, command: 'label', value: 'm:route' },
  ])
})

test('large papers have bounded outputs and can focus on a late file', () => {
  const files = Object.fromEntries(
    Array.from({ length: 200 }, (_, i) => [
      'chapters/c' + i + '.tex',
      '\\section{Topic ' + i + '}\nInput notes\n',
    ]),
  )
  files['book.tex'] =
    '\\documentclass{book}\n\\begin{document}\n' +
    Object.keys(files)
      .map((f) => '\\input{' + f + '}')
      .join('\n') +
    '\n\\end{document}'
  files['long.tex'] = '\\'.repeat(24000)
  const run = (name, args) => documentTool(name, args, files, 'book.tex', [])
  for (const result of [
    run('read', { file: 'long.tex' }),
    run('outline', {}),
    run('search', { query: 'notes' }),
  ]) {
    assert(result.truncated)
    assert(JSON.stringify(result).length < 12000)
  }
  assert.equal(run('outline', { file: 'chapters/c199.tex' }).locations[0].value, 'Topic 199')
})
