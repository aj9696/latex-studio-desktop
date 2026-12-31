// Hold-out trial. Default invocation verifies the manifest only. After freeze,
// an authorized operator can run preflight (no submission), then send once.
// Evidence is limited to synthetic documents, redacted assistant replies and
// tool metadata. No command arguments, provider logs or account data are saved.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { _electron } = require('playwright-core')
const setup = require('./setup-fixture.cjs')
const root = path.resolve(__dirname, '../../../..')
const out = path.join(root, 'test-output', 'blind-writer-053')
const sealed = path.join(out, 'sealed')
const packageRoot = path.join(root, 'release', 'studio-tools-053', 'LaTeX Studio Workspace')
const executablePath = path.join(packageRoot, 'LaTeX Studio.exe')
const manifest = 'bb2dbc3df73f78a4e838ef87ec88e4b96362f8496685a1890ac8bc4368174e02'
const model = process.env.STUDIO_BLIND_MODEL || 'gpt-6.3-astra'
const mode = process.argv[2] || 'verify'
const hash = x => createHash('sha256').update(x).digest('hex')
const fileHash = f => hash(fs.readFileSync(f))
const write = (f, x) => fs.writeFileSync(f, JSON.stringify(x, null, 2) + '\n')
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'))
const btn = (p, name) => p.getByRole('button', { name, exact: true })
const wait = ms => new Promise(r => setTimeout(r, ms))
class TrialError extends Error {}
const check = (ok, reason) => { if (!ok) throw new TrialError(reason) }
function safe(err) {
  return err instanceof TrialError ? err.message : err.name + (err.code ? ' ' + err.code : '')
}

// Log only generated schema names, never profile data. The tester uses this
// during preflight to confirm how to count tools in the disposable database.
function trialSchema(t) {
  const tables = t.db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()
  const result = {}
  for (const { name } of tables) {
    if (!/^orchestration_[a-z0-9_]*(?:activit(?:y|ies)|messages|events|turns)$/.test(name)) continue
    result[name] = t.db.prepare('SELECT name FROM pragma_table_info(?)').all(name).map(row => row.name)
  }
  write(path.join(t.output, 'schema.json'), result)
}
async function diagnostics(t) {
  if (!t.client || t.client.isClosed() || !/^http:\/\/127\.0\.0\.1:/.test(t.client.url())) return
  const text = await t.client.locator('body').innerText({ timeout: 1000 })
  write(path.join(t.output, 'controls.json'), {
    codex: /\bCodex\b/i.test(text),
    modelIds: [...new Set(text.match(/\bGPT[-\s]\d+(?:\.\d+)?(?:[-\s](?:astra|codex|mini|pro))*\b/ig) || [])],
    low: /\bLow\b/i.test(text), autoEdit: /Auto-accept edits/i.test(text),
    full: /Full access/i.test(text), signIn: /Sign in/i.test(text),
    editors: await t.client.locator('[contenteditable=true]').count(),
  })
}

function plan() {
  const list = path.join(sealed, 'SHA256SUMS')
  check(fileHash(list) === manifest, 'Sealed manifest changed')
  for (const item of fs.readFileSync(list, 'utf8').trim().split('\n')) {
    const [sum, name] = item.split('  ')
    check(fileHash(path.join(sealed, name)) === sum, 'Sealed file changed')
  }
  return read(path.join(sealed, 'plan.json'))
}
function fingerprint() {
  const files = ['LaTeX Studio.exe', 'resources/app/package.json']
  const dist = 'resources/app/dist/'
  for (const f of fs.readdirSync(path.join(packageRoot, dist)).sort()) {
    if (/\.(?:[cm]?js|html|css)$/.test(f)) files.push(dist + f)
  }
  return hash(JSON.stringify(files.map(f => [f, fileHash(path.join(packageRoot, f))])))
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
  for (const key of ['PATH', 'PATHEXT', 'ProgramFiles', 'ProgramData', 'WINDIR', 'USERNAME', 'USERDOMAIN']) {
    if (process.env[key]) t.env[key] = process.env[key]
  }
  write(t.settings, {
    defaultModelSelection: { instanceId: 'codex', model, options: [{ id: 'reasoningEffort', value: 'low' }] },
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
  check(fs.lstatSync(t.staged).isFile() && fs.realpathSync(t.staged) === t.staged, 'Invalid working copy')
  return fs.readFileSync(t.staged, 'utf8')
}
async function guard(t) {
  const text = await t.client.locator('body').innerText()
  const selected = model.replace(/^gpt-/, '').replace(/\./g, '\\.').replace(/-/g, '[\\s-]*')
  check(new RegExp(selected, 'i').test(text) && /\bLow\b/i.test(text), 'Expected low-effort model not visible')
  check(/Auto-accept edits/i.test(text) && !/Full access/i.test(text), 'Unsafe or unknown access mode')
  check(read(t.settings).defaultRuntimeMode === 'auto-accept-edits', 'Runtime mode changed')
  check(intact(t), 'Original paper modified')
}
async function boot(t, report, compact) {
  const start = Date.now()
  const app = t.app = await _electron.launch({
    executablePath, env: t.env, colorScheme: null, timeout: 30000,
    args: ['--user-data-dir=' + t.profile, '--disable-background-timer-throttling'],
  })
  const page = t.page = await app.firstWindow()
  page.setDefaultTimeout(18000)
  const profile = await app.evaluate(({ app, BrowserWindow, nativeTheme }, compact) => {
    nativeTheme.themeSource = compact ? 'dark' : 'light'
    const w = BrowserWindow.getAllWindows()[0]
    w.setSize(...(compact ? [1100, 740] : [1640, 980]))
    return app.getPath('userData')
  }, compact)
  check(path.resolve(profile) === t.profile, 'Wrong profile')
  t.live = () => page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 30000 })
  await t.live()
  await page.locator('.ls-pdf-page canvas').first().waitFor()
  report.initialLiveMs = Date.now() - start
  check(intact(t) && fs.readdirSync(t.dir).length === 1, 'Unexpected project contents')
  await page.screenshot({ path: path.join(t.output, 'opening.png') })
  if (compact) {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1640, 980))
    await wait(500)
  }
}
async function openAgent(t) {
  await btn(t.page, 'Agent').click()
  const [client] = await Promise.all([
    t.app.context().waitForEvent('page', { timeout: 30000 }),
    btn(t.page, 'Open agent').click(),
  ])
  check(client.url() === 'about:blank' || /^http:\/\/127\.0\.0\.1:/.test(client.url()), 'Unexpected client')
  t.client = client
  client.setDefaultTimeout(20000)
  const editor = t.editor = client.locator('[contenteditable=true]').first()
  const start = btn(client, 'Start')
  await start.or(editor).first().waitFor({ timeout: 30000 })
  if (await start.isVisible()) {
    await client.getByText('Codex', { exact: true }).first().waitFor()
    await start.click()
  }
  await editor.waitFor()
  await client.getByText(/Auto-accept edits/i).first().waitFor()
  await wait(700)
  check(/^http:\/\/127\.0\.0\.1:/.test(client.url()), 'Nonlocal T3 client')
  await guard(t)
  check(hash(staged(t)) === t.original, 'Different initial working copy')
  check(fs.readdirSync(t.paper).every(f => f === 'main.tex' || f.startsWith('.')), 'Unexpected staged file')
  check(!(await editor.innerText()).trim(), 'Nonempty initial draft')
  const { DatabaseSync } = require('node:sqlite')
  const db = path.join(t.state, 'statev2.sqlite')
  check(fs.realpathSync(db) === db, 'Unexpected database path')
  t.db = new DatabaseSync(db, { readOnly: true })
  check(turns(t).length === 0, 'Nonempty temporary provider history')
  if (mode === 'preflight') trialSchema(t)
}
function turns(t) {
  return t.db.prepare('SELECT status, started_at, completed_at FROM orchestration_v2_projection_provider_turns ORDER BY started_at').all()
}

function redact(s) {
  return s.replace(/[A-Za-z]:[\\/][^\r\n)\]]*/g, '[local file]')
    .replace(/(?:https?|file):\/\/\S+/gi, '[link]')
    .replace(/\b\S+@\S+\b/g, '[address]')
    .replace(/[a-zA-Z0-9_=-]{28,}/g, '[identifier]')
    .slice(0, 1800)
}
function trace(t, label, start) {
  const events = t.db.prepare('SELECT sequence, event_type, occurred_at, payload_json FROM orchestration_v2_events WHERE sequence>? ORDER BY sequence').all(start)
  const allow = /^[a-zA-Z0-9_.:/-]{1,85}$/
  const entries = []
  for (const e of events) {
    if (!allow.test(e.event_type) || /delta|token|usage|reason|message/i.test(e.event_type)) continue
    const fields = {}
    function scan(obj, trail = '', depth = 0) {
      if (!obj || typeof obj !== 'object' || depth > 8) return
      for (const [name, value] of Object.entries(obj)) {
        if (!/^\w{1,50}$/.test(name)) continue
        const key = trail + name
        if (/arguments|input|result|output|command|content|detail|secret|environment|settings|account|metadata|config/i.test(name)) continue
        if (typeof value === 'string' && /^(?:kind|type|name|server(?:Name)?|tool(?:Name|Kind|Type)?|item(?:Type|Kind)|status|model|driver|provider|phase|reasoningEffort)$/i.test(name) && allow.test(value)) fields[key] = value
        else if (typeof value === 'string' && /^(?:itemId|callId|toolCallId)$/i.test(name)) fields[key] = hash(value).slice(0, 8)
        else if (typeof value === 'object') scan(value, key + '.', depth + 1)
      }
    }
    scan(JSON.parse(e.payload_json))
    entries.push({ seq: e.sequence, type: e.event_type, at: e.occurred_at, ...fields })
  }
  const messages = t.db.prepare("SELECT updated_at, search_text FROM orchestration_v2_projection_messages WHERE role='assistant' ORDER BY created_at").all()
    .filter(m => m.search_text).map(m => ({ at: m.updated_at, text: redact(m.search_text) }))
  write(path.join(t.output, label + '-activity.json'), { entries, messages })
}

// Compare visible pixels on the first sheet after a paint opportunity.
// No PDF text, code or IPC state is substituted for the displayed change.
function watch(canvas) {
  const read = c => c.getContext('2d').getImageData(0, 0, c.width, c.height).data
  const before = read(canvas)
  let prev, dirty, visible, live, stopped = false
  function frame() {
    if (stopped) return
    const next = document.querySelector('.ls-pdf-page canvas')
    const state = document.querySelector('.ls-pdf-state')?.textContent
    if (next && next !== prev) {
      dirty = false
      if (next !== canvas && next.width === canvas.width && next.height === canvas.height) {
        const box = next.getBoundingClientRect()
        const rect = next.closest('.ls-pdf-viewport').getBoundingClientRect()
        const row = y => Math.floor(Math.max(0, Math.min(1, (y - box.top) / box.height)) * next.height)
        const col = x => Math.floor(Math.max(0, Math.min(1, (x - box.left) / box.width)) * next.width)
        const data = read(next)
        let different = 0
        const endY = row(Math.min(innerHeight, rect.bottom))
        const endX = col(Math.min(innerWidth, rect.right))
        const startX = col(Math.max(0, rect.left))
        for (let y = row(Math.max(0, rect.top)); y < endY && !dirty; y++) {
          for (let x = startX; x < endX; x++) {
            const offset = (y * next.width + x) * 4
            if (Math.abs(before[offset] - data[offset]) > 8 && ++different > 120) { dirty = true; break }
          }
        }
      }
      prev = next
    } else if (next && dirty && (state === 'Quick preview' || state === 'Live')) {
      visible ??= Date.now()
      if (state === 'Live') live ??= Date.now()
    }
    if (!live) requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
  return () => { stopped = true; return { visible, live } }
}

async function evidence(t, label) {
  await t.live()
  const prefix = path.join(t.output, label)
  const file = prefix + '.pdf'
  await t.app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, file)
  await btn(t.page, 'Export PDF').click()
  await t.page.locator('.message').filter({ hasText: path.basename(file) }).first().waitFor()
  await t.page.locator('#preview').screenshot({ path: prefix + '.png' })
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: new Uint8Array(fs.readFileSync(file)), useSystemFonts: true, isEvalSupported: false })
  const pages = []
  try {
    const pdf = await task.promise
    for (let n = 1; n <= pdf.numPages; n++) {
      const p = await pdf.getPage(n)
      const { items } = await p.getTextContent()
      pages.push({ view: p.view, items: items.filter(i => i.str?.trim()).map(i => ({
        text: i.str, font: i.fontName, x: i.transform[4], y: i.transform[5], width: i.width, height: i.height,
      })) })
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

async function submit(t, request, result, label) {
  const editor = t.editor
  await editor.click()
  check(!(await editor.innerText()).trim(), 'Nonempty draft')
  await editor.pressSequentially(request, { delay: 5 })
  check((await editor.innerText()).trim() === request, 'Composer changed request')
  await guard(t)
  await editor.screenshot({ path: path.join(t.output, label + '-composer.png') })
  const before = staged(t)
  const count = turns(t).length
  t.traceStart = t.db.prepare('SELECT coalesce(max(sequence),0) AS seq FROM orchestration_v2_events').get().seq
  const timing = await t.page.locator('.ls-pdf-page canvas').first().evaluateHandle(watch)
  // One immutable dispatch marker per request, even if Playwright fails mid-send.
  fs.writeFileSync(path.join(t.output, label + '.sent'), hash(request), { flag: 'wx' })
  const sent = Date.now()
  result.sentAt = new Date(sent).toISOString()
  await editor.press('Enter')
  while (Date.now() - sent < 150000) {
    if (result.writeMs == null && fs.existsSync(t.staged) && staged(t) !== before) result.writeMs = Date.now() - sent
    const turn = turns(t)[count]
    if (turn?.completed_at) {
      result.status = turn.status
      result.completedMs = Date.parse(turn.completed_at) - sent
      break
    }
    await wait(80)
  }
  result.status ??= 'timed out'
  await wait(1100)
  try { trace(t, label, t.traceStart) } catch (err) { result.traceFailure = safe(err) }
  const times = await timing.evaluate(stop => stop())
  await timing.dispose()
  for (const field of ['visible', 'live']) result[field + 'Ms'] = times[field] ? times[field] - sent : null
  result.originalIntact = intact(t)
  result.originalFileCount = fs.readdirSync(t.dir).length
  result.visibleWorkingFileCount = fs.readdirSync(t.paper).filter(f => !f.startsWith('.')).length
  const current = staged(t)
  result.changed = current !== before
  result.source = hash(current)
  fs.writeFileSync(path.join(t.output, label + '.tex'), current)
  result.finalState = await t.page.locator('.ls-pdf-state').first().innerText()
  console.log(label, result.status, 'first change', result.visibleMs, 'Live', result.liveMs, 'done', result.completedMs)
  result.export = await evidence(t, label)
  check(result.status === 'completed' && result.originalIntact, 'Stopped after failed or unsafe turn')
}

async function trial(entry, dir, compact) {
  const t = setup()
  t.output = path.join(dir, entry.id)
  fs.mkdirSync(t.output)
  const report = { id: entry.id, turns: [] }
  const record = () => write(path.join(t.output, 'results.json'), report)
  let phase = 'setup'
  try {
    prepare(t, entry.id)
    phase = 'open'
    await boot(t, report, compact)
    phase = 'initial export'
    report.initial = await evidence(t, 'before')
    phase = 'native T3 preflight'
    await openAgent(t)
    console.log(entry.id, 'Native model, permission and isolated paper checked')
    if (mode === 'preflight') {
      await t.editor.click()
      await t.editor.pressSequentially('Discard this draft.')
      await t.editor.press('Control+a')
      await t.editor.press('Backspace')
      check(!(await t.editor.innerText()).trim() && turns(t).length === 0, 'Unsent draft check failed')
    } else {
      for (const [i, turn] of entry.turns.entries()) {
        phase = 'turn-' + (i + 1)
        const result = { requestHash: hash(turn.request) }
        report.turns.push(result)
        await submit(t, turn.request, result, phase)
        record()
      }
      phase = 'undo'
      const undo = btn(t.page, 'Undo')
      if (await undo.isVisible()) {
        await undo.click()
        await wait(1200)
        report.undo = { originalIntact: intact(t), source: hash(staged(t)), export: await evidence(t, 'undo') }
      }
    }
    report.finished = true
  } catch (err) {
    report.failure = { phase, reason: safe(err) }
    report.failure.harnessLine = err.stack?.match(/blind-writer\.cjs:(\d+):/)?.[1]
    console.error(entry.id, phase, safe(err))
    if (/^turn-/.test(phase) && t.db && t.traceStart != null) {
      try { trace(t, phase, t.traceStart) } catch {}
    }
    await diagnostics(t).catch(() => {})
    if (t.page) await t.page.screenshot({ path: path.join(t.output, 'failed.png') }).catch(() => {})
  } finally {
    record()
    t.db?.close()
    if (t.app) {
      await t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.destroy()).catch(() => {})
      await t.app.close().catch(() => {})
    }
    try { t.cleanup() } catch { console.error('Temporary profile cleanup incomplete') }
  }
  return report
}
async function main() {
  const { cases } = plan()
  console.log('Manifest verified', manifest)
  if (mode === 'verify') return
  check(mode === 'preflight' || mode === 'send', 'Use verify, preflight or send')
  check(/^gpt-[0-9]+(?:\.[0-9]+)?(?:-[a-z0-9]+)*$/.test(model), 'Unexpected model id')
  const build = fingerprint()
  const signature = { manifest, model, build }
  const ready = path.join(out, 'ready.json')
  let dir
  if (mode === 'send') {
    check(process.env.STUDIO_LIVE_CODEX === 'send' &&
      JSON.stringify(read(ready)) === JSON.stringify(signature), 'Need explicit opt-in and matching successful preflight')
    dir = path.join(out, 'submitted')
    fs.mkdirSync(dir)
  } else {
    dir = fs.mkdtempSync(path.join(out, 'preflight-'))
  }
  write(path.join(dir, 'run.json'), signature)
  const reports = []
  for (const [i, entry] of cases.entries()) {
    check(fingerprint() === build, 'Build changed')
    reports.push(await trial(entry, dir, mode === 'preflight' && i === 0))
  }
  check(reports.every(r => r.finished), 'Some trials did not finish')
  if (mode === 'preflight') write(ready, signature)
  console.log(mode, 'finished', build)
}
main().catch(err => { console.error(safe(err)); process.exitCode = 1 })
