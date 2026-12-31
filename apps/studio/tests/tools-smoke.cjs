// One packaged Studio turn, strictly offline. A disposable Codex peer sends
// real authenticated tool calls and repairs a deliberately invalid first edit.
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { _electron } = require('playwright-core')
const { output } = require('../scripts/paths.mjs')
const executablePath =
  process.env.STUDIO_TEST_EXE || path.join(output, 'LaTeX Studio Workspace', 'LaTeX Studio.exe')
const test = require('./setup-fixture.cjs')()
const log = path.join(test.work, 'tools.log')
const trace = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '')
const btn = (page, name) => page.getByRole('button', { name, exact: true })
const read = (file) => fs.readFileSync(file, 'utf8')
const shim = path.join(test.work, 'codex.cmd')
const settings = path.join(
  test.profile,
  't3',
  createHash('sha256').update(test.paper).digest('hex'),
  'userdata',
  'settings.json',
)
let app,
  phase = 'setup'
async function exportAuthor(page, label, expected, absent) {
  const dest = path.join(test.work, label + '.pdf')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, dest)
  await btn(page, 'Export PDF').click()
  await page
    .locator('.message')
    .filter({ hasText: path.basename(dest) })
    .first()
    .waitFor()
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({
    data: new Uint8Array(fs.readFileSync(dest)),
    useSystemFonts: true,
    isEvalSupported: false,
  })
  try {
    const pdf = await task.promise
    assert.equal(pdf.numPages, 2)
    const first = await pdf.getPage(1)
    const text = (await first.getTextContent()).items
      .map((i) => i.str)
      .join('')
      .replace(/\s/g, '')
    assert(text.includes(expected) && !text.includes(absent))
  } finally {
    await task.destroy()
  }
}
async function run() {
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
    settings,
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
  phase = 'isolated launch'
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
  const live = () =>
    page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 30000 })
  await live()
  const original = read(test.source)
  assert(original.includes('\\author{Mira Shah}'))
  // Initialize only this disposable author folder. The T3 working copy has
  // no repository, so the peer must go through Studio to get the right status.
  const git = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'cmd', 'git.exe')
  const checkGit = fs.existsSync(git)
  if (checkGit) {
    phase = 'temporary Git repository'
    execFileSync(git, ['init', '-q', '--template=', '--initial-branch=offline-test'], {
      cwd: test.dir,
      windowsHide: true,
      env: { ...test.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' },
    })
    fs.writeFileSync(path.join(test.dir, '.env'), 'disposable', { flag: 'wx' })
    fs.writeFileSync(path.join(test.work, 'test-studio-git'), 'disposable', { flag: 'wx' })
  }
  phase = 'local agent onboarding'
  await btn(page, 'Agent').click()
  const [chat] = await Promise.all([
    app.context().waitForEvent('page'),
    btn(page, 'Open agent').click(),
  ])
  chat.setDefaultTimeout(20000)
  await btn(chat, 'Start').click()
  const editor = chat.locator('[contenteditable=true]').first()
  await editor.waitFor()
  await chat
    .getByText(/Offline studio tools/i)
    .first()
    .waitFor()
  assert.match(await chat.locator('body').innerText(), /Auto-accept edits/i)
  phase = 'authenticated read, error, correction and preview'
  await editor.click()
  await editor.pressSequentially(
    'Set the author to Rina Cho and check page one.' +
      (checkGit ? ' Check local Git status before and after.' : ''),
  )
  await editor.press('Enter')
  // The virtualized chat may hide the final item. Observe the peer's
  // confirmation, then verify T3 persisted a completed turn below.
  await new Promise((resolve, reject) => {
    const watcher = fs.watch(test.work, check)
    const timer = setTimeout(() => {
      watcher.close()
      reject(Error('Peer did not finish.'))
    }, 45000)
    function check() {
      if (!/verification finished|tool sequence stopped/.test(trace())) return
      watcher.close()
      clearTimeout(timer)
      resolve()
    }
    check()
  })
  assert(trace().includes('verification finished'))
  if (checkGit) {
    assert(trace().includes('verified read-only Git'))
    assert.equal(read(path.join(test.dir, '.git', 'HEAD')).trim(), 'ref: refs/heads/offline-test')
    assert.equal(fs.existsSync(path.join(test.dir, '.git', 'index')), false)
    assert.equal(fs.existsSync(path.join(test.paper, '.git')), false)
    console.log('PASS authenticated Git status before and after an unsaved edit.')
  }
  phase = 'unsaved correction'
  const undo = btn(page, 'Undo')
  await undo.waitFor()
  await live()
  assert.equal(read(test.source), original)
  assert.equal(read(test.staged), original.replace(/\r\n/g, '\n').replace('Mira Shah', 'Rina Cho'))
  const shots = process.env.STUDIO_TEST_SHOTS
  if (checkGit && shots) {
    fs.mkdirSync(shots, { recursive: true })
    await chat.getByText(/Offline check passed/).first().waitFor()
    // The agent lives in a native child view outside the main renderer.
    const png = await app.evaluate(async ({ desktopCapturer, BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      const [width, height] = win.getSize()
      const windows = await desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: { width, height },
      })
      return windows.find((w) => w.id === win.getMediaSourceId())?.thumbnail.toPNG().toString('base64')
    })
    assert(png, 'Could not capture the test window')
    fs.writeFileSync(path.join(shots, 'unsaved-edit.png'), Buffer.from(png, 'base64'))
    await chat.screenshot({ path: path.join(shots, 'offline-peer.png') })
  }
  phase = 'independent PDF check'
  await exportAuthor(page, 'corrected', 'RinaCho', 'MiraShah')
  phase = 'one Undo'
  await undo.click()
  await live()
  await page.locator('.status', { hasText: 'Unsaved changes' }).waitFor({ state: 'hidden' })
  await exportAuthor(page, 'restored', 'MiraShah', 'RinaCho')
  assert.equal(read(test.source), original)
  assert.equal(read(test.staged), original.replace(/\r\n/g, '\n'))
  phase = 'turn completion'
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(path.join(path.dirname(settings), 'statev2.sqlite'), {
    readOnly: true,
  })
  try {
    const turns = db.prepare('SELECT status FROM orchestration_v2_projection_provider_turns').all()
    assert.equal(turns.length, 1)
    assert.equal(turns[0].status, 'completed')
  } finally {
    db.close()
  }
  console.log(
    'PASS authenticated T3 tools, structured TeX diagnostic, same-turn repair, preview, two independent exports and Undo.',
  )
}
run()
  .catch(() => {
    // Do not log private headers, endpoint, session identifiers, or model inputs.
    console.error(
      'Stopped during ' + phase + '. Tool steps: ' + trace().trim().split('\n').join(' > '),
    )
    process.exitCode = 1
  })
  .finally(async () => {
    if (app) {
      await app
        .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.destroy())
        .catch(() => {})
      await app.close().catch(() => {})
    }
    test.cleanup()
  })
