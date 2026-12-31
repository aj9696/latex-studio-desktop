import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { Compiler } from '../../src/compiler.ts'

function paper() {
  return new Map([
    [
      'main.tex',
      [
        '\\documentclass{article}',
        '\\begin{document}',
        'Equation \\ref{eq:force} on page \\pageref{eq:force} describes the force.',
        '\\newpage',
        '\\input{equations}',
        '\\end{document}',
      ].join('\n'),
    ],
    ['equations.tex', 'Force law\n\\begin{equation}\\label{eq:force} F = ma \\end{equation}\n'],
  ])
}

// Explicit breaks make page movement deterministic across installations.
function report() {
  const buffers = new Map()
  const main = ['\\documentclass[openany]{book}', '\\begin{document}', '\\mainmatter']
  for (let unit = 1; unit <= 20; unit++) {
    main.push('\\include{unit' + unit + '}')
    const lines = ['\\chapter{Trial ' + unit + '}']
    if (unit === 1) lines.push('Next series on page \\pageref{series}.\\par')
    if (unit === 11) lines.push('\\label{series}')
    for (let frame = 1; frame <= 10; frame++) {
      if (frame > 1) lines.push('\\newpage')
      const sample = 10 * (unit - 1) + frame
      lines.push(
        'Sample ' + sample + ' on page \\thepage.\\par',
        'The instruments were calibrated before the trial. The observations below compare the ' +
          'initial displacement with the position measured at the end of each interval. ' +
          'The same procedure was repeated for each load at a constant temperature.',
        '\\[x(t) = x_0 \\cos(\\omega t)\\]',
        'The spring returned to its original length when the load was removed.\\par',
        '',
      )
    }
    buffers.set('unit' + unit + '.tex', lines.join('\n'))
  }
  buffers.set('main.tex', [...main, '\\end{document}'].join('\n'))
  return buffers
}

async function verify(result, pages, checks) {
  const task = getDocument({ data: new Uint8Array(result.pdf), useSystemFonts: true })
  try {
    const pdf = await task.promise
    assert.equal(
      pdf.numPages,
      pages,
      'Unexpected page count ' + pdf.numPages + ', expected ' + pages,
    )
    for (const [number, expected] of checks) {
      const page = await pdf.getPage(number - (result.pageOffset ?? 0))
      const content = await page.getTextContent()
      const text = content.items
        .map((item) => item.str)
        .join('')
        .replace(/\s/g, '')
      assert(
        text.includes(expected.replace(/\s/g, '')),
        'Missing "' + expected + '" on page ' + number,
      )
    }
  } finally {
    await task.destroy()
  }
}

async function project(tools, buffers, work) {
  const root = await mkdtemp(join(tmpdir(), 'studio-scale-'))
  const compiler = new Compiler(tools)
  try {
    for (const [name, text] of buffers) await writeFile(join(root, name), text)
    await work((mode, onProgress) =>
      compiler.build({ root, main: 'main.tex', buffers, mode, onProgress }),
    )
  } finally {
    await compiler.dispose()
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}

// Both clocks start at the compiler boundary. Never include fixture I/O, PDF.js
// checks or an artificial sleep. A cold opening can stream a PDF inside a full build.
async function measure(id, run, emit, build, check) {
  let preview, compileMs, liveMs
  const start = performance.now()
  function first(result) {
    if (preview) return
    assert(result.ok && result.pdf, result.diagnostics[0]?.message || 'No preview PDF')
    compileMs = Math.round(performance.now() - start)
    preview = result
  }
  let detail,
    ok = false
  try {
    const fast = await build('fast', id === 'large-open' ? first : undefined)
    first(fast)
    const full = fast.mode === 'full' ? fast : await build('full')
    assert(full.ok && full.pdf, full.diagnostics[0]?.message || 'No resolved PDF')
    liveMs = Math.round(performance.now() - start)
    detail = await check(preview, full)
    ok = true
  } catch (error) {
    detail = error.message
  }
  await emit({ id, run, ok, compileMs, liveMs, detail })
}

export async function run({ runs, exe, emit }) {
  const tools = join(dirname(exe), 'resources', 'tools')
  for (let n = 1; n <= runs; n++) {
    await project(tools, paper(), async (build) => {
      await measure('reference', n, emit, build, async (preview, full) => {
        await verify(preview, 2, [
          [1, 'Equation ?? on page ??'],
          [2, 'Force law'],
        ])
        await verify(full, 2, [
          [1, 'Equation 1 on page 2'],
          [2, 'Force law'],
        ])
        return 'Two files, forward reference resolved to equation 1 on page 2'
      })
    })

    const buffers = report()
    await project(tools, buffers, async (build) => {
      const initial = [
        [1, 'Next series on page 101.'],
        [101, 'Sample 101 on page 101.'],
        [200, 'Sample 200 on page 200.'],
      ]
      await measure('large-open', n, emit, build, async (preview, full) => {
        await verify(preview, preview.opening ? 10 : 200, [[1, 'Sample 1 on page 1.']])
        await verify(full, 200, [...initial, [169, 'Sample 169 on page 169.']])
        return (
          (preview.opening ? '10-page opening' : 'Whole report first') + ', 20 chapters, 200 pages'
        )
      })

      // Leave all files on disk unchanged. Each subsequent build must use the
      // editor buffers and preserve previous edits when another chapter moves.
      buffers.set('unit17.tex', buffers.get('unit17.tex').replace('Sample 169', 'Edited 169'))
      await measure('deep', n, emit, build, async (preview, full) => {
        assert.equal(preview.chapter, 'unit17.tex')
        const edit = [169, 'Edited 169 on page 169.']
        await verify(preview, 10, [edit])
        await verify(full, 200, [...initial, edit])
        return 'Chapter 17 preview and resolved report agree on page 169'
      })

      buffers.set('unit10.tex', buffers.get('unit10.tex') + '\\newpage\nAdded page \\thepage.\n')
      await measure('reflow', n, emit, build, async (preview, full) => {
        assert.equal(preview.chapter, 'unit10.tex')
        const inserted = [101, 'Added page 101.']
        await verify(preview, 11, [inserted])
        await verify(full, 201, [
          [1, 'Next series on page 102.'],
          [100, 'Sample 100 on page 100.'],
          inserted,
          [102, 'Sample 101 on page 102.'],
          [170, 'Edited 169 on page 170.'],
          [201, 'Sample 200 on page 201.'],
        ])
        return '201 pages, reference moved to 102 and previous edit to 170'
      })
    })
  }
}
