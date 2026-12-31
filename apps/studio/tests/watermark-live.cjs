// Run with STUDIO_LIVE_CODEX=check to verify startup only, or =send for ONE billable turn.
// Starts the normal T3 client and server with a temporary Studio profile, the packaged
// sample and the installed Codex CLI. Never read credentials or copy a live Studio profile.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { _electron } = require('playwright-core')
const { output } = require('../scripts/paths.mjs')
const request = 'go ahead and add a footer that says confidential and a watermark'
const model = 'gpt-6.3-astra'
const mode = process.env.STUDIO_LIVE_CODEX
const executablePath = path.resolve(
  process.env.STUDIO_TEST_EXE || path.join(output, 'LaTeX Studio Workspace/LaTeX Studio.exe'),
)
const shots = path.resolve(
  process.env.STUDIO_TEST_SHOTS || path.join(output, '../test-output'),
  'live-watermark',
)
const digest = (x) => crypto.createHash('sha256').update(x).digest('hex')
const check = (ok, explanation) => {
  if (!ok) throw new Failure(explanation)
}
class Failure extends Error {}
let phase = 'startup'
const report = { model, reasoning: 'low', request, permission: 'auto-accept-edits' }
const log = (text) => console.log(text)
const button = (view, name) => view.getByRole('button', { name, exact: true })

function freshProfile() {
  const test = require('./setup-fixture.cjs')()
  const settingsPath = path.join(
    test.profile,
    't3',
    digest(test.paper),
    'userdata',
    'settings.json',
  )
  const settings = {
    defaultModelSelection: {
      instanceId: 'codex',
      model,
      options: [{ id: 'reasoningEffort', value: 'low' }],
    },
    defaultRuntimeMode: report.permission,
    providerInstances: {
      codex: { driver: 'codex', enabled: true },
      claudeAgent: { driver: 'claudeAgent', enabled: false },
    },
  }
  require('./live-codex.cjs').connect(test, settings)
  fs.writeFileSync(settingsPath, JSON.stringify(settings))
  return { ...test, settingsPath }
}

async function boot(test) {
  const app = await _electron.launch({
    executablePath,
    args: ['--user-data-dir=' + test.profile, '--disable-background-timer-throttling'],
    env: test.env,
    timeout: 30000,
    colorScheme: null,
  })
  test.app = app
  const page = await app.firstWindow()
  page.setDefaultTimeout(18000)
  const profile = await app.evaluate(({ app, BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setSize(1640, 980)
    win.focus()
    return app.getPath('userData')
  })
  check(path.resolve(profile) === test.profile, 'The test profile was not active.')
  phase = 'first live PDF'
  const live = () =>
    page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 30000 })
  await live()
  const sample = path.join(path.dirname(executablePath), 'resources/app/sample')
  const root = fs.readFileSync(path.join(sample, 'main.tex'), 'utf8')
  check(
    root.includes('Spreading of a Gaussian Wave Packet') &&
      fs.readFileSync(test.source, 'utf8') === root,
    'Unexpected initial paper.',
  )
  phase = 'native agent'
  await button(page, 'Agent').click()
  const [t3] = await Promise.all([
    app.context().waitForEvent('page', { timeout: 30000 }),
    button(page, 'Open agent').click(),
  ])
  t3.setDefaultTimeout(18000)
  const editor = t3.locator('[contenteditable=true]').first()
  phase = 'Codex onboarding'
  const start = button(t3, 'Start')
  await start.or(editor).first().waitFor({ timeout: 30000 })
  if (await start.isVisible()) {
    await t3.getByText('Codex', { exact: true }).first().waitFor()
    await start.click()
  }
  await editor.waitFor()
  phase = 'model and permissions'
  const expected = /6\.3\s*Astra/i
  await t3
    .getByText(expected)
    .first()
    .waitFor({ timeout: 20000 })
    .catch(() => {})
  const ui = await t3.locator('body').innerText()
  const auto = /Auto-accept edits/i.test(ui)
  const selected = expected.test(ui)
  const low = /\bLow\b/.test(ui)
  log('Codex model selected: ' + selected + ' • Low: ' + low + ' • Auto-accept edits: ' + auto)
  check(selected && low, 'Expected Astra Low was not selected. No request sent.')
  check(!/Full access/i.test(ui), 'Unsafe permission mode. No request sent.')
  const state = JSON.parse(fs.readFileSync(test.settingsPath, 'utf8'))
  check(
    state.defaultRuntimeMode === 'auto-accept-edits',
    'The permission setting changed. No request sent.',
  )
  check((await editor.innerText()).trim() === '', 'Unexpected nonempty conversation.')
  const sampleFiles = fs
    .readdirSync(sample, { recursive: true, withFileTypes: true })
    .filter((x) => x.isFile())
  const original = new Map()
  for (const f of sampleFiles) {
    const src = path.join(f.parentPath, f.name)
    const file = path.relative(sample, src)
    const staged = path.join(test.paper, file)
    check(
      fs.existsSync(staged) && fs.readFileSync(staged).equals(fs.readFileSync(src)),
      'Staged files differ from the packaged sample.',
    )
    original.set(file, fs.readFileSync(src))
  }
  await live()
  check((await page.locator('.ls-pdf-page').count()) === 2, 'Expected the two-page sample.')
  return { page, t3, editor, live, original }
}

// Keep the pixel baseline in Studio's renderer. Compare a rendered page rather than
// timing a toast, text layer, source change or first byte of a PDF.
async function baseline(page) {
  const c = page.locator('.ls-pdf-page').first().locator('canvas')
  await c.waitFor()
  return c.evaluateHandle((canvas) => ({
    canvas,
    pixels: canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data,
  }))
}

async function changedFrame(page, before) {
  const handle = await page.waitForFunction(
    ({ canvas, pixels }) => {
      const c = document.querySelector('.ls-pdf-page canvas')
      if (!c || c === canvas || c.width !== canvas.width || c.height !== canvas.height) return false
      const r = c.getBoundingClientRect()
      if (!r.width || !r.height || r.bottom <= 0 || r.top >= innerHeight) return false
      const current = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
      let changed = 0
      for (let i = 0; i < pixels.length; i += 4) {
        if (Math.abs(pixels[i] - current[i]) > 4 && ++changed > 120) break
      }
      if (changed <= 120) return false
      return new Promise((resolve) =>
        requestAnimationFrame(() => resolve(c.isConnected && Date.now())),
      )
    },
    before,
    { polling: 'raf', timeout: 135000 },
  )
  const when = await handle.jsonValue()
  await handle.dispose()
  return when
}

async function verifyPdf(file, marked) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: new Uint8Array(fs.readFileSync(file)), useSystemFonts: true })
  const pages = []
  try {
    const pdf = await task.promise
    check(pdf.numPages === 2, 'Unexpected page count.')
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n)
      const content = await page.getTextContent()
      const height = page.view[3] - page.view[1]
      const items = content.items.filter((i) => i.str?.trim())
      const bottom = (i) => i.transform[5] < height * 0.115
      const text = (xs) =>
        xs
          .map((i) => i.str)
          .join('')
          .replace(/\s/g, '')
          .toLowerCase()
      const footer = text(items.filter(bottom))
      const watermark = text(
        items.filter(
          (i) =>
            !bottom(i) ||
            Math.abs(i.transform[1]) > 1 ||
            Math.hypot(...i.transform.slice(0, 2)) > 23,
        ),
      )
      const data = {
        page: n,
        footer: footer.includes('confidential'),
        watermark: /confidential|draft|watermark/.test(watermark),
        number: items.some((i) => bottom(i) && i.str.trim() === String(n)),
      }
      pages.push(data)
      log('PDF ' + (marked ? 'marked' : 'undo') + ' ' + JSON.stringify(data))
    }
  } finally {
    await task.destroy()
  }
  return pages
}

// Read just timestamps, statuses and event classes from this disposable profile.
// Never copy chat output, environment or authentication information into evidence.
function inspectTurn(db, sent) {
  const turn = db
    .prepare(
      'SELECT status, completed_at FROM orchestration_v2_projection_provider_turns ORDER BY started_at DESC LIMIT 1',
    )
    .get()
  if (!turn?.completed_at) return false
  const rows = db
    .prepare(
      "SELECT type,json_extract(payload_json,'$.startedAt') started,json_extract(payload_json,'$.toolName') tool,updated_at FROM orchestration_v2_projection_turn_items ORDER BY ordinal",
    )
    .all()
  report.events = rows.map((r) => ({
    type: r.type,
    tool: /^t3-code(?:-direct)?\.latex_[a-z]+$/.test(r.tool) ? r.tool : undefined,
    startedMs: r.started ? Date.parse(r.started) - sent : null,
    endedMs: Date.parse(r.updated_at) - sent,
  }))
  report.turnStatus = turn.status
  report.completedMs = Date.parse(turn.completed_at) - sent
  log(
    'Turn status ' +
      turn.status +
      ' at ' +
      report.completedMs +
      ' ms. Commands ' +
      rows.filter((r) => r.type === 'command_execution').length,
  )
  return true
}

async function run(test, { page, t3, editor, live, original }) {
  phase = 'verify isolated worktree'
  const initial = fs.readFileSync(test.staged, 'utf8')
  const originalText = initial.replaceAll('\r\n', '\n')
  const changed = () => {
    try {
      const contents = fs.readFileSync(test.staged, 'utf8').replaceAll('\r\n', '\n')
      return Boolean(contents.length && contents !== originalText)
    } catch {
      return false
    }
  }
  const paperIntact = () =>
    [...original].every(([file, data]) => fs.readFileSync(path.join(test.dir, file)).equals(data))
  check(paperIntact(), 'Sample was changed before Send.')
  await editor.click()
  await editor.pressSequentially(request, { delay: 2 })
  check((await editor.innerText()).trim() === request, 'Prompt mismatch. Nothing sent.')
  const ui = await t3.locator('body').innerText()
  check(
    /Auto-accept edits/i.test(ui) &&
      !/Full access/i.test(ui) &&
      /6\.3\s*Astra/i.test(ui) &&
      /\bLow\b/.test(ui),
    'Unable to confirm model or restricted permissions. Nothing sent.',
  )
  const before = await baseline(page)
  const dbFile = path.join(path.dirname(test.settingsPath), 'statev2.sqlite')
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(dbFile, { readOnly: true })
  let sent, poll
  const writeReport = () =>
    fs.writeFileSync(path.join(shots, 'result.json'), JSON.stringify(report, null, 2) + '\n')
  try {
    const undo = button(page, 'Undo')
    check(!(await undo.count()) && !changed(), 'Unexpected previous edit.')
    phase = 'dispatch'
    const observe = () => {
      if (report.writeMs === undefined && changed()) {
        report.writeMs = Date.now() - sent
        log('Working copy write observed ' + report.writeMs + ' ms after Send')
      }
    }
    poll = setInterval(observe, 10)
    sent = Date.now()
    await editor.press('Enter')
    log('One prompt submitted. Waiting for the live page.')
    phase = 'first rendered change'
    const response = (async () => {
      while (Date.now() - sent < 135000) {
        if (inspectTurn(db, sent)) return
        await require('./live-codex.cjs').checkEditPrompt({
          db,
          t3,
          test,
          report,
          sent,
          intact: paperIntact,
        })
        await page.waitForTimeout(100)
      }
      throw new Failure('Timed out waiting for provider completion.')
    })()
    // A failed provider turn can finish without a PDF. Allow the local preview
    // ten more seconds in case the final write is still being verified.
    const noEdit = response.then(async () => {
      await page.waitForTimeout(10000)
      throw new Failure('The turn ended without a changed first page.')
    })
    report.visibleMs = (await Promise.race([changedFrame(page, before), noEdit])) - sent
    report.underFiveSeconds = report.visibleMs < 5000
    log('First visible PDF change ' + report.visibleMs + ' ms after Send')
    phase = 'full reference resolution'
    await undo.waitFor()
    await live()
    report.liveMs = Date.now() - sent
    log('Live observed ' + report.liveMs + ' ms after Send')
    phase = 'turn completion'
    await response
    observe()
    clearInterval(poll)
    check(report.writeMs !== undefined, 'Missing staged write.')
    await live()
    check(paperIntact(), 'Agent edits were written to disk.')
    phase = 'export'
    const exported = async (label) => {
      const target = path.join(shots, label + '.pdf')
      await test.app.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath })
      }, target)
      await button(page, 'Export PDF').click()
      await page
        .locator('.message')
        .filter({ hasText: label + '.pdf' })
        .first()
        .waitFor()
      await page.locator('#preview').screenshot({ path: path.join(shots, label + '.png') })
      return verifyPdf(target, label === 'marked')
    }
    report.marked = await exported('marked')
    phase = 'Undo'
    await undo.click()
    await undo.waitFor({ state: 'hidden' })
    await live()
    for (let i = 0; i < 80 && changed(); i++) await page.waitForTimeout(80)
    check(!changed() && paperIntact(), 'Undo did not restore the original paper.')
    report.restored = await exported('restored')
    check(
      report.marked.every((p) => p.footer && p.watermark && p.number),
      'Expected a confidential footer, watermark and page number on BOTH pages.',
    )
    check(
      report.restored.every((p) => !p.footer && !p.watermark && p.number),
      'Undo did not restore both pages.',
    )
    check(report.turnStatus === 'completed', 'The live provider did not complete successfully.')
    report.verified = true
    log(
      'PASS real Codex footer, watermark, export and Undo. Under 5 seconds: ' +
        report.underFiveSeconds,
    )
  } finally {
    clearInterval(poll)
    if (sent) writeReport()
    db.close()
  }
}

async function main() {
  check(
    mode === 'check' || mode === 'send',
    'Opt in with STUDIO_LIVE_CODEX=check for setup or send for one live Codex request.',
  )
  const test = freshProfile()
  try {
    const session = await boot(test)
    if (mode === 'send') {
      fs.mkdirSync(shots, { recursive: true })
      await run(test, session)
    } else log('PASS dry run. No request sent.')
  } finally {
    if (test.app) {
      await test.app
        .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.destroy())
        .catch(() => {})
      await test.app.close().catch(() => {})
    }
    try {
      test.cleanup()
    } catch {
      log('Temporary test profile cleanup incomplete.')
    }
  }
}

main().catch((error) => {
  console.error(
    'Failed at ' +
      phase +
      '. ' +
      (error instanceof Failure ? error.message : 'No private error details printed.'),
  )
  process.exitCode = 1
})
