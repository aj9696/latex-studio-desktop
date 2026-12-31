// Offline packaged regression. A disposable peer is the only enabled provider.
// Its per-process native thread ID never leaves the test other than over stdio.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { setTimeout: delay } = require('node:timers/promises')
const { _electron } = require('playwright-core')
const { output } = require('../scripts/paths.mjs')

const executablePath =
  process.env.STUDIO_TEST_EXE || path.join(output, 'LaTeX Studio Workspace', 'LaTeX Studio.exe')
const t = require('./setup-fixture.cjs')()
const state = path.join(
  t.profile,
  't3',
  createHash('sha256').update(t.paper).digest('hex'),
  'userdata',
)
const log = path.join(t.work, 'tools.log')
const read = (file) => fs.readFileSync(file, 'utf8')
const steps = () => (fs.existsSync(log) ? read(log).trim().split('\n') : [])
const button = (page, name) => page.getByRole('button', { name, exact: true })
const request = 'Set the author to Rina Cho and check page one.'
const ready = 'warm initialized thread/start'
const denied = 'warm draft read denied'
let app,
  db,
  phase = 'fixture'

function configure() {
  const shim = path.join(t.work, 'codex.cmd')
  fs.writeFileSync(
    shim,
    [
      '@echo off',
      'if "%~1"=="--version" (echo codex-cli 0.210.0 & exit /b 0)',
      // Synthetic CLI supports app-server only. Answer the title helper's
      // MCP listing and decline its separate exec call without opening a
      // second long-lived peer that waits for a protocol on stdin.
      'if "%~1"=="--config" if "%~7"=="mcp" (echo [] & exit /b 0)',
      'if not "%~1"=="app-server" exit /b 1',
      'set "STUDIO_PEER_WARM_TRACE=1"',
      '"' +
        process.execPath +
        '" "' +
        path.join(__dirname, 'tools-peer.cjs') +
        '" "' +
        t.work +
        '"',
      '',
    ].join('\r\n'),
    { flag: 'wx' },
  )
  // This isolated PATH, home and settings never inherit a signed-in client.
  t.env.PATH = t.work + ';' + t.env.PATH
  t.env.npm_config_offline = 'true'
  fs.writeFileSync(
    path.join(state, 'settings.json'),
    JSON.stringify({
      defaultRuntimeMode: 'auto-accept-edits',
      defaultModelSelection: { instanceId: 'codex', model: 'offline-tools' },
      providerInstances: {
        codex: {
          driver: 'codex',
          displayName: 'Offline studio tools',
          enabled: true,
          config: { binaryPath: shim, homePath: t.env.CODEX_HOME },
        },
        claudeAgent: { driver: 'claudeAgent', enabled: false },
      },
    }),
  )
}

async function until(check, timeout = 15000) {
  const deadline = Date.now() + timeout
  for (;;) {
    const trace = steps()
    if (
      trace.some((line) =>
        /^(failed |tool sequence stopped|warm turn\/unmatched|warm bad)/.test(line),
      )
    )
      throw Error('Unexpected peer response')
    if (check(trace)) return
    if (Date.now() >= deadline) throw Error('Deadline elapsed')
    await delay(50)
  }
}

async function reopen(original, normalized) {
  const profile = path.dirname(state)
  const port = path.join(profile, 'studio-port')
  const setting = () => fs.readdirSync(t.profile).filter((s) => s.startsWith('prepare-codex-'))
  const turnCount = () => steps().filter((s) => s.startsWith('warm turn/')).length
  async function restart(attempt) {
    db?.close()
    db = undefined
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].destroy())
    await app.close()
    app = await _electron.launch({
      executablePath,
      env: { ...t.env, STUDIO_PEER_INSTANCE: String(attempt) },
      args: ['--user-data-dir=' + t.profile, '--disable-background-timer-throttling'],
    })
    const page = await app.firstWindow()
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), t.profile)
    await page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 30000 })
    assert.equal(await button(page, 'Agent').getAttribute('aria-expanded'), 'false')
    return page
  }
  phase = 'returning paper eligibility'
  assert.equal(setting().length, 1)
  assert.equal(read(path.join(profile, 'studio-last-driver')).trim(), 'codex')
  // An abrupt exit while title or checkpoint work is still running must
  // suppress background preparation. This test exercises an idle reopen.
  phase = 'wait for background effects to settle'
  const pending = db.prepare(
    "SELECT 1 FROM orchestration_v2_effect_outbox WHERE status IN ('pending', 'running')",
  )
  await until(() => !pending.get(), 25000)
  const before = fs.statSync(port).mtimeMs
  const handshake = (attempt) =>
    read(path.join(t.work, 'ready.log')).trim().split('\n').includes(String(attempt))
  assert(handshake(0))
  const copyTime = fs.statSync(t.staged).mtimeMs
  const page = await restart(1)
  phase = 'hidden loopback startup'
  await until(() => fs.statSync(port).mtimeMs !== before, 35000)
  phase = 'provider initialized while the agent panel is still closed'
  await until(() => handshake(1), 20000)
  const prepared = fs.statSync(port).mtimeMs
  assert.equal(app.context().pages().length, 1)
  assert.equal(read(t.source), original)
  assert.equal(read(t.staged), normalized)
  assert.equal(fs.statSync(t.staged).mtimeMs, copyTime)
  assert.equal(turnCount(), 1)
  phase = 'attach prepared server'
  const [chat] = await Promise.all([
    app.context().waitForEvent('page', { timeout: 28000 }),
    button(page, 'Agent').click(),
  ])
  await chat.locator('[contenteditable=true]').first().waitFor({ timeout: 25000 })
  assert.equal(fs.statSync(port).mtimeMs, prepared)
  assert.equal(turnCount(), 1)
  phase = 'opt out and restart'
  await button(page, 'Agent options').click()
  const option = page.getByRole('menuitemcheckbox', { name: 'Prepare Codex on open', exact: true })
  assert.equal(await option.getAttribute('aria-checked'), 'true')
  await option.click()
  await until(() => !setting().length)
  const next = await restart(2)
  phase = 'confirm no provider launch with opt-out'
  // The desktop API finishes its guard before returning. Explicitly exercise
  // it again so no elapsed-time assumption is needed for this negative case.
  await next.evaluate(async () => {
    const project = await window.studio.sample()
    await window.studio.paperPrepare(project.id)
    if (await window.studio.paperPreparePreference(project.id)) throw Error('Opt-out lost')
  })
  assert.equal(fs.statSync(port).mtimeMs, prepared)
  assert.equal(handshake(2), false)
  assert.equal(turnCount(), 1)
  assert.equal(read(t.source), original)
  console.log('PASS hidden project-open runtime, provider handshake before opening Agent, no edits or turns, attach without restart and durable opt-out.')
}

async function run() {
  configure()
  phase = 'isolated Studio launch'
  app = await _electron.launch({
    executablePath,
    env: t.env,
    args: ['--user-data-dir=' + t.profile, '--disable-background-timer-throttling'],
  })
  const page = await app.firstWindow()
  const profile = await app.evaluate(({ app, BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setSize(1640, 970)
    return app.getPath('userData')
  })
  assert.equal(profile, t.profile)
  const live = () =>
    page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 30000 })
  await live()
  const original = read(t.source)
  const normalized = original.replace(/\r\n/g, '\n')
  assert(original.includes('\\author{Mira Shah}'))
  phase = 'open offline agent'
  await button(page, 'Agent').click()
  const [chat] = await Promise.all([
    app.context().waitForEvent('page'),
    button(page, 'Open agent').click(),
  ])
  chat.setDefaultTimeout(20000)
  await button(chat, 'Start').click()
  const editor = chat.locator('[contenteditable=true]').first()
  await editor.waitFor()
  await chat
    .getByText(/Offline studio tools/i)
    .first()
    .waitFor()
  assert.match(await chat.locator('body').innerText(), /Auto-accept edits/i)

  phase = 'initialized native thread before Send'
  await until((trace) => trace.includes(ready))
  await editor.click()
  await editor.pressSequentially(request)
  db = new DatabaseSync(path.join(state, 'statev2.sqlite'), { readOnly: true })
  const turns = db.prepare(
    'SELECT thread_id, status FROM orchestration_v2_projection_provider_turns',
  )
  const messages = db.prepare(
    "SELECT thread_id, role, json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages WHERE role IN ('user', 'assistant')",
  )
  const threads = db.prepare(
    'SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL AND archived_at IS NULL',
  )
  const runs = db.prepare('SELECT thread_id FROM orchestration_v2_projection_runs')
  // Onboarding creates one empty server placeholder. Its sibling remains a
  // local draft until Send, even after native thread and MCP initialization.
  const initial = threads.all()
  assert.equal(initial.length, 1)
  assert.equal(turns.all().length, 0)
  assert.equal(messages.all().length, 0)
  assert.equal(runs.all().length, 0)
  assert.equal(read(t.source), original)
  assert.equal(read(t.staged), normalized)
  assert.deepEqual(steps(), ['thread', 'initialize direct', 'list direct', denied, ready])

  phase = 'claim the prepared thread and repair a TeX error'
  await editor.press('Enter')
  await until((trace) => trace.includes('verification finished'), 45000)
  await button(page, 'Undo').waitFor()
  await live()
  assert.equal(read(t.source), original)
  assert.equal(read(t.staged), normalized.replace('Mira Shah', 'Rina Cho'))
  phase = 'persist the conversation'
  await until(() => turns.all()[0]?.status === 'completed' && messages.all().length >= 2)
  const visible = threads.all()
  assert.equal(visible.length, 2)
  const siblings = visible.filter((thread) => thread.thread_id !== initial[0].thread_id)
  assert.equal(siblings.length, 1)
  const submitted = siblings[0].thread_id
  assert.equal(runs.all().length, 1)
  assert.equal(runs.get().thread_id, submitted)
  assert.equal(turns.all().length, 1)
  assert.equal(turns.get().thread_id, submitted)
  const history = messages.all()
  assert.equal(history.length, 2)
  assert(history.every((message) => message.thread_id === submitted))
  assert.equal(history.find((m) => m.role === 'user')?.text, request)
  assert.equal(
    history.find((m) => m.role === 'assistant')?.text,
    'Studio tool verification passed.',
  )
  const trace = steps()
  assert.deepEqual(
    trace.filter((line) => line.startsWith('warm ')),
    [denied, ready, 'warm turn/claimed'],
  )
  assert.equal(trace.filter((line) => line === 'thread').length, 1)
  assert.equal(trace.filter((line) => line === 'latex_edit').length, 2)
  assert(trace.includes('diagnostic confirmed') && trace.includes('verified preview'))
  phase = 'one Undo'
  await button(page, 'Undo').click()
  await live()
  await until(() => read(t.staged) === normalized)
  assert.equal(read(t.source), original)
  console.log(
    'PASS draft read blocked (403), one new chat only on Send, same native ID and MCP session, repair, preview, saved history and Undo.',
  )
  if (process.argv.includes('--reopen')) await reopen(original, normalized)
}

run()
  .catch(() => {
    // Do not print provider payloads, credentials, IDs or paths on failure.
    console.error('Stopped during ' + phase + '. Peer steps: ' + steps().join(' > '))
    process.exitCode = 1
  })
  .finally(async () => {
    db?.close()
    if (app) {
      await app
        .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.destroy())
        .catch(() => {})
      await app.close().catch(() => {})
    }
    t.cleanup()
  })
