// Explicitly opt in to one live agent turn on the built-in report template.
// No personal paper is opened, and the provider cannot grant itself commands.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { createHash } = require('node:crypto')
const { _electron } = require('playwright-core')
const { starterFiles } = require('../src/templates.ts')
const { connect, checkEditPrompt } = require('./live-codex.cjs')
const { checkReferences } = require('./check-references.cjs')

const request = 'can you make this into a framework for writing an IEEE style paper with all the fonts and sections built out'
const mode = process.env.STUDIO_LIVE_CODEX
assert(['check', 'send'].includes(mode), 'Use STUDIO_LIVE_CODEX=check for setup or send for one live turn.')
const executablePath = path.resolve(process.env.STUDIO_TEST_EXE)
const shots = path.resolve(process.env.STUDIO_TEST_SHOTS)
fs.mkdirSync(shots, { recursive: true })
const button = (page, name) => page.getByRole('button', { name, exact: true })
async function run() {
  const test = require('./setup-fixture.cjs')()
  const draft = starterFiles('report', 'My paper 2')
  const model = 'gpt-6.3-astra'
  const report = { request, model, effort: 'medium' }
  const settings = {
    defaultModelSelection: { instanceId: 'codex', model, options: [{ id: 'reasoningEffort', value: report.effort }] },
    defaultRuntimeMode: 'auto-accept-edits',
    providerInstances: {
      codex: { driver: 'codex', enabled: true },
      claudeAgent: { driver: 'claudeAgent', enabled: false },
    },
  }
  connect(test, settings)
  const hash = createHash('sha256').update(test.paper).digest('hex')
  const state = path.join(test.profile, 't3', hash, 'userdata')
  test.settingsPath = path.join(state, 'settings.json')
  fs.writeFileSync(test.settingsPath, JSON.stringify(settings))
  for (const folder of draft.folders) fs.mkdirSync(path.join(test.dir, folder), { recursive: true })
  for (const [name, text] of Object.entries(draft.files))
    fs.writeFileSync(path.join(test.dir, name), text, { flag: 'wx' })
  const chart = path.join(path.dirname(executablePath), 'resources/app/dist/flow.png')
  fs.copyFileSync(chart, path.join(test.dir, 'figures/flow.png'))
  const intact = () => Object.entries(draft.files).every(([name, text]) =>
    fs.readFileSync(path.join(test.dir, name), 'utf8') === text)
  let app, db
  try {
    app = await _electron.launch({
      executablePath, args: ['--user-data-dir=' + test.profile, '--disable-background-timer-throttling'],
      env: test.env, timeout: 30000, colorScheme: null,
    })
    const page = await app.firstWindow()
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), test.profile)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1610, 985))
    const live = page.locator('.ls-pdf-state', { hasText: /^Live$/ })
    await live.waitFor({ timeout: 30000 })
    assert.equal(await page.evaluate(async () => (await window.studio.texPackages()).installed), 0)
    await button(page, 'Agent').click()
    const [t3] = await Promise.all([
      app.context().waitForEvent('page', { timeout: 30000 }),
      button(page, 'Open agent').click(),
    ])
    const editor = t3.locator('[contenteditable=true]').first()
    const start = button(t3, 'Start')
    await start.or(editor).first().waitFor({ timeout: 30000 })
    if (await start.isVisible()) {
      await t3.getByText('Codex', { exact: true }).first().waitFor()
      await start.click()
    }
    await editor.waitFor()
    await t3.getByText(/6\.3\s*Astra/i).first().waitFor({ timeout: 30000 })
    const ui = await t3.locator('body').innerText()
    assert(/Auto-accept edits/i.test(ui) && !/Full access/i.test(ui) && /\bMedium\b/i.test(ui), 'Check model/effort and permissions.')
    assert.equal((await editor.innerText()).trim(), '')
    for (const [name, text] of Object.entries(draft.files))
      assert.equal(fs.readFileSync(path.join(test.paper, name), 'utf8'), text)
    assert(intact())
    console.log('Fresh template, empty package cache, model and permissions verified.')
    if (mode === 'check') return
    db = new DatabaseSync(path.join(state, 'statev2.sqlite'), { readOnly: true })
    await editor.click()
    await editor.pressSequentially(request, { delay: 2 })
    assert.equal((await editor.innerText()).trim(), request)
    const sent = Date.now()
    await editor.press('Enter')
    while (Date.now() - sent < 205000) {
      await checkEditPrompt({ db, t3, test, report, sent, intact })
      const status = db.prepare('SELECT status, completed_at FROM orchestration_v2_projection_provider_turns ORDER BY started_at DESC LIMIT 1').get()
      if (status?.completed_at) {
        report.completedMs = Date.parse(status.completed_at) - sent
        report.status = status.status
        break
      }
      if (!report.appliedMs && fs.existsSync(test.staged) && /\\documentclass(?:\[[^\]]*\])?\{IEEEtran\}/.test(fs.readFileSync(test.staged, 'utf8'))) {
        report.appliedMs = Date.now() - sent
        console.log('Class applied after', report.appliedMs, 'ms.')
      }
      await page.waitForTimeout(150)
    }
    report.events = db.prepare("SELECT type, json_extract(payload_json,'$.toolName') tool FROM orchestration_v2_projection_turn_items ORDER BY ordinal").all()
      .map(r => /^t3-code(?:-direct)?\.latex_[a-z]+$/.test(r.tool) ? r.tool : r.type)
    console.log('Completed', report.status, report.completedMs, 'ms', report.events)
    await live.waitFor({ timeout: 25000 })
    await page.waitForTimeout(700)
    await page.screenshot({ path: path.join(shots, 'studio.png') })
    const main = fs.readFileSync(test.staged, 'utf8')
    fs.writeFileSync(path.join(shots, 'main.tex'), main)
    assert.match(main, /\\documentclass(?:\[[^\]]*\])?\{IEEEtran\}/)
    const result = await page.evaluate(async files => {
      const paper = await window.studio.sample()
      const data = await window.studio.build({ id: paper.id, main: 'main.tex', files, mode: 'full' })
      return { ok: data.ok, classLoaded: /Document Class: IEEEtran/i.test(data.log),
        bibliographyLogMention: /IEEEtran\.bst/i.test(data.log), pdf: data.pdf && Array.from(data.pdf),
        error: data.diagnostics.find(x => x.severity === 'error')?.message }
    }, Object.fromEntries(Object.keys(draft.files).map(name => [name, fs.readFileSync(path.join(test.paper, name), 'utf8')])))
    report.full = result.ok
    report.classLoaded = result.classLoaded
    report.bibliographyLogMention = result.bibliographyLogMention
    report.packages = JSON.parse(fs.readFileSync(path.join(test.profile, 'tex-packages/2026/active.json'), 'utf8')).packages.map(([name]) => name)
    assert(result.ok, result.error)
    assert(result.classLoaded && report.packages.includes('ieeetran'))
    assert(intact())
    fs.writeFileSync(path.join(shots, 'paper.pdf'), Buffer.from(result.pdf))
    Object.assign(report, await checkReferences(shots))
    console.log('PASS full build', report.packages)
  } finally {
    db?.close()
    if (mode === 'send') fs.writeFileSync(path.join(shots, 'result.json'), JSON.stringify(report, null, 2))
    await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.destroy()).catch(() => {})
    await app?.close().catch(() => {})
    test.cleanup()
  }
}
run().catch(e => { console.error(e.message); process.exitCode = 1 })
