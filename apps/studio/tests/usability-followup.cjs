// Packaged two-message follow-up. Set STUDIO_TEST_EXE to the 0.5.2 executable.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const btn = (view, name) => view.getByRole('button', { name, exact: true })
const read = (file) => fs.readFileSync(file, 'utf8')
const hash = (data) => createHash('sha256').update(data).digest('hex')
const requests = ['make the graph red', 'make it blue again']
const colors = ['red', 'blue']
// Local protocol recorder. It never opens a project, edits a document, calls a tool,
// or uses a network connection. Only confirmation flags and timestamps are recorded.
if (process.argv[3] === '--wire') {
  const work = process.argv[2]
  assert(/^studio-provider-\w{6}$/.test(path.basename(work)))
  assert.equal(read(path.join(work, 'test-studio-profile')), 'disposable')
  const { randomUUID } = require('node:crypto')
  const wire = require('../../server/src/provider/testFixtures/codexMultiAgentWire.json').responses
  const log = (name, item) => fs.appendFileSync(path.join(work, name), JSON.stringify(item) + '\n')
  const model = {
    id: 'offline-style',
    model: 'offline-style',
    displayName: 'Offline style',
    description: 'Local recording fixture',
    hidden: false,
    isDefault: true,
    upgrade: null,
    supportedReasoningEfforts: [],
    defaultReasoningEffort: 'low',
    inputModalities: ['text'],
    supportsPersonality: false,
    additionalSpeedTiers: [],
  }
  const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
  const emit = (method, params) => {
    log('events.log', {
      method,
      item: params.item?.type,
      types: params.turn?.items?.map((x) => x.type),
    })
    send({ jsonrpc: '2.0', method, params })
  }
  const session = randomUUID()
  require('node:readline')
    .createInterface({ input: process.stdin })
    .on('line', (line) => {
      const { id, method, params } = JSON.parse(line)
      if (id === undefined) return
      const reply = (result) => send({ id, result })
      log('methods.log', method)
      if (method === 'initialize')
        return reply({
          userAgent: 'codex/0.210.0',
          codexHome: process.env.CODEX_HOME,
          platformFamily: 'windows',
          platformOs: 'windows',
        })
      if (method === 'account/read')
        return reply({ account: { type: 'apiKey' }, requiresOpenaiAuth: false })
      if (method === 'model/list') return reply({ data: [model], nextCursor: null })
      if (method === 'skills/list' || method === 'mcpServerStatus/list' || method === 'thread/list')
        return reply({ data: [], nextCursor: null })
      if (method === 'thread/start' || method === 'thread/resume') {
        const base = wire.threadStart
        const cwd = params.cwd || process.cwd()
        const threadId = params.threadId || session
        return reply({
          ...base,
          model: model.id,
          cwd,
          runtimeWorkspaceRoots: [cwd],
          instructionSources: [],
          thread: { ...base.thread, id: threadId, sessionId: threadId, cwd },
        })
      }
      if (method !== 'turn/start') return reply({})
      const { threadId, additionalContext: ctx = {} } = params
      const result = JSON.parse(ctx.studio_format_result?.value || '{}')
      const request = requests.findIndex((text) => JSON.stringify(params.input).includes(text))
      log('turns.jsonl', {
        received: Date.now(),
        thread: hash(threadId).slice(0, 16),
        request,
        paper: Boolean(ctx.studio_paper_1),
        receipt: Boolean(ctx.studio_format_result),
        pending: Boolean(ctx.studio_format_pending),
        changed: result.workingCopyChanged === true,
        rendered: result.build === 'preview rendered',
        asset: /figures\/packet\.pdf/i.test(result.summary),
        color:
          request >= 0 && new RegExp('\\b' + colors[request] + '\\b', 'i').test(result.summary),
      })
      const turn = {
        ...wire.turnStart.turn,
        id: randomUUID(),
        startedAt: Math.floor(Date.now() / 1000),
      }
      reply({ turn })
      emit('turn/started', { threadId, turn })
      const item = {
        type: 'agentMessage',
        id: randomUUID(),
        text: 'Message received by the offline recorder.',
        phase: 'final_answer',
      }
      emit('item/started', { threadId, turnId: turn.id, item: { ...item, text: '' } })
      emit('item/agentMessage/delta', {
        threadId,
        turnId: turn.id,
        itemId: item.id,
        delta: item.text,
      })
      emit('item/completed', { threadId, turnId: turn.id, item })
      emit('turn/completed', {
        threadId,
        turn: {
          ...turn,
          status: 'completed',
          completedAt: Math.floor(Date.now() / 1000),
          items: [item],
        },
      })
    })
  return
}
const { _electron } = require('playwright-core')
const { output } = require('../scripts/paths.mjs')
const exe = path.resolve(
  process.env.STUDIO_TEST_EXE || path.join(output, 'LaTeX Studio Workspace/LaTeX Studio.exe'),
)
const version = JSON.parse(
  fs.readFileSync(path.join(path.dirname(exe), 'resources/app/package.json')),
).version

assert.match(version, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/)
const compact = true,
  theme = 'light'
const key = process.env.STUDIO_WRITER_RUN || 'followup'
assert(/^[a-z0-9-]+$/.test(key))
const dir = path.resolve(
  __dirname,
  '../../../../test-output/benchmarks/writer-' + version + '-' + key,
)
if (fs.existsSync(dir))
  throw Error('Use a fresh STUDIO_WRITER_RUN name to retain the previous evidence.')
const test = require('./setup-fixture.cjs')()
const state = path.join(test.profile, 't3', hash(test.paper), 'userdata')
const shim = path.join(test.work, 'codex.cmd')
fs.writeFileSync(
  shim,
  [
    '@echo off',
    'if "%~1"=="--version" (echo codex-cli 0.210.0 & exit /b 0)',
    '"' + process.execPath + '" "' + __filename + '" "' + test.work + '" --wire',
    '',
  ].join('\r\n'),
  { flag: 'wx' },
)
test.env.PATH = test.work + ';' + test.env.PATH
fs.writeFileSync(
  path.join(state, 'settings.json'),
  JSON.stringify({
    defaultModelSelection: { instanceId: 'codex', model: 'offline-style', options: [] },
    defaultRuntimeMode: 'auto-accept-edits',
    providerInstances: {
      codex: {
        driver: 'codex',
        enabled: true,
        config: { binaryPath: shim, homePath: test.env.CODEX_HOME },
      },
      claudeAgent: { driver: 'claudeAgent', enabled: false },
    },
  }),
)

const report = { version, requests, offline: true, turns: [] }
let app, page, t3
async function start() {
  const t = Date.now()
  app = await _electron.launch({
    executablePath: exe,
    env: test.env,
    args: ['--user-data-dir=' + test.profile, '--disable-background-timer-throttling'],
    timeout: 25000,
    colorScheme: null,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  const actual = await app.evaluate(
    ({ app, BrowserWindow, nativeTheme }, { theme, compact }) => {
      const w = BrowserWindow.getAllWindows()[0]
      nativeTheme.themeSource = theme
      w.setSize(...(compact ? [1080, 690] : [1580, 990]))
      return { profile: app.getPath('userData'), size: w.getSize() }
    },
    { theme, compact },
  )
  assert.equal(path.resolve(actual.profile), test.profile)
  report.size = actual.size
  await page.getByText('Live', { exact: true }).first().waitFor({ timeout: 25000 })
  report.startToLiveMs = Date.now() - t

  assert.equal(
    read(test.source),
    read(path.join(path.dirname(exe), 'resources/app/sample/main.tex')),
  )
  console.log(report)
}
async function shot(label) {
  await delay(260)
  const file = path.join(dir, label + '.png')
  const base = await page.screenshot()
  if (!t3 || t3.isClosed()) return fs.writeFileSync(file, base)
  const bounds = await app.evaluate(({ BrowserWindow }) => {
    const v = BrowserWindow.getAllWindows()[0].contentView.children.find(
      (v) => v.getVisible() && v.webContents?.getURL().startsWith('http://127.0.0.1:'),
    )
    return v?.getBounds()
  })
  if (!bounds) return fs.writeFileSync(file, base)
  const { createCanvas, loadImage } = require('@napi-rs/canvas')
  const img = await loadImage(base)
  const canvas = createCanvas(img.width, img.height)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0)
  const child = await loadImage(await t3.screenshot())
  ctx.drawImage(child, bounds.x, bounds.y, bounds.width, bounds.height)
  fs.writeFileSync(file, canvas.toBuffer('image/png'))
}
async function stop() {
  if (!app) return
  await app
    .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.destroy())
    .catch(() => {})
  await app.close().catch(() => {})
  app = page = t3 = undefined
}

// Test only the plot that is actually painted in page 1 of the visible viewport.
async function ink(target, timeout = 8000) {
  const handle = await page.waitForFunction(
    (target) => {
      const c = document.querySelector('#preview .ls-pdf-page canvas')
      const v = c?.closest('.ls-pdf-viewport')
      if (!c?.width || !v) return false
      const b = c.getBoundingClientRect()
      const visible = v.getBoundingClientRect()
      if (
        !b.width ||
        !b.height ||
        b.top + 0.45 * b.height < visible.top ||
        b.top + 0.72 * b.height > visible.bottom ||
        b.left + 0.14 * b.width < visible.left ||
        b.left + 0.84 * b.width > visible.right
      )
        return false
      const data = c
        .getContext('2d')
        .getImageData(0.14 * c.width, 0.45 * c.height, 0.7 * c.width, 0.27 * c.height).data
      const pixels = { cyan: 0, red: 0, blue: 0, dark: 0, light: 0 }
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i],
          g = data[i + 1],
          b = data[i + 2]
        const kind =
          r - Math.max(g, b) > 14
            ? 'red'
            : b - Math.max(r, g) > 20
              ? 'blue'
              : g - r > 14 && b - r > 14 && b >= g - 3
                ? 'cyan'
                : ''
        if (kind) pixels[kind]++
        if (kind === target) pixels[Math.max(r, g, b) < 204 ? 'dark' : 'light']++
      }
      if (target && (pixels[target] < 1000 || pixels.dark < 160 || pixels.light < 300)) return false
      return new Promise((done) =>
        requestAnimationFrame(() =>
          done(c.isConnected && { when: Date.now(), pixels, scroll: v.scrollTop }),
        ),
      )
    },
    target,
    { polling: 'raf', timeout },
  )
  try {
    return await handle.jsonValue()
  } finally {
    await handle.dispose()
  }
}
const graphHash = (root) => hash(fs.readFileSync(path.join(root, 'figures', 'packet.pdf')))
const wireFile = path.join(test.work, 'turns.jsonl')
const turns = () =>
  fs.existsSync(wireFile) ? read(wireFile).trim().split('\n').map(JSON.parse) : []
const pageNumber = () => page.getByRole('textbox', { name: 'Page number' }).inputValue()
async function session() {
  await start()
  const original = graphHash(test.dir)
  const live = () =>
    page.getByRole('status', { name: 'Live', exact: true }).waitFor({ timeout: 20000 })
  await btn(page, 'Agent').click()
  ;[t3] = await Promise.all([
    app.context().waitForEvent('page', { timeout: 30000 }),
    btn(page, 'Open agent').click(),
  ])
  assert(t3.url().startsWith('http://127.0.0.1:'))
  t3.setDefaultTimeout(12000)
  const startChat = btn(t3, 'Start')
  await startChat.waitFor()
  await shot('00-onboarding')
  const inView = (locator) =>
    locator.evaluate((el) => {
      const b = el.getBoundingClientRect()
      return (
        b.top >= 0 &&
        b.bottom <= innerHeight &&
        el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2))
      )
    })
  report.startVisible = await inView(startChat)
  report.usageVisible = await inView(t3.getByRole('checkbox').first())
  console.log('Compact', report.startVisible, report.usageVisible)
  await startChat.click()
  const offline = btn(t3, 'Offline style')
  await offline.waitFor()
  report.turnSize = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.setSize(1580, 990)
    return w.getSize()
  })
  await delay(800)
  await live()
  assert.equal(await pageNumber(), '1')
  report.initial = await ink('cyan')
  assert.equal(graphHash(test.paper), original)
  assert.equal(turns().length, 0)
  await shot('01-cyan')
  let lastAsset = original
  const conversation = t3.getByRole('region', { name: 'Conversation' })
  for (const [i, request] of requests.entries()) {
    const entry = { request, color: colors[i] }
    report.turns.push(entry)
    const composer = t3
      .getByRole('textbox', { name: /Message/ })
      .or(t3.locator('[contenteditable=true]'))
      .first()
    await composer.click()
    await composer.pressSequentially(request, { delay: 24 })
    assert.equal((await composer.innerText()).trim(), request)
    assert(await offline.isVisible())
    assert(read(path.join(test.work, 'methods.log')).includes('model/list'))
    if (i) assert(await conversation.getByText(requests[0], { exact: true }).isVisible())
    assert.equal(await pageNumber(), '1')
    entry.sent = Date.now()
    await composer.press('Enter')
    const pixels = await ink(entry.color).catch(() => null)
    if (pixels) entry.visibleMs = pixels.when - entry.sent
    entry.visible = pixels || (await ink(null))
    await conversation.getByText(request, { exact: true }).waitFor()
    for (let n = 0; n < 100 && turns().length < i + 1; n++) await delay(80)
    entry.receiver = turns()[i]
    await live()
    await delay(500)
    entry.page = await pageNumber()
    entry.verifiedPixels = await ink(null)
    entry.paperUnchanged = original === graphHash(test.dir)
    entry.workingFigureChanged = lastAsset !== graphHash(test.paper)
    lastAsset = graphHash(test.paper)
    await shot('0' + (i + 2) + '-' + colors[i])
    console.log(JSON.stringify(entry))
  }
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(path.join(state, 'statev2.sqlite'), { readOnly: true })
  try {
    report.turnStatus = db
      .prepare('SELECT status FROM orchestration_v2_projection_provider_turns ORDER BY started_at')
      .all()
      .map((x) => x.status)
    report.items = db
      .prepare('SELECT type FROM orchestration_v2_projection_turn_items ORDER BY ordinal')
      .all()
      .map((x) => x.type)
    report.commands = db
      .prepare(
        "SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE type='command_execution'",
      )
      .all()
      .map((x) => {
        const obj = JSON.parse(x.payload_json)
        const startup = obj.id.startsWith(
          'turn-item:provider:codex:native-item:workspace-preparation%3Arun%3Athread%3A',
        )
        return {
          startup,
          status: obj.status,
          hasProviderTurn: obj.providerTurnId !== null,
          hasNativeItem: obj.nativeItemRef !== null,
        }
      })
    report.providerEvents = read(path.join(test.work, 'events.log'))
      .trim()
      .split('\n')
      .map(JSON.parse)
  } finally {
    db.close()
  }
  const recorded = turns()
  assert.equal(recorded.length, 2)
  assert.equal(recorded[0].thread, recorded[1].thread)
  report.sameThread = true
  assert.deepEqual(report.turnStatus, ['completed', 'completed'])
  // T3 creates a command_execution record for preparing its own workspace
  // before the first provider turn. No other command is expected.
  assert(report.commands.length <= 1)
  assert(report.commands.every((c) => c.startup && !c.hasProviderTurn && !c.hasNativeItem))
  assert(!report.items.some((item) => /tool|file_change/.test(item)))
  const allowedEvents = [
    'turn/started',
    'item/started',
    'item/agentMessage/delta',
    'item/completed',
    'turn/completed',
  ]
  assert.deepEqual(
    report.providerEvents.map((e) => e.method),
    [...allowedEvents, ...allowedEvents],
  )
  assert(
    report.providerEvents.every(
      (e) =>
        (!e.item || e.item === 'agentMessage') &&
        (!e.types || e.types.every((t) => t === 'agentMessage')),
    ),
  )
  report.providerTools = 0
  for (const [i, entry] of report.turns.entries()) {
    assert.equal(entry.receiver.request, i)
    assert.equal(entry.page, '1')
    assert.equal(entry.verifiedPixels.scroll, report.initial.scroll)
    assert(entry.paperUnchanged)
    assert(
      entry.visibleMs !== undefined && entry.verifiedPixels.pixels[entry.color] > 1000,
      'Missing visible ' + entry.color + ' graph',
    )
    assert(entry.workingFigureChanged)
    assert(
      entry.receiver.rendered &&
        entry.receiver.asset &&
        entry.receiver.color &&
        entry.receiver.changed,
      'Missing local receipt for ' + entry.color,
    )
  }
  report.verified = true
  console.log('PASS two visible changes, same thread, stable page 1, no provider tools')
}
fs.mkdirSync(dir, { recursive: true })
session()
  .catch(async (err) => {
    report.error = err.message.slice(0, 450)
    console.error(report.error)
    if (page) await shot('error').catch(() => {})
    process.exitCode = 1
  })
  .finally(async () => {
    await stop()
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(report, null, 2) + '\n')
    test.cleanup()
  })
