// Only the stock T3 settings UI writes preferences, in an isolated offline test profile.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { _electron } = require('playwright-core')
const { output } = require('../scripts/paths.mjs')
const executablePath =
  process.env.STUDIO_TEST_EXE || path.join(output, 'LaTeX Studio Workspace/LaTeX Studio.exe')
const shots = path.join(
  process.env.STUDIO_TEST_SHOTS ||
    (path.basename(output) === 'studio-next'
      ? path.resolve(output, '../../test-output/studio-next')
      : path.resolve(output, '../test-output')),
  'access',
)
const { profile, env, cleanup } = require('./setup-fixture.cjs')()
fs.mkdirSync(shots, { recursive: true })

async function verify(reopen) {
  const app = await _electron.launch({
    executablePath,
    env,
    colorScheme: null,
    args: ['--user-data-dir=' + profile, '--disable-background-timer-throttling'],
    timeout: 30000,
  })
  let t3
  const shot = (name) => t3.screenshot({ path: path.join(shots, name + '.png') })
  try {
    const page = await app.firstWindow()
    const button = (name, view = page) => view.getByRole('button', { name, exact: true })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1550, 950))
    await page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 30000 })
    if (!reopen) await button('Agent').click()
    ;[t3] = await Promise.all([
      app.context().waitForEvent('page', { timeout: 26000 }),
      button(reopen ? 'Agent' : 'Open agent').click(),
    ])
    t3.setDefaultTimeout(9000)
    if (!reopen) {
      await t3.getByText('Offline paper fixture', { exact: true }).first().waitFor()
      await button('Start', t3).click()
    }
    await t3.locator('[contenteditable=true]').first().waitFor()
    assert.equal(await button('Open agent').count(), 0)
    await button('Expand agent').click()
    await button('Settings', t3).click()
    await button('Threads', t3).click()
    const permissions = t3.getByLabel('Default permissions', { exact: true })
    await permissions.scrollIntoViewIfNeeded()
    await permissions.getByText(reopen ? 'Supervised' : 'Full access', { exact: true }).waitFor()
    if (!reopen) {
      await permissions.click()
      await t3.getByText('Supervised', { exact: true }).last().waitFor()
      await shot('01-defaults')
      await t3.getByText('Supervised', { exact: true }).last().click()
      await permissions.getByText('Supervised', { exact: true }).waitFor()
    }
    await shot(reopen ? '03-reopened' : '02-supervised')
    console.log(
      reopen
        ? 'PASS Supervised retained after a full restart'
        : 'PASS Settings > Threads > Default permissions changed from Full access to Supervised',
    )
  } catch (error) {
    if (t3) await shot('failure').catch(() => {})
    throw error
  } finally {
    await app.close()
  }
}

;(async () => {
  try {
    await verify(false)
    await verify(true)
  } finally {
    cleanup()
  }
})().catch((error) => {
  console.error(error.stack.replace(/token=\S+/g, '[redacted]').slice(0, 900))
  process.exitCode = 1
})
