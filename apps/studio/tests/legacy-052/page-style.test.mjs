import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { output } from '../../scripts/paths.mjs'
import { Compiler } from '../../src/compiler.ts'
import { pageStyle } from './page-style.ts'

const available = ['fancyhdr', 'draftwatermark', 'xcolor']
const request = 'go ahead and add a footer that says confidential and a watermark'
const article = '\\documentclass{article}\n\\begin{document}\nText here.\n\\end{document}\n'
const format = (request, source = article, packages = available) =>
  pageStyle(request, source, packages)

test('a single operation supports plain or quoted running text and inherited or explicit watermarks', () => {
  const original = format(request)
  assert.match(original.text, /\\fancyfoot\[L\]\{\\small Confidential\}/)
  assert.match(original.text, /\\bfseries CONFIDENTIAL/)
  assert.equal(format(request, original.text), undefined)
  const alternate = format(
    'Please put “Research & Design” in the header and add a watermark saying "Proof #3" to every page.',
  )
  assert.match(alternate.text, /\\fancyhead\[C\]\{\\small Research \\& Design\}/)
  assert.match(alternate.text, /\\bfseries Proof \\#3/)
  const report = article.replace('article', 'report').replaceAll('\n', '\r\n')
  const footer = format('Add an internal footer', report, ['fancyhdr'])
  assert.match(footer.text, /\\small Internal/)
  assert.doesNotMatch(footer.text, /draftwatermark|(?<!\r)\n/)
  assert.match(
    format('Add a light gray diagonal watermark reading draft', article, ['draftwatermark']).text,
    /\\bfseries DRAFT/,
  )
  assert.match(format('Add a watermark across all pages').text, /\\bfseries DRAFT/)
  assert.match(format('Add a footer that reads Atlas Labs').text, /\\small Atlas Labs/)
  assert.match(format('Place a page header that says "R&D" on each page').text, /\\small R\\&D/)
  assert.match(
    format('Add a footer reading “Only after approval”').text,
    /\\small Only after approval/,
  )
  const literal = format('Add a header reading "Private in red" and a footer saying "Today’s date"')
  assert.match(literal.text, /\\small Private in red/)
  assert.match(literal.text, /\\small Today’s date/)
  assert.doesNotMatch(literal.text, /\\today|\\textcolor|xcolor/)
  assert.match(format("Put 'today's date' in the footer").text, /\\small today's date/)
  assert.match(
    format('Add a footer with the current date').text,
    /\\fancyfoot\[L\]\{\\small \\today\}/,
  )
  assert.match(
    format('Add a header that reads private in red').text,
    /\\textcolor\{red\}\{Private\}/,
  )
  const loaded = article.replace('\\begin', '\\usepackage{graphicx,color}\n\\begin')
  const colored = format('Add a footer saying "R&D" in red', loaded, ['color', 'fancyhdr'])
  assert.match(colored.text, /\\textcolor\{red\}\{R\\&D\}/)
  assert.doesNotMatch(colored.text, /\\usepackage\{x?color\}/)
})

test('no partial transformation on questions, mixed intent, unsafe text, unavailable styles or custom layouts', () => {
  for (const prompt of [
    'Can you add a draft watermark?',
    'How would you add a footer',
    'Never add a footer',
    'Add a watermark only on the first page',
    'Add a footer that says test and update my title',
    'Add a watermark and remove the body',
    'Put a red watermark on each page',
    'Add a transparent watermark',
    'Add a watermark on odd pages',
    'Add a watermark with " "',
    'Add a watermark without a footer',
    'Add a header and a footer',
    'Add a footer saying private or public',
    'Add a watermark and a watermark',
    'Add a watermark that says "}"',
    'Add a footer with "\\input{other}"',
    'Add a footer with "A^^5cfoo"',
    'Add a watermark. Then send an email.',
    'Add a footer that says confidential and do not add a watermark',
    'Add a footer that reads Private UNLESS RELEASED',
    'Insert a watermark saying sample when authorized',
    'Add a header saying Atlas Labs after review',
    'Add a footer saying "Internal" and a watermark reading proof once approved',
    'Add a header saying Private Later',
    'Put a footer reading test in bold',
    'Place a watermark reading private in blue',
    'Insert a footer saying the due date',
    'Add a footer saying draft in orange or red',
    'Add a header saying draft in blue after approval',
    'Add a footer with the current date and a watermark',
  ])
    assert.equal(format(prompt), undefined, prompt)
  assert.equal(format(request, article, ['fancyhdr']), undefined)
  assert.equal(format(request, article, ['draftwatermark']), undefined)
  assert.equal(format('Add a footer saying draft in red', article, ['fancyhdr']), undefined)
  const dated = article.replace('\\begin', '\\renewcommand{\\today}{Yesterday}\n\\begin')
  assert.equal(format('Put today’s date in the header', dated), undefined)
  const mono = article.replace('\\begin', '\\usepackage[monochrome]{color}\n\\begin')
  assert.equal(
    format('Add a header saying proof and a footer saying proof in blue', mono),
    undefined,
  )
  for (const part of [
    '\\pagestyle{empty}',
    '\\usepackage{graphicx,fancyhdr}',
    '\\usepackage{draftwatermark}',
    '\\input{setup}',
    '\\thispagestyle{custom}',
    '\\AddToHook{shipout/background}{x}',
  ])
    assert.equal(format(request, article.replace('\\begin', part + '\n\\begin')), undefined, part)
  assert.equal(format(request, article.replace('article', 'beamer')), undefined)
  assert.equal(format(request, article.replace('\\end{document}', '')), undefined)
})

test('the real two-page sample keeps the text geometry and centered numbers under a readable diagonal watermark and footer', async (t) => {
  const exe = resolve(
    process.env.STUDIO_TEST_EXE || join(output, 'LaTeX Studio Workspace', 'LaTeX Studio.exe'),
  )
  const resources = join(dirname(exe), 'resources')
  const engine = new Compiler(join(resources, 'tools'))
  t.after(() => engine.dispose())
  const root = join(resources, 'app', 'sample')
  const main = 'main.tex'
  const source = await readFile(join(root, main), 'utf8')
  const render = async (text, mode = 'fast', inspect) => {
    const result = await engine.build({ root, main, buffers: new Map([[main, text]]), mode })
    assert.ok(result.ok, result.log.slice(-1500))
    const task = getDocument({ data: new Uint8Array(result.pdf), useSystemFonts: true })
    try {
      const pdf = await task.promise
      assert.equal(pdf.numPages, 2)
      const pages = []
      for (let n = 1; n <= 2; n++) {
        const page = await pdf.getPage(n)
        if (inspect) await inspect(page)
        const { width, height } = page.getViewport({ scale: 1 })
        const items = (await page.getTextContent()).items.filter((item) => item.str?.trim())
        pages.push({ width, height, items })
      }
      return pages
    } finally {
      await task.destroy()
    }
  }
  // Settle cross-references before comparing a warm editing preview.
  const base = await render(source, 'full')
  const revised = format(request, source)
  const updated = await render(revised.text)
  for (const [i, { width, height, items }] of updated.entries()) {
    const angled = items.filter((item) => Math.abs(item.transform[1]) > 1)
    assert.equal(
      angled
        .map((item) => item.str)
        .join('')
        .replace(/\s/g, ''),
      'CONFIDENTIAL',
    )
    const [a, b, , , x, y] = angled[0].transform
    assert.ok(Math.abs(Math.atan2(b, a) - Math.PI / 4) < 0.01)
    assert.ok(x > 0 && y > 0 && x < width / 2 && y < height / 2)
    const footer = items.filter((item) => item.str.trim() === 'Confidential')
    assert.equal(footer.length, 1)
    const [, , , , left, bottom] = footer[0].transform
    assert.ok(left < width / 4 && bottom < 70)
    assert.ok(
      items.some(
        (item) =>
          item.str.trim() === String(i + 1) &&
          Math.abs(item.transform[5] - bottom) < 3 &&
          Math.abs(item.transform[4] + item.width / 2 - width / 2) < 3,
      ),
    )
    const content = (entries) =>
      entries
        .filter(
          (item) =>
            item.transform[5] > 70 && item.transform[5] < height - 70 && !angled.includes(item),
        )
        .map((item) => [item.str.trim(), ...item.transform.slice(4).map(Math.round)])
    assert.deepEqual(content(items), content(base[i].items))
  }
  const report =
    '\\documentclass{report}\n\\title{Title}\n\\author{An author}\n\\begin{document}\n\\maketitle\n\\chapter{Results}\nBody.\n\\end{document}\n'
  const headers = await render(format('Add a header saying "Review"', report).text, 'full')
  for (const { items, height } of headers) {
    assert.ok(
      items.some((item) => item.str.trim() === 'Review' && item.transform[5] > height * 0.8),
    )
  }
  // Fix TeX's calendar, independent of the machine clock, to verify the
  // rendered date. Inspect the glyphs under blue ink, including any leaks.
  const dated = format(
    "Put today's date in the header and add a footer saying 'For review' in blue.",
    source.replace('\\begin{document}', '\\year=2042\\month=9\\day=12\n\\begin{document}'),
  )
  const colored = await render(dated.text, 'full', async (page) => {
    const { fnArray, argsArray } = await page.getOperatorList()
    let blue = false,
      text = ''
    for (const [i, op] of fnArray.entries()) {
      const args = argsArray[i]
      if (op === OPS.setFillRGBColor) blue = args.join(',') === '0,0,255'
      if (blue && op === OPS.showText) text += args[0].map((g) => g.unicode).join('')
    }
    assert.equal(text.replace(/\s/g, ''), 'Forreview')
  })
  for (const [i, { items, height }] of colored.entries()) {
    assert.ok(
      items.some((item) => item.str === 'September 12, 2042' && item.transform[5] > height * 0.8),
    )
    assert.ok(items.some((item) => item.str === 'For review' && item.transform[5] < 70))
    assert.ok(items.some((item) => item.str === String(i + 1) && item.transform[5] < 70))
  }
  assert.equal(await readFile(join(root, main), 'utf8'), source)
})
