import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { output } from '../scripts/paths.mjs'
import { Compiler } from '../src/compiler.ts'

// Compile the packaged sample from in-memory edits. A package lookup on its
// own cannot prove that every page will actually have a diagonal watermark.
test('packaged TeX renders a DRAFT watermark once on both sample pages', async (t) => {
  const exe = resolve(
    process.env.STUDIO_TEST_EXE || join(output, 'LaTeX Studio Workspace', 'LaTeX Studio.exe'),
  )
  const resources = join(dirname(exe), 'resources')
  const engine = new Compiler(join(resources, 'tools'))
  t.after(() => engine.dispose())
  const root = join(resources, 'app', 'sample')
  const main = 'main.tex'
  const original = await readFile(join(root, main), 'utf8')
  const revised = original.replace(
    '\\begin{document}',
    [
      '\\usepackage{draftwatermark}',
      '\\SetWatermarkText{DRAFT}',
      '\\SetWatermarkScale{0.8}',
      '\\SetWatermarkColor[gray]{0.85}',
      '\\SetWatermarkAngle{45}',
      '\\begin{document}',
    ].join('\n'),
  )
  assert.notEqual(original, revised)
  for (const mode of ['fast', 'full']) {
    const result = await engine.build({ root, main, buffers: new Map([[main, revised]]), mode })
    assert(result.ok, result.log.slice(-1000))
    const task = getDocument({ data: new Uint8Array(result.pdf), useSystemFonts: true })
    try {
      const pdf = await task.promise
      assert.equal(pdf.numPages, 2)
      for (let n = 1; n <= pdf.numPages; n++) {
        const page = await pdf.getPage(n)
        const { items } = await page.getTextContent()
        const letters = items.filter((i) => i.str?.trim() && Math.abs(i.transform[1]) > 1)
        assert.equal(
          letters
            .map((i) => i.str)
            .join('')
            .replace(/\s/g, ''),
          'DRAFT',
          mode + ' page ' + n,
        )
        for (const item of letters) {
          const [x, y] = item.transform
          assert(Math.abs(Math.atan2(y, x) - Math.PI / 4) < 0.01, 'Expected 45 degree watermark')
        }
        assert(
          items.some((i) => i.str?.trim() === String(n)),
          'Missing page number ' + n,
        )
      }
    } finally {
      await task.destroy()
    }
  }
  assert.equal(await readFile(join(root, main), 'utf8'), original)
})
