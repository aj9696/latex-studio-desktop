// Uses a private desktop profile, mock folder chooser and disposable documents only.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { _electron } = require('playwright-core')
const { output } = require('../scripts/paths.mjs')
const executablePath =
  process.env.STUDIO_TEST_EXE || path.join(output, 'LaTeX Studio Workspace', 'LaTeX Studio.exe')
const t = require('./setup-fixture.cjs')()
const read = (file = t.source) => fs.readFileSync(file, 'utf8')
const destination = path.join(t.work, 'My trial')
let app
let page
async function shot(name) {
  const dir = process.env.STUDIO_TEST_SHOTS
  if (!dir) return
  fs.mkdirSync(dir, { recursive: true })
  await page.screenshot({ path: path.join(dir, 'save-' + name + '.png') })
}
async function open() {
  app = await _electron.launch({
    executablePath,
    env: t.env,
    args: ['--user-data-dir=' + t.profile, '--disable-background-timer-throttling'],
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  const actual = await app.evaluate(({ app, BrowserWindow, dialog }, folder) => {
    app.setPath('documents', folder)
    BrowserWindow.getAllWindows()[0].setSize(1366, 820)
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] })
    dialog.showMessageBoxSync = () => {
      throw Error('Unexpected native confirmation')
    }
    return app.getPath('userData')
  }, t.work)
  assert.equal(actual, t.profile)
  await page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 30000 })
}
const press = (key) => page.keyboard.press(key)
const editor = () => page.locator('#source .cm-content')
const modal = () => page.locator('dialog.save-changes[open]')
const answer = (name) => modal().getByRole('button', { name, exact: true }).click()
const active = () => page.evaluate(() => document.activeElement?.textContent)
async function edit(marker) {
  await editor().focus()
  await press('Control+Home')
  await page.keyboard.insertText('% ' + marker + '\n')
  await page.locator('#source .status', { hasText: 'Unsaved changes' }).waitFor()
}
async function close() {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await modal().waitFor()
}
async function finish(choice) {
  await Promise.all([app.waitForEvent('close', { timeout: 20000 }), answer(choice)])
  app = undefined
}
async function run() {
  await open()
  const original = read()
  await edit('first draft')
  await press('Control+o')
  await modal().waitFor()
  assert.equal(await active(), 'Save and continue')
  assert.match(await modal().innerText(), /main.tex/)
  await shot('light')
  await press('Tab')
  assert.equal(await active(), 'Discard changes')
  await press('Shift+Tab')
  assert.equal(await active(), 'Save and continue')
  await page.keyboard.type('must not type')
  for (const key of ['Control+s', 'Control+o', 'Control+n', 'Control+k']) await press(key)
  assert.equal(await page.locator('dialog[open]').count(), 1)
  assert.equal(read(), original)
  await press('Escape')
  await modal().waitFor({ state: 'hidden' })
  await page.locator('#source .cm-content:focus').waitFor()
  assert.doesNotMatch(await editor().innerText(), /must not type/)
  assert.match(await editor().innerText(), /first draft/)
  console.log('PASS focus, modal tab loop, commands, Escape and unchanged paper')

  await press('Control+n')
  const create = page.getByRole('dialog', { name: 'New project', exact: true })
  await create.locator('#paper-name').fill('My trial')
  assert.equal(await create.locator('#paper-location').inputValue(), t.work)
  await create.getByRole('button', { name: 'Create project', exact: true }).click()
  await modal().waitFor()
  await answer('Cancel')
  await modal().waitFor({ state: 'hidden' })
  await create.locator('#paper-name:focus').waitFor()
  assert.equal(await create.locator('#paper-name').inputValue(), 'My trial')
  assert(!fs.existsSync(destination))
  await press('Escape')
  await create.waitFor({ state: 'hidden' })
  console.log('PASS cancel preserves nested New project form and input focus')

  await page.getByRole('button', { name: 'Project menu' }).click()
  await page.getByRole('button', { name: 'Night mode' }).click()
  await page.locator('.tab').filter({ hasText: 'methods.tex' }).first().click()
  await edit('second draft')
  await close()
  assert.equal(await active(), 'Save and close')
  assert.equal(await modal().locator('li').count(), 2)
  await shot('night')
  await close()
  assert.equal(await modal().count(), 1)
  await press('Escape')
  await modal().waitFor({ state: 'hidden' })
  await page.locator('#source .cm-content:focus').waitFor()

  fs.writeFileSync(t.source, '% external\n' + original)
  await close()
  await answer('Save and close')
  await modal().getByRole('alert').waitFor()
  assert.match(await modal().getByRole('alert').innerText(), /changed outside Studio/)
  await shot('collision')
  assert.equal(read(), '% external\n' + original)
  const methods = path.join(t.dir, 'sections', 'methods.tex')
  assert(!read(methods).includes('second draft'))
  await answer('Go back')
  await modal().waitFor({ state: 'hidden' })
  assert.match(await editor().innerText(), /second draft/)
  fs.writeFileSync(t.source, original)
  await close()
  await finish('Save and close')
  assert(read().includes('first draft'))
  assert(read(methods).includes('second draft'))
  console.log('PASS repeated close, night, collision preservation and multi-file save on exit')

  await open()
  const both = read()
  await edit('discard later')
  await press('Control+o')
  await answer('Discard changes')
  await modal().waitFor({ state: 'hidden' })
  await page.locator('#source .cm-content:focus').waitFor()
  assert.match(await editor().innerText(), /discard later/)
  assert.equal(read(), both)
  await press('Control+n')
  const form = page.getByRole('dialog', { name: 'New project', exact: true })
  await form.locator('#paper-name').fill('My trial')
  assert.equal(await form.locator('#paper-location').inputValue(), t.work)
  await form.getByRole('button', { name: 'Create project', exact: true }).click()
  await modal().waitFor()
  await press('Enter')
  await form.waitFor({ state: 'hidden' })
  assert.match(read(), /discard later/)
  const created = path.join(destination, 'main.tex')
  await edit('quiet save')
  await page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 30000 })
  await press('Control+s')
  await page.locator('#source .status', { hasText: /^\s*Saved/ }).waitFor()
  assert.equal(await page.getByText('All changes saved.', { exact: true }).count(), 0)
  const initial = read(created)
  assert.match(initial, /quiet save/)
  await edit('should be discarded')
  await close()
  // Simulate a late dirty notification between the displayed question and
  // clicking Discard. The main process must insist on another decision.
  await page.evaluate(() => {
    window.studio.onRequestClose(() => { document.body.dataset.askedAgain = 'true' })
    window.studio.dirty(true)
  })
  await answer('Discard changes')
  await page.locator('body[data-asked-again=true]').waitFor()
  await modal().waitFor()
  assert.equal(read(created), initial)
  await finish('Discard changes')
  assert.equal(read(created), initial)
  console.log(
    'PASS cancelled switch preserves draft, Enter saves, Ctrl+S stays quiet and late edits require a new decision',
  )
}
run()
  .catch(async (e) => {
    if (page && !page.isClosed()) await shot('failure').catch(() => {})
    console.error(e)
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
