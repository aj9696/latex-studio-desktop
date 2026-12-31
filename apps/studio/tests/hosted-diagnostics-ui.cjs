// STUDIO_TEST_EXE must point at the packaged app with both reporting routes.
// Exercise only the bundled sample and private defaults. Never submit an opt-in.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { _electron } = require('playwright-core')
const setup = require('./setup-fixture.cjs')

const executablePath = process.env.STUDIO_TEST_EXE
const shots = process.env.STUDIO_TEST_SHOTS
assert(executablePath && fs.existsSync(executablePath), 'Set STUDIO_TEST_EXE to the packaged Studio executable')
const off = { analytics: false, crashes: false }
const choices = ['Share future usage totals with PostHog', 'Share future error categories with Sentry']

async function check(dnt) {
  const test = setup()
  let app
  try {
    // Keep the fixture's credential-free environment and loopback-only T3.
    const env = {
      ...test.env,
      STUDIO_TEX_OFFLINE: '1',
      NODE_USE_ENV_PROXY: '1',
      HTTP_PROXY: 'http://127.0.0.1:1',
      HTTPS_PROXY: 'http://127.0.0.1:1',
      NO_PROXY: '127.0.0.1,localhost,::1',
    }
    if (!dnt) delete env.DO_NOT_TRACK // setup-fixture sets it to 1.
    app = await _electron.launch({
      executablePath, env, cwd: test.work, timeout: 30000,
      args: [
        '--user-data-dir=' + test.profile,
        '--disable-background-networking',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
      ],
    })
    const page = await app.firstWindow()
    page.setDefaultTimeout(10000)
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), test.profile)
    assert(await app.evaluate(({ app }) => app.isPackaged))
    await page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 30000 })
    assert(fs.existsSync(test.source), 'Expected a fresh copy of the bundled sample')

    const button = name => page.getByRole('button', { name, exact: true })
    const prompt = page.getByRole('dialog', { name: 'Share diagnostics?' })
    const preferences = () => page.evaluate(() => window.studio.diagnostics('view'))
    assert.equal((await preferences()).showFirstRunChoice, !dnt)
    if (dnt) {
      assert.equal(await prompt.count(), 0)
    } else {
      await prompt.waitFor()
      const checks = prompt.getByRole('checkbox')
      assert.equal(await checks.count(), 2)
      assert.equal(await checks.nth(0).isChecked(), false)
      assert.equal(await checks.nth(1).isChecked(), false)
      assert.equal(await button('Share selected').isEnabled(), false)
      if (shots) {
        fs.mkdirSync(shots, { recursive: true })
        await page.screenshot({ path: path.join(shots, 'first-launch.png') })
        await prompt.screenshot({ path: path.join(shots, 'first-privacy.png') })
      }
      const source = page.locator('#source .cm-content')
      const before = await source.innerText()
      await page.keyboard.type('private')
      assert.equal(await source.innerText(), before)
      await checks.nth(1).check()
      assert.equal(await button('Share selected').isEnabled(), true)
      assert.deepEqual((await preferences()).sharing, off, 'Checking a box alone cannot send data')
      await button('Keep private').click()
      await prompt.waitFor({ state: 'detached' })
      await page.waitForFunction(() => document.activeElement?.closest('#source .cm-content'))
      assert.deepEqual((await preferences()).sharing, off)
      assert.equal((await preferences()).showFirstRunChoice, false)
    }
    await button('Project menu').click()
    await button('Shortcuts & help').click()
    await button('Privacy & diagnostics').click()
    const panel = page.getByRole('dialog', { name: 'Privacy & diagnostics' })
    await panel.getByRole('button', { name: 'Export report' }).waitFor()
    const view = await page.evaluate(() => window.studio.diagnostics('view'))
    assert.deepEqual(view.configured, { analytics: true, crashes: true }, 'Expected both hosted routes')
    assert.equal(view.doNotTrack, dnt)
    assert.equal(view.writable, true)
    assert.deepEqual(view.sharing, off)
    assert.deepEqual(view.failed, off)
    await panel.getByText(dnt ? /sharing is blocked by Do Not Track/ : /No diagnostics leave this computer automatically/).waitFor()
    for (const name of choices) {
      const checkbox = panel.getByRole('checkbox', { name, exact: true })
      if (dnt) assert.equal(await checkbox.count(), 0, name)
      else {
        await checkbox.waitFor()
        assert.equal(await checkbox.isEnabled(), true, name)
        assert.equal(await checkbox.isChecked(), false, name)
      }
    }
    if (shots) {
      fs.mkdirSync(shots, { recursive: true })
      await panel.screenshot({ path: path.join(shots, dnt ? 'hosted-dnt.png' : 'hosted-defaults.png') })
    }
    await app.close()
    app = undefined
    const file = path.join(test.profile, 'studio-diagnostics.json')
    const { analytics, crashes, firstRunPending } = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.deepEqual({ analytics, crashes }, off)
    assert.equal(firstRunPending, false)
    console.log(dnt ? 'PASS Do Not Track blocks both reporting choices.' : 'PASS Both hosted reporting choices are available and off by default.')
  } finally {
    if (app) await app.close().catch(() => {})
    test.cleanup()
  }
}

check(false).then(() => check(true)).catch(error => {
  console.error(error)
  process.exitCode = 1
})
