import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { deflateSync } from 'node:zlib'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { recolorGraph } from './graph-tool.ts'

const sample = await readFile(new URL('../sample/figures/packet.pdf', import.meta.url))
async function inspect(bytes) {
  const task = getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    stopAtErrors: true,
  })
  try {
    const pdf = await task.promise
    assert.equal(pdf.numPages, 1)
    const page = await pdf.getPage(1)
    const labels = (await page.getTextContent()).items.map(({ str, transform }) => [str, transform])
    const { fnArray, argsArray } = await page.getOperatorList()
    const paths = argsArray.filter((_, i) => fnArray[i] === OPS.constructPath)
    const axisAndLabelColors = argsArray.filter(
      (arg, i) =>
        [OPS.setFillRGBColor, OPS.setStrokeRGBColor].includes(fnArray[i]) &&
        Math.max(...arg) < 90 &&
        Math.max(...arg) - Math.min(...arg) < 15,
    )
    const viewport = page.getViewport({ scale: 1.5 })
    const { canvas, context } = pdf.canvasFactory.create(
      Math.ceil(viewport.width),
      Math.ceil(viewport.height),
    )
    await page.render({ canvasContext: context, viewport }).promise
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
    return { labels, paths, fnArray, pixels, axisAndLabelColors }
  } finally {
    await task.destroy()
  }
}

test('the sample renders with a green gradient and unchanged geometry, ticks and labels', async () => {
  const copy = Buffer.from(sample)
  const result = await recolorGraph(sample, 'green')
  assert.ok(result)
  assert.deepEqual(sample, copy)
  const before = await inspect(sample)
  const after = await inspect(result)
  assert.deepEqual(after.labels, before.labels)
  assert.deepEqual(after.paths, before.paths)
  assert.ok(before.axisAndLabelColors.length > 0)
  assert.deepEqual(after.axisAndLabelColors, before.axisAndLabelColors)
  assert.deepEqual(after.fnArray, before.fnArray)
  assert.equal(after.pixels.length, before.pixels.length)
  let lines = 0,
    fills = 0,
    neutral = 0
  const shades = new Set()
  for (let i = 0; i < before.pixels.length; i += 4) {
    const [r, g, b] = after.pixels.subarray(i, i + 3)
    // Check only the label margin. At the curve intersections the rasterizer
    // anti-aliases unchanged axis strokes with the newly colored plot below.
    if (i > before.pixels.length * 0.82 && before.pixels[i] < 90) {
      assert.deepEqual(after.pixels.subarray(i, i + 4), before.pixels.subarray(i, i + 4))
      neutral++
    }
    if (g > r + 16 && g > b + 16) {
      if (g < 175) lines++
      if (g > 190) fills++
      shades.add(g)
    }
  }
  assert.ok(lines > 1000 && fills > 10000 && neutral > 100 && shades.size > 30)
  assert.equal(await recolorGraph(result, 'green'), undefined)
  assert.ok(await recolorGraph(result, 'purple'))
})

// A tiny independent PDF with a different layout, numbering and stream.
function figure(content, compressed = false) {
  const data = compressed ? deflateSync(content).toString('latin1') : content
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /MediaBox [0 0 100 100] /Resources << >> /Parent 2 0 R /Contents 4 0 R >>',
    '<< /Length ' +
      data.length +
      (compressed ? ' /Filter /FlateDecode' : '') +
      ' >>\nstream\n' +
      data +
      '\nendstream',
  ]
  let body = '%PDF-1.7\n'
  let rows = '0000000000 65535 f \n'
  for (const [i, object] of objects.entries()) {
    rows += String(body.length).padStart(10, '0') + ' 00000 n \n'
    body += i + 1 + ' 0 obj\n' + object + '\nendobj\n'
  }
  return Buffer.from(
    body +
      'xref\n0 5\n' +
      rows +
      'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' +
      body.length +
      '\n%%EOF\n',
    'latin1',
  )
}

const curve = '.15 0 .8 RG 0 0 m 1 1 l 2 8 l 5 6 l S'
test('recolors simple polylines across different stream encodings without recoloring axes', async () => {
  for (const compressed of [true, false]) {
    const file = figure('0 0 1 RG q ' + curve + ' Q 0 0 m 0 9 l S', compressed)
    const next = await recolorGraph(file, 'red')
    assert.ok(next)
    assert.deepEqual((await inspect(file)).paths, (await inspect(next)).paths)
    if (!compressed) assert.match(next.toString('latin1'), /0 0 1 RG q 0\.8 0 0\.032 RG/)
  }
})

test('invalid, ambiguous, non-vector and oversized inputs leave the working copy alone', async () => {
  const valid = figure(curve)
  for (const file of [
    Buffer.alloc(0),
    Buffer.alloc(2 ** 21 + 1),
    sample.subarray(0, sample.length - 16),
    Buffer.from(valid.toString('latin1').replace('/Pages 2', '/Pages 3')),
    Buffer.from(valid.toString('latin1').replace('/Size 5', '/Encrypt 5')),
    Buffer.from(valid.toString('latin1').replace(/startxref\n\d+/, 'startxref\n100')),
    Buffer.from(valid.toString('latin1').replace(/\/Length \d+/, '/Length 12')),
    figure('q ' + curve),
    figure('0 0 1 RG 1 0 m 3 3 l S'),
    figure('0 0 1 RG 0 0 m 0 9 l 9 9 l 9 0 l S'),
    figure('0 0 1 RG 0 0 m 1 2 3 c S'),
    figure('0 0 1 RG 1 2 3 4 5 6 c S'),
    figure(curve + ' 0 0 m 0 9 l S'),
    figure(curve + ' BT (rgb text) Tj ET'),
    figure(curve + ' /Xobject1 Do'),
    figure(curve + ' BI /BPC 8 ID data EI'),
    figure(curve + ' '.repeat(2 ** 20), true),
  ])
    assert.equal(await recolorGraph(file, 'green'), undefined)
  assert.equal(await recolorGraph(valid, 'nonsense'), undefined)
})
