// Exercise the packaging, Windows profile and native dialog without a provider session.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { _electron } = require('playwright-core')
const { output } = require('../scripts/paths.mjs')
const fixture = require('./setup-fixture.cjs')()
const developer = process.env.STUDIO_MEMORY_DEV
const executablePath = developer
  ? require('electron')
  : process.env.STUDIO_TEST_EXE || path.join(output, 'LaTeX Studio Workspace', 'LaTeX Studio.exe')
const notes = 'Write equations with a thin space before SI units.'
const phrases = '12.04 V\nMira Shah'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const records = () => fs.readdirSync(fixture.profile).filter((f) => f.startsWith('paper-memory-'))
let instance

async function launch() {
  instance = await _electron.launch({
    executablePath,
    env: fixture.env,
    args: [...(developer ? [developer] : []), '--user-data-dir=' + fixture.profile],
  })
  const page = await instance.firstWindow()
  assert.equal(
    await instance.evaluate(({ app, BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(1400, 875)
      return app.getPath('userData')
    }),
    fixture.profile,
  )
  page.setDefaultTimeout(10000)
  await page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 30000 })
  await button(page, 'Agent').click()
  await button(page, 'Open agent').waitFor()
  const launcher = page.getByRole('menuitem', { name: 'Project memory', exact: true })
  await button(page, 'Agent options').click()
  const dialog = page.getByRole('dialog', { name: 'Project memory' })
  await launcher.click()
  const field = dialog.getByLabel('Writing notes', { exact: true })
  const protectedText = dialog.getByLabel('Protected text', { exact: true })
  await field.waitFor()
  return { page, launcher, dialog, field, protectedText }
}

async function run() {
  const first = await launch()
  const original = fs.readFileSync(fixture.source)
  assert.equal(await first.field.inputValue(), '')
  await first.field.fill(notes)
  await first.protectedText.fill('x'.repeat(161))
  assert(await button(first.dialog, 'Save memory').isDisabled())
  await first.protectedText.fill(phrases)
  await first.page.keyboard.press('Escape')
  await button(first.dialog, 'Keep editing').click()
  assert.equal(await first.field.inputValue(), notes)
  assert.deepEqual(records(), [])
  if (process.env.STUDIO_MEMORY_PNG)
    await first.dialog.screenshot({ path: process.env.STUDIO_MEMORY_PNG })
  await button(first.dialog, 'Save memory').click()
  await first.dialog.waitFor({ state: 'detached' })
  await button(first.page, 'Agent options').click()
  assert.equal(await first.launcher.getAttribute('data-active'), 'true')
  assert.equal(records().length, 1)
  const file = path.join(fixture.profile, records()[0])
  assert(!fs.readFileSync(file).includes(Buffer.from(notes)))
  assert(
    await instance.evaluate(
      ({ safeStorage }, bytes) =>
        safeStorage.isEncryptionAvailable() &&
        JSON.parse(safeStorage.decryptString(Buffer.from(bytes))).memory.notes.length > 0,
      [...fs.readFileSync(file)],
    ),
  )
  assert.deepEqual(fs.readFileSync(fixture.source), original)
  assert.equal(fs.existsSync(fixture.staged), false)
  await assert.rejects(
    first.page.evaluate(() => window.studio.projectMemory('expired-id')),
    /no longer open/,
  )
  console.log(
    'PASS bounded input, dirty Escape, sender project ID, encrypted profile, no provider or source changes',
  )
  await instance.close()
  instance = undefined
  const second = await launch()
  assert.equal(await second.field.inputValue(), notes)
  assert.equal(await second.protectedText.inputValue(), phrases)
  await button(second.dialog, 'Clear fields').click()
  assert.equal(records().length, 1)
  await button(second.dialog, 'Clear memory').click()
  await second.dialog.waitFor({ state: 'detached' })
  await button(second.page, 'Agent options').click()
  assert.equal(await second.launcher.getAttribute('data-active'), 'false')
  await second.launcher.click()
  await second.field.waitFor()
  assert.equal(await second.field.inputValue(), '')
  assert.equal(await second.protectedText.inputValue(), '')
  assert.deepEqual(records(), [])
  assert.deepEqual(fs.readFileSync(fixture.source), original)
  console.log(
    'PASS fresh process restored both fields and explicit clear removed the profile entry',
  )
}
run()
  .catch(async (error) => {
    console.error(error)
    if (instance)
      console.error(
        (await (await instance.firstWindow()).locator('dialog[open]').allInnerTexts()).join(' '),
      )
    process.exitCode = 1
  })
  .finally(async () => {
    await instance?.close()
    fixture.cleanup()
  })
