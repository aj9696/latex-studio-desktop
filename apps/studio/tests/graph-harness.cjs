const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { _electron } = require('playwright-core')
const { output } = require('../scripts/paths.mjs')
const requests = {
  green: 'change color of the graph to green. just the lines and shading',
  red: 'change figure color and shading to red',
}
const graph = path.join('figures', 'packet.pdf')
let offline
let shots
let report
const executablePath = path.resolve(
  process.env.STUDIO_TEST_EXE || path.join(output, 'LaTeX Studio Workspace/LaTeX Studio.exe'),
)
const digest = (x) => crypto.createHash('sha256').update(x).digest('hex')
const check = (ok, explanation) => {
  if (!ok) throw new Failure(explanation)
}
class Failure extends Error {}
let phase = 'startup'
const log = (text) => console.log(text)
const button = (view, name) => view.getByRole('button', { name, exact: true })

// Full access is exercised only by the local stdio fixture. Neither of the
// live entry points can select the red scenario or use that permission.
function correctPermission(ui) {
  const full = /Full access/i.test(ui)
  const auto = /Auto-accept edits/i.test(ui)
  return offline && report.color === 'red' ? full && !auto : auto && !full
}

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
      model: report.model,
      options: offline ? [] : [{ id: 'reasoningEffort', value: 'low' }],
    },
    defaultRuntimeMode: report.permission,
    providerInstances: {
      codex: { driver: 'codex', enabled: true },
      claudeAgent: { driver: 'claudeAgent', enabled: false },
    },
  }
  if (offline) {
    const shim = path.join(test.work, 'codex.cmd')
    fs.writeFileSync(
      shim,
      [
        '@echo off',
        'if "%~1"=="--version" (echo codex-cli 0.210.0 & exit /b 0)',
        '"' +
          process.execPath +
          '" "' +
          path.join(__dirname, 'graph-fixture.cjs') +
          '" "' +
          test.work +
          '" ' +
          report.color +
          (report.fallback ? ' fallback' : ''),
        '',
      ].join('\r\n'),
      { flag: 'wx' },
    )
    settings.providerInstances.codex.config = { binaryPath: shim, homePath: test.env.CODEX_HOME }
    test.env.PATH = test.work + ';' + test.env.PATH
  }
  if (!offline) require('./live-codex.cjs').connect(test, settings)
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
  const expected = offline ? /Offline style/i : /6\.3\s*Astra/i
  await t3
    .getByText(expected)
    .first()
    .waitFor({ timeout: 20000 })
    .catch(() => {})
  const ui = await t3.locator('body').innerText()
  const permission = correctPermission(ui)
  const selected = expected.test(ui)
  const low = offline || /\bLow\b/.test(ui)
  log('Expected model selected: ' + selected + ', ' + report.permission + ': ' + permission)
  check(selected && low && permission, 'Unexpected model or permission selection. No request sent.')
  if (offline) {
    const calls = fs.readFileSync(path.join(test.work, 'style.log'), 'utf8')
    check(calls.includes('initialize') && calls.includes('model/list'), 'Missing local mock.')
  }
  const state = JSON.parse(fs.readFileSync(test.settingsPath, 'utf8'))
  check(
    state.defaultRuntimeMode === report.permission &&
      (offline || state.defaultRuntimeMode === 'auto-accept-edits'),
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
  return { page, t3, editor, live, original, expected }
}

// Count pixels on the visible part of the first page, within the plot. The
// original gradients are cyan. Require dark target strokes AND lighter target
// shading, and recheck connection at the next animation frame.
async function painted(page, edited, timeout = 15000) {
  const handle = await page.waitForFunction(
    ({ edited, color }) => {
      const canvas = document.querySelector('#preview .ls-pdf-page canvas')
      const viewport = canvas?.closest('.ls-pdf-viewport')
      if (!canvas?.width || !canvas.height || !viewport) return false
      const v = viewport.getBoundingClientRect()
      const c = canvas.getBoundingClientRect()
      if (!c.width || !c.height) return false
      const x0 = Math.ceil(canvas.width * Math.max(0.14, (Math.max(0, v.left) - c.left) / c.width))
      const x1 = Math.floor(
        canvas.width * Math.min(0.84, (Math.min(innerWidth, v.right) - c.left) / c.width),
      )
      const y0 = Math.ceil(canvas.height * Math.max(0.45, (Math.max(0, v.top) - c.top) / c.height))
      const y1 = Math.floor(
        canvas.height * Math.min(0.72, (Math.min(innerHeight, v.bottom) - c.top) / c.height),
      )
      if (x1 <= x0 || y1 <= y0) return false
      const pixels = canvas.getContext('2d').getImageData(x0, y0, x1 - x0, y1 - y0).data
      let cyan = 0,
        line = 0,
        shade = 0
      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i],
          g = pixels[i + 1],
          b = pixels[i + 2]
        if (g - r > 14 && b - r > 14 && b >= g - 2) cyan++
        const dominant = color === 'red' ? r : g
        const difference = dominant - Math.max(color === 'red' ? g : r, b)
        if (difference > 18 && dominant < 204) line++
        if (difference > 12 && dominant >= 204) shade++
      }
      // A few antialiased pixels on the axes can also look red or teal.
      // Require both tones and at least 99% target color among detected hues.
      if (
        edited
          ? line < 300 || shade < 1000 || cyan * 100 > line + shade
          : cyan < 1000 || line + shade > (color === 'red' ? cyan / 100 : 10)
      )
        return false
      return new Promise((resolve) =>
        requestAnimationFrame(() =>
          resolve(canvas.isConnected && { when: Date.now(), cyan, line, shade }),
        ),
      )
    },
    { edited, color: report.color },
    { polling: 'raf', timeout },
  )
  const metrics = await handle.jsonValue()
  await handle.dispose()
  return metrics
}

// Independent check of the exported files. Compare every page's text and
// raster. Only the graph's colored regions should change in this sample.
async function render(file) {
  const { createCanvas } = require('@napi-rs/canvas')
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({
    data: new Uint8Array(fs.readFileSync(file)),
    useSystemFonts: true,
    isEvalSupported: false,
    stopAtErrors: true,
  })
  try {
    const pdf = await task.promise
    check(pdf.numPages === 2, 'Expected two exported pages.')
    const pages = []
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n)
      const text = (await page.getTextContent()).items.map((i) => i.str).join('')
      const viewport = page.getViewport({ scale: 1 })
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
      const ctx = canvas.getContext('2d')
      await page.render({ canvasContext: ctx, viewport }).promise
      const { width, height } = canvas
      const data = ctx.getImageData(0, 0, width, height).data
      pages.push({ data, width, height, text })
    }
    return pages
  } finally {
    await task.destroy()
  }
}

async function verifyExport(editedFile, restoredFile, color) {
  const after = await render(editedFile)
  const before = await render(restoredFile)
  let strokes = 0,
    fills = 0
  for (let n = 0; n < 2; n++) {
    const { data, width, height, text } = after[n]
    const original = before[n].data
    check(text.length && text === before[n].text, 'Exported text changed.')
    check(width === before[n].width && height === before[n].height, 'Exported page size changed.')
    for (let i = 0; i < data.length; i += 4) {
      if (
        data[i] === original[i] &&
        data[i + 1] === original[i + 1] &&
        data[i + 2] === original[i + 2]
      )
        continue
      const x = ((i / 4) % width) / width,
        y = Math.floor(i / 4 / width) / height
      check(
        !n && x > 0.14 && x < 0.84 && y > 0.45 && y < 0.72,
        'A pixel outside the plotted area changed.',
      )
      if (original[i + 1] - original[i] < 16 || original[i + 2] - original[i] < 16) continue
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2]
      const dominant = color === 'red' ? r : g
      if (dominant - Math.max(color === 'red' ? g : r, b) > 12) {
        if (dominant < 204) strokes++
        else fills++
      }
    }
  }
  check(strokes > 90 && fills > 400, 'Export lacks ' + color + ' curves or fill.')
  return { strokes, fills, unchangedText: true, unchangedOutsidePlot: true, pages: after.length }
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

function matches(file, bytes) {
  try {
    return !!bytes && fs.readFileSync(file).equals(bytes)
  } catch (error) {
    if (['ENOENT', 'EBUSY', 'EPERM'].includes(error.code)) return false
    throw error
  }
}

async function eventually(condition, explanation) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return
    await new Promise((resolve) => setTimeout(resolve, 75))
  }
  throw new Failure(explanation)
}

async function close(test) {
  if (!test.app) return
  await test.app
    .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.destroy())
    .catch(() => {})
  await test.app.close().catch(() => {})
  test.app = undefined
}

async function saveAndReopen(test, page, live, original, green) {
  // Mimic a second agent editing its own file. This deliberately bypasses the
  // natural-language formatter to exercise the general asset import path.
  const staged = path.join(test.paper, graph)
  const author = path.join(test.dir, graph)
  const before = original.get(graph)
  const undo = button(page, 'Undo')
  const save = async () => {
    await page.getByTitle('Save all (Ctrl+S)', { exact: true }).first().click()
    await page.locator('.status', { hasText: 'Unsaved changes' }).waitFor({ state: 'hidden' })
  }
  const apply = async () => {
    fs.writeFileSync(staged, green)
    await undo.waitFor()
    await painted(page, true)
    await live()
    check(matches(author, before), 'Independent asset import wrote through before Save.')
    await save()
    await eventually(() => matches(author, green), 'Save did not persist the graph.')
  }
  phase = 'Save of a staged PDF'
  await apply()
  phase = 'Undo after Save'
  await undo.click()
  await painted(page, false)
  await live()
  await eventually(() => matches(staged, before), 'Undo did not restore original graph bytes.')
  check(matches(author, green), 'Undo wrote through to disk without Save.')
  await save()
  await eventually(() => matches(author, before), 'Saving Undo did not restore original file.')
  phase = 'reopen saved green project'
  await apply()
  await close(test)
  test.app = await _electron.launch({
    executablePath,
    args: ['--user-data-dir=' + test.profile, '--disable-background-timer-throttling'],
    env: test.env,
    timeout: 30000,
  })
  const reopened = await test.app.firstWindow()
  await reopened.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 30000 })
  await painted(reopened, true)
  check(
    [...original].every(([name, data]) =>
      matches(path.join(test.dir, name), name === graph ? green : data),
    ),
    'Unexpected disk contents after restart.',
  )
  report.savedReopened = true
  log('PASS staged asset import, explicit Save, Undo after Save, re-save and restart')
}

async function run(test, { page, t3, editor, live, original, expected }) {
  const { request, color } = report
  phase = 'verify isolated worktree'
  const staged = path.join(test.paper, graph)
  const unchanged = (root, expectedGraphic) =>
    [...original].every(([name, data]) =>
      matches(path.join(root, name), name === graph ? expectedGraphic : data),
    )
  const before = original.get(graph)
  check(
    before && unchanged(test.dir, before) && unchanged(test.paper, before),
    'Unexpected sample before Send.',
  )
  const undo = button(page, 'Undo')
  check(!(await undo.count()), 'Unexpected previous edit.')
  await editor.click()
  await editor.pressSequentially(request, { delay: 2 })
  check((await editor.innerText()).trim() === request, 'Prompt mismatch. Nothing sent.')
  const ui = await t3.locator('body').innerText()
  check(
    correctPermission(ui) && expected.test(ui) && (offline || /\bLow\b/.test(ui)),
    'Unable to confirm model and permissions before Send.',
  )
  phase = 'original cyan graph'
  const { cyan } = await painted(page, false)
  report.originalCyan = cyan
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(path.join(path.dirname(test.settingsPath), 'statev2.sqlite'), {
    readOnly: true,
  })
  let sent, poll
  try {
    phase = 'dispatch'
    sent = Date.now()
    poll = setInterval(() => {
      if (report.writeMs === undefined && fs.existsSync(staged) && !matches(staged, before)) {
        report.writeMs = Date.now() - sent
      }
    }, 15)
    await editor.press('Enter')
    log('One prompt sent. Waiting for ' + color + ' lines and shading.')
    phase = color + ' pixels in rendered page'
    const response = (async () => {
      while (Date.now() - sent < 135000) {
        if (inspectTurn(db, sent)) return
        if (!offline)
          await require('./live-codex.cjs').checkEditPrompt({
            db,
            t3,
            test,
            report,
            sent,
            intact: () => unchanged(test.dir, before),
          })
        await page.waitForTimeout(100)
      }
      throw new Failure('Timed out waiting for provider completion.')
    })()
    const noEdit = response.then(async () => {
      await page.waitForTimeout(10000)
      throw new Failure('The turn ended without a visible ' + color + ' plot.')
    })
    const { when, ...pixels } = await Promise.race([painted(page, true, 135000), noEdit])
    check(pixels.cyan * 100 < report.originalCyan, 'Less than 99% of original cyan replaced.')
    report.pixels = pixels
    report.visibleMs = when - sent
    report.underFiveSeconds = report.visibleMs < 5000
    log('Send to visible ' + color + ' lines and shading ' + report.visibleMs + ' ms')
    phase = 'fully resolved document'
    await undo.waitFor()
    await live()
    report.liveMs = Date.now() - sent
    log('Live observed ' + report.liveMs + ' ms after Send')
    phase = 'turn completion'
    await response
    clearInterval(poll)
    check(report.turnStatus === 'completed', 'Provider turn did not complete successfully.')
    if (offline) {
      const receiptPath = path.join(test.work, 'graph-checks.jsonl')
      await eventually(
        () => fs.existsSync(receiptPath) && fs.readFileSync(receiptPath, 'utf8').endsWith('\n'),
        'The offline provider did not produce the preview receipt.',
      )
      const receipts = fs
        .readFileSync(receiptPath, 'utf8')
        .trim()
        .split('\n')
        .map((s) => JSON.parse(s))
      check(receipts.length === 1, 'Expected exactly one provider turn.')
      report.receipt = receipts[0]
      check(
        Object.values(report.receipt).every(Boolean),
        'Missing or incomplete rendered-figure receipt: ' + JSON.stringify(report.receipt),
      )
    }
    await live()
    const edited = fs.readFileSync(staged)
    check(
      !edited.equals(before) && unchanged(test.paper, edited),
      'Expected only the working copy of the PDF figure to change.',
    )
    check(
      unchanged(test.dir, before),
      'Agent edits wrote through to the original project before Save.',
    )
    phase = color + ' graph export'
    async function exportPaper(label) {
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
      return target
    }
    const marked = await exportPaper(color)
    check(unchanged(test.dir, before), 'Export wrote agent edits to the original project.')
    phase = 'Undo'
    await undo.click()
    await undo.waitFor({ state: 'hidden' })
    await painted(page, false)
    await live()
    await eventually(() => unchanged(test.paper, before), 'Undo did not restore the working copy.')
    check(unchanged(test.dir, before), 'Undo changed the original project.')
    const restored = await exportPaper('restored')
    phase = 'independent graph inspection'
    report.exports = await verifyExport(marked, restored, color)
    report.verified = true
    log(
      'PASS ' +
        color +
        ' curves, fills, unchanged text, unchanged pixels outside plot, disk protection and Undo',
    )
    if (offline && color === 'green') await saveAndReopen(test, page, live, original, edited)
    check(report.underFiveSeconds, 'Visible change missed the five-second target.')
  } finally {
    clearInterval(poll)
    if (sent)
      fs.writeFileSync(path.join(shots, 'result.json'), JSON.stringify(report, null, 2) + '\n')
    db.close()
  }
}

module.exports = async function main(mode) {
  const fallback = mode === 'offline-fallback'
  const red = mode === 'offline-red' || fallback
  offline = mode === 'offline' || red
  const color = red ? 'red' : 'green'
  report = {
    model: offline ? 'offline-style' : 'gpt-6.3-astra',
    color,
    fallback,
    request: fallback
      ? 'Could you give the plot curves and shading a red palette?'
      : requests[color],
    permission: red ? 'full-access' : 'auto-accept-edits',
    ...(offline ? {} : { reasoning: 'low' }),
  }
  shots = path.resolve(
    process.env.STUDIO_TEST_SHOTS || path.join(output, '../test-output'),
    fallback
      ? 'offline-fallback'
      : red
        ? 'offline-graph-red'
        : offline
          ? 'offline-graph'
          : 'live-graph',
  )
  let test
  try {
    check(offline || mode === 'send' || mode === 'check', 'Invalid test mode.')
    test = freshProfile()
    const session = await boot(test)
    if (mode === 'check') {
      await painted(session.page, false)
      log('PASS setup and original graph. No request sent.')
      return
    }
    fs.mkdirSync(shots, { recursive: true })
    try {
      await run(test, session)
    } catch (error) {
      if (offline) {
        await session.page.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {})
        const diagnostic = path.join(test.work, 'check-failure.json')
        if (fs.existsSync(diagnostic)) log(fs.readFileSync(diagnostic, 'utf8'))
        const receipt = path.join(test.work, 'graph-checks.jsonl')
        if (fs.existsSync(receipt)) log(fs.readFileSync(receipt, 'utf8').slice(0, 300))
        log((await session.page.locator('.paper-review').allTextContents()).join(' ').slice(0, 410))
      }
      throw error
    }
  } catch (error) {
    console.error(
      'Failed at ' +
        phase +
        '. ' +
        (error instanceof Failure
          ? error.message
          : offline
            ? error.message.slice(0, 250)
            : 'No private error details printed.'),
    )
    process.exitCode = 1
  } finally {
    if (test) {
      await close(test)
      try {
        test.cleanup()
      } catch {
        log('Temporary profile cleanup incomplete.')
      }
    }
  }
}
