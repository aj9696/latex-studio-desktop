// Offline upgrade regression. A second Studio session begins with the old session's
// undelivered figure in its private copy. Never run the agent or import a real profile.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { _electron } = require('playwright-core')
const { output } = require('../scripts/paths.mjs')
const executablePath =
  process.env.STUDIO_TEST_EXE || path.join(output, 'LaTeX Studio Workspace/LaTeX Studio.exe')
async function run() {
  const { PaperStage } = await import('../paper/staging.ts')
  const { readProject } = await import('../src/project.ts')
  const { recolorGraph } = await import('../paper/graph-tool.ts')
  const test = require('./setup-fixture.cjs')()
  let app
  try {
    fs.cpSync(path.join(path.dirname(executablePath), 'resources/app/sample'), test.dir, {
      recursive: true,
    })
    const { project } = await readProject(test.dir, true)
    const stage = new PaperStage(path.join(test.profile, 'writing-copies'))
    const { root } = await stage.sync(project)
    assert.equal(root, test.paper)
    const figure = 'figures/packet.pdf'
    const file = path.join(test.dir, figure)
    const before = fs.readFileSync(file)
    const after = process.env.STUDIO_TEST_OLD_FIGURE
      ? fs.readFileSync(process.env.STUDIO_TEST_OLD_FIGURE)
      : await recolorGraph(before, 'green')
    assert(after && !before.equals(after))
    fs.writeFileSync(path.join(root, figure), after)
    app = await _electron.launch({
      executablePath,
      env: test.env,
      args: ['--user-data-dir=' + test.profile, '--disable-background-timer-throttling'],
    })
    const page = await app.firstWindow()
    page.setDefaultTimeout(20000)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1540, 970))
    const live = () => page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor()
    await live()
    await button('Agent').click()
    await button('Open agent').click()
    await page.locator('.accepted', { hasText: 'Figure updated in preview' }).waitFor()
    await live()
    await button('Close agent').click()
    const open = page.getByTitle('Project asset · ' + figure, { exact: true })
    if (!(await open.isVisible()))
      await page.locator('button.row').filter({ hasText: 'figures' }).first().click()
    await open.click()
    const green = async (selector) =>
      await page
        .locator(selector)
        .first()
        .evaluate((c) => {
          const pixels = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
          let count = 0
          for (let i = 0; i < pixels.length; i += 4)
            if (pixels[i + 1] - pixels[i] > 22 && pixels[i + 1] - pixels[i + 2] > 22) count++
          return count
        })
    assert((await green('canvas[aria-label*="packet.pdf"]')) > 500, 'pending asset viewer')
    await button('Close asset preview').click()
    assert((await green('#preview .ls-pdf-page canvas')) > 500, 'pending paper')
    assert.deepEqual(fs.readFileSync(file), before)
    await button('Undo').click()
    await live()
    await page.waitForFunction(() => {
      const c = document.querySelector('#preview .ls-pdf-page canvas')
      if (!c) return false
      const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
      let cyan = 0,
        green = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 2] - data[i] > 22 && data[i + 2] >= data[i + 1]) cyan++
        if (data[i + 1] - data[i] > 22 && data[i + 1] - data[i + 2] > 22) green++
      }
      return cyan > 1000 && green < cyan * 0.01
    })
    await live()
    assert.deepEqual(fs.readFileSync(file), before)
    console.log(
      'PASS existing pending PDF, figure viewer, paper preview, unchanged disk and Undo without a new request',
    )
  } finally {
    if (app) {
      await app
        .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.destroy())
        .catch(() => {})
      await app.close().catch(() => {})
    }
    test.cleanup()
  }
}
run().catch((e) => {
  console.error(e.message.slice(0, 320))
  process.exitCode = 1
})
