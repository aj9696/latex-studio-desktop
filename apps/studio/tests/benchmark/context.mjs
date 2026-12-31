import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { LatexIndex } from '../../paper/latex-index.ts'

// Source context only. No disk discovery, model, token estimate or tool calls.
// Start with an empty index for each observation except the explicit unsaved edit.
const main = 'main.tex'
const observations = 'sections/observations.tex'

function article() {
  const selection = 'The spring returned to its original length.'
  return {
    main,
    active: main,
    line: 5,
    page: 1,
    selection,
    assets: [],
    files: {
      [main]: [
        '\\documentclass{article}',
        '\\begin{document}',
        '\\section{Recovery}',
        'We removed the load.',
        selection + ' % OMIT_ME: remind co-author',
        'We repeated the measurement at room temperature.',
        '\\end{document}',
      ].join('\n'),
    },
  }
}

function report() {
  return {
    main,
    active: observations,
    line: 2,
    page: 3,
    assets: ['main.pdf', 'figures/recovery.pdf', '.archive/OMIT_ME.png'],
    files: {
      [main]: [
        '\\documentclass{report}',
        '\\usepackage{graphicx}',
        '\\begin{document}',
        '\\input{sections/theory}',
        '\\input{sections/observations}',
        '\\bibliography{research}',
        '\\end{document}',
      ].join('\n'),
      'sections/theory.tex':
        '\\section{Theory}\n\\begin{equation} F = kx \\label{eq:force}\\end{equation}',
      [observations]: [
        '\\section{Observations}',
        'The data agree with Eq.~\\ref{eq:force} and \\cite{trial}.',
        '\\includegraphics[width=.7\\linewidth]{figures/recovery}',
      ].join('\n'),
      'research.bib': '@article{trial, title={Elastic recovery}, year={2024}}',
      'unused.tex': '\\section{OMIT_ME}',
    },
  }
}

function largeBook() {
  const active = 'chapters/158.tex'
  const selection = 'The measured extension increased after the thermal cycle.'
  const preamble = ['\\documentclass{book}', '\\usepackage{amsmath,graphicx}']
  const files = { '.notes/private.tex': '\\section{OMIT_ME}', 'draft.tex': '\\section{OMIT_ME}' }
  const assets = ['.notes/OMIT_ME.png', '../OMIT_ME.pdf']
  const includes = []
  for (let i = 1; i <= 160; i++) {
    const name = 'chapters/' + i
    includes.push('\\include{' + name + '}')
    assets.push('figures/cycle-' + i + '.pdf')
    files[name + '.tex'] = [
      '\\chapter{Thermal recovery cycle ' + i + '}',
      '\\label{chap:thermal-cycle-' + i + '}',
      '\\includegraphics{figures/cycle-' + i + '}',
      'The instrument was calibrated at the start of each observation.\n'.repeat(150),
    ].join('\n')
  }
  // Exercise a clipped preamble as well as compacted lists of files and labels.
  for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ')
    preamble.push(
      '\\newcommand{\\series' + letter + '}{Thermal cycle results for sample ' + letter + '}',
    )
  files[main] = [
    ...preamble,
    '\\begin{document}',
    '\\input{.notes/private}',
    ...includes,
    '\\end{document}',
  ].join('\n')
  files[active] += [
    'Long preceding paragraph. '.repeat(70),
    '% OMIT_ME: co-author note',
    selection,
    '\\begin{comment}OMIT_ME\\end{comment}',
    '\\input{../OMIT_ME}',
  ].join('\n')
  const line = files[active].split('\n').indexOf(selection) + 1
  return { main, active, files, assets, line, page: 637, selection }
}

const scenarios = {
  focus: {
    create: article,
    check(result) {
      assert.match(result.nearby.text, /We removed the load/)
      assert.match(result.nearby.text, /room temperature/)
      return 'Selected sentence, adjacent text and page 1 retained.'
    },
  },
  assets: {
    create: report,
    check(result) {
      assert.deepEqual(result.includes, ['sections/theory.tex', observations])
      assert.deepEqual(result.labels, ['eq:force'])
      assert.match(result.nearby.text, /\\ref\{eq:force\}/)
      assert.deepEqual(result.citations, ['trial'])
      assert.deepEqual(result.bibliography, ['research.bib'])
      assert.deepEqual(result.graphics, ['figures/recovery.pdf'])
      return 'Resolved the referenced label, linked figure and bibliography across files.'
    },
  },
  fresh: {
    create(index) {
      const input = article()
      const before = JSON.parse(index.describe(input))
      assert.equal(before.selection, input.selection)
      const saved = input.files[main]
      input.selection = input.selection.replace('original', 'unloaded')
      input.files[main] = saved.replace('original', 'unloaded')
      assert.equal(input.files[main].length, saved.length)
      return input
    },
    check(result, raw) {
      assert.match(result.selection, /unloaded/)
      assert.doesNotMatch(raw, /original/)
      return 'Same-length unsaved replacement reached the selection and excerpt. No stale text.'
    },
  },
  huge: {
    create: largeBook,
    check(result) {
      assert.equal(result.preambleClipped, true)
      assert(
        result.includes?.length > 0 && result.includes.length < 160,
        'Expected a bounded list of chapters',
      )
      assert.match(result.outline[0], /^chapters\/158\.tex:1 chapter Thermal recovery cycle 158$/)
      return '160 chapters. Clipped preamble and outline retain chapter 158 focus. Hidden markers excluded.'
    },
  },
}

function measure(id, run) {
  let contextMs = null
  let chars = null
  try {
    const index = new LatexIndex()
    const input = scenarios[id].create(index)
    const start = performance.now()
    const raw = index.describe(input)
    contextMs = performance.now() - start
    chars = raw.length
    assert(chars <= 4800, 'Source JSON over 4,800 characters')
    assert(!raw.includes('OMIT_ME'), 'A private fixture marker escaped into the context')
    const result = JSON.parse(raw)
    for (const field of ['active', 'line', 'page', 'selection'])
      assert.equal(result[field], input[field], 'Lost or stale ' + field)
    assert.equal(result.root, main)
    if (input.selection)
      assert(result.nearby.text.includes(input.selection), 'Selection missing near the caret')
    const detail = scenarios[id].check(result, raw)
    return { id, run, ok: true, contextMs, chars, detail }
  } catch (error) {
    return { id, run, ok: false, contextMs, chars, detail: error.message }
  }
}

export async function run({ runs, emit }) {
  for (let run = 1; run <= runs; run++)
    for (const id of Object.keys(scenarios)) emit(measure(id, run))
}
