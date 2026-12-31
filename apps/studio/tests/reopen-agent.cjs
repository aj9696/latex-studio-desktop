// A packaged application and a disposable local Codex protocol peer. No user
// profile, cloud provider, real credentials, or hand-written stage manifest.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { _electron } = require('playwright-core')
const { output } = require('../scripts/paths.mjs')
const executablePath =
  process.env.STUDIO_TEST_EXE || path.join(output, 'LaTeX Studio Workspace', 'LaTeX Studio.exe')
const test = require('./setup-fixture.cjs')()
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const read = (file) => fs.readFileSync(file, 'utf8')
const log = path.join(test.work, 'tools.log')
const trace = () => (fs.existsSync(log) ? read(log) : '')
const vault = path.dirname(test.paper)
const recovery = path.join(vault, '.recovery')
const baseline = () => new Map(JSON.parse(read(path.join(vault, '.base.json')))).get('main.tex')
const button = (page, name) => page.getByRole('button', { name, exact: true })
const live = (page) => page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor()
const shots = process.env.STUDIO_TEST_SHOTS
async function shot(page, name) {
  if (!shots) return
  fs.mkdirSync(shots, { recursive: true })
  await page.screenshot({ path: path.join(shots, name + '.png') })
}
let app
let phase = 'fixture'

function offlineOnly() {
  const shim = path.join(test.work, 'codex.cmd')
  fs.writeFileSync(
    shim,
    [
      '@echo off',
      'if "%~1"=="--version" (echo codex-cli 0.210.0 & exit /b 0)',
      '"' +
        process.execPath +
        '" "' +
        path.join(__dirname, 'tools-peer.cjs') +
        '" "' +
        test.work +
        '"',
      '',
    ].join('\r\n'),
    { flag: 'wx' },
  )
  fs.writeFileSync(
    path.join(test.profile, 't3', digest(test.paper), 'userdata', 'settings.json'),
    JSON.stringify({
      defaultRuntimeMode: 'auto-accept-edits',
      defaultModelSelection: { instanceId: 'codex', model: 'offline-tools' },
      providerInstances: {
        codex: {
          driver: 'codex',
          displayName: 'Offline studio tools',
          enabled: true,
          config: { binaryPath: shim, homePath: test.env.CODEX_HOME },
        },
        claudeAgent: { driver: 'claudeAgent', enabled: false },
      },
    }),
  )
  test.env.PATH = test.work + ';' + test.env.PATH
}

async function launch(first) {
  phase = first ? 'first launch' : 'reopen paper'
  app = await _electron.launch({
    executablePath,
    env: test.env,
    args: ['--user-data-dir=' + test.profile, '--disable-background-timer-throttling'],
  })
  const page = await app.firstWindow()
  const profile = await app.evaluate(({ app, BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setSize(1640, 970)
    return app.getPath('userData')
  })
  assert.equal(profile, test.profile)
  page.setDefaultTimeout(25000)
  await live(page)
  phase = first ? 'initialize agent' : 'open previously enabled agent'
  const [chat] = await Promise.all([
    app.context().waitForEvent('page', { timeout: 30000 }),
    (async () => {
      await button(page, 'Agent').click()
      if (first) await button(page, 'Open agent').click()
    })(),
  ])
  chat.setDefaultTimeout(25000)
  const start = button(chat, 'Start')
  const editor = chat.locator('[contenteditable=true]').first()
  await start.or(editor).first().waitFor()
  if (await start.isVisible()) await start.click()
  await editor.waitFor()
  await chat
    .getByText(/Offline studio tools/i)
    .first()
    .waitFor()
  assert.match(await chat.locator('body').innerText(), /Auto-accept edits/i)
  return { page, chat, editor }
}

async function shutdown() {
  if (!app) return
  await app
    .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.destroy())
    .catch(() => {})
  await app.close().catch(() => {})
  app = undefined
}

function verifyArchive(...versions) {
  assert(fs.existsSync(recovery), 'The previous working copy was not archived.')
  const archived = fs
    .readdirSync(recovery, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => path.join(recovery, e.name, 'main.tex'))
    .filter((item) => fs.existsSync(item))
  const actual = archived.map((item) => {
    const saved = fs.realpathSync(item)
    assert(!saved.toLowerCase().startsWith(fs.realpathSync(test.paper).toLowerCase() + path.sep))
    return digest(fs.readFileSync(saved))
  })
  assert.deepEqual(
    actual.sort(),
    versions.map(digest).sort(),
    'Archive each exact version only once.',
  )
}

async function liveConflict({ page, chat, editor }, author, old) {
  phase = 'concurrent unsaved source and live tool change'
  const source = page.locator('.cm-content').first()
  if (!(await source.isVisible())) await button(page, 'Show source').click()
  await source.click()
  await page.keyboard.press('Control+Home')
  const alternate = author.replace('Current field notes', 'Proposed field notes')
  const note = '% Unpublished author note.\n'
  // Simulate a filesystem write between sync ticks while the editor also changes.
  fs.writeFileSync(test.staged, alternate)
  await page.keyboard.insertText(note)
  const conflict = page.locator('.paper-review', {
    hasText: /Edited in both places|Both copies changed/i,
  })
  await conflict.waitFor({ timeout: 8000 })
  await live(page)
  assert((await source.innerText()).includes('Unpublished author note.'))
  assert.equal(read(test.staged), alternate)
  assert.equal(read(test.source), author)
  verifyArchive(old)

  phase = 'preflight refusal on a real conflict'
  const before = trace()
  const userMessage = 'Update the title of the report.'
  await editor.click()
  await editor.pressSequentially(userMessage)
  assert.equal((await editor.innerText()).trim(), userMessage)
  const start = Date.now()
  await editor.press('Enter')
  let elapsed
  try {
    await chat
      .getByText(/Open View changes in Studio/i)
      .first()
      .waitFor({ timeout: 9000 })
    elapsed = Date.now() - start
  } finally {
    await shot(chat, 'blocked-chat')
  }
  assert.equal(trace(), before, 'Conflict reached the provider or called tools.')
  await shot(page, 'live-conflict')
  console.log('PASS actionable preflight refusal in ' + elapsed + ' ms. No new tool calls.')

  phase = 'inspecting both versions and keeping the unsaved draft'
  await button(page, 'View changes').click()
  const dialog = page.locator('.paper-diff')
  await dialog.waitFor()
  await shot(page, 'changes')
  const diff = await dialog.innerText()
  assert.match(diff, /Unpublished author note/)
  assert.match(diff, /Proposed field notes/)
  await button(dialog, 'Keep my draft').click()
  await conflict.waitFor({ state: 'hidden' })
  await dialog.waitFor({ state: 'hidden' })
  await page.locator('.paper-review', { hasText: 'Draft kept' }).waitFor()
  await live(page)
  await shot(page, 'kept-draft')
  assert.equal(read(test.staged), note + author)
  assert.equal(baseline(), digest(note + author))
  assert.equal(read(test.source), author)
  assert((await source.innerText()).includes('Unpublished author note.'))
  assert.equal(trace(), before)
  verifyArchive(old, alternate)
  console.log(
    'PASS live conflict preview and Keep my draft archived the other copy. Unsaved text retained.',
  )
}

async function checkExport(page, expected, absent) {
  const dest = path.join(test.work, expected + '.pdf')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, dest)
  await button(page, 'Export PDF').click()
  await page
    .locator('.message', { hasText: path.basename(dest) })
    .first()
    .waitFor()
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({
    data: new Uint8Array(fs.readFileSync(dest)),
    isEvalSupported: false,
    useSystemFonts: true,
  })
  try {
    const pdf = await task.promise
    assert.equal(pdf.numPages, 2)
    const first = await pdf.getPage(1)
    const text = (await first.getTextContent()).items
      .map((i) => i.str)
      .join('')
      .normalize('NFKC')
      .replace(/\s/g, '')
    assert(text.includes(expected) && !text.includes(absent))
    assert(text.includes('Currentfieldnotes') && !text.includes('Earlierabstract'))
  } finally {
    await task.destroy()
  }
}

async function run() {
  offlineOnly()
  await launch(true)
  const initial = read(test.staged)
  assert.equal(baseline(), digest(initial))
  assert.equal(initial, read(test.source).replace(/\r\n/g, '\n'))
  await shutdown()
  phase = 'prepare divergent copies while closed'
  const author = initial.replace('Spreading of a Gaussian Wave Packet', 'Current field notes')
  const old = Buffer.from(
    initial
      .replace('A narrow wave packet', 'Earlier abstract. A narrow wave packet')
      .replace(
        '\\begin{document}',
        [
          '\\usepackage{draftwatermark}',
          '\\SetWatermarkColor[rgb]{1,0,0}',
          '\\begin{document}',
        ].join('\n'),
      )
      .replaceAll('\n', '\r\n'),
  )
  assert(author.includes('Current field notes') && old.includes('Earlier abstract'))
  fs.writeFileSync(test.source, author)
  fs.writeFileSync(test.staged, old)
  assert.equal(baseline(), digest(initial))
  console.log('SETUP saved author draft, old baseline and conflicting private source.')

  const session = await launch(false)
  const { page, editor } = session
  phase = 'preserving the current draft before Send'
  assert.equal(read(test.source), author)
  phase = 'reconciling the stale copy before Send'
  assert.equal(read(test.staged), author, 'A stale private copy still blocks the current paper.')
  phase = 'checking the baseline and archive before Send'
  assert.equal(baseline(), digest(author))
  await page.locator('.paper-review', { hasText: 'Draft kept' }).waitFor()
  assert.equal(await page.getByText(/Edited in both places|Both copies changed/i).count(), 0)
  verifyArchive(old)
  assert(!trace().includes('latex_read'))
  await shot(page, 'recovered')
  console.log('PASS author draft active and private copy archived intact before Send.')

  phase = 'native tool edit'
  await editor.click()
  await editor.pressSequentially('Set the author to Rina Cho and check page one.')
  await editor.press('Enter')
  const end = Date.now() + 45000
  while (Date.now() < end && !/verified preview|tool sequence stopped/.test(trace()))
    await wait(125)
  assert(trace().includes('verified preview') && trace().includes('diagnostic confirmed'))
  const undo = button(page, 'Undo')
  await undo.waitFor()
  await live(page)
  assert.equal(read(test.source), author)
  assert.equal(read(test.staged), author.replace('Mira Shah', 'Rina Cho'))
  phase = 'export after corrected edit'
  await checkExport(page, 'RinaCho', 'MiraShah')
  phase = 'Undo and restored PDF'
  await undo.click()
  await live(page)
  await page.locator('.status', { hasText: 'Unsaved changes' }).waitFor({ state: 'hidden' })
  await checkExport(page, 'MiraShah', 'RinaCho')
  assert.equal(read(test.source), author)
  assert.equal(read(test.staged), author)
  assert.equal(baseline(), digest(author))
  verifyArchive(old)
  console.log('PASS authenticated repair and edit, Live, two exports, Undo and lossless recovery.')
  await liveConflict(session, author, old)
}
run()
  .catch((e) => {
    // Keep local launch credentials and RPC arguments out of reports.
    console.error(
      'Stopped during ' +
        phase +
        ' (' +
        e.name +
        '). Tool steps: ' +
        trace().trim().split('\n').join(' > '),
    )
    process.exitCode = 1
  })
  .finally(async () => {
    await shutdown()
    test.cleanup()
  })
