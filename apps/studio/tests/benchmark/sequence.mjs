// Scripted unsaved edits. Clocks cover real compiler calls, not prompt handling or UI paint.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { output } from '../../scripts/paths.mjs'
import { Compiler } from '../../src/compiler.ts'

const original = String.raw`\documentclass{article}
\usepackage{tikz}
\begin{document}
\section{Waveforms}
\end{document}
`
const graph = String.raw`\begin{tikzpicture}[line width=1.6pt]
\draw[red] plot[domain=0:360,samples=121] ({\x/36},{1.6*sin(\x)});
\draw[blue] plot[domain=0:360,samples=121] ({\x/36},{1.6*cos(\x)});
\end{tikzpicture}`
const front = String.raw`\tableofcontents
\section*{Revision log}
\begin{tabular}{ll}
Revision & Change \\
A & Added curves \\
B & Dashed sine \\
\end{tabular}
\clearpage
`

// Compare the actual colored pixel positions, excluding axes and page numbers.
async function curves(page, dashed) {
  const viewport = page.getViewport({ scale: 2 })
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
  const ctx = canvas.getContext('2d')
  await page.render({ canvasContext: ctx, viewport }).promise
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
  const red = [],
    blue = []
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 1] > 12) continue
    if (data[i] > 242 && data[i + 2] < 13) red.push(i / 4)
    if (data[i + 2] > 242 && data[i] < 13) blue.push(i / 4)
  }
  for (const [pixels, wave, broken] of [
    [red, Math.sin, dashed],
    [blue, Math.cos, false],
  ]) {
    assert(pixels.length > 500, 'Missing curve. Red ' + red.length + ', blue ' + blue.length)
    const xs = pixels.map((i) => i % canvas.width)
    const ys = pixels.map((i) => Math.floor(i / canvas.width))
    const left = Math.min(...xs),
      width = Math.max(...xs) - left
    const top = Math.min(...ys),
      height = Math.max(...ys) - top
    assert(width > 540 && height > 170, 'Unexpected graph bounds')
    const columns = new Set(xs)
    const segments = [...columns].filter((x) => !columns.has(x - 1)).length
    const coverage = columns.size / width
    assert(
      broken ? segments >= 12 && coverage > 0.4 && coverage < 0.8 : coverage > 0.97,
      'Wrong line style',
    )
    for (let j = 0; j < xs.length; j++) {
      const angle = (2 * Math.PI * (xs[j] - left)) / width
      assert(Math.abs(1 - (2 * (ys[j] - top)) / height - wave(angle)) < 0.09, 'Wrong waveform')
    }
  }
  return { red, blue }
}

async function inspect(result, dashed, contents) {
  const task = getDocument({ data: new Uint8Array(result.pdf), useSystemFonts: true })
  try {
    const pdf = await task.promise
    assert.equal(pdf.numPages, contents ? 2 : 1)
    if (contents) {
      const text = await (await pdf.getPage(1)).getTextContent()
      const compact = text.items
        .map((i) => i.str)
        .join('')
        .replace(/\s/g, '')
      assert(compact.includes('RevisionlogRevisionChangeAAddedcurvesBDashedsine'), compact)
      if (result.mode === 'full') assert.match(compact, /Contents1Waveforms2Revisionlog/)
    }
    return await curves(await pdf.getPage(pdf.numPages), dashed)
  } finally {
    await task.destroy()
  }
}

const exe =
  process.env.STUDIO_TEST_EXE || join(output, 'LaTeX Studio Workspace', 'LaTeX Studio.exe')
const compiler = new Compiler(join(dirname(exe), 'resources', 'tools'))
const root = await mkdtemp(join(tmpdir(), 'studio-sequence-'))
const main = 'main.tex'
let source = original,
  previous
try {
  await writeFile(join(root, main), original)
  for (const [id, detail] of [
    ['curves', 'Solid red sine and solid blue cosine'],
    ['dash', 'Dashed red sine, unchanged solid blue cosine'],
    ['contents', 'Revision table added, resolved contents points to unchanged curves on page 2'],
  ]) {
    let compileMs, liveMs
    try {
      if (id === 'curves') source = source.replace('\\end{document}', graph + '\n\\end{document}')
      if (id === 'dash') source = source.replace('[red]', '[red,dash pattern=on 10pt off 8pt]')
      if (id === 'contents')
        source = source.replace('\\section{Waveforms}', front + '\\section{Waveforms}')
      const buffers = new Map([[main, source]])
      const start = performance.now()
      const fast = await compiler.build({ root, main, buffers, mode: 'fast' })
      compileMs = Math.round(performance.now() - start)
      assert(fast.ok, fast.diagnostics[0]?.message)
      const full = await compiler.build({ root, main, buffers, mode: 'full' })
      liveMs = Math.round(performance.now() - start)
      assert(full.ok, full.diagnostics[0]?.message)
      const read = (result) => inspect(result, id !== 'curves', id === 'contents')
      const current = await read(full)
      assert.deepEqual(await read(fast), current, 'Fast and full graph differ')
      if (previous) assert.deepEqual(current.blue, previous.blue, 'Cosine changed')
      if (id === 'contents') assert.deepEqual(current.red, previous.red, 'Sine changed')
      assert.equal(await readFile(join(root, main), 'utf8'), original)
      previous = current
      console.log(JSON.stringify({ id, compileMs, liveMs, verified: true, detail }))
    } catch (error) {
      console.log(
        JSON.stringify({
          id,
          compileMs,
          liveMs,
          verified: false,
          detail: error.message.slice(0, 250),
        }),
      )
      process.exitCode = 1
      break
    }
  }
} finally {
  await compiler.dispose()
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
