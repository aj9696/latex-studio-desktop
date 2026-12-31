import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { output } from '../../scripts/paths.mjs'

const { values: args } = parseArgs({
  options: {
    exe: { type: 'string' },
    out: { type: 'string' },
    runs: { type: 'string' },
    only: { type: 'string' },
    compare: { type: 'string' },
    'report-only': { type: 'boolean' },
    help: { type: 'boolean' },
  },
})
const lanes = {
  writing: 'writing.cjs',
  agent: 'agent.cjs',
  scale: 'scale.mjs',
  context: 'context.mjs',
  language: 'language.mjs',
}
if (args.help) {
  console.log(
    'npm run benchmark -- [--runs 3] [--exe path] [--out directory] [--only writing,scale,context] [--compare previous/results.json]\nUse --report-only --out directory to rebuild the report from saved observations. No live requests.',
  )
  process.exit(0)
}
const start = new Date()
const root = path.resolve(
  args.out ||
    path.join(output, '..', 'test-output', 'benchmarks', start.toISOString().replaceAll(':', '-')),
)
if (args['report-only'] && !args.out) throw Error('Pass --out for the run to reopen.')
// 0.5.3 removed the grammar that made immediate changes from raw chat text.
// Keep earlier reports readable without counting their scripted replies as model work.
const available = ['writing', 'scale', 'context']
const selected = args.only?.split(',') ?? available
if (!args['report-only'] && selected.some((k) => !available.includes(k)))
  throw Error(
    'Old chat fixtures are for historical reports only. Use npm run tools:smoke for tool integration or a sealed live evaluation.',
  )
if (
  !selected.every((key) => Object.hasOwn(lanes, key)) ||
  new Set(selected).size !== selected.length
)
  throw Error('Unknown or duplicate suite. See --help.')
const previous = args.compare ? JSON.parse(fs.readFileSync(args.compare, 'utf8')) : null
const metadata = path.join(root, 'environment.json')
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const write = (file, data) =>
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
if (!args['report-only']) {
  const exe = path.resolve(
    args.exe ||
      process.env.STUDIO_TEST_EXE ||
      path.join(output, 'LaTeX Studio Workspace', 'LaTeX Studio.exe'),
  )
  if (!fs.existsSync(exe)) throw Error('Pass --exe for a packaged Studio executable.')
  const app = path.join(path.dirname(exe), 'resources', 'app')
  const runs = Number(args.runs ?? 3)
  if (!Number.isInteger(runs) || runs < 1 || runs > 30)
    throw Error('--runs must be between 1 and 30.')
  const source = fileURLToPath(new URL('../../src/', import.meta.url))
  function fingerprint(dir, files) {
    const hash = createHash('sha256')
    for (const file of files.sort()) hash.update(file).update(fs.readFileSync(path.join(dir, file)))
    return hash.digest('hex')
  }
  const info = {
    schema: 1,
    version: read(path.join(app, 'package.json')).version,
    runs,
    build: fingerprint(app, [
      'dist/main.cjs',
      'dist/renderer.js',
      'dist/preload.cjs',
      'dist/studio-recolor.cjs',
      '../tools/t3-server/bundle.json',
    ]),
    source: fingerprint(source, [
      ...fs.readdirSync(source).filter((f) => /\.[cm]?[jt]sx?$/.test(f)),
      ...fs
        .readdirSync(path.join(source, '../paper'))
        .filter((f) => f.endsWith('.ts'))
        .map((f) => '../paper/' + f),
      '../../server/src/orchestration-v2/StudioPaper.ts',
      '../../server/src/orchestration-v2/StudioFolder.ts',
      '../../server/src/mcp/StudioTools.ts',
      '../../server/src/mcp/McpHttpServer.ts',
      '../../server/src/orchestration-v2/Adapters/CodexAdapter.ts',
      '../../server/src/orchestration-v2/Adapters/ClaudeAdapter.ts',
      '../../server/src/orchestration-v2/ThreadLaunchService.ts',
      '../../server/src/orchestration-v2/ProviderTurnStartService.ts',
      '../../server/src/orchestration-v2/RunExecutionService.ts',
      '../../server/src/checkpointing/CheckpointStore.ts',
    ]),
    protocol: fingerprint(source, [
      ...Object.values(lanes).map((file) => '../tests/benchmark/' + file),
      ...['style-turn', 'graph-harness', 'style-fixture', 'graph-fixture', 'setup-fixture'].map(
        (f) => '../tests/' + f + '.cjs',
      ),
    ]),
    cpu: os.cpus()[0]?.model,
    threads: os.cpus().length,
    ramGB: Math.round(os.totalmem() / 2 ** 30),
    os: [os.platform(), os.release(), os.arch()].join(' '),
    node: process.version,
  }
  const exists = fs.existsSync(metadata)
  if (exists) {
    const { started, ...saved } = read(metadata)
    if (JSON.stringify(saved) !== JSON.stringify(info))
      throw Error('Run configuration changed. Choose a new --out directory.')
  } else {
    if (fs.existsSync(root) && fs.readdirSync(root).length)
      throw Error('Choose an empty --out directory.')
    fs.mkdirSync(root, { recursive: true })
    write(metadata, { started: start.toISOString(), ...info })
  }
  for (const key of selected)
    if (fs.existsSync(path.join(root, key)))
      throw Error('This suite already ran. Choose a fresh --out or use --report-only.')
  console.log('Evidence', root)
  for (const key of selected) {
    const out = path.join(root, key)
    fs.mkdirSync(out)
    const log = path.join(out, 'observations.jsonl')
    const emit = (row) => {
      fs.appendFileSync(log, JSON.stringify(row) + '\n')
      if (key !== 'language')
        console.log(
          key,
          row.id,
          row.run,
          row.ok ? 'verified' : 'FAILED',
          row.visibleMs ?? row.compileMs ?? row.contextMs?.toFixed(3) ?? '—',
          row.liveMs ?? '—',
        )
    }
    try {
      const mod = await import('./' + lanes[key])
      const result = await (mod.run || mod.default.run)({ out, runs, exe, emit })
      if (key === 'language') {
        if (!Array.isArray(result) || !result.length) throw Error('No language cases')
        for (const item of result) emit(item)
        console.log(key, result.length, 'cases')
      }
      write(path.join(out, 'done.json'), {
        finished: new Date().toISOString(),
        count: fs.readFileSync(log, 'utf8').trim().split('\n').length,
      })
    } catch (e) {
      fs.writeFileSync(path.join(out, 'failure.log'), String(e.stack || e))
      console.error('Suite failed', key, e.message)
    }
  }
}
const env = read(metadata)
const data = {}
const incomplete = []
for (const key of Object.keys(lanes)) {
  const dir = path.join(root, key)
  if (!fs.existsSync(dir)) continue
  const log = path.join(dir, 'observations.jsonl')
  data[key] = fs.existsSync(log)
    ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
    : []
  const finished = path.join(dir, 'done.json')
  if (!fs.existsSync(finished) || read(finished).count !== data[key].length) incomplete.push(key)
}
const { report } = await import('./report.mjs')
if (!report({ root, env, data, incomplete, previous })) process.exitCode = 1
