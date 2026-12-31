// Packaged UI, real pdflatex and PDF.js, disposable profile and no model or network.
// STUDIO_TEST_EXE=<packaged exe> node tests/auto-packages.cjs [--baseline]
// Stage catalog-matched exam, units, enumitem, blindtext and lipsum archives in STUDIO_QA_ARCHIVES.
const { _electron } = require('playwright-core')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const setup = require('./setup-fixture.cjs')
const root = path.resolve(__dirname, '../../../..')
const baseline = process.argv.includes('--baseline')
const exe = process.env.STUDIO_TEST_EXE
const seed = process.env.STUDIO_QA_ARCHIVES || path.join(root, 'test-output/tex-store-qa')
const out = process.env.STUDIO_TEST_SHOTS || path.join(
  root,
  'test-output/packages-0514/independent',
  baseline ? 'baseline' : 'candidate',
)
assert(exe && fs.existsSync(exe), 'Set STUDIO_TEST_EXE to a packaged LaTeX Studio executable')
fs.mkdirSync(out, { recursive: true })
const fixture = setup()
const archives = path.join(fixture.profile, 'tex-packages/2026/archives')
const read = (file) => fs.readFileSync(file, 'utf8')
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const report = { cacheOnly: true, baseline, builds: [], errors: [], exports: [] }
const quiz = String.raw`\documentclass{exam}
\begin{document}
\section*{Earth science quiz}
\begin{questions}
\question Where does the river enter the sea?
\question Name the two main types of tidal cycle.
\end{questions}
\end{document}
`
const article = String.raw`\documentclass{article}
\usepackage{nicefrac}
\usepackage{enumitem}
\begin{document}
\section*{Coastal survey}
We surveyed \nicefrac{3}{4} of the bay at low tide.
\begin{enumerate}[label=\Alph*.]
\item Record the water depth.
\item Mark the shoreline.
\end{enumerate}
${Array.from({ length: 36 }, (_, i) => `% Field station ${i + 1}`).join('\n')}
\end{document}
`
let app, page
const btn = (name) => page.getByRole('button', { name, exact: true })
const source = () => page.getByRole('textbox', { name: 'LaTeX source' })
const live = () =>
  page.waitForFunction(
    () => document.querySelector('.ls-pdf-state')?.textContent?.trim() === 'Live',
    undefined,
    { polling: 16, timeout: 20000 },
  )
const shot = (name) => page.screenshot({ path: path.join(out, name + '.png') })

async function start(label, compact) {
  const start = Date.now()
  app = await _electron.launch({
    executablePath: exe,
    env: { ...fixture.env, STUDIO_TEX_OFFLINE: '1' },
    args: ['--user-data-dir=' + fixture.profile, '--disable-background-timer-throttling'],
    timeout: 25000,
    colorScheme: null,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  const actual = await app.evaluate(({ BrowserWindow, app, dialog }, compact) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.setSize(...(compact ? [1080, 690] : [1580, 990]))
    dialog.showMessageBoxSync = () => {
      throw Error('Unexpected native confirmation')
    }
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] })
    return { profile: app.getPath('userData'), version: app.getVersion(), size: w.getSize() }
  }, compact)
  assert.equal(actual.profile, fixture.profile)
  report.version = actual.version
  await live()
  report.builds.push({ label, size: actual.size, msToLive: Date.now() - start })
}
async function stop() {
  if (!app) return
  await app
    .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.destroy())
    .catch(() => {})
  await app.close().catch(() => {})
  app = page = undefined
}
// Measure a visible change separately from the later, fully resolved Live badge.
// Compare downscaled previews and record when the *final* pixels first appeared.
async function watchPage() {
  return page.evaluateHandle(() => {
    const scratch = document.createElement('canvas')
    scratch.width = 192
    scratch.height = 256
    const ctx = scratch.getContext('2d', { willReadFrequently: true })
    const sample = () => {
      const canvas = document.querySelector('[role="img"][aria-label="Page 1"] canvas')
      if (!canvas?.width || !canvas.height) return null
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, scratch.width, scratch.height)
      ctx.drawImage(canvas, 0, 0, scratch.width, scratch.height)
      return scratch.toDataURL()
    }
    const initial = sample()
    const firstSeen = new Map()
    const start = performance.now()
    let frame
    const check = () => {
      const image = sample()
      if (image && !firstSeen.has(image))
        firstSeen.set(image, Math.round(performance.now() - start))
      if (performance.now() - start < 20000) frame = requestAnimationFrame(check)
    }
    check()
    return () => {
      cancelAnimationFrame(frame)
      const final = sample()
      return initial && final && initial !== final ? firstSeen.get(final) : null
    }
  })
}
async function input(write, measure = false) {
  const monitor = measure ? await watchPage() : null
  const t = Date.now()
  await write()
  return { monitor, t }
}
async function replace(text, measure = false) {
  await source().click()
  await page.keyboard.press('Control+a')
  return input(() => page.keyboard.insertText(text), measure)
}
async function ready(label, { t, monitor }) {
  // Refuse the old Live badge while the key event is still queued for compilation.
  await delay(100)
  await live()
  const record = { label, msToLive: Date.now() - t }
  if (monitor) {
    await delay(50)
    record.msToMatchingPage = await monitor.evaluate((stop) => stop())
    await monitor.dispose()
    assert(record.msToMatchingPage > 0, label + ' did not visibly change the PDF')
  }
  report.builds.push(record)
  assert(await source().evaluate((el) => el === document.activeElement), label + ' stole focus')
  await shot(label)
}
async function bad(label, expected) {
  await page.getByRole('status', { name: 'Last good PDF' }).waitFor()
  const note = await page.getByRole('alert').innerText()
  report.errors.push({ label, note })
  await shot(label)
  assert.match(note, expected)
  assert(await btn('Export last good PDF').isVisible())
}
async function exportPdf(label, expected, stale = false) {
  const file = path.join(out, label + '.pdf')
  // Save to a fresh path on every run so that a previous success cannot pass.
  const draft = path.join(fixture.work, label + '.pdf')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, draft)
  await btn(stale ? 'Export last good PDF' : 'Export PDF').click()
  for (let i = 0; i < 100 && !fs.existsSync(draft); i++) await delay(100)
  assert(fs.existsSync(draft), 'Missing exported ' + label)
  fs.copyFileSync(draft, file)
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const job = getDocument({ data: new Uint8Array(fs.readFileSync(file)), isEvalSupported: false })
  try {
    const pdf = await job.promise
    assert.equal(pdf.numPages, 1)
    const first = await pdf.getPage(1)
    const text = (await first.getTextContent()).items
      .map((x) => x.str)
      .join(' ')
      .replace(/\s+/g, ' ')
    report.exports.push({ label, text })
    for (const pattern of expected) assert.match(text, pattern)
  } finally {
    await job.destroy()
  }
}
async function menuEntry(name) {
  await btn('Project menu').click()
  await btn(name).click()
}
function stage(pkg) {
  const file = fs.readdirSync(seed).find((s) => s.startsWith(pkg + '.r') && s.endsWith('.tar.xz'))
  assert(file, 'Supply the release-matched archive for ' + pkg + ' in STUDIO_QA_ARCHIVES')
  fs.copyFileSync(path.join(seed, file), path.join(archives, file))
}
async function run() {
  if (!baseline) {
    fs.mkdirSync(archives, { recursive: true })
    for (const pkg of ['exam', 'units', 'enumitem']) stage(pkg)
    report.archives = fs.readdirSync(archives)
  }
  await start('fresh', true)
  const original = read(fixture.source)
  const t = await replace(quiz, !baseline)
  if (baseline) return bad('01-quiz-unavailable', /exam\.cls/i)
  await ready('01-quiz', t)
  assert.equal(read(fixture.source), original)
  await exportPdf('quiz', [/Earth science quiz/, /river enter the sea/, /tidal cycle/])
  await ready('02-survey', await replace(article, true))
  await page.keyboard.press('Control+End')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Home')
  await ready('03-typed', await input(() => page.keyboard.type('Survey closed.'), true))
  assert.equal(read(fixture.source), original)
  const expected = [
    /Coastal survey/,
    /3\s*\/\s*4/,
    /A\.\s*Record the water depth/,
    /B\.\s*Mark the shoreline/,
    /Survey closed/,
  ]
  await exportPdf('survey', expected)
  await page.keyboard.press('Control+o')
  await btn('Cancel').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(read(fixture.source), original)
  assert.match(await source().innerText(), /Survey closed/)
  await page.keyboard.press('Control+s')
  for (let i = 0; i < 50 && !read(fixture.source).includes('Survey closed'); i++) await delay(50)
  const saved = read(fixture.source)
  assert.match(saved, /Survey closed/)
  fs.writeFileSync(path.join(out, 'survey.tex'), saved)
  const addLine = (line) => saved.replace('\\begin{document}', line + '\n\\begin{document}')
  await replace(addLine('\\usepackage{enumitm}'))
  await bad('04-misspelling', /enumitm/i)
  assert(!(await btn('Try a local repair').isVisible()))
  await exportPdf('last-good', expected, true)
  await ready('05-recovery', await replace(saved))
  await replace(saved.replace('Survey closed.', '\\input{shoreline-notes.tex}'))
  await bad('06-local-file', /shoreline-notes/i)
  await ready('07-recovered', await replace(saved))
  const caret = await page.locator('#source .cm-cursor').first().boundingBox()
  const editor = await page.locator('#source .cm-scroller').first().boundingBox()
  assert(
    caret && editor && caret.y >= editor.y && caret.y < editor.y + editor.height,
    'Caret lost after recovery',
  )
  await btn('Project menu').click()
  await delay(200)
  await shot('08-settings')
  assert.match(await btn('Automatic packages').innerText(), /\bOn\b/)
  await btn('Automatic packages').click()
  await replace(addLine('\\usepackage{blindtext}').replace('Survey closed.', 'Dunes mapped.'))
  await bad('09-disabled', /blindtext/i)
  assert(!(await btn('Try a local repair').isVisible()))
  // Supply an archive outside Studio, then follow the instruction shown in the alert.
  stage('blindtext')
  report.archives = fs.readdirSync(archives)
  const enabled = Date.now()
  await btn('Enable downloads').click()
  await live()
  report.builds.push({ label: 'reenabled', msToLive: Date.now() - enabled })
  await exportPdf('enabled', [/Dunes mapped/])
  await ready('10-recovered', await replace(saved))
  await replace(addLine('\\usepackage{lipsum}').replace('Survey closed.', 'Tide logged.'))
  await bad('11-no-archive', /lipsum/i)
  assert.match(report.errors.at(-1).note, /internet|offline/i)
  assert(!(await btn('Try a local repair').isVisible()))
  await btn('Retry').click()
  await delay(400)
  await bad('11a-still-offline', /lipsum/i)
  assert.match(await source().innerText(), /Tide logged/)
  stage('lipsum')
  report.archives = fs.readdirSync(archives)
  await btn('Retry').click()
  await live()
  await shot('11b-retried')
  await exportPdf('retried', [/Tide logged/])
  await ready('12-recovered', await replace(saved))
  assert.equal(read(fixture.source), saved)
  assert.deepEqual(fs.readdirSync(archives), report.archives)
  await menuEntry('Automatic packages')
  await delay(250)
  await stop()

  // A stale preview cannot satisfy this check. New disk text requires fresh typesetting
  // with no archives available and no network.
  fs.renameSync(archives, path.join(fixture.work, 'held-archives'))
  fs.writeFileSync(fixture.source, saved.replace('Survey closed.', 'Survey reopened.'))
  await start('no archives', false)
  await menuEntry('Night mode')
  await delay(280)
  await shot('13-offline')
  await exportPdf('offline', [/Survey reopened/, /B\.\s*Mark the shoreline/])
  await btn('Project menu').click()
  await delay(220)
  await shot('13b-disabled-restarted')
  assert.match(await btn('Automatic packages').innerText(), /\bOff\b/)
  await page.keyboard.press('Escape')
  await replace(addLine('\\usepackage{algorithmicx}'))
  await bad('13c-disabled-restarted', /algorithmicx/i)
  assert(await btn('Enable downloads').isVisible())
  await ready('13d-recovered', await replace(read(fixture.source)))
  await stop()

  // Project-local style wins over a cached package of the same name.
  const local = String.raw`\ProvidesPackage{enumitem}
\newcommand{\housemark}{Lighthouse survey}
`
  const localPath = path.join(fixture.dir, 'enumitem.sty')
  fs.writeFileSync(localPath, local)
  fs.writeFileSync(
    fixture.source,
    String.raw`\documentclass{article}
\usepackage{enumitem}
\begin{document}
\housemark
\end{document}
`,
  )
  await start('project style', false)
  await shot('14-local-style')
  await exportPdf('local-style', [/Lighthouse survey/])
  assert.equal(read(localPath), local)
  assert(!fs.existsSync(fixture.fixtureLog), 'A provider should never run for package installation')
}
run()
  .then(() => {
    report.passed = true
  })
  .catch(async (error) => {
    report.passed = false
    report.failure = error.message
    console.error(error.stack)
    if (page && !page.isClosed()) {
      await shot('failure').catch(() => {})
      const tree = await page
        .locator('body')
        .ariaSnapshot()
        .catch(() => '')
      fs.writeFileSync(path.join(out, 'failure.txt'), tree)
      console.error(tree.slice(-1200))
    }
    process.exitCode = 1
  })
  .finally(async () => {
    await stop()
    fixture.cleanup()
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report))
  })
