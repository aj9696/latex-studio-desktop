// Exercise the native T3 client and the Studio-enabled server. ACP is the only substitute.
// Run with: node studio-t3/apps/studio/tests/provider.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { _electron } = require('playwright-core')
const title = 'Wave Packet Dynamics'
const markPrompt = 'Add a DRAFT watermark to every page'
const markAnswer = 'Added a diagonal DRAFT watermark to every page.'
const prompt = 'Replace the sample title with ' + title
const answer = 'Updated the title in main.tex.'
const { output } = require('../scripts/paths.mjs')
const project = ['studio-t3', 'studio-next', 'studio-context'].includes(path.basename(output))
  ? path.dirname(path.dirname(output))
  : path.dirname(output)
const exe = path.resolve(
  process.env.STUDIO_TEST_EXE || path.join(output, 'LaTeX Studio Workspace/LaTeX Studio.exe'),
)
const shots = process.env.STUDIO_TEST_SHOTS || path.join(project, 'test-output/stock-runtime')
const { profile, env, source, staged, fixtureLog, cleanup } = require('./setup-fixture.cjs')()
const events = () => fs.readFileSync(fixtureLog, 'utf8').split('\n')
const writes = () => events().filter((line) => /^(watermark|title) written /.test(line)).length
function paperContext(action) {
  const prefix = action + ' context '
  const matches = events().filter((line) => line.startsWith(prefix))
  assert.equal(matches.length, 1, 'Expected one user turn for ' + action)
  const data = JSON.parse(matches[0].slice(prefix.length))
  assert(data.notes > 0, 'No Studio paper note reached the ACP provider on ' + action)
  for (const field of [
    'root',
    'article',
    'package',
    'includes',
    'outline',
    'bibliography',
    'toolchain',
    'watermarkPackage',
    'independent',
  ]) {
    assert.equal(
      data[field],
      true,
      'Missing ' + field + ' in ' + action + ' context: ' + JSON.stringify(data),
    )
  }
  assert(Number.isSafeInteger(data.revision))
  assert.equal(data.build, 'resolved')
  return data
}
function time(event) {
  const rows = events().filter((line) => line.startsWith(event + ' '))
  assert.equal(rows.length, 1, event)
  return Number(rows[0].split(' ').at(-1))
}
const normalized = (file) => fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n')

// The agent is a WebContentsView. A renderer-only screenshot would omit it.
async function shot(app, name) {
  const png = await app.evaluate(async ({ desktopCapturer, BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    const [width, height] = w.getSize()
    const all = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width, height },
    })
    return all
      .find((s) => s.id === w.getMediaSourceId())
      ?.thumbnail.toPNG()
      .toString('base64')
  })
  assert(png, 'Could not capture Studio and its native T3 view')
  fs.writeFileSync(path.join(shots, name + '.png'), Buffer.from(png, 'base64'))
}

// Test actual PDF.js output, independently of the status badge, agent prose
// and source preview. The watermark is coral. Ignore the colored figure in
// the bottom third of page one. Check again after the next animation frame.
async function painted(page, present, index = 0) {
  const handle = await page.waitForFunction(
    ({ present, index }) => {
      const canvas = document.querySelectorAll('.ls-pdf-page')[index]?.querySelector('canvas')
      if (!canvas || !canvas.width || !canvas.height) return false
      const box = canvas.getBoundingClientRect()
      if (!box.width || !box.height || box.bottom < 0 || box.top >= innerHeight) return false
      const { data } = canvas
        .getContext('2d')
        .getImageData(
          0,
          Math.floor(canvas.height * 0.26),
          canvas.width,
          Math.floor(canvas.height * 0.34),
        )
      let coral = 0
      for (let i = 0; i < data.length; i += 4) {
        if (
          Math.abs(data[i] - 247) <= 3 &&
          Math.abs(data[i + 1] - 199) <= 3 &&
          Math.abs(data[i + 2] - 186) <= 3
        )
          coral++
      }
      if (present ? coral < 150 : coral > 0) return false
      return new Promise((resolve) =>
        requestAnimationFrame(() => resolve(canvas.isConnected && Date.now())),
      )
    },
    { present, index },
    { polling: 'raf', timeout: 15000 },
  )
  const now = await handle.jsonValue()
  await handle.dispose()
  return now
}

async function mirrored(page, text) {
  for (let n = 0; n < 80; n++) {
    try {
      if (normalized(staged) === text) return
    } catch (e) {
      if (!['ENOENT', 'EBUSY'].includes(e.code)) throw e
    }
    await page.waitForTimeout(70)
  }
  assert.fail('Undo did not restore the working copy')
}

async function boot(reopen) {
  const app = await _electron.launch({
    executablePath: exe,
    args: ['--user-data-dir=' + profile, '--disable-background-timer-throttling'],
    env,
    timeout: 30000,
  })
  let finished = false
  try {
    const page = await app.firstWindow()
    const b = (name, p = page) => p.getByRole('button', { name, exact: true })
    const live = async () =>
      page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 30000 })
    const click = async (name, p = page) => b(name, p).click({ timeout: 16000 })
    page.setDefaultTimeout(16000)
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setSize(1650, 990)
      win.focus()
    })
    await live()
    const original = fs.readFileSync(source, 'utf8')
    const before = 'Spreading of a Gaussian Wave Packet'
    assert(original.includes(before))
    if (!reopen) await click('Agent')
    const [t3] = await Promise.all([
      app.context().waitForEvent('page', { timeout: 26000 }),
      click(reopen ? 'Agent' : 'Open agent'),
    ])
    t3.setDefaultTimeout(16000)
    if (!reopen) {
      await t3.getByText('Offline paper fixture', { exact: true }).first().waitFor()
      await click('Start', t3)
    }
    const editor = t3.locator('[contenteditable=true]').first()
    await editor.waitFor()
    const reply = t3.getByText(answer, { exact: true }).first()
    const watermarkReply = t3.getByText(markAnswer, { exact: true }).first()
    if (reopen) {
      assert.equal(await b('Open agent').count(), 0)
      await b('Agent options').waitFor()
      await click('Expand agent')
      // Wait for T3's desktop layout. An offscreen row can have a bounding
      // box while the sidebar is inert, and history may arrive after layout.
      await t3.waitForFunction(() => window.innerWidth >= 768)
      if (!(await reply.isVisible())) {
        const panel = t3.locator('[data-slot="sidebar"][data-side="left"][data-state]').first()
        await panel.waitFor({ state: 'attached' })
        const state = await panel.getAttribute('data-state')
        console.log('T3 history sidebar after expansion', state)
        if (state === 'collapsed') {
          await t3
            .getByRole('button', { name: /Toggle (main )?sidebar|Show sidebar/i })
            .first()
            .click()
        }
        await panel.getByText(/^Add a DRAFT watermark/).first().click()
      }
      await reply.waitFor()
      await watermarkReply.waitFor()
      await shot(app, 'provider-reopened')
      assert.equal(writes(), 2)
      assert.equal(events().filter((line) => /^(watermark|title) context /.test(line)).length, 2)
      assert.equal(fs.readFileSync(source, 'utf8'), original)
      console.log('PASS T3 conversation with both replies restored after restart')
      finished = true
      return
    }
    console.log('PASS T3 native composer ready using offline ACP')
    const submit = async (text) => {
      await editor.click()
      await editor.pressSequentially(text, { delay: 2 })
      const sent = Date.now()
      await editor.press('Enter')
      return sent
    }
    const applied = async () => {
      await b('Undo').waitFor()
      await page.locator('.status', { hasText: 'Unsaved changes' }).first().waitFor()
      await live()
      assert.equal(await b('Accept changes').count(), 0)
      assert.equal(await b('Preview PDF').count(), 0)
      assert.equal(fs.readFileSync(source, 'utf8'), original)
    }
    const undo = async () => {
      await click('Undo')
      await page.locator('.cm-content', { hasText: before }).first().waitFor()
      await b('Undo').waitFor({ state: 'hidden' })
      await mirrored(page, normalized(source))
      await live()
      assert.equal(fs.readFileSync(source, 'utf8'), original)
    }
    await painted(page, false)
    const sent = await submit(markPrompt)
    const firstVisible = await painted(page, true)
    assert(
      await page
        .locator('.cm-content')
        .first()
        .evaluate((node) => node.textContent.includes('shipout/background')),
      'Expected an applied source edit with the watermark',
    )
    assert(await b('Undo').isVisible())
    const readStatus = () =>
      page.locator('.ls-pdf-state').evaluate((node) => ({
        label: node.innerText,
        kind: node.dataset.kind,
        color: getComputedStyle(node).color,
        description: node.getAttribute('aria-description'),
      }))
    const initial = await readStatus()
    const quickStatus = initial.label
    assert.match(quickStatus, /^(Quick preview|Live)$/)
    if (quickStatus === 'Quick preview') {
      assert.equal(initial.kind, 'preview')
      assert.match(initial.description, /References and page numbers/)
    }
    await shot(app, 'provider-updating')
    await applied()
    const appliedAt = Date.now()
    const resolved = await readStatus()
    assert.equal(resolved.kind, 'live')
    assert.equal(resolved.description, null)
    if (quickStatus === 'Quick preview') assert.notEqual(initial.color, resolved.color)
    await page.locator('.cm-content', { hasText: 'shipout/background' }).first().waitFor()
    assert.equal(writes(), 1)
    assert(normalized(staged).includes('\\AddToHook{shipout/background}'))
    assert(!normalized(staged).includes('draftwatermark'))
    await watermarkReply.waitFor()
    const firstPaper = paperContext('watermark')
    assert.equal(firstPaper.currentSelection, false)
    console.log(
      'PASS ACP received a separate paper context with main, class, packages, include graph, outline, references and build information',
    )
    const written = time('watermark written')
    const replied = time('watermark reply')
    assert(
      sent <= written && firstVisible >= written && firstVisible < replied,
      'PDF must update before the reply',
    )
    console.log(
      'Offline ACP Send to first visible watermark:',
      firstVisible - sent,
      'ms, including',
      written - sent,
      'ms to first write',
    )
    console.log(
      'PASS watermark on first rendered page (' + quickStatus + ') in',
      firstVisible - written,
      'ms after file write, unsaved editor and fully resolved Live observed by',
      appliedAt - written,
      'ms, delayed reply at',
      replied - written,
      'ms',
    )
    await page.waitForTimeout(350)
    await t3.screenshot({ path: path.join(shots, 'provider-chat.png') })
    await shot(app, 'provider-watermark')
    const sheets = page.locator('.ls-pdf-page')
    assert.equal(await sheets.count(), 2)
    await sheets.nth(1).scrollIntoViewIfNeeded()
    await painted(page, true, 1)
    await sheets.first().scrollIntoViewIfNeeded()
    await undo()
    await painted(page, false)
    await sheets.nth(1).scrollIntoViewIfNeeded()
    await painted(page, false, 1)
    await sheets.first().scrollIntoViewIfNeeded()
    console.log('PASS actual watermark on both pages, Undo removed it from both')
    // ACP suppresses unchanged notes on follow-ups. A new selection and
    // post-Undo revision must reach this turn without changing its text.
    await page.locator('.cm-content').first().click()
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Shift+End')
    assert.equal(
      await page.evaluate(() => window.getSelection().toString()),
      '\\documentclass[11pt]{article}',
    )
    await submit(prompt)
    await reply.waitFor()
    const nextPaper = paperContext('title')
    assert(nextPaper.revision > firstPaper.revision)
    assert(nextPaper.currentSelection, 'Missing fresh selection in second ACP turn')
    console.log('PASS ACP received the later paper revision and selected source')
    await applied()
    assert.equal(writes(), 2)
    assert(normalized(staged).includes(title))
    await page.locator('.cm-content', { hasText: title }).first().waitFor()
    await shot(app, 'provider-title')
    await undo()
    console.log('PASS second turn applied, Undo restored paper without touching disk')
    finished = true
  } finally {
    // A failed assertion after an automatic edit must not hang on a save dialog.
    if (!finished)
      await app
        .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.destroy())
        .catch(() => {})
    await app.close().catch(() => {})
  }
}

async function main() {
  fs.mkdirSync(shots, { recursive: true })
  try {
    await boot(false)
    await boot(true)
  } finally {
    cleanup()
  }
}
main().catch((e) => {
  console.error(
    e.message?.includes('token=') ? 'Probe closed before pairing.' : e.message.slice(0, 450),
  )
  process.exitCode = 1
})
