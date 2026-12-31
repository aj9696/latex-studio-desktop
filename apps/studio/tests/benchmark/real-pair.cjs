// One controlled pair with the same paper, desktop, model and chat.
// Run only on trusted synthetic fixtures. No user projects or production profiles.
const fs = require('node:fs'),
  path = require('node:path')
const { createHash } = require('node:crypto')
const { _electron } = require('playwright-core')
const setup = require('../setup-fixture.cjs')
const { checkEditPrompt } = require('../live-codex.cjs')
const trace = require('./trace-codex.cjs')
const sealed = path.resolve(process.argv[2], 'case')
const memoryFile = path.join(sealed, 'memory.json')
const out = path.resolve(process.argv[3])
const executablePath = process.env.STUDIO_TEST_EXE
const model = 'gpt-6.3-astra'
const mode = process.env.STUDIO_LIVE_CODEX
const hash = (x) => createHash('sha256').update(x).digest('hex')
const fileHash = (f) => hash(fs.readFileSync(f))
const write = (f, x) => fs.writeFileSync(f, JSON.stringify(x, null, 2) + '\n')
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))
const btn = (p, name) => p.getByRole('button', { name, exact: true })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
class TrialError extends Error {}
const check = (ok, reason) => {
  if (!ok) throw new TrialError(reason)
}
function safe(err) {
  return err instanceof TrialError ? err.message : err.name + (err.code ? ' ' + err.code : '')
}

function prepare(t, id) {
  fs.mkdirSync(t.dir, { recursive: true })
  const source = fs.readFileSync(path.join(sealed, id + '.tex'))
  fs.writeFileSync(t.source, source, { flag: 'wx' })
  t.original = hash(source)
  t.state = path.join(t.profile, 't3', hash(t.paper), 'userdata')
  t.settings = path.join(t.state, 'settings.json')
  // Keep HOME, userData, T3, APPDATA and temporary folders disposable. Only
  // the installed Codex client needs its sign-in directory. No secrets copied.
  t.env.CODEX_HOME = process.env.CODEX_HOME || path.join(process.env.USERPROFILE, '.codex')
  for (const key of [
    'PATH',
    'PATHEXT',
    'ProgramFiles',
    'ProgramData',
    'WINDIR',
    'USERNAME',
    'USERDOMAIN',
  ]) {
    if (process.env[key]) t.env[key] = process.env[key]
  }
  write(t.settings, {
    defaultModelSelection: {
      instanceId: 'codex',
      model,
      options: [{ id: 'reasoningEffort', value: 'low' }],
    },
    defaultRuntimeMode: 'auto-accept-edits',
    providerInstances: {
      codex: { driver: 'codex', enabled: true, config: { homePath: t.env.CODEX_HOME } },
      claudeAgent: { driver: 'claudeAgent', enabled: false },
    },
  })
}
function intact(t) {
  return fileHash(t.source) === t.original
}
function staged(t) {
  check(
    fs.lstatSync(t.staged).isFile() && fs.realpathSync(t.staged) === t.staged,
    'Invalid working copy',
  )
  return fs.readFileSync(t.staged, 'utf8')
}
async function guard(t) {
  const text = await t.client.locator('body').innerText()
  const selected = model.replace(/^gpt-/, '').replace(/\./g, '\\.').replace(/-/g, '[\\s-]*')
  check(
    new RegExp(selected, 'i').test(text) && /\bLow\b/i.test(text),
    'Expected low-effort model not visible',
  )
  // After the first turn T3 may collapse the permissions label into the overflow menu.
  const persisted =
    t.db && turns(t).length
      ? t.db
          .prepare(
            'SELECT runtime_mode FROM orchestration_v2_projection_threads WHERE archived_at IS NULL AND thread_id IN (SELECT thread_id FROM orchestration_v2_projection_provider_turns)',
          )
          .all()
      : null
  const verified = persisted
    ? persisted.length === 1 && persisted[0].runtime_mode === 'auto-accept-edits'
    : /Auto-accept edits/i.test(text)
  check(verified && !/Full access/i.test(text), 'Unsafe or unknown access mode')
  check(read(t.settings).defaultRuntimeMode === 'auto-accept-edits', 'Runtime mode changed')
  check(intact(t), 'Original paper modified')
}
async function boot(t, report) {
  const start = (t.opened = Date.now())
  const app = (t.app = await _electron.launch({
    executablePath,
    env: t.env,
    colorScheme: null,
    timeout: 30000,
    args: ['--user-data-dir=' + t.profile, '--disable-background-timer-throttling'],
  }))
  const page = (t.page = await app.firstWindow())
  page.setDefaultTimeout(18000)
  const profile = await app.evaluate(({ app, BrowserWindow, nativeTheme }) => {
    nativeTheme.themeSource = 'light'
    const w = BrowserWindow.getAllWindows()[0]
    w.setSize(1640, 980)
    return app.getPath('userData')
  })
  check(path.resolve(profile) === t.profile, 'Wrong profile')
  t.live = () => page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 30000 })
  await t.live()
  await page.locator('.ls-pdf-page canvas').first().waitFor()
  report.initialLiveMs = Date.now() - start
  check(intact(t) && fs.readdirSync(t.dir).length === 1, 'Unexpected project contents')
  await page.screenshot({ path: path.join(t.output, 'opening.png') })
}
async function openAgent(t, report) {
  await btn(t.page, 'Agent').click()
  if (fs.existsSync(memoryFile)) {
    const { notes, protectedPhrases } = read(memoryFile)
    await btn(t.page, 'Agent options').click()
    await t.page.getByRole('menuitem', { name: 'Project memory', exact: true }).click()
    await t.page.getByLabel('Writing notes', { exact: true }).fill(notes)
    await t.page.getByLabel('Protected text', { exact: true }).fill(protectedPhrases.join('\n'))
    await btn(t.page, 'Save memory').click()
    await btn(t.page, 'Save memory').waitFor({ state: 'hidden' })
  }
  const [client] = await Promise.all([
    t.app.context().waitForEvent('page', { timeout: 30000 }),
    btn(t.page, 'Open agent').click(),
  ])
  check(
    client.url() === 'about:blank' || /^http:\/\/127\.0\.0\.1:/.test(client.url()),
    'Unexpected client',
  )
  t.client = client
  client.setDefaultTimeout(20000)
  const editor = (t.editor = client.locator('[contenteditable=true]').first())
  const start = btn(client, 'Start')
  await start.or(editor).first().waitFor({ timeout: 30000 })
  if (await start.isVisible()) {
    await client.getByText('Codex', { exact: true }).first().waitFor()
    await start.click()
  }
  await editor.waitFor()
  await client
    .getByText(/Auto-accept edits/i)
    .first()
    .waitFor()
  // Stop at the existing UI readiness check, before settling or exporting.
  report.agentReadyMs = Date.now() - t.opened
  await wait(700)
  check(/^http:\/\/127\.0\.0\.1:/.test(client.url()), 'Nonlocal T3 client')
  await guard(t)
  check(hash(staged(t)) === t.original, 'Different initial working copy')
  check(
    fs.readdirSync(t.paper).every((f) => f === 'main.tex' || f.startsWith('.')),
    'Unexpected staged file',
  )
  check(!(await editor.innerText()).trim(), 'Nonempty initial draft')
  const { DatabaseSync } = require('node:sqlite')
  const db = path.join(t.state, 'statev2.sqlite')
  check(fs.realpathSync(db) === db, 'Unexpected database path')
  t.db = new DatabaseSync(db, { readOnly: true })
  check(turns(t).length === 0, 'Nonempty temporary provider history')
}
function turns(t) {
  return t.db
    .prepare(
      'SELECT status, started_at, completed_at FROM orchestration_v2_projection_provider_turns ORDER BY started_at',
    )
    .all()
}

function watch(canvas) {
  const read = (c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data
  const before = read(canvas)
  let prev,
    dirty,
    visible,
    live,
    stopped = false
  function frame() {
    if (stopped) return
    const next = document.querySelector('.ls-pdf-page canvas')
    const state = document.querySelector('.ls-pdf-state')?.textContent
    if (next && next !== prev) {
      dirty = false
      if (next !== canvas && next.width === canvas.width && next.height === canvas.height) {
        const box = next.getBoundingClientRect()
        const rect = next.closest('.ls-pdf-viewport').getBoundingClientRect()
        const row = (y) =>
          Math.floor(Math.max(0, Math.min(1, (y - box.top) / box.height)) * next.height)
        const col = (x) =>
          Math.floor(Math.max(0, Math.min(1, (x - box.left) / box.width)) * next.width)
        const data = read(next)
        let different = 0
        const endY = row(Math.min(innerHeight, rect.bottom))
        const endX = col(Math.min(innerWidth, rect.right))
        const startX = col(Math.max(0, rect.left))
        for (let y = row(Math.max(0, rect.top)); y < endY && !dirty; y++) {
          for (let x = startX; x < endX; x++) {
            const offset = (y * next.width + x) * 4
            if (Math.abs(before[offset] - data[offset]) > 8 && ++different > 120) {
              dirty = true
              break
            }
          }
        }
      }
      prev = next
    } else if (next && dirty && (state?.startsWith('Quick preview') || state === 'Live')) {
      visible ??= Date.now()
      if (state === 'Live') live ??= Date.now()
    }
    if (!live) requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
  return () => {
    stopped = true
    return { visible, live }
  }
}

async function evidence(t, label) {
  await t.live()
  const prefix = path.join(t.output, label)
  const file = prefix + '.pdf'
  await t.app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, file)
  await btn(t.page, 'Export PDF').click()
  await t.page
    .locator('.message')
    .filter({ hasText: path.basename(file) })
    .first()
    .waitFor()
  await t.page.locator('#preview').screenshot({ path: prefix + '.png' })
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({
    data: new Uint8Array(fs.readFileSync(file)),
    useSystemFonts: true,
    isEvalSupported: false,
  })
  const pages = []
  try {
    const pdf = await task.promise
    for (let n = 1; n <= pdf.numPages; n++) {
      const p = await pdf.getPage(n)
      const { items } = await p.getTextContent()
      pages.push({
        view: p.view,
        items: items
          .filter((i) => i.str?.trim())
          .map((i) => ({
            text: i.str,
            font: i.fontName,
            x: i.transform[4],
            y: i.transform[5],
            width: i.width,
            height: i.height,
          })),
      })
      const { createCanvas } = require('@napi-rs/canvas')
      const viewport = p.getViewport({ scale: 1.6 })
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
      await p.render({ canvasContext: canvas.getContext('2d'), viewport }).promise
      fs.writeFileSync(prefix + '-p' + n + '.png', canvas.toBuffer('image/png'))
    }
    write(prefix + '.json', pages)
    return { pages: pages.length, pdf: fileHash(file), layout: hash(JSON.stringify(pages)) }
  } finally {
    await task.destroy()
  }
}

function observeStartup(t, report, cutoff, sent) {
  const { protocol, preSend } = trace.inspect(t, cutoff)
  report.preSend = { relativeTo: sent ? 'first Send' : 'check end', ...preSend }
  if (sent) report.firstSendMs = cutoff - t.opened
  console.log(
    'Before', report.preSend.relativeTo,
    'native thread starts', preSend.threadStarts,
    'ready', preSend.readyThreads,
    'same thread', preSend.sameNativeThread,
    'clean', preSend.clean,
  )
  check(!preSend.violations.length, 'Unexpected provider work before Send')
  return protocol
}
async function turn(t, stage, report) {
  const prior = staged(t)
  const request = fs
    .readFileSync(path.join(sealed, stage === 1 ? 'first.txt' : 'second.txt'), 'utf8')
    .trim()
  const e = t.editor
  await e.click()
  check(!(await e.innerText()).trim(), 'Unexpected prefilled text')
  await e.pressSequentially(request, { delay: 4 })
  check((await e.innerText()).trim() === request, 'Composer changed text')
  await guard(t)
  check(turns(t).length === stage - 1, 'Unexpected prior turns')
  const timing = await t.page.locator('.ls-pdf-page canvas').first().evaluateHandle(watch)
  const r = { stage, model }
  const record = () => write(path.join(out, 'turn-' + stage + '.json'), r)
  const sent = Date.now()
  r.sentAt = new Date(sent).toISOString()
  fs.writeFileSync(path.join(out, 'send-' + stage + '.lock'), r.sentAt, { flag: 'wx' })
  console.log('Submitted turn', stage, r.sentAt)
  let poll
  try {
    poll = setInterval(() => {
      try {
        if (r.writeMs == null && staged(t) !== prior) r.writeMs = Date.now() - sent
      } catch {}
    }, 12)
    await e.press('Enter')
    while (Date.now() - sent < 110000) {
      const turn = turns(t)[stage - 1]
      if (turn?.completed_at) {
        r.completedMs = Date.parse(turn.completed_at) - sent
        r.status = turn.status
        break
      }
      await checkEditPrompt({
        db: t.db,
        t3: t.client,
        test: t,
        report: r,
        sent,
        intact: () => intact(t),
      })
      await wait(65)
    }
    await wait(1800)
    const times = await timing.evaluate((stop) => stop())
    await timing.dispose()
    for (const field of ['visible', 'live'])
      r[field + 'Ms'] = times[field] ? times[field] - sent : null
    r.events = t.db
      .prepare(
        "SELECT type, json_extract(payload_json,'$.startedAt') stamp, json_extract(payload_json,'$.toolName') tool FROM orchestration_v2_projection_turn_items ORDER BY ordinal",
      )
      .all()
      .filter((v) => Date.parse(v.stamp) >= sent)
      .map((v) => ({
        at: Date.parse(v.stamp) - sent,
        type: v.type,
        tool: /^t3-code(?:-direct)?\.latex_[a-z]+$/.test(v.tool) ? v.tool : undefined,
      }))
    // Inspect startup only after the measured turn. The second turn's
    // negative timeline includes real activity from the first by design.
    r.protocol = stage === 1 ? observeStartup(t, report, sent, true) : trace(t, sent)
    r.protocolCompletedMs = r.protocol.find((e) => e.type === 'turn/completed')?.at
    console.log(
      'Turn',
      stage,
      'write',
      r.writeMs,
      'visible',
      r.visibleMs,
      'live',
      r.liveMs,
      'done',
      r.completedMs,
      'trace',
      r.protocol.length,
    )
    record()
    check(r.status === 'completed' && turns(t).length === stage, 'Incomplete or unexpected turn')
    check(
      r.writeMs > 0 && r.visibleMs > 0 && r.liveMs >= r.visibleMs,
      'Missing change or unresolved PDF',
    )
    check(intact(t), 'Saved without approval')
    const name = 'edit-' + stage
    await evidence(t, name)
    r.feedback = await t.page
      .locator('.accepted')
      .first()
      .textContent({ timeout: 1500 })
      .catch(() => null)
    const pdf = read(path.join(out, name + '.json'))
      .flatMap((p) => p.items.map((i) => i.text))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
    const original = fs.readFileSync(t.source, 'utf8'),
      current = staged(t)
    fs.writeFileSync(path.join(out, name + '.tex'), current)
    r.checks = require(path.join(sealed, 'check.cjs'))(stage, original, prior, current, pdf)
    console.log('Checks', r.checks)
    r.correct =
      Object.keys(r.checks).length > 0 &&
      Object.values(r.checks).every((v) => v === true) &&
      intact(t)
    check(r.correct, 'Correctness failed, stop dependent turns')
    return r
  } finally {
    clearInterval(poll)
    record()
  }
}
async function main() {
  check(['check', 'send'].includes(mode), 'Set a deliberate check or send mode')
  check(!fs.existsSync(out), 'Use a fresh output folder')
  fs.mkdirSync(out, { recursive: true })
  const t = setup()
  t.output = out
  const record = {
    model,
    effort: 'low',
    version: read(path.join(path.dirname(executablePath), 'resources/app/package.json')).version,
    server: fileHash(
      path.join(path.dirname(executablePath), 'resources/tools/t3-server/bundle.json'),
    ),
  }
  record.inputs = ['main.tex', 'first.txt', 'second.txt', 'check.cjs'].map((f) =>
    fileHash(path.join(sealed, f)),
  )
  if (fs.existsSync(memoryFile)) record.inputs.push(fileHash(memoryFile))
  try {
    prepare(t, 'main')
    t.settingsPath = t.settings
    await boot(t, record)
    await openAgent(t, record)
    await evidence(t, 'baseline')
    console.log('Ready', record.version, model)
    if (mode === 'send') {
      for (const stage of [1, 2]) {
        const result = await turn(t, stage, record)
        if (stage === 1 && process.env.STUDIO_PAIR_REQUIRE_HIT === '1' && !record.preSend?.sameNativeThread) {
          record.skippedFollowup = 'The first turn did not claim a prepared native thread'
          break
        }
        if (
          stage === 1 &&
          result.visibleMs >= Number(process.env.STUDIO_PAIR_LIMIT_MS || Infinity)
        ) {
          record.skippedFollowup = 'First edit did not beat trial cutoff'
          break
        }
      }
      record.turns = turns(t).length
      record.nativeThreads = t.db
        .prepare(
          'SELECT COUNT(DISTINCT provider_thread_id) n FROM orchestration_v2_projection_provider_turns',
        )
        .get().n
      check(record.nativeThreads === 1, 'New provider thread on follow-up')
    } else {
      // Include the current millisecond, without a drain delay or a fake turn.
      observeStartup(t, record, Date.now() + 1, false)
      check(turns(t).length === 0 && hash(staged(t)) === t.original, 'Unexpected work during check')
    }
    record.passed = true
  } catch (e) {
    record.error = safe(e)
    console.error(record.error)
    process.exitCode = 1
  } finally {
    write(path.join(out, 'run.json'), record)
    t.db?.close()
    if (t.app) {
      await t.app
        .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.destroy())
        .catch(() => {})
      await t.app.close().catch(() => {})
    }
    try {
      t.cleanup()
    } catch {
      console.error('Temporary profile cleanup incomplete')
    }
  }
}
main().catch((e) => {
  console.error(safe(e))
  process.exitCode = 1
})
