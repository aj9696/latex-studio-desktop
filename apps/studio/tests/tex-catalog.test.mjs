import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { tools } from '../scripts/paths.mjs'
import {
  loadTexCatalog,
  missingTexDependencies,
  parseTexCatalog,
  scanTexDependencies,
} from '../src/tex-catalog.ts'

test('the local catalog indexes real class, bibliography, package and font owners once', async () => {
  const root = path.join(tools, 'TinyTeX')
  const pending = loadTexCatalog(root)
  assert.strictEqual(pending, loadTexCatalog(root + path.sep))
  const catalog = await pending
  assert.ok(catalog.packages.size > 1000)
  assert.ok(catalog.installed.has('latex'))
  assert.equal(catalog.lookup('article.cls').name, 'latex')
  assert.equal(catalog.lookup('IEEEtran.cls').name, 'ieeetran')
  assert.equal(catalog.lookup('IEEEtran.bst').name, 'ieeetran')
  assert.equal(catalog.lookup('TiKz.sty').name, 'pgf')
  assert.ok(catalog.lookup('tikz.sty').dependencies.includes('xcolor'))
  assert.equal(catalog.lookup('enumitem.sty').name, 'enumitem')
  const font = catalog.lookup('rsfs10.tfm')
  assert.equal(font.name, 'rsfs')
  assert.match(font.checksum, /^[a-f\d]{128}$/i)
  assert.ok(font.size > 0 && font.revision > 0)
  assert.ok(font.files.includes('RELOC/fonts/tfm/public/rsfs/rsfs10.tfm'))
  assert.ok(font.execute.includes('addMixedMap rsfs.map'))
})

const config = 'name 00texlive.config\ncategory TLCore\ndepend release/2026\n\n'
const checksum = 'a'.repeat(128)
function record(name, files) {
  return [
    'name ' + name, 'category Package', 'revision 3', 'containersize 42',
    'containerchecksum ' + checksum, 'depend helper', 'relocated 1',
    'docfiles size=1', ' RELOC/doc/latex/sample/example.sty',
    'srcfiles size=1', ' RELOC/source/latex/sample/source.cls',
    'runfiles size=7', ...files.map((f) => ' ' + f),
    'binfiles arch=windows size=12', ' bin/windows/something.exe', '', '',
  ].join('\n')
}

test('only uniquely owned runtime basenames resolve, while the full raw manifest is retained', async () => {
  const files = [
    'RELOC/tex/latex/owner/real.sty',
    'RELOC/tex/latex/owner/Shared.cls',
    'RELOC/tex/latex/owner/examples/demo.sty',
    'RELOC/tex/latex/owner/../invalid.sty',
    'RELOC/tex/latex/owner/figure.pdf',
    'RELOC/tex/latex/owner/paper.tex',
    'RELOC/fonts/source/public/owner/legacy.tfm',
  ]
  const database = config + record('owner', files) +
    record('other', ['texmf-dist/tex/latex/other/shared.cls', 'texmf-dist/tex/generic/other/generic.def'])
  const catalog = await parseTexCatalog(database.replaceAll('\n', '\r\n'), config + 'name other\n')
  assert.deepEqual(catalog.lookup('real.sty').files, files)
  assert.equal(catalog.lookup('generic.def').name, 'other')
  for (const file of [
    'source.cls', 'example.sty', 'shared.cls', 'demo.sty', 'invalid.sty', 'paper.tex',
    'figure.pdf', 'legacy.tfm', '../real.sty', 'a/real.sty', 'a\\real.sty', 'something.exe',
  ]) assert.equal(catalog.lookup(file), undefined, file)
})

test('incompatible release, incomplete archive metadata or duplicate package is rejected', async () => {
  const pkg = record('owner', ['RELOC/tex/latex/owner/a.sty'])
  await assert.rejects(parseTexCatalog(config + pkg, config.replace('2026', '2025')), /release/)
  await assert.rejects(parseTexCatalog(config + pkg.replace(checksum, '1234'), config), /incomplete/)
  await assert.rejects(parseTexCatalog(config + pkg + pkg, config), /Duplicate/)
})

function request(source, extra = {}) {
  return { main: 'main.tex', buffers: new Map(Object.entries({ 'main.tex': source, ...extra })) }
}

test('literal imports follow reachable files and local class/style overrides from the main directory', () => {
  const inputs = {
    main: 'doc\\paper.tex',
    buffers: new Map([
      ['doc/paper.tex', String.raw`\documentclass [twoside] {Local}
        \input{./preamble}
        \begin{document}
        \include{chapters/one}
        \bibliographystyle{localbib}
        \end{document}`],
      ['doc/local.cls', String.raw`\LoadClass{report}\RequirePackage{custom}`],
      ['doc/custom.sty', String.raw`\RequirePackageWithOptions{graphicx}`],
      ['doc/preamble.tex', String.raw`\usepackage[opt={]}]%
          { xcolor, % comment
            enumitem, Custom }
          \input{paper.tex}`],
      ['doc/chapters/one.tex', String.raw`\bibliographystyle{plainnat}`],
      ['doc/localbib.bst', ''],
      ['doc/unused.tex', String.raw`\usepackage{unused}`],
    ]),
  }
  assert.deepEqual(scanTexDependencies(inputs), [
    'report.cls', 'graphicx.sty', 'xcolor.sty', 'enumitem.sty', 'plainnat.bst',
  ])
})

test('optional, dynamic, commented and example inputs wait for explicit compiler evidence', () => {
  const source = String.raw`\documentclass{article}
    % \usepackage{commented}
    \IfFileExists{optional.sty}{\usepackage{optional}}{\RequirePackage{fallback}}
    \newif\ifpreview
    \ifpreview \usepackage{yes}\else \usepackage{no}\fi
    \def\unused{\usepackage{macro}}
    \begin{filecontents*}{demo.tex}\usepackage{demo}\end{filecontents*}
    \verb|\usepackage{literal}|
    \\usepackage{escaped}
    \usepackage{\dynamic,../untrusted,private/thing,unsafe name,net:work}
    \usepackage{needed}
    \begin{document}
    \begin{verbatim}\bibliographystyle{example}\end{verbatim}
    \usepackage{too-late}\end{document}\bibliographystyle{unused}`
  assert.deepEqual(scanTexDependencies(request(source)), ['article.cls', 'needed.sty'])
})

test('typing incomplete commands and large inputs is bounded', () => {
  for (const text of ['\\newif', '\\usepackage{incomplete', '\\documentclass[bad', '\\verb|oops'])
    assert.deepEqual(scanTexDependencies(request(text)), [])
  assert.deepEqual(scanTexDependencies(request(' '.repeat(300_000) + '\\usepackage{outside}')), [])
  const names = Array.from({ length: 500 }, (_, i) => 'style' + i)
  assert.equal(scanTexDependencies(request('\\usepackage{' + names.join(',') + '}')).length, 64)
})

test('fatal TeX and BibTeX diagnostics recover omitted classes, dependencies and font metrics', () => {
  const log = [
    "./paper.tex:1: LaTeX Error: File \x60Missing.cls' not found.",
    "! LaTeX Error: File \x60missing.cls' not found.",
    'Missing LaTeX package “other.sty”. Add it to the project or use a bundled alternative.',
    "! I can't find file \x60encoding.def'.",
    "I couldn't open style file alpha.bst",
    '!pdfTeX error: pdflatex (file 8r.enc): cannot open encoding file for reading',
    '! Font \\csname\\endcsname=rsfs10 at 10.0pt not loadable: Metric (TFM) fi',
    'le not found.',
  ].join('\r\n')
  assert.deepEqual(missingTexDependencies(log), [
    'Missing.cls', 'other.sty', 'encoding.def', 'alpha.bst', '8r.enc', 'rsfs10.tfm',
  ])
})

test('missing assets, data, optional warning text and project-local files never trigger retrieval', () => {
  const log = [
    ...['local.cls', 'refs.bib', 'plot.png', 'main.tex', './private.sty', '..\\secret.sty', 'invalid!.sty']
      .map((f) => "! LaTeX Error: File \x60" + f + "' not found."),
    "Package sample Warning: File \x60optional.sty' not found.",
    'Font bad=nested/font not loadable: Metric (TFM) file not found.',
    'Missing file “secret.pdf”. Check its name and path in the project.',
  ].join('\n')
  assert.deepEqual(missingTexDependencies(log, request('', { 'LOCAL.cls': '' })), [])
})
