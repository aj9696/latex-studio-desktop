import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile, link, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { tools } from '../scripts/paths.mjs'
import { Compiler } from '../src/compiler.ts'

// Same-length replacements help catch cache keys that only check file sizes.
function figure(label) {
  const stream = 'BT /F1 12 Tf 5 5 Td (' + label + ') Tj ET\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 100 24] /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream',
  ]
  let file = '%PDF-1.4\n'
  let table = 'xref\n0 6\n0000000000 65535 f \n'
  for (const [n, body] of objects.entries()) {
    table += String(file.length).padStart(10, '0') + ' 00000 n \n'
    file += n + 1 + ' 0 obj\n' + body + '\nendobj\n'
  }
  return Buffer.from(
    file + table + 'trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n' + file.length + '\n%%EOF\n',
  )
}

const name = 'figures/plot file.pdf'
async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'studio-figures-'))
  const engine = new Compiler(tools)
  t.after(async () => {
    await engine.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const buffers = new Map([
    [
      'main.tex',
      '\\documentclass[openany]{book}\n\\usepackage{graphicx}\n\\begin{document}\n\\mainmatter\n\\include{one}\n\\include{two}\n\\end{document}\n',
    ],
    ['one.tex', '\\chapter{Plot}\n\\includegraphics{figures/plot file.pdf}\n'],
    ['two.tex', '\\chapter{Notes}\nEnd.\n'],
  ])
  await mkdir(join(root, 'figures'))
  await writeFile(join(root, name), figure('ORIGI'))
  await writeFile(join(root, 'spare.pdf'), figure('SPARE'))
  for (const [file, text] of buffers) await writeFile(join(root, file), text)
  const build = (opts) => engine.build({ root, main: 'main.tex', buffers, mode: 'fast', ...opts })
  return { build, root, buffers }
}

async function firstPage(result) {
  assert(result.ok, result.log.slice(-1000))
  const task = getDocument({ data: new Uint8Array(result.pdf), useSystemFonts: true })
  try {
    const page = await (await task.promise).getPage(1)
    return (await page.getTextContent()).items.map((item) => item.str).join('')
  } finally {
    await task.destroy()
  }
}

test('TeX previews, exports and reverts a buffered figure without changing the project', async (t) => {
  const { root, build, buffers } = await project(t)
  let cache
  const writes = []
  let reads = 0
  const store = {
    async available() {
      return !!cache
    },
    async read(key) {
      reads++
      if (cache?.key === key) return cache.data
    },
    async write(key, data) {
      writes.push(key)
      cache = { key, data }
    },
  }
  const original = await build({ mode: 'full', store })
  assert.match(await firstPage(original), /ORIGI/)
  assert.equal(writes.length, 1)
  const green = figure('GREEN')
  const assetBuffers = new Map([
    [name, green],
    ['spare.pdf', figure('UNUSE')],
  ])
  const changed = new Map(buffers).set('one.tex', buffers.get('one.tex') + 'Extra paragraph.\n')
  const pending = build({ buffers: changed, assetBuffers, store })
  green.fill(0)
  assetBuffers.clear()
  const quick = await pending
  assert.match(await firstPage(quick), /GREEN/)
  assert.equal(quick.chapter, undefined)
  assert.deepEqual(quick.usedFigures, [name])
  for (const label of ['GREEN', 'GREEN', 'AMBER']) {
    const full = await build({
      mode: 'full',
      store,
      assetBuffers: new Map([[name, figure(label)]]),
    })
    assert.match(await firstPage(full), new RegExp(label))
    assert.deepEqual(full.usedFigures, [name])
  }
  assert.equal(reads, 0)
  assert.equal(writes.length, 1)
  const restored = await build({ store })
  assert.match(await firstPage(restored), /ORIGI/)
  assert.equal(reads, 1)
  assert.equal(restored.usedFigures, undefined)
  assert.match(await firstPage(await build({ mode: 'full' })), /ORIGI/)
  assert.deepEqual(await readFile(join(root, name)), figure('ORIGI'))
})

test('a figure measured in a discarded TeX box is not reported as printed', async (t) => {
  const { build, buffers } = await project(t)
  buffers.set(
    'one.tex',
    '\\chapter{Plot}\n\\setbox0=\\hbox{\\includegraphics{figures/plot file.pdf}}\n',
  )
  const check = await build({ assetBuffers: new Map([[name, figure('GREEN')]]) })
  assert.doesNotMatch(await firstPage(check), /GREEN/)
  assert.deepEqual(check.usedFigures, [])
})

test('asset replacements require an existing, unlinked project figure', async (t) => {
  const { root, build } = await project(t)
  await link(join(root, 'spare.pdf'), join(root, 'alias.pdf'))
  await writeFile(join(root, 'main.pdf'), figure('PRIOR'))
  for (const key of [
    'missing.pdf',
    'main.pdf',
    'main.tex',
    'alias.pdf',
    './' + name,
    name.replace('/', '\\'),
    join(root, name),
    '../plot.pdf',
    'figures/../' + name,
  ]) {
    const result = await build({ assetBuffers: new Map([[key, figure('GREEN')]]) })
    assert.equal(result.ok, false, key)
    assert.match(result.log, /figure/, key)
  }
  await assert.rejects(build({ assetBuffers: new Map([[name, Buffer.alloc(0)]]) }), /nonempty/)
  await assert.rejects(
    build({ assetBuffers: new Map([[name, Buffer.alloc(24 * 1024 * 1024 + 1)]]) }),
    /24 MiB/,
  )
})
