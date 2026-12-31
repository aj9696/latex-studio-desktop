// Launch only against temporary profiles. Never send a real prompt.
const { _electron } = require('playwright-core')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const { output } = require('../scripts/paths.mjs')
const root = ['studio-t3', 'studio-next'].includes(path.basename(output))
  ? path.resolve(__dirname, '../../../..')
  : path.resolve(__dirname, '..')
const exe =
  process.env.STUDIO_TEST_EXE || path.join(output, 'LaTeX Studio Workspace/LaTeX Studio.exe')
const out = process.env.STUDIO_TEST_SHOTS || path.join(root, 'test-output/studio-next')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-writing-'))
const profile = path.join(tmp, 'profile')
fs.mkdirSync(out, { recursive: true })
const sys = process.env.SystemRoot
const env = {
  SystemRoot: sys,
  PATH: sys + '\\System32;' + sys,
  ComSpec: process.env.ComSpec,
  TEMP: tmp,
  TMP: tmp,
  USERPROFILE: tmp,
  HOME: tmp,
  APPDATA: path.join(tmp, 'AppData', 'Roaming'),
  LOCALAPPDATA: path.join(tmp, 'AppData', 'Local'),
  CODEX_HOME: path.join(tmp, 'codex'),
  CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'),
  DO_NOT_TRACK: '1',
}
for (const folder of [
  profile,
  env.APPDATA,
  env.LOCALAPPDATA,
  env.CODEX_HOME,
  env.CLAUDE_CONFIG_DIR,
])
  fs.mkdirSync(folder, { recursive: true })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function boot(reopen) {
  const app = await _electron.launch({
    executablePath: exe,
    env,
    args: ['--user-data-dir=' + profile, '--disable-background-timer-throttling'],
    timeout: 25000,
  })
  const processHandle = app.process()
  const page = await app.firstWindow()
  page.setDefaultTimeout(18000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.name))
  const btn = (name) => page.getByRole('button', { name, exact: true })
  const live = () => page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor()
  const view = async () =>
    app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      const v = w?.contentView.children.find((e) =>
        e.webContents?.getURL().startsWith('http://127.0.0.1:'),
      )
      return v ? { visible: v.getVisible(), size: v.getBounds(), id: v.webContents.id } : null
    })
  const shot = async (name) => {
    const filename = path.join(out, name + '.png')
    if (reopen && name !== 'draft-history') return
    await wait(430)
    const result = await app.evaluate(async ({ desktopCapturer, BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      const size = w.getSize()
      const sources = await desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: { width: size[0], height: size[1] },
      })
      const source = sources.find((s) => s.id === w.getMediaSourceId())
      if (!source) return
      return source.thumbnail.toPNG().toString('base64')
    })
    if (result) fs.writeFileSync(filename, Buffer.from(result, 'base64'))
    else await page.screenshot({ path: filename })
  }
  try {
    await live().catch(async (err) => {
      await shot('preview-timeout')
      await btn('Build log')
        .click({ timeout: 1200 })
        .catch(() => {})
      console.error((await page.locator('body').innerText()).slice(-1200))
      throw err
    })
    console.log('Live, no server process required to write')
    assert.equal(await view(), null)
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      w.setSize(1580, 990)
      w.focus()
    })
    if (!reopen) {
      assert(!fs.existsSync(path.join(profile, 'writing-copies')))
      await shot('writing')
    }
    const start = Date.now()
    await btn('Agent').click()
    if (!reopen) await btn('Open agent').click()
    let native
    for (let n = 0; n < 125; n++) {
      native = await view()
      if (native?.visible) break
      if (await btn('Try again').isVisible())
        throw Error((await page.locator('.paper-welcome').innerText()).slice(0, 160))
      await wait(220)
    }
    assert(native?.visible, 'Expected a visible native T3 view')
    const ms = Date.now() - start
    console.log('T3 visible in', ms, 'ms at', native.size)
    const t3 = app
      .context()
      .pages()
      .find((p) => p.url().startsWith('http://127.0.0.1:'))
    assert(t3, 'Expected T3 client')
    await t3.locator('body').waitFor()
    for (let i = 0; i < 70; i++) {
      if (await t3.getByText('Start without an agent', { exact: true }).first().isVisible()) {
        await shot('welcome')
        await t3.getByText('Start without an agent', { exact: true }).first().click()
      }
      if (
        (await t3.locator('body').innerText()).includes('Wave packet dynamics') ||
        (await t3.locator('[contenteditable=true]').first().isVisible())
      )
        break
      await wait(170)
    }
    await wait(500)
    const text = await t3.locator('body').innerText()
    console.log(
      'Native composer',
      !!(await t3.locator('[contenteditable=true]').count()),
      'sample',
      text.includes('Wave packet dynamics'),
    )
    await shot('workspace')
    await btn('Expand agent').click()
    await wait(500)
    await shot('expanded')
    assert((await view()).size.width > native.size.width + 250)
    assert.match(await t3.locator('body').innerText(), /Wave packet dynamics/i)
    assert((await t3.locator('[contenteditable=true]').count()) > 0)
    const editor = t3.locator('[contenteditable=true]').first()
    if (reopen) {
      // T3 opens the welcome thread on a fresh launch. Drafts are their own
      // entries in the native sidebar. Select the actual entry, never inject text.
      const draft = t3.getByText('Unsent draft stays here', { exact: true }).first()
      if (!(await editor.innerText()).includes('Unsent draft')) {
        if (!(await draft.isVisible())) {
          const history = t3
            .getByRole('button', { name: /Toggle (main )?sidebar|Show sidebar/i })
            .first()
          if ((await history.isVisible()) && !(await t3.locator('aside').first().isVisible()))
            await history.click()
        }
        await draft.waitFor()
        await draft.click()
        await wait(500)
      }
      assert.match(await editor.innerText(), /Unsent draft stays here/)
      await shot('draft-history')
      console.log('PASS retrieved unsent draft in T3 after full restart')
    }
    await editor.click()
    await editor.press('Control+a')
    await editor.pressSequentially('Unsent draft stays here')
    await btn('Restore split').click()
    await btn('Agent').click()
    await wait(300)
    assert(!(await view()).visible)
    await btn('Agent').click()
    await wait(400)
    assert.equal((await view()).id, native.id)
    assert.match(await editor.innerText(), /Unsent draft/)
    await wait(2400)
    assert.deepEqual(errors, [])
    console.log(
      'PASS',
      reopen ? 'reopened' : 'fresh',
      'T3 native workspace and unsent composer persistence across panels',
    )
  } finally {
    await app
      .evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.close()
      })
      .catch(() => {})
    await Promise.race([app.waitForEvent('close').catch(() => {}), wait(2000)])
    if (processHandle.exitCode === null) await app.close().catch(() => {})
  }
}
;(async () => {
  await boot(false)
  await boot(true)
})().catch((e) => {
  console.error(e.stack.replace(/token=\S+/g, '[hidden]').slice(0, 750))
  process.exitCode = 1
})
