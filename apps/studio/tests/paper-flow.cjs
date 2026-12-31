// Offline renderer checks. Only the bundled sample and a disposable working copy
// are touched. No prompts, credentials or changes to the user's papers.
const { _electron } = require('playwright-core')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { output } = require('../scripts/paths.mjs')
const executablePath =
  process.env.STUDIO_TEST_EXE || path.join(output, 'LaTeX Studio Workspace/LaTeX Studio.exe')
const { work: home, profile, env, cleanup } = require('./setup-fixture.cjs')()
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(test, interval = 80) {
  const deadline = Date.now() + 20000
  for (;;) {
    try {
      if (await test()) return
    } catch (e) {
      // On Windows the stage may still be replacing a file at this poll.
      if (e.code !== 'ENOENT' && e.code !== 'EBUSY') throw e
    }
    if (Date.now() > deadline) throw Error('Timed out waiting for ' + test)
    await wait(interval)
  }
}
async function run() {
  const app = await _electron.launch({
    executablePath,
    // Do not override Electron's nativeTheme with Playwright's default light theme.
    colorScheme: null,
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
  const stats = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].contentView.children.map((v) => ({
        ...v.getBounds(),
        visible: v.getVisible(),
      })),
    )
  const size = async (x, y) => {
    await app.evaluate(
      ({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows()[0].setSize(x, y),
      [x, y],
    )
    await wait(320)
  }
  const view = (visible) => until(async () => (await stats()).some((v) => v.visible === visible))
  const live = () => page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor()
  const tree = page.locator('.body > aside')
  const copies = path.join(profile, 'writing-copies')
  const files = page.locator('#toggle-files')
  try {
    await size(1580, 990)
    await live()
    await tree.waitFor()
    await btn('Agent').click()
    await btn('Open agent').waitFor()
    assert(!fs.existsSync(copies))
    await btn('Open agent').click()
    await view(true)
    assert.equal(await tree.count(), 0, 'Files should temporarily fold in split mode')
    await btn('Close agent').click()
    await view(false)
    await tree.waitFor()
    await btn('Agent').click()
    await view(true)
    await files.click()
    await tree.waitFor()
    await files.click()
    await btn('Close agent').click()
    await view(false)
    assert.equal(await tree.count(), 0, 'An explicit Files choice must persist on close')
    await files.click()
    await btn('Agent').click()
    await view(true)
    await btn('Expand agent').click()
    await until(async () => (await stats()).some((v) => v.visible && v.width > 1300))
    await btn('Restore split').click()
    await size(1010, 710)
    await btn('Show source').waitFor()
    assert((await page.locator('#preview').evaluate((e) => e.clientWidth)) > 500)
    await btn('Project menu').click()
    await btn('Night mode').click()
    const client = app
      .context()
      .pages()
      .find((v) => v.url().startsWith('http://127.0.0.1:'))
    assert(client)
    await until(() => client.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches))
    await btn('Project menu').click()
    await btn('Night mode').click()
    await until(() => client.evaluate(() => !matchMedia('(prefers-color-scheme: dark)').matches))
    const bounds = await page.locator('.paper-native').boundingBox()
    const native = (await stats()).find((v) => v.visible)
    for (const key of ['x', 'y', 'width', 'height'])
      assert(Math.abs(native[key] - bounds[key]) < 2, key + ' in split mode')
    await btn('Close agent').click()
    await view(false)
    await page.keyboard.press('Control+k')
    await view(true)
    await size(1580, 990)
    console.log('PASS: split, Files, expand, restore, resize, toggle')
    const paths = fs.readdirSync(copies, { recursive: true })
    const f = path.join(
      copies,
      paths.find((n) => n.endsWith('main.tex')),
    )
    const g = path.join(
      copies,
      paths.find((n) => n.endsWith('methods.tex')),
    )
    const read = (name) => fs.readFileSync(name, 'utf8').replace(/\r\n/g, '\n')
    const content = read(f),
      other = read(g)
    const original = path.join(profile, 'Wave packet dynamics', 'main.tex')
    const methods = path.join(path.dirname(original), 'sections', 'methods.tex')
    const before = 'Spreading of a Gaussian Wave Packet'
    const editor = page.locator('.cm-content').first()
    const review = page.locator('.paper-review')
    const applied = async (text) => {
      await btn('Undo').waitFor()
      await page.locator('.cm-content', { hasText: text }).first().waitFor()
      await page.locator('.status', { hasText: 'Unsaved changes' }).first().waitFor()
      await live()
      assert.equal(await btn('Preview PDF').count(), 0)
      assert.equal(await btn('Accept changes').count(), 0)
    }
    const assertDisk = () => {
      assert.equal(read(original), content, 'Automatic edits must stay in memory')
      assert.equal(read(methods), other, 'Secondary source must stay untouched on disk')
    }
    const keepDraft = async () => {
      await btn('Keep my draft').click()
      await btn('Dismiss backup notice').click()
      await view(true)
      await review.waitFor({ state: 'hidden' })
      await live()
    }
    // Hash the top half of each rendered page independently. Both the title on
    // page one and the section heading on page two must change and then revert.
    const signature = async (index) => {
      const sheet = page.locator('.ls-pdf-page').nth(index)
      // Page one is already on screen during the timing loop. Never scroll
      // its DOM node during the viewer's atomic swap.
      if (index !== 0) await sheet.scrollIntoViewIfNeeded()
      return sheet.locator('canvas').evaluate((c) => {
        const data = c.getContext('2d').getImageData(0, 0, c.width, c.height / 2).data
        let digest = 0
        for (let i = 0; i < data.length; i += 4) digest = Math.imul(digest ^ data[i], 16777619)
        return digest
      })
    }
    const sheets = async () => {
      const hashes = [await signature(0), await signature(1)]
      await page.locator('.ls-pdf-page').first().scrollIntoViewIfNeeded()
      return hashes
    }
    const originalPages = await sheets()
    assertDisk()
    const started = Date.now()
    fs.writeFileSync(f, content.replace(before, 'Two-file revision'))
    fs.writeFileSync(g, other.replace('Numerical method', 'Numerical simulation'))
    await until(async () => (await signature(0)) !== originalPages[0], 15)
    const elapsed = Date.now() - started
    await applied('Two-file revision')
    const resolved = Date.now() - started
    await until(async () => (await signature(1)) !== originalPages[1])
    assertDisk()
    await size(1060, 680)
    await btn('Show source').waitFor()
    const compactWidth = await page.locator('#preview').evaluate((e) => e.clientWidth)
    await btn('Undo').click()
    await until(() => read(f) === content && read(g) === other)
    await btn('Undo').waitFor({ state: 'hidden' })
    await live()
    assert(await btn('Show source').isVisible(), 'Undo changed the reading layout')
    assert.equal(await page.locator('#preview').evaluate((e) => e.clientWidth), compactWidth)
    await size(1580, 990)
    await btn('Expand PDF').waitFor()
    await until(async () => (await sheets()).every((x, i) => x === originalPages[i]))
    assertDisk()
    console.log(
      'PASS two-file auto-apply, first changed page observed by',
      elapsed,
      'ms, Live observed by',
      resolved,
      'ms, one Undo restored both sources and both pages',
    )

    // A background-only edit must neither jump tabs nor move the current
    // selection. Switch to the changed tab before undoing it.
    await editor.click()
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Shift+End')
    const selection = () => page.evaluate(() => window.getSelection().toString())
    const initial = await selection()
    assert(initial.includes('documentclass'))
    fs.writeFileSync(g, other.replace('Numerical method', 'Background revision'))
    await applied(before)
    assert.match(await page.locator('.tab.current').innerText(), /main/)
    assert.equal(await selection(), initial)
    assert(await editor.evaluate((el) => el === document.activeElement))
    await page.locator('.tab').filter({ hasText: 'methods.tex' }).first().click()
    await page.locator('.cm-content', { hasText: 'Background revision' }).first().waitFor()
    await btn('Undo').click()
    await until(() => read(g) === other)
    await page.locator('.cm-content', { hasText: 'Numerical method' }).first().waitFor()
    await page.locator('.tab').filter({ hasText: 'main.tex' }).first().click()
    await live()
    assertDisk()
    console.log(
      'PASS background-only edits preserve focus, selection and tab, with Undo after switching',
    )

    // Wait until our disposable TeX mirror actually received the first change.
    // Supersede it while the trial is in flight, not just during debounce.
    await page.evaluate(() => {
      const editor = document.querySelector('.cm-content')
      const observer = new MutationObserver(() => {
        if (editor.textContent.includes('Superseded title')) document.body.dataset.sawStale = 'yes'
      })
      observer.observe(editor, { childList: true, characterData: true, subtree: true })
    })
    const broken = content
      .replace(before, 'Do not apply')
      .replace('\\maketitle', '\\maketitle\n\\UnknownStudioTestCommand')
    fs.writeFileSync(f, content.replace(before, 'Superseded title'))
    await until(
      () =>
        fs
          .readdirSync(home)
          .filter((dir) => /^latex-studio-[a-z0-9]{6}$/i.test(dir))
          .some((dir) => {
            const sample = path.join(home, dir, 'main.tex')
            return fs.existsSync(sample) && read(sample).includes('Superseded title')
          }),
      8,
    )
    fs.writeFileSync(f, broken)
    fs.writeFileSync(g, other + '\n% Uncommitted methods note\n')
    await review.filter({ hasText: 'Draft unchanged' }).waitFor()
    await live()
    assert.equal(await page.locator('body').getAttribute('data-saw-stale'), null)
    assert.equal(await btn('Undo').count(), 0)
    assert((await editor.textContent()).includes(before))
    assertDisk()
    await btn('View changes').click()
    await view(false)
    const diff = await page.locator('.paper-diff').innerText()
    assert.match(diff, /UnknownStudioTestCommand/)
    assert.match(diff, /Uncommitted methods note/)
    assert.doesNotMatch(diff, /Superseded title/)
    await btn('Close changes').click()
    await view(true)
    await keepDraft()
    await until(() => read(f) === content && read(g) === other)
    assert.deepEqual(await sheets(), originalPages)
    assertDisk()
    console.log(
      'PASS superseded and broken edits protected buffers, diff, modal guard and verified backup',
    )

    // Simulate an edit while the author is writing. Preserve the agent copy,
    // leaving both the original disk file and the author's unsaved line intact.
    await editor.click()
    await page.keyboard.press('Control+Home')
    fs.writeFileSync(f, content.replace(before, 'Concurrent title'))
    await page.keyboard.insertText('% Author note.\n')
    const author = '% Author note.\n' + content
    await review.filter({ hasText: 'Edited in both places' }).waitFor()
    assert.equal(await btn('Undo').count(), 0)
    assert((await editor.textContent()).includes('% Author note.'))
    assert((await editor.textContent()).includes(before))
    await btn('View changes').click()
    assert.match(await page.locator('.paper-diff').innerText(), /Edited in both places/)
    await btn('Close changes').click()
    await keepDraft()
    await until(() => read(f) === author)
    assertDisk()
    console.log('PASS concurrent author edits are preserved through conflict and backup')

    fs.writeFileSync(f, author.replace(before, 'Applied title'))
    await applied('Applied title')
    const start = Date.now()
    await editor.click()
    await page.keyboard.press('Control+Home')
    await page.keyboard.insertText('% Fresh text.\n')
    const delta = Date.now() - start
    const newest = '% Fresh text.\n' + author.replace(before, 'Applied title')
    await until(() => read(f) === newest)
    await review.waitFor({ state: 'hidden' })
    assertDisk()
    await btn('Close agent').click()
    await view(false)
    await page.keyboard.press('Control+s')
    await until(() => read(original) === newest)
    await live()
    assert.equal(read(methods), other)
    console.log(
      'PASS rapid typing (' + delta + ' ms after auto-apply check), explicit Save and live PDF',
    )
    assert.deepEqual(errors, [])
  } finally {
    await app
      .evaluate(({ BrowserWindow }) => {
        // A failed test may leave unsaved changes only to our disposable sample.
        BrowserWindow.getAllWindows()[0]?.destroy()
      })
      .catch(() => {})
    await Promise.race([app.waitForEvent('close').catch(() => {}), wait(2500)])
    if (processHandle.exitCode === null) await app.close().catch(() => {})
  }
}
run()
  .finally(cleanup)
  .catch((e) => {
    console.error(e.stack.replace(/token=\S+/g, '[hidden]').slice(0, 750))
    process.exitCode = 1
  })
