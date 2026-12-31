// Isolated Windows writer walkthrough. All turns use a local protocol fixture.
// node tests/usability-writer.cjs [--compact] [--onboarding]
// --compact runs in dark mode, --onboarding stops before opening a chat.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const btn = (view, name) => view.getByRole('button', { name, exact: true })
const read = (file) => fs.readFileSync(file, 'utf8')
const hash = (data) => createHash('sha256').update(data).digest('hex')
const prompt = 'Make the graph green.'
if (process.argv[3] === '--wire') {
  require('./style-fixture.cjs')
  require('node:readline')
    .createInterface({ input: process.stdin })
    .on('line', (line) => {
      const { method, params } = JSON.parse(line)
      if (method !== 'turn/start') return
      const context = params.additionalContext || {}
      fs.appendFileSync(
        path.join(process.argv[2], 'wire.jsonl'),
        JSON.stringify({
          paper: !!context.studio_paper_1,
          hasAuthor: JSON.stringify(context).includes('Ben Li'),
          result: !!context.studio_format_result,
          hasPrompt: JSON.stringify(params.input).includes(prompt),
        }) + '\n',
      )
    })
  return
}
const { _electron } = require('playwright-core')
const { output } = require('../scripts/paths.mjs')
const exe = path.resolve(
  process.env.STUDIO_TEST_EXE || path.join(output, 'LaTeX Studio Workspace/LaTeX Studio.exe'),
)
const version = JSON.parse(
  fs.readFileSync(path.join(path.dirname(exe), 'resources/app/package.json')),
).version
const compact = process.argv.includes('--compact')
const onboardingOnly = process.argv.includes('--onboarding')
const theme = compact ? 'dark' : 'light'
const run = process.env.STUDIO_WRITER_RUN || ''
assert(/^[a-z0-9-]*$/.test(run))
const dir = path.resolve(
  __dirname,
  '../../../../test-output/benchmarks/writer-' + version + '-' + theme + (run ? '-' + run : ''),
)
if (fs.existsSync(dir))
  throw Error('Use a fresh STUDIO_WRITER_RUN name to retain the previous evidence.')
const test = require('./setup-fixture.cjs')()
const state = path.join(test.profile, 't3', hash(test.paper), 'userdata')
const shim = path.join(test.work, 'codex.cmd')
fs.writeFileSync(
  shim,
  [
    '@echo off',
    'if "%~1"=="--version" (echo codex-cli 0.210.0 & exit /b 0)',
    '"' + process.execPath + '" "' + __filename + '" "' + test.work + '" --wire',
    '',
  ].join('\r\n'),
  { flag: 'wx' },
)
test.env.PATH = test.work + ';' + test.env.PATH
fs.writeFileSync(
  path.join(state, 'settings.json'),
  JSON.stringify({
    defaultModelSelection: { instanceId: 'codex', model: 'offline-style', options: [] },
    defaultRuntimeMode: 'auto-accept-edits',
    providerInstances: {
      codex: {
        driver: 'codex',
        enabled: true,
        config: { binaryPath: shim, homePath: test.env.CODEX_HOME },
      },
      claudeAgent: { driver: 'claudeAgent', enabled: false },
    },
  }),
)
const report = { version, theme, compact }
let app, page, t3
async function start(reopened = false) {
  const t = Date.now()
  app = await _electron.launch({
    executablePath: exe,
    env: test.env,
    args: ['--user-data-dir=' + test.profile, '--disable-background-timer-throttling'],
    timeout: 25000,
    colorScheme: null,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  const actual = await app.evaluate(
    ({ app, BrowserWindow, nativeTheme }, { theme, compact }) => {
      const w = BrowserWindow.getAllWindows()[0]
      nativeTheme.themeSource = theme
      w.setSize(...(compact ? [1080, 690] : [1580, 990]))
      return { profile: app.getPath('userData'), size: w.getSize() }
    },
    { theme, compact },
  )
  assert.equal(path.resolve(actual.profile), test.profile)
  report.size = actual.size
  await page.getByText('Live', { exact: true }).first().waitFor({ timeout: 25000 })
  report[reopened ? 'restartToLiveMs' : 'startToLiveMs'] = Date.now() - t
  if (!reopened)
    assert.equal(
      read(test.source),
      read(path.join(path.dirname(exe), 'resources/app/sample/main.tex')),
    )
  console.log(report)
}
async function shot(label) {
  await delay(260)
  const file = path.join(dir, label + '.png')
  const base = await page.screenshot()
  if (!t3 || t3.isClosed()) return fs.writeFileSync(file, base)
  const bounds = await app.evaluate(({ BrowserWindow }) => {
    const v = BrowserWindow.getAllWindows()[0].contentView.children.find(
      (v) => v.getVisible() && v.webContents?.getURL().startsWith('http://127.0.0.1:'),
    )
    return v?.getBounds()
  })
  if (!bounds) return fs.writeFileSync(file, base)
  const { createCanvas, loadImage } = require('@napi-rs/canvas')
  const img = await loadImage(base)
  const canvas = createCanvas(img.width, img.height)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0)
  const child = await loadImage(await t3.screenshot())
  ctx.drawImage(child, bounds.x, bounds.y, bounds.width, bounds.height)
  fs.writeFileSync(file, canvas.toBuffer('image/png'))
}
async function stop() {
  if (!app) return
  await app
    .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.destroy())
    .catch(() => {})
  await app.close().catch(() => {})
  app = page = t3 = undefined
}
const paperFile = (root) => fs.readFileSync(path.join(root, 'figures', 'packet.pdf'))
async function exportCheck(name, green) {
  const file = path.join(dir, name + '.pdf')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, file)
  await btn(page, 'Export PDF').click()
  await page
    .getByText(new RegExp(name + '\\.pdf'))
    .first()
    .waitFor({ timeout: 15000 })
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const { createCanvas } = require('@napi-rs/canvas')
  const task = getDocument({
    data: new Uint8Array(fs.readFileSync(file)),
    useSystemFonts: true,
    isEvalSupported: false,
  })
  try {
    const pdf = await task.promise
    assert.equal(pdf.numPages, 2)
    const doc = await pdf.getPage(1)
    const author = (await doc.getTextContent()).items
      .map((x) => x.str)
      .join(' ')
      .includes('Mira Shah and Ben Li')
    assert(author)
    const viewport = doc.getViewport({ scale: 1 })
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
    const ctx = canvas.getContext('2d')
    await doc.render({ canvasContext: ctx, viewport }).promise
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let cyan = 0,
      emerald = 0
    for (let i = 0; i < pixels.length; i += 4) {
      const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]]
      if (g > r + 14 && b > r + 14 && b >= g - 2) cyan++
      if (g > Math.max(r, b) + 14) emerald++
    }
    report[name] = { author, pages: pdf.numPages, cyan, green: emerald }
    if (green) assert(emerald > 500 && cyan < 100)
    else assert(cyan > 500 && emerald < 100)
  } finally {
    await task.destroy()
  }
}
async function edit() {
  const src = page.getByRole('textbox', { name: 'LaTeX source' })
  await src.click()
  for (const key of ['Control+Home', ...Array(4).fill('ArrowDown'), 'End', 'ArrowLeft'])
    await src.press(key)
  await src.pressSequentially(' and Ben Li', { delay: 50 })
  await delay(900)
  await shot('02-typed')
  assert(!read(test.source).includes('Ben Li'))
  await page.getByText('Live', { exact: true }).first().waitFor()
  await src.press('End')
  await src.press('Backspace')
  await page.getByRole('status', { name: 'Last good PDF' }).waitFor()
  await shot('02a-error')
  report.diagnostic = await page.getByRole('alert').innerText()
  assert(await btn(page, 'Export last good PDF').isVisible())
  await src.press('Control+z')
  await page.getByText('Live', { exact: true }).first().waitFor({ timeout: 16000 })
  await shot('02b-recovered')
  await btn(page, 'Agent').click()
  await btn(page, 'Close agent').click()
  assert(!fs.existsSync(test.staged))
  report.closedBeforeStartup = true
}
async function write() {
  await start()
  if (compact) {
    await btn(page, 'Project menu').click()
    await btn(page, 'Night mode').click()
  }
  await shot('01-demo')
  const original = paperFile(test.dir)
  if (!onboardingOnly) await edit()
  const beginAgent = Date.now()
  await btn(page, 'Agent').click()
  await shot('03-agent')
  ;[t3] = await Promise.all([
    app.context().waitForEvent('page', { timeout: 25000 }),
    btn(page, 'Open agent').click(),
  ])
  assert(t3.url().startsWith('http://127.0.0.1:'))
  t3.setDefaultTimeout(12000)
  await t3.locator('body').waitFor()
  await btn(t3, 'Start').waitFor()
  await shot('04-onboard')
  const startBox = await btn(t3, 'Start').boundingBox()
  report.agentOnboardMs = Date.now() - beginAgent
  report.startInitiallyVisible =
    startBox.y + startBox.height <= (await t3.evaluate(() => innerHeight))
  if (onboardingOnly) {
    const inspect = async () =>
      btn(t3, 'Start').evaluate((button) => {
        const info = (e) => {
          const b = e.getBoundingClientRect()
          return {
            tag: e.tagName,
            class: e.className,
            position: getComputedStyle(e).position,
            top: b.top,
            bottom: b.bottom,
            left: b.left,
            right: b.right,
            scrollHeight: e.scrollHeight,
            overflow: getComputedStyle(e).overflow,
            atPoint: e.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)),
          }
        }
        const hosts = []
        for (let el = button; el; el = el.parentElement) hosts.push(info(el))
        const main = button.closest('main')
        return {
          screen: [innerWidth, innerHeight],
          mainName: main?.getAttribute('aria-label'),
          mainLabelId: main?.getAttribute('aria-labelledby'),
          hosts,
          controls: [...document.querySelectorAll('button, [role="checkbox"],input,a')].map(
            (e) => ({ label: e.getAttribute('aria-label') || e.innerText, ...info(e) }),
          ),
        }
      })
    report.before = await inspect()
    await t3.mouse.move(230, 400)
    await t3.mouse.wheel(0, 700)
    await shot('04a-start')
    report.after = await inspect()
    console.log((await t3.locator('body').ariaSnapshot()).slice(-1800))
    const consent = t3.getByRole('checkbox').first()
    await consent.click({ timeout: 3000 })
    await shot('04b-unchecked')
    report.unchecked = !(await consent.isChecked())
    console.log(
      report.before.mainName,
      report.before.mainLabelId,
      report.before.hosts[2],
      report.startInitiallyVisible,
      report.unchecked,
    )
    assert(!fs.existsSync(path.join(test.work, 'wire.jsonl')))
    assert(report.unchecked, 'Usage checkbox must be reachable')
    assert(
      report.startInitiallyVisible && report.before.hosts[0].atPoint,
      'Start must be reachable before scrolling',
    )
    assert(report.after.hosts[0].atPoint, 'Start must remain reachable after scrolling')
    return
  }
  if (!report.startInitiallyVisible) {
    await t3.mouse.move(230, 400)
    await t3.mouse.wheel(0, 430)
    await shot('04a-start')
  }
  await btn(t3, 'Start').click()
  await t3
    .getByText(/Offline style/i)
    .first()
    .waitFor()
  await shot('05-chat')
  report.agentReadyMs = Date.now() - beginAgent
  const editor = t3.getByRole('textbox', { name: /Message/ })
  assert(read(test.staged).includes('Ben Li'))
  report.composerInitiallyFocused = await editor.evaluate((el) => el === document.activeElement)
  await editor.click()
  await editor.pressSequentially(prompt, { delay: 22 })
  assert.equal((await editor.innerText()).trim(), prompt)
  assert(await btn(t3, 'Offline style').isVisible())
  assert(read(path.join(test.work, 'style.log')).includes('model/list'))
  const sent = Date.now()
  await editor.press('Enter')
  await btn(page, 'Undo').waitFor({ timeout: 15000 })
  report.undoAvailableMs = Date.now() - sent
  await shot('06-turn')
  await delay(2000)
  report.wire = JSON.parse(read(path.join(test.work, 'wire.jsonl')))
  await shot('07-result')
  assert(Object.values(report.wire).every(Boolean))
  assert(!paperFile(test.paper).equals(original))
  assert(paperFile(test.dir).equals(original))
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = async () => {
      dialog.showSaveDialog.called = true
      return { canceled: true }
    }
  })
  await btn(page, 'Export PDF').click()
  const canceled = () => app.evaluate(({ dialog }) => Boolean(dialog.showSaveDialog.called))
  for (let i = 0; i < 45 && !(await canceled()); i++) await delay(200)
  assert(await canceled())
  report.canceledExportKeptUndo = await btn(page, 'Undo').isVisible()
  assert(report.canceledExportKeptUndo)
  await exportCheck('green', true)
  await btn(page, 'Undo').click()
  await btn(page, 'Undo').waitFor({ state: 'hidden' })
  await page.getByText('Live', { exact: true }).first().waitFor()
  await shot('08-undo')
  assert(!read(test.source).includes('Ben Li'))
  assert(read(test.staged).includes('Ben Li'))
  assert(paperFile(test.paper).equals(original))
  assert(paperFile(test.dir).equals(original))
  await exportCheck('restored', false)
  await btn(page, 'Close agent').click()
  await btn(page, 'Agent').click()
  await delay(600)
  await shot('09-reopen')
  assert(
    await t3
      .getByRole('region', { name: 'Conversation' })
      .getByText(prompt, { exact: true })
      .isVisible(),
  )
  await btn(page, 'Save all (Ctrl+S)').click()
  await page.getByText('Saved', { exact: true }).first().waitFor()
  assert(read(test.source).includes('Ben Li'))
  await stop()
  await start(true)
  await shot('10-restart')
  ;[t3] = await Promise.all([
    app.context().waitForEvent('page', { timeout: 30000 }),
    btn(page, 'Agent').click(),
  ])
  await t3
    .getByRole('textbox', { name: /Message/ })
    .first()
    .waitFor()
  await delay(700)
  await shot('11-resume')
  const restored = t3
    .getByRole('region', { name: 'Conversation' })
    .getByText(prompt, { exact: true })
  report.resumedByDefault = await restored.isVisible()
  if (!report.resumedByDefault) {
    await btn(t3, 'Toggle main sidebar').click()
    await shot('12-history')
    await t3.getByText(prompt, { exact: true }).first().click({ timeout: 6000 })
  }
  await restored.waitFor({ timeout: 6000 })
  await shot('13-retrieved')
  assert.equal(read(path.join(test.work, 'wire.jsonl')).trim().split('\n').length, 1)
  report.recovered = true
  assert(read(test.source).includes('Ben Li'))
  assert(paperFile(test.dir).equals(original))
  console.log(report)
}
fs.mkdirSync(dir, { recursive: true })
write()
  .catch(async (err) => {
    console.error(err)
    if (page) await shot('error').catch(() => {})
    process.exitCode = 1
  })
  .finally(async () => {
    await stop()
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(report, null, 2) + '\n')
    test.cleanup()
  })
