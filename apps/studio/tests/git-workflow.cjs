// A private Electron profile, real Git, and an offline provider. No personal files or Git config.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { _electron } = require('playwright-core')
const { output } = require('../scripts/paths.mjs')
const executablePath =
  process.env.STUDIO_TEST_EXE || path.join(output, 'LaTeX Studio Workspace', 'LaTeX Studio.exe')
const t = require('./setup-fixture.cjs')()
const shots = process.env.STUDIO_TEST_SHOTS
const read = () => fs.readFileSync(t.source, 'utf8')
let app
let page
async function shot(name) {
  if (!shots || !page || page.isClosed()) return
  fs.mkdirSync(shots, { recursive: true })
  await page.screenshot({ path: path.join(shots, 'git-' + name + '.png') })
}
async function run() {
  app = await _electron.launch({
    executablePath,
    env: t.env,
    args: ['--user-data-dir=' + t.profile, '--disable-background-timer-throttling'],
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(10000)
  assert.equal(
    await app.evaluate(({ app, BrowserWindow, dialog }, root) => {
      BrowserWindow.getAllWindows()[0].setSize(1366, 820)
      let commits = 0
      dialog.showMessageBoxSync = (_win, question) => {
        if (!question.detail.includes(root) || question.defaultId !== 1)
          throw Error('Refusing operation outside the disposable project')
        if (question.message === 'Start local history?') return 0
        if (question.message === 'Commit locally to main?') return commits++ === 0 ? 1 : 0
        throw Error('Unexpected native dialog')
      }
      return app.getPath('userData')
    }, t.dir),
    t.profile,
  )
  await page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 30000 })
  const panel = page.locator('dialog.vc[open]')
  const button = (name) => panel.getByRole('button', { name, exact: true })
  const status = (text) => panel.getByRole('status').filter({ hasText: text }).waitFor()
  const subject = panel.getByLabel('Commit message', { exact: true })
  const commit = () => panel.getByRole('button', { name: /Review local commit/ }).click()
  const author = async () => {
    await panel.getByLabel('Author name').fill('Fixture Writer')
    await panel.getByLabel('Author email').fill('writer@example.invalid')
  }
  const edit = async (text) => {
    await page.locator('#source .cm-content').focus()
    await page.keyboard.press('Control+Home')
    await page.keyboard.insertText('% ' + text + '\n')
    await page.keyboard.press('Control+Shift+g')
    await button('Save & refresh').waitFor()
    await panel.locator('fieldset:enabled').waitFor()
  }
  await page.getByRole('button', { name: 'Project menu' }).click()
  await page.getByRole('button', { name: /Git changes/ }).click()
  await button('Start local history').waitFor()
  await shot('start')
  await button('Start local history').click()
  await status('Local history started')
  await button('Select all').click()
  assert.match(await subject.inputValue(), /^Add /)
  await subject.fill('Save the first version of the paper')
  await author()
  await commit()
  await status('Canceled')
  assert.equal(await subject.inputValue(), 'Save the first version of the paper')
  assert(!fs.existsSync(path.join(t.dir, '.git', 'refs', 'heads', 'main')))
  await commit()
  await status('Committed')
  await panel.locator('.vc-empty').waitFor()
  await shot('clean')
  await page.keyboard.press('Escape')
  console.log(
    'PASS menu, local init, explicit selection, review cancellation, initial commit and clean state',
  )
  const initial = read()
  await edit('Include interference terms in the next derivation.')
  assert.equal(read(), initial)
  await shot('unsaved')
  await button('Save & refresh').click()
  await status('Saved.')
  assert.match(read(), /Include interference/)
  await panel.getByRole('checkbox', { name: /main.tex/ }).check()
  assert.equal(await subject.inputValue(), 'Update main.tex')
  await subject.fill('Clarify the interference term in the derivation')
  await author()
  await button('Refresh').click()
  await panel.locator('fieldset:enabled').waitFor()
  assert.equal(await subject.inputValue(), 'Clarify the interference term in the derivation')
  await button('View diff for main.tex').click()
  await panel.locator('.vc-lines .added', { hasText: 'Include interference' }).waitFor()
  await shot('review')
  await button('Open Agent').click()
  await panel.waitFor({ state: 'hidden' })
  const agent = page.locator('header [aria-label="Agent"][aria-expanded="true"]')
  await agent.waitFor()
  await agent.click()
  await page.keyboard.press('Control+Shift+g')
  await subject.waitFor()
  assert.equal(await subject.inputValue(), 'Clarify the interference term in the derivation')
  assert.equal(await panel.getByLabel('Author name').inputValue(), 'Fixture Writer')
  assert.equal(await panel.getByLabel('Author email').inputValue(), 'writer@example.invalid')
  assert(await panel.getByRole('checkbox', { name: /main.tex/ }).isChecked())
  console.log('PASS Open Agent preserves the in-progress review on return')
  const selected = read()
  const head = () => fs.readFileSync(path.join(t.dir, '.git', 'refs', 'heads', 'main'), 'utf8')
  const first = head()
  fs.writeFileSync(t.source, '% changed during review\n' + selected)
  await commit()
  await status('Files changed')
  assert.equal(head(), first)
  assert.match(read(), /changed during review/)
  fs.writeFileSync(t.source, selected)
  await button('Refresh').click()
  await panel.locator('fieldset:enabled').waitFor()
  await commit()
  await status('Committed')
  assert.notEqual(head(), first)
  await panel.locator('.vc-empty').waitFor()
  await page.keyboard.press('Escape')
  console.log(
    'PASS save, refresh preserving draft, local suggestion, diff, stale guard, reviewed second commit',
  )
  await page.getByRole('button', { name: 'Project menu' }).click()
  await page.getByRole('button', { name: 'Night mode' }).click()
  const saved = read()
  await edit('Unsaved local edit')
  fs.writeFileSync(t.source, '% external edit\n' + saved)
  assert(await panel.evaluate((dialog) => dialog.contains(document.activeElement)))
  await page.keyboard.press('Control+s')
  await status('changed outside Studio')
  assert.equal(read(), '% external edit\n' + saved)
  await shot('collision')
  await button('View diff for main.tex').click()
  await panel.locator('.vc-lines .added', { hasText: 'external edit' }).waitFor()
  assert.doesNotMatch(await panel.locator('.vc-lines').innerText(), /Unsaved local edit/)
  await shot('night')
  await panel.getByRole('checkbox', { name: /main.tex/ }).check()
  await subject.fill('Draft message for the next revision')
  await button('Open Agent').click()
  await agent.waitFor()
  fs.writeFileSync(t.source, '% newer external edit\n' + saved)
  await agent.click()
  await page.keyboard.press('Control+Shift+g')
  await status('Files changed while you were away')
  assert.equal(await subject.inputValue(), 'Draft message for the next revision')
  assert(!(await panel.getByRole('checkbox', { name: /main.tex/ }).isChecked()))
  assert.equal(read(), '% newer external edit\n' + saved)
  await page.keyboard.press('Escape')
  await page.locator('#source .cm-content:focus').waitFor()
  assert.match(await page.locator('#source .cm-content').innerText(), /Unsaved local edit/)
  console.log('PASS external edit collision preserved both versions and editor focus')
}
run()
  .catch(async (e) => {
    await shot('failure').catch(() => {})
    console.error(e)
    if (page)
      console.error(
        await page
          .locator('dialog.vc')
          .allTextContents()
          .catch(() => []),
      )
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
