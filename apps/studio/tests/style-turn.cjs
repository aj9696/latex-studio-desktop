// No live provider. T3's Codex adapter talks only to a local stdio mock that never writes any TeX.
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { _electron } = require('playwright-core')
const { output } = require('../scripts/paths.mjs')
const executablePath =
  process.env.STUDIO_TEST_EXE || path.join(output, 'LaTeX Studio Workspace/LaTeX Studio.exe')
const t = require('./setup-fixture.cjs')()
const log = path.join(t.work, 'style.log')
const events = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '')
const file = path.join(
  t.profile,
  't3',
  createHash('sha256').update(t.paper).digest('hex'),
  'userdata',
  'settings.json',
)
const shim = path.join(t.work, 'codex.cmd')
const model = 'offline-style'
const label = 'Offline style mock'
const button = (v, name) => v.getByRole('button', { name, exact: true })
let app, chat
async function main() {
  fs.writeFileSync(
    shim,
    '@echo off\r\nif "%~1"=="--version" (echo codex-cli 0.210.0 & exit /b 0)\r\n"' +
      process.execPath +
      '" "' +
      path.join(__dirname, 'style-fixture.cjs') +
      '" "' +
      t.work +
      '"\r\n',
    { flag: 'wx' },
  )
  fs.writeFileSync(
    file,
    JSON.stringify({
      defaultRuntimeMode: 'auto-accept-edits',
      defaultModelSelection: { instanceId: 'codex', model },
      providerInstances: {
        codex: {
          driver: 'codex',
          displayName: label,
          enabled: true,
          config: { binaryPath: shim, homePath: t.env.CODEX_HOME },
        },
        claudeAgent: { driver: 'claudeAgent', enabled: false },
      },
    }),
  )
  t.env.PATH = t.work + ';' + t.env.PATH
  app = await _electron.launch({
    executablePath,
    env: t.env,
    args: ['--user-data-dir=' + t.profile, '--disable-background-timer-throttling'],
  })
  const page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1640, 970))
  const live = () =>
    page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 20000 })
  await live()
  const original = fs.readFileSync(t.source, 'utf8')
  await button(page, 'Agent').click()
  ;[chat] = await Promise.all([
    app.context().waitForEvent('page'),
    button(page, 'Open agent').click(),
  ])
  chat.setDefaultTimeout(12000)
  await button(chat, 'Start').click()
  const editor = chat.locator('[contenteditable=true]').first()
  await editor.waitFor()
  await chat
    .getByText(/Offline style/i)
    .first()
    .waitFor()
  assert(events().includes('initialize') && events().includes('model/list'), 'Local peer not ready')
  assert.match(await chat.locator('body').innerText(), /Auto-accept edits/i)
  await editor.click()
  await editor.pressSequentially(
    'go ahead and add a footer that says confidential and a watermark',
    { delay: 2 },
  )
  const initial = await page
    .locator('.ls-pdf-page canvas')
    .first()
    .evaluateHandle((c) => ({
      canvas: c,
      pixels: c.getContext('2d').getImageData(0, 0, c.width, c.height).data,
    }))
  const sent = Date.now()
  await editor.press('Enter')
  const undo = button(page, 'Undo')
  await undo.waitFor({ timeout: 12000 })
  const visible = await page.waitForFunction(
    ({ canvas, pixels }) => {
      const c = document.querySelector('.ls-pdf-page canvas')
      if (!c || c === canvas || c.width !== canvas.width || c.height !== canvas.height) return false
      const box = c.getBoundingClientRect()
      const port = c.closest('.ls-pdf-viewport')?.getBoundingClientRect()
      // Both the watermark and the footer must be in the visible viewport.
      if (
        !port ||
        !box.width ||
        box.left < Math.max(port.left, 0) ||
        box.right > Math.min(port.right, innerWidth) ||
        box.top < Math.max(port.top, 0) ||
        box.bottom > Math.min(port.bottom, innerHeight)
      )
        return false
      const updated = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
      // A changed body plus a changed bottom margin. A reference reflow alone
      // should never qualify as the requested watermark and extra footer.
      let body = 0,
        footer = 0
      for (let i = 0; i < pixels.length; i += 4) {
        if (Math.abs(pixels[i] - updated[i]) < 6) continue
        if (i >= pixels.length * 0.89) footer++
        else if (
          pixels[i] > 248 &&
          updated[i] > 205 &&
          updated[i] < 241 &&
          updated[i] === updated[i + 1] &&
          updated[i] === updated[i + 2]
        )
          body++
      }
      if (body < 250 || footer < 40) return false
      return new Promise((resolve) =>
        requestAnimationFrame(() => resolve(c.isConnected && Date.now())),
      )
    },
    initial,
    { polling: 'raf', timeout: 12000 },
  )
  const elapsed = (await visible.jsonValue()) - sent
  console.log('Offline Codex mock, Send to visible PDF edit', elapsed, 'ms')
  await live()
  const liveMs = Date.now() - sent
  await initial.dispose()
  await visible.dispose()
  if (process.env.STUDIO_TEST_SHOTS) {
    fs.mkdirSync(process.env.STUDIO_TEST_SHOTS, { recursive: true })
    await page
      .locator('#preview')
      .screenshot({ path: path.join(process.env.STUDIO_TEST_SHOTS, 'style-proof.png') })
  }
  assert.match(events(), /format applied/)
  assert.match(events(), /paper attached/)
  assert.equal(fs.readFileSync(t.source, 'utf8'), original)
  const edited = fs.readFileSync(t.staged, 'utf8')
  assert.match(edited, /draftwatermark/)
  assert.match(edited, /fancyfoot\[L\].*Confidential/)
  const filePath = path.join(t.work, 'style.pdf')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ filePath, canceled: false })
  }, filePath)
  await button(page, 'Export PDF').click()
  await page.locator('.message').filter({ hasText: 'style.pdf' }).first().waitFor()
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({
    data: new Uint8Array(fs.readFileSync(filePath)),
    useSystemFonts: true,
  })
  try {
    const pdf = await task.promise
    assert.equal(pdf.numPages, 2)
    for (let n = 1; n <= 2; n++) {
      const p = await pdf.getPage(n)
      const { items } = await p.getTextContent()
      const text = (filter) =>
        items
          .filter(filter)
          .map((i) => i.str)
          .join('')
          .replace(/\s/g, '')
      assert.match(
        text((i) => Math.abs(i.transform[1]) > 1),
        /CONFIDENTIAL/i,
      )
      assert.match(
        text((i) => i.transform[5] < p.view[3] * 0.11),
        /Confidential/i,
      )
      assert(items.some((i) => i.str.trim() === String(n) && i.transform[5] < p.view[3] * 0.11))
    }
  } finally {
    await task.destroy()
  }
  await undo.click()
  await live()
  assert.equal(fs.readFileSync(t.source, 'utf8'), original)
  for (let n = 0; n < 60 && fs.readFileSync(t.staged, 'utf8') !== original; n++)
    await page.waitForTimeout(80)
  assert.equal(fs.readFileSync(t.staged, 'utf8'), original)
  await page.locator('.status', { hasText: 'Unsaved changes' }).waitFor({ state: 'hidden' })
  if (process.env.STUDIO_BENCHMARK_RESULT) {
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(path.join(path.dirname(file), 'statev2.sqlite'), { readOnly: true })
    try {
      const turn = db
        .prepare(
          'SELECT status, completed_at FROM orchestration_v2_projection_provider_turns ORDER BY started_at DESC LIMIT 1',
        )
        .get()
      assert.equal(turn?.status, 'completed')
      const result = process.env.STUDIO_BENCHMARK_RESULT
      fs.copyFileSync(filePath, path.join(path.dirname(result), 'style.pdf'))
      fs.writeFileSync(
        result,
        JSON.stringify(
          {
            model,
            visibleMs: elapsed,
            liveMs,
            completedMs: Date.parse(turn.completed_at) - sent,
            turnStatus: turn.status,
            verified: true,
          },
          null,
          2,
        ),
      )
    } finally {
      db.close()
    }
  }
  assert(elapsed < 5000, 'Local style edit missed the five-second target')
  console.log(
    'PASS native Codex adapter, local-only formatting, two-page footer, rotated watermark, page numbers and Undo',
  )
}
main()
  .catch(async (err) => {
    console.error(events().slice(-650), err.message.slice(0, 400))
    process.exitCode = 1
  })
  .finally(async () => {
    if (app) {
      await app
        .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.destroy())
        .catch(() => {})
      await app.close().catch(() => {})
    }
    t.cleanup()
  })
