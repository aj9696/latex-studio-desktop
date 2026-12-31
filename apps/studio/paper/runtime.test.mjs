import test from 'node:test'
import assert from 'node:assert/strict'
import { pairing, windowsAgentEnvironment } from './runtime.ts'
import { preparePreference, previousCodexCopy, paperHome } from './agent-startup.ts'
import { workingCopyLocation } from './staging.ts'

test('preparing a returning Codex paper is read-only, scoped and skips unfinished work', async (t) => {
  const fs = await import('node:fs/promises')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { DatabaseSync } = await import('node:sqlite')
  const profile = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'studio-startup-')))
  t.after(() => fs.rm(profile, { recursive: true, force: true }))
  const p = { root: join(profile, 'paper') }
  const store = join(profile, 'writing-copies')
  const location = () => previousCodexCopy(profile, store, p)
  await fs.mkdir(p.root)
  const { root, manifest } = await workingCopyLocation(store, p)
  assert.equal(await preparePreference(profile, p), false)
  assert.equal(await preparePreference(profile, p, true), true)
  assert.equal(await location(), undefined)
  await assert.rejects(fs.stat(store), { code: 'ENOENT' })
  await fs.mkdir(root, { recursive: true })
  await fs.writeFile(manifest, '[]')
  const home = paperHome(profile, root)
  const data = join(home, 'userdata')
  await fs.mkdir(data, { recursive: true })
  const db = new DatabaseSync(join(data, 'statev2.sqlite'))
  try {
    db.exec(`
      CREATE TABLE scheduled_tasks(enabled INTEGER);
      CREATE TABLE orchestration_v2_effect_outbox(status TEXT);
      CREATE TABLE orchestration_v2_projection_runs(completed_at TEXT, payload_json TEXT NOT NULL);
      CREATE TABLE orchestration_v2_projection_provider_turns(completed_at TEXT);
      CREATE TABLE orchestration_v2_projection_runtime_requests(status TEXT);
      CREATE TABLE orchestration_v2_projection_turn_items(type TEXT, status TEXT);
      CREATE TABLE orchestration_v2_projection_subagents(origin TEXT, payload_json TEXT NOT NULL);
      CREATE TABLE orchestration_v2_projection_provider_threads(payload_json TEXT NOT NULL);
    `)
    const marker = join(home, 'studio-last-driver')
    const settings = join(data, 'settings.json')
    assert.equal(await location(), undefined)
    await fs.writeFile(marker, 'other')
    assert.equal(await location(), undefined)
    await fs.writeFile(marker, 'codex')
    assert.equal(await location(), root)
    for (const conflict of [
      { defaultModelSelection: { instanceId: 'other' } },
      { providerInstances: { codex: { enabled: false } } },
      { projectSettingsOverrides: { p: { providerInstances: { codex: { enabled: false } } } } },
    ]) {
      await fs.writeFile(settings, JSON.stringify(conflict))
      assert.equal(await location(), undefined)
    }
    await fs.writeFile(settings, JSON.stringify({ defaultModelSelection: { instanceId: 'codex' } }))
    assert.equal(await location(), root)
    for (const [table, ...values] of [
      ['scheduled_tasks', 1],
      ['orchestration_v2_effect_outbox', 'pending'],
      ['orchestration_v2_effect_outbox', 'running'],
      ['orchestration_v2_projection_runs', null, '{}'],
      ['orchestration_v2_projection_runs', 'done', '{"delegatedCompletion":{"delivery":{"taskIds":["a"]}}}'],
      ['orchestration_v2_projection_provider_turns', null],
      ['orchestration_v2_projection_runtime_requests', 'pending'],
      ['orchestration_v2_projection_turn_items', 'user_message', 'pending'],
      ['orchestration_v2_projection_turn_items', 'command_execution', 'running'],
      ['orchestration_v2_projection_turn_items', 'dynamic_tool', 'waiting'],
      ['orchestration_v2_projection_turn_items', 'subagent', 'running'],
      ['orchestration_v2_projection_subagents', 'app_owned', '{"result":null}'],
      ['orchestration_v2_projection_subagents', 'app_owned', '{"result":{},"completionDelivery":{"state":"pending"}}'],
      ['orchestration_v2_projection_provider_threads', '{"pendingBackgroundTasks":[{}]}'],
    ]) {
      db.prepare('INSERT INTO ' + table + ' VALUES(' + values.map(() => '?').join(',') + ')').run(...values)
      assert.equal(await location(), undefined, table)
      db.exec('DELETE FROM ' + table)
    }
    db.exec(`
      INSERT INTO orchestration_v2_projection_runs VALUES('done', '{"delegatedCompletion":{"delivery":null}}');
      INSERT INTO orchestration_v2_projection_turn_items VALUES('user_message', 'completed');
      INSERT INTO orchestration_v2_projection_turn_items VALUES('todo_list', 'running');
      INSERT INTO orchestration_v2_projection_subagents VALUES('app_owned', '{"result":{},"completionDelivery":{"state":"observed"}}');
      INSERT INTO orchestration_v2_projection_provider_threads VALUES('{"pendingBackgroundTasks":[]}');
    `)
    assert.equal(await location(), root)
    assert.equal(await preparePreference(profile, p, false), false)
    assert.equal(await location(), undefined)
    assert.equal(await preparePreference(profile, p, true), true)
    await fs.rename(p.root, p.root + '-before')
    await fs.mkdir(p.root)
    assert.equal(await location(), undefined)
    assert.deepEqual(await fs.readdir(root), [])
    assert.deepEqual(await fs.readdir(p.root), [])
  } finally {
    db.close()
  }
})

test('the agent sees bundled TeX first and keeps installed tools without modifying the host', () => {
  const input = Object.freeze({
    Path: 'C:\\Windows\\System32;C:\\Users\\Writer\\bin;',
    PATH: '"D:\\Program Files\\Agents";D:\\TeXLive\\bin',
    pAtH: 'C:\\Git\\cmd',
    CODEX_HOME: 'D:\\Profiles\\Codex',
    nodefaultcurrentdirectoryinexepath: '',
    Texlive_Windows_Try_External_Perl: '1',
  })
  const env = windowsAgentEnvironment(
    'C:\\Studio Tools\\t3-stock\\t3.exe',
    'C:\\Working Copy',
    input,
  )
  assert.deepEqual(
    Object.keys(env).filter((k) => /^path$/i.test(k)),
    ['PATH'],
  )
  assert.deepEqual(env.PATH.split(';'), [
    'C:\\Studio Tools\\TinyTeX\\bin\\windows',
    'C:\\Windows\\System32',
    'C:\\Users\\Writer\\bin',
    'D:\\Program Files\\Agents',
    'D:\\TeXLive\\bin',
    'C:\\Git\\cmd',
  ])
  assert.equal(env.CODEX_HOME, input.CODEX_HOME)
  assert.equal(env.NoDefaultCurrentDirectoryInExePath, '1')
  assert.equal(env.TEXLIVE_WINDOWS_TRY_EXTERNAL_PERL, '0')
})

test('the working copy and relative directories never enter the command search path', () => {
  const env = windowsAgentEnvironment('D:\\apps\\tools\\t3-stock\\t3.exe', 'C:\\Working Copy', {
    Path: [
      '.',
      '..',
      '',
      'scripts',
      'C:relative',
      '\\bin',
      'C:\\Working Copy',
      'c:/working copy/BIN',
      '"C:\\WORKING COPY\\nested\\bin"',
      'C:\\elsewhere\\..\\Working Copy\\tools',
      'C:\\Working Copy Extras',
    ].join(';'),
  })
  assert.equal(env.PATH, 'D:\\apps\\tools\\TinyTeX\\bin\\windows;C:\\Working Copy Extras')
  assert.throws(() =>
    windowsAgentEnvironment('D:\\app;tools\\t3-stock\\t3.exe', 'C:\\Working Copy', {}),
  )
})

test('only a pairing link for our exact T3 loopback listener enters the native view', () => {
  const origin = 'http://127.0.0.1:37901'
  const url = origin + '/pair#token=isolated-test'
  assert.equal(pairing('  pairingUrl: ' + url, origin), url)
  for (const link of [
    'https://example.org/pair#token=a',
    origin + '.example.org/pair#token=a',
    'http://127.0.0.1:37902/pair#token=a',
    'http://user@127.0.0.1:37901/pair#token=a',
    origin + '/pair?token=a',
    origin + '/pair#token=',
    origin + '/other#token=a',
    'not-a-url',
  ])
    assert.equal(pairing('pairingUrl: ' + link, origin), undefined)
  assert.equal(pairing('other: ' + url, origin), undefined)
})

// STUDIO_T3_TEX_PROBE=1 exercises local T3 tools. Set STUDIO_TEST_EXE to launch
// the packaged Electron app instead. All user-state directories are disposable.
test(
  'stock T3 starts a local ACP provider with the bundled TeX tools in its working copy',
  {
    skip: process.platform !== 'win32' || process.env.STUDIO_T3_TEX_PROBE !== '1',
  },
  async () => {
    const { execFileSync } = await import('node:child_process')
    const { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } = await import('node:fs')
    const { join, dirname, resolve } = await import('node:path')
    const { tmpdir } = await import('node:os')
    const { fileURLToPath } = await import('node:url')
    const { tools } = await import('../scripts/paths.mjs')
    const exe = process.env.STUDIO_TEST_EXE && resolve(process.env.STUDIO_TEST_EXE)
    const root = exe ? join(dirname(exe), 'resources', 'tools') : tools
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'studio-tex-')))
    const system = process.env.SystemRoot
    const env = {
      SystemRoot: system,
      ComSpec: process.env.ComSpec,
      Path: join(system, 'System32') + ';' + system,
      HOME: home,
      USERPROFILE: home,
      TEMP: home,
      TMP: home,
      APPDATA: join(home, 'AppData', 'Roaming'),
      LOCALAPPDATA: join(home, 'AppData', 'Local'),
      CODEX_HOME: join(home, 'codex'),
      CLAUDE_CONFIG_DIR: join(home, 'claude'),
      DO_NOT_TRACK: '1',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:1',
      T3CODE_OTEL_SDK_DISABLED: 'false',
    }
    try {
      for (const d of [
        env.APPDATA,
        env.LOCALAPPDATA,
        env.CODEX_HOME,
        env.CLAUDE_CONFIG_DIR,
        join(home, 't3', 'userdata'),
        join(home, 'Sample report'),
      ])
        mkdirSync(d, { recursive: true })
      writeFileSync(join(home, 'test-profile'), 'disposable', { flag: 'wx' })
      const script = fileURLToPath(new URL('./runtime-tex-probe.mjs', import.meta.url))
      const output = execFileSync(
        process.execPath,
        [
          '--experimental-transform-types',
          script,
          exe ? 'package' : 'server',
          exe || join(root, 't3-stock', 't3.exe'),
        ],
        { cwd: home, env, encoding: 'utf8', timeout: 70000, windowsHide: true },
      )
      const data = JSON.parse(output)
      assert.equal(data.hasPaperLink, false, 'A provider inherited the private editor channel')
      assert.equal(data.inheritedExporter, false, 'A provider inherited the host tracing endpoint')
      assert.equal(data.noCwd, '1')
      assert.equal(data.bin, join(root, 'TinyTeX', 'bin', 'windows'))
      assert.equal(
        realpathSync(data.article).toLowerCase(),
        realpathSync(
          join(root, 'TinyTeX', 'texmf-dist', 'tex', 'latex', 'base', 'article.cls'),
        ).toLowerCase(),
      )
      assert(data.compiled)
      assert.match(data.versions[0], /pdfTeX/i)
      assert.match(data.versions[1], /Latexmk/i)
      assert.match(data.versions[2], /kpathsea/i)
      assert([0, 1].includes(data.draftwatermark))
      console.log(
        'ACP:',
        data.versions.join(' | '),
        'draftwatermark.sty',
        data.draftwatermark === 0 ? 'present' : 'missing',
      )
    } finally {
      if (dirname(home) === realpathSync(tmpdir()) && realpathSync(home) === home)
        rmSync(home, { recursive: true, force: true, maxRetries: 5 })
    }
  },
)
