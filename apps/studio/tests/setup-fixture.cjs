// Isolated Windows profile with a local T3 ACP fixture. This module never launches
// Studio. Call setup() or setup(parentDirectory) and pass profile and env to the
// executable. Call cleanup() after closing the app.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const hash = (x) => createHash('sha256').update(x).digest('hex')

module.exports = function setup(parentDirectory = os.tmpdir()) {
  fs.mkdirSync(parentDirectory, { recursive: true })
  const base = fs.realpathSync(parentDirectory)
  const work = fs.realpathSync(fs.mkdtempSync(path.join(base, 'studio-provider-')))
  const profile = path.join(work, 'profile')
  const dir = path.join(profile, 'Wave packet dynamics')
  const paper = path.join(
    profile,
    'writing-copies',
    hash(dir.toLowerCase()).slice(0, 24),
    path.basename(dir),
  )
  const state = path.join(profile, 't3', hash(paper), 'userdata')
  const source = path.join(dir, 'main.tex')
  const staged = path.join(paper, 'main.tex')
  const marker = path.join(work, 'test-studio-profile')
  const fixtureLog = path.join(work, 'fixture-events.log')

  const root = process.env.SystemRoot
  // Keep credentials, profile settings and installed agent commands out of this run.
  // TeX needs AppData/Roaming inside the synthetic Windows profile.
  const env = {
    SystemRoot: root,
    PATH: root + '\\System32;' + root,
    TEMP: work,
    TMP: work,
    APPDATA: path.join(work, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(work, 'AppData', 'Local'),
    USERPROFILE: work,
    HOME: work,
    CODEX_HOME: path.join(work, '.codex'),
    CLAUDE_CONFIG_DIR: path.join(work, '.claude'),
    DO_NOT_TRACK: '1',
    T3CODE_TELEMETRY_ENABLED: 'false',
    NO_COLOR: '1',
    ComSpec: process.env.ComSpec,
  }

  for (const folder of [
    state,
    env.CODEX_HOME,
    env.CLAUDE_CONFIG_DIR,
    env.APPDATA,
    env.LOCALAPPDATA,
  ])
    fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(marker, 'disposable', { flag: 'wx' })
  fs.writeFileSync(
    path.join(state, 'settings.json'),
    JSON.stringify({
      defaultModelSelection: { instanceId: 'paperFixture', model: 'test-model' },
      providerInstances: {
        codex: { driver: 'codex', enabled: false },
        claudeAgent: { driver: 'claudeAgent', enabled: false },
        paperFixture: {
          driver: 'acpRegistry',
          displayName: 'Offline paper fixture',
          enabled: true,
          config: {
            source: 'local',
            commandPath: process.execPath,
            commandArgs: [path.join(__dirname, 'provider-fixture.cjs'), paper, work],
          },
        },
      },
    }),
    { flag: 'wx' },
  )

  function cleanup() {
    if (
      path.dirname(work) === base &&
      /^studio-provider-[A-Za-z0-9]{6}$/.test(path.basename(work)) &&
      fs.realpathSync(work) === work &&
      fs.readFileSync(marker, 'utf8') === 'disposable'
    ) {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 })
    }
  }
  return { work, profile, env, dir, paper, source, staged, fixtureLog, cleanup }
}
