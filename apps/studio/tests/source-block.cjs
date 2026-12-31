// Exercise actual PDF.js coordinates and SyncTeX in the packaged two-page sample.
const { _electron } = require('playwright-core')
async function launch() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-check-'))
  const exe =
    process.env.STUDIO_TEST_EXE ||
    path.join(require('../scripts/paths.mjs').output, 'LaTeX Studio Workspace', 'LaTeX Studio.exe')
  const sys = process.env.SystemRoot
  const env = {
    SystemRoot: sys,
    PATH: sys + '\\System32;' + sys,
    ComSpec: process.env.ComSpec,
    TEMP: temp,
    TMP: temp,
    USERPROFILE: temp,
    HOME: temp,
    APPDATA: path.join(temp, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(temp, 'AppData', 'Local'),
    CODEX_HOME: path.join(temp, 'codex'),
    CLAUDE_CONFIG_DIR: path.join(temp, 'claude'),
    DO_NOT_TRACK: '1',
  }
  for (const dir of [env.APPDATA, env.LOCALAPPDATA, env.CODEX_HOME, env.CLAUDE_CONFIG_DIR])
    await fs.mkdir(dir, { recursive: true })
  const app = await _electron.launch({
    executablePath: exe,
    env,
    args: ['--user-data-dir=' + temp, '--disable-background-timer-throttling'],
  })
  const page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1580, 990))
  const live = () =>
    page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 17000 })
  const close = async () => {
    await app.close().catch(() => {})
  }
  return { app, page, live, close, temp }
}
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

async function run() {
  const { app, page, live, close, temp } = await launch()
  page.setDefaultTimeout(5000)
  const sheet = page.locator('.ls-pdf-page').first()
  const selected = () => page.evaluate(() => window.getSelection().toString())
  const click = async (y, expected, target = sheet) => {
    const box = await target.boundingBox()
    await target.click({ position: { x: box.width / 2, y: y * box.height } })
    assert.equal(await selected(), '', 'PDF navigation must not select text for replacement')
    const marked = page.locator('.cm-line.cm-paper-match')
    await marked.first().waitFor()
    assert.equal((await marked.allTextContents()).join('\n'), expected)
  }
  const drag = async () => {
    const box = await sheet.boundingBox()
    await page.mouse.move(box.x + box.width * 0.12, box.y + box.height * 0.495)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.88, box.y + box.height * 0.69, { steps: 8 })
    await page.mouse.up()
  }
  try {
    await live()
    // Exercise PNG encoding and explicit copy without touching the OS clipboard.
    await page.evaluate(() => {
      const sink = []
      window.testImageWrites = sink
      Object.defineProperty(navigator.clipboard, 'write', {
        configurable: true,
        value: async (items) => {
          const blob = await items[0].getType('image/png')
          const bytes = Array.from(new Uint8Array(await blob.slice(0, 8).arrayBuffer()))
          sink.push({ bytes, type: blob.type })
        },
      })
    })
    const writes = () => page.evaluate(() => window.testImageWrites)
    const btn = (name) => page.getByRole('button', { name, exact: true })
    assert.equal(await btn('Document').count(), 0)
    assert.equal(await btn('Checks & pins').count(), 0)
    for (const key of ['Control+Alt+a', 'Control+Alt+r']) {
      await page.keyboard.press(key)
      assert.equal(await page.locator('dialog[open],.region-copy').count(), 0)
    }
    const file = path.join(temp, 'Wave packet dynamics', 'main.tex')
    const disk = await fs.readFile(file, 'utf8')
    const rows = disk.split(/\r?\n/)
    const block = (first, last) => rows.slice(first - 1, last).join('\n')
    await click(0.269, block(11, 13))
    await page.keyboard.insertText('z')
    for (const line of rows.slice(10, 13))
      assert.ok((await page.locator('.cm-content').innerText()).replace('z', '').includes(line))
    await page.keyboard.press('Control+z')
    await live()
    await click(0.388, block(19, 21))
    await page.keyboard.press('Control+Enter')
    await page.locator('.ls-pdf-marker').waitFor()
    await drag()
    assert.equal(await page.locator('.region-copy img').count(), 0)
    assert.ok(!(await selected()).includes('includegraphics'))
    const methods = await fs.readFile(path.join(path.dirname(file), 'sections/methods.tex'), 'utf8')
    await click(
      0.132,
      methods.split(/\r?\n/).slice(2, 6).join('\n'),
      page.locator('.ls-pdf-page').nth(1),
    )
    assert.match(await page.locator('.tab.current').innerText(), /methods/)
    await click(0.74, block(29, 34))
    assert.match(await page.locator('.tab.current').innerText(), /main/)
    await click(0.357, block(17, 18))
    await click(0.58, block(29, 34))
    const image = page.locator('#preview .status.region-copy img')
    const crop = async () => {
      await page.keyboard.down('Shift')
      await drag()
      await page.keyboard.up('Shift')
      await image.waitFor()
    }
    await crop()
    assert.equal(await page.locator('dialog[open]').count(), 0)
    assert.match(await image.getAttribute('src'), /^data:image\/png;base64,/)
    assert.deepEqual(await writes(), [])
    await page.keyboard.press('Escape')
    await image.waitFor({ state: 'hidden' })
    assert.deepEqual(await writes(), [])
    await btn('Select PDF region (Shift-drag)').click()
    await drag()
    await image.waitFor()
    assert.equal(await btn('Select PDF region (Shift-drag)').getAttribute('aria-pressed'), 'false')
    await btn('Dismiss selection (Esc)').click()
    await image.waitFor({ state: 'hidden' })
    assert.deepEqual(await writes(), [])
    await crop()
    await btn('Copy image').click()
    await page.locator('.region-copy [role=status]', { hasText: 'Copied' }).waitFor()
    assert.deepEqual(await writes(), [
      { bytes: [137, 80, 78, 71, 13, 10, 26, 10], type: 'image/png' },
    ])
    await image.waitFor({ state: 'hidden' })
    await live()
    await btn('Expand PDF').click()
    const dest = path.join(temp, 'writer-proof.pdf')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, dest)
    await btn('Export PDF').click()
    await page.locator('#preview .message').filter({ hasText: 'writer-proof.pdf' }).waitFor()
    assert.equal((await fs.readFile(dest)).subarray(0, 4).toString(), '%PDF')
    await btn('Show source').click()
    assert.equal(await fs.readFile(file, 'utf8'), disk)
    assert.equal(await fs.stat(path.join(temp, 'writing-copies')).catch(() => undefined), undefined)
    console.log(
      'PASS PDF source blocks, forward sync, ordinary drag, Shift-drag, toolbar crop and deliberate PNG copy.',
    )
  } finally {
    await close()
    const dir = await fs.realpath(temp)
    assert.equal(path.dirname(dir), await fs.realpath(os.tmpdir()))
    assert.match(path.basename(dir), /^studio-check-[a-zA-Z0-9]{6}$/)
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8 })
  }
}
run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
