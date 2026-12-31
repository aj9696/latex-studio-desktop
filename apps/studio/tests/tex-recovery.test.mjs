import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { tools } from '../scripts/paths.mjs'
import { Compiler } from '../src/compiler.ts'
import { loadTexCatalog, missingTexDependencies } from '../src/tex-catalog.ts'
import { configurePackages } from '../src/tex-packages.ts'
import { archiveName } from '../src/tex-store-archive.ts'

const output = join(dirname(tools), 'test-output')
const scratch = join(output, 'packages-0514', 'catalog')
const fixtures = process.env.STUDIO_QA_ARCHIVES || join(output, 'tex-store-qa')
const tex = join(tools, 'TinyTeX')

// Run real Windows TeX against isolated project and package directories. Input
// archives come from the verified offline fixture set or the embedded bundle.
function recovery(title, names, run) {
  test(title, async (t) => {
    if (process.platform !== 'win32') return t.skip('Requires bundled Windows TeX')
    const catalog = await loadTexCatalog(tex)
    const archives = []
    for (const name of names) {
      const filename = archiveName(catalog.packages.get(name))
      if (existsSync(join(fixtures, filename))) archives.push(filename)
      else if (!existsSync(join(tex, 'tlpkg', 'studio-archives', filename)))
        return t.skip('Missing offline test fixture ' + filename)
    }
    const network = t.mock.method(globalThis, 'fetch', () => {
      throw Error('Tests must never download packages.')
    })
    await mkdir(scratch, { recursive: true })
    const folder = await mkdtemp(join(scratch, 'case-'))
    const root = join(folder, 'paper')
    const profile = join(folder, 'profile')
    const cache = join(profile, 'tex-packages', String(catalog.release), 'archives')
    const compiler = new Compiler(tools)
    t.after(async () => {
      await compiler.dispose()
      if (dirname(folder) === scratch) await rm(folder, { recursive: true, force: true })
      assert.equal(network.mock.callCount(), 0)
    })
    await mkdir(root)
    await mkdir(profile)
    if (archives.length) {
      await mkdir(cache, { recursive: true })
      for (const file of archives) await copyFile(join(fixtures, file), join(cache, file))
    }
    const updates = []
    const service = configurePackages(tools, profile, (state) => updates.push(state))
    await service.initialized()
    async function build(source, extra = {}, mode = 'fast', resolvePackages = true) {
      const main = 'main.tex'
      const buffers = new Map(Object.entries({ [main]: source, ...extra }))
      for (const [file, text] of buffers) await writeFile(join(root, file), text)
      const result = await compiler.build({ root, main, buffers, mode, resolvePackages })
      assert.deepEqual((await readdir(root)).sort(), [...buffers.keys()].sort())
      return result
    }
    await run({ build, service, updates })
  })
}

function expectPdf(result) {
  assert.equal(result.ok, true, result.log.slice(-2100))
  assert.equal(Buffer.from(result.pdf).subarray(0, 5).toString(), '%PDF-')
}

async function pageText(result) {
  expectPdf(result)
  const pdf = getDocument({ data: new Uint8Array(result.pdf), useSystemFonts: true })
  try {
    const page = await (await pdf.promise).getPage(1)
    return (await page.getTextContent()).items.map((item) => item.str).join(' ')
  } finally {
    await pdf.destroy()
  }
}

recovery('unavailable font metric triggers recovery from a real pdfTeX error', ['rsfs'], async ({ build, service }) => {
  const source = String.raw`\documentclass{article}
\usepackage{mathptmx}
\DeclareFontFamily{U}{rsfs}{}
\DeclareFontShape{U}{rsfs}{m}{n}{<->rsfs10}{}
\DeclareMathAlphabet{\scriptletter}{U}{rsfs}{m}{n}
\begin{document}
\begin{abstract}We estimate $\scriptletter{F}(x)=x^2$.\end{abstract}
\end{document}`
  const before = await build(source, {}, 'fast', false)
  assert.equal(before.ok, false)
  assert.deepEqual(missingTexDependencies(before.log), ['rsfs10.tfm'], before.log.slice(-1200))
  expectPdf(await build(source))
  assert.match(service.version, /rsfs@/)
})

recovery('an article with a missing BibTeX style repairs the full build', ['ieeetran'], async ({ build, service }) => {
  const source = String.raw`\documentclass{article}
\begin{document}Result~\cite{smith}.
\bibliographystyle{IEEEtran}
\bibliography{papers}
\end{document}`
  const data = { 'papers.bib': '@book{smith,author={L. Smith},title={Field notes},publisher={AC},year={2024}}' }
  const before = await build(source, data, 'full', false)
  assert.equal(before.ok, false, before.log.slice(-1200))
  assert.deepEqual(missingTexDependencies(before.log), ['IEEEtran.bst'], before.log.slice(-1900))
  const result = await build(source, data, 'full')
  const text = await pageText(result)
  assert.match(text, /Smith/)
  assert.match(text, /2024/)
  assert.doesNotMatch(text, /\[\?\]/)
  assert.match(service.version, /ieeetran@/)
})

recovery('a bundled base class, local class override and optional style remain offline', [], async ({ build, service, updates }) => {
  const source = String.raw`\documentclass{exam}
\IfFileExists{blindtext.sty}{\usepackage{blindtext}}{}
\begin{document}\localmarker\end{document}`
  const local = { 'exam.cls': String.raw`\LoadClass{article}\newcommand{\localmarker}{Using local class}` }
  assert.match(await pageText(await build(source, local)), /Using local class/)
  assert.equal(service.version, '')
  assert.ok(!updates.some((s) => s.installing))
})

recovery('missing user inputs or unknown styles leave the original diagnostic intact', [], async ({ build, service, updates }) => {
  for (const missing of ['\\input{private-notes.tex}', '\\usepackage{private-company-style}']) {
    const result = await build('\\documentclass{article}\n' + missing + '\n\\begin{document}Text\\end{document}')
    assert.equal(result.ok, false)
    assert.match(result.diagnostics[0].message, /private-(?:company-style|notes)/)
  }
  assert.equal(service.version, '')
  assert.ok(!updates.some((s) => s.installing))
})

recovery('unrelated list style and script alphabet resolve together with their declared font', ['enumitem', 'jknapltx', 'rsfs'], async ({ build, service }) => {
  const source = String.raw`\documentclass{article}
\usepackage{enumitem,mathrsfs}
\IfFileExists{blindtext.sty}{\usepackage{blindtext}}{}
\begin{document}
\begin{enumerate}[nosep]\item Let $\mathscr{S}$ be a set.\end{enumerate}
\end{document}`
  expectPdf(await build(source))
  assert.equal(service.state.installed, 3)
  for (const name of ['enumitem', 'jknapltx', 'rsfs']) assert.ok(service.version.includes(name + '@'))
  expectPdf(await build(source, {}, 'full'))
})
