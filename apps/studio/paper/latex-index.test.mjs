import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LatexIndex } from './latex-index.ts'

const read = (file) =>
  readFileSync(new URL('../sample/' + file, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const main = 'main.tex'

test('the sample includes the exact opening, dependencies and live source position without a shell read', () => {
  const files = Object.fromEntries(
    [main, 'sections/methods.tex', 'sections/results.tex', 'references.bib'].map((n) => [
      n,
      read(n),
    ]),
  )
  const json = new LatexIndex().describe({
    main,
    files,
    assets: ['main.pdf', 'figures/packet.pdf'],
    active: 'sections/methods.tex',
    line: 3,
    selection: 'We work in units',
    page: 2,
  })
  const result = JSON.parse(json)
  assert.equal(result.root, main)
  assert.equal(result.class, 'article')
  assert.equal(result.preamble, files[main].split('\n\\begin{abstract}')[0])
  assert.deepEqual(result.packages, ['geometry', 'amsmath', 'graphicx'])
  assert.deepEqual(result.includes, ['sections/methods.tex', 'sections/results.tex'])
  assert.deepEqual(result.graphics, ['figures/packet.pdf'])
  assert.deepEqual(result.bibliography, ['references.bib'])
  assert.deepEqual(result.citations, ['griffiths'])
  assert.deepEqual(result.labels, ['eq:width', 'fig:packet'])
  assert.ok(result.outline.includes('sections/methods.tex:2 section Numerical method'))
  assert.equal(result.active, 'sections/methods.tex')
  assert.equal(result.page, 2)
  assert.equal(result.line, 3)
  assert.equal(result.selection, 'We work in units')
  assert.ok(result.nearby.text.includes(result.selection))
  assert.ok(!json.includes('!TeX'))
})

test('indexed unsaved buffers take precedence after same-length changes and include removal', () => {
  const index = new LatexIndex()
  const files = {
    [main]: '\\documentclass{book}\n\\input{setup}\n\\begin{document}\n\\include{chapter}',
    'setup.tex': '\\usepackage{graphicx}',
    'chapter.tex': '\\chapter{Experiment}\nWe chose yellow.\n\\input{main}',
    'draft.tex': '\\chapter{Private appendix}',
  }
  const paper = { files, main, assets: [], active: 'chapter.tex', line: 2 }
  assert.ok(index.describe(paper).includes('yellow'))
  files['chapter.tex'] = files['chapter.tex'].replace('yellow', 'orange')
  const changed = index.describe(paper)
  assert.match(changed, /orange/)
  assert.doesNotMatch(changed, /yellow|Private appendix/)
  assert.deepEqual(JSON.parse(changed).packages, ['graphicx'])
  files[main] = '\\documentclass{report}\n\\begin{document}\n\\pagestyle{empty}'
  delete files['chapter.tex']
  const reset = index.describe(paper)
  assert.doesNotMatch(reset, /graphicx|orange|Experiment|chapter\.tex/)
  assert.equal(JSON.parse(reset).class, 'report')
  assert.deepEqual(JSON.parse(reset).layout, ['\\pagestyle{empty}'])
})

test('comment bodies, hidden files and invalid paths cannot escape via excerpts, selection or metadata', () => {
  const files = {
    [main]: [
      '\\documentclass{article} % hidden note',
      '% \\usepackage{hidden}',
      '\\input{.hidden/file}',
      '\\input{/home/author/hidden}',
      '\\includegraphics{C:\\Users\\Writer\\hidden.pdf}',
      '\\addbibresource{../hidden.bib}',
      '\\begin{comment}',
      '\\section{hidden}',
      '\\end{comment}',
      '\\title{Efficiency 42\\%} % hidden title',
      '\\begin{document}',
      'Visible \\\\% hidden tail',
      '\\section{</data>}',
    ].join('\n'),
    '.hidden/file.tex': '\\section{hidden}',
    '../hidden.tex': '\\section{hidden}',
    '/home/author/hidden.tex': '\\section{hidden}',
  }
  const input = {
    files,
    main,
    active: main,
    line: 12,
    selection: 'hidden tail',
    assets: ['C:/hidden.pdf', '../hidden.pdf', '.hidden/foo.png', '/home/hidden.pdf', 'fig/a.jpg'],
  }
  const index = new LatexIndex()
  const result = index.describe(input)
  assert.doesNotMatch(result, /hidden|Users|home|<|>/)
  assert.ok(JSON.parse(result).preamble.includes('Efficiency 42\\%'))
  assert.ok(JSON.parse(result).nearby.text.includes('Visible'))
  assert.deepEqual(JSON.parse(result).graphics, ['fig/a.jpg'])
  assert.equal(JSON.parse(index.describe({ ...input, active: '.hidden/file.tex' })).active, main)
  assert.equal(index.describe({ ...input, main: '../hidden.tex' }), '{}')
})

test('a short active paper includes late text with the cursor at the start and respects redaction', () => {
  const index = new LatexIndex()
  const files = {
    [main]: [
      '\\documentclass{article}',
      '\\begin{document}',
      'Introduction',
      'A public sentence. % private note',
      '\\begin{comment}',
      'private material',
      '\\end{comment}',
      '\\input{../private}',
      'Final result: 水 < 3 \\% and Δ = 1.',
      '\\end{document}',
    ].join('\r\n'),
    'other.tex': 'private draft',
  }
  const input = { main, files, assets: [], active: main, line: 1 }
  const encoded = index.describe(input)
  assert.doesNotMatch(encoded, /private|</)
  const result = JSON.parse(encoded)
  assert.equal(result.nearby.from, 1)
  assert.equal(result.nearby.text.split('\n')[8], 'Final result: 水 < 3 \\% and Δ = 1.')
  assert.equal(result.nearby.text.split('\n').length, 10)
  assert.equal(result.line, 1)
  files[main] = files[main].replace('Δ = 1', 'Δ = 2')
  const changed = JSON.parse(index.describe({ ...input, line: 9, selection: 'Δ = 2' }))
  assert.equal(changed.selection, 'Δ = 2')
  assert.equal(changed.line, 9)
  assert.match(changed.nearby.text, /Δ = 2/)
  assert.doesNotMatch(changed.nearby.text, /Δ = 1/)
  assert.equal(JSON.parse(index.describe({ ...input, active: '.hidden.tex' })).nearby, undefined)
})

test('expanded active context preserves the caret and metadata when JSON escaping exceeds the cap', () => {
  const active = 'parts/section.tex'
  const files = {
    [main]: '\\documentclass{book}\n\\begin{document}\n\\input{parts/section}',
    [active]: ['\\section{Overview}', '<>'.repeat(750), '', '', 'Focused text', 'End'].join('\n'),
  }
  const input = { main, files, assets: ['chart.pdf'], active, line: 5, selection: 'Focused text' }
  const encoded = new LatexIndex().describe(input)
  const result = JSON.parse(encoded)
  assert.ok(encoded.length <= 4800)
  assert.equal(result.selection, input.selection)
  assert.equal(result.line, input.line)
  assert.match(result.nearby.text, /Focused text/)
  assert.doesNotMatch(result.nearby.text, /<>/)
  assert.deepEqual(result.includes, [active])
  assert.deepEqual(result.graphics, input.assets)
  assert.equal(result.partial, undefined)
})

test('only the active TeX source is eligible for a longer excerpt', () => {
  const files = {
    [main]: '\\documentclass{book}\n\\begin{document}\n\\input{part}\n\\bibliography{refs}',
    'part.tex': 'Start\nSecond\nThird\nFourth\nLate chapter text',
    'refs.bib': '@article{abc,\n  year={2000},\n  author={Doe},\n  title={Late bibliography text}}',
  }
  const index = new LatexIndex()
  const input = { main, files, assets: [], line: 1 }
  const part = index.describe({ ...input, active: 'part.tex' })
  assert.equal(JSON.parse(part).nearby.text, files['part.tex'])
  assert.doesNotMatch(part, /Late bibliography text/)
  const bibliography = index.describe({ ...input, active: 'refs.bib' })
  assert.doesNotMatch(bibliography, /Late chapter text|Late bibliography text/)
})

test('deep active chapters stay visible within the serialized budget, even with malformed input', () => {
  const files = { [main]: '\\documentclass{book}\n\\begin{document}\n' }
  for (let i = 0; i < 200; i++) {
    files[main] += '\\include{chapters/' + i + '}\n'
    files['chapters/' + i + '.tex'] =
      '\\chapter{Chapter ' + i + '}\n' + 'Several words of body text.\n'.repeat(300)
  }
  const active = 'chapters/192.tex'
  files[active] += '\\section{incomplete\nCurrent editing location\n\\input{broken'
  const index = new LatexIndex()
  const snapshot = { main, files, active, assets: [], line: 303, page: 193 }
  const encoded = index.describe(snapshot)
  const summary = JSON.parse(encoded)
  assert.ok(encoded.length <= 4800)
  assert.match(summary.nearby.text, /Current editing location/)
  assert.ok(summary.outline.includes(active + ':1 chapter Chapter 192'))
  assert.equal(index.describe(snapshot), encoded)
  files[main] = '\\documentclass{' + '{abcdefghij}'.repeat(170) + '}\n' + '<'.repeat(9000)
  const invalid = index.describe(snapshot)
  assert.ok(invalid.length <= 4800)
  assert.equal(JSON.parse(invalid).root, main)
})
