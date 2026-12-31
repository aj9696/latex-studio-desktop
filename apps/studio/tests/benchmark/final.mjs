import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { output } from '../../scripts/paths.mjs'
import { run as writing } from './writing.cjs'
import { createHash } from 'node:crypto'

const { values: args } = parseArgs({
  options: {
    out: { type: 'string' },
    baseline: { type: 'string' },
    full: { type: 'boolean' },
    plan: { type: 'boolean' },
    confirm: { type: 'boolean' },
    case: { type: 'string', default: 'prose' },
    exe: { type: 'string' },
  },
})
const id = args.case
const suite = fileURLToPath(new URL('.', import.meta.url))
const exe = path.resolve(
  args.exe ||
    process.env.STUDIO_TEST_EXE ||
    path.join(output, 'LaTeX Studio Workspace', 'LaTeX Studio.exe'),
)
if (!['prose', 'burst'].includes(id))
  throw Error('Choose prose or burst. Agent model evaluations use separate sealed trials.')
const lane = 'writing'
const run = writing
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const match = (record) =>
  record.timings?.find(
    (r) => r.lane === lane && r.id === id && r.passed && r.firstKey === 'visibleMs',
  )
const incumbent = 'reference-0.5.2.json'
const baseline =
  args.baseline || (match(read(path.join(suite, incumbent))) ? incumbent : 'baseline-0.5.1.json')
const original = read(args.baseline || path.join(suite, baseline))
const anchor = match(original)
const base = anchor?.first?.median
if (
  !Number.isFinite(base) ||
  !Number.isFinite(anchor?.live?.median) ||
  anchor.live.median < base ||
  base <= 0 ||
  !['prose', 'burst'].includes(id)
)
  throw Error('Expected a verified matching offline baseline.')
const out = path.resolve(
  args.out ||
    path.join(
      output,
      '..',
      'test-output',
      'benchmarks',
      'gate-' + new Date().toISOString().replaceAll(':', '-'),
    ),
)
if (fs.existsSync(out) && fs.readdirSync(out).length) throw Error('Use a fresh gate folder.')
if (!fs.existsSync(exe)) throw Error('Missing packaged executable')
const trials = []
const limit = Math.min((base * 9) / 10, base - 30)
const app = path.join(path.dirname(exe), 'resources/app')
const hash = createHash('sha256')
for (const file of ['main.cjs', 'renderer.js', 'preload.cjs', 'studio-recolor.cjs'])
  hash.update(file).update(fs.readFileSync(path.join(app, 'dist', file)))
hash.update(fs.readFileSync(path.join(app, '../tools/t3-server/bundle.json')))
const build = hash.digest('hex')
if (args.plan) {
  console.log(
    JSON.stringify(
      {
        id,
        lane,
        baseline,
        base,
        limit,
        maxLiveMs: anchor.live.median * 1.2,
        sameBuild: original.build === build,
        build,
      },
      null,
      2,
    ),
  )
  process.exit(0)
}
if (original.build === build)
  throw Error('The baseline already measured this build. Skipping duplicate trial.')
fs.mkdirSync(out, { recursive: true })
const log = {
  id,
  lane,
  base,
  limit,
  baseline,
  started: new Date().toISOString(),
  build,
  version: JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8')).version,
  trials,
}
console.log('Pilot evidence', out)
async function measure(name, runs) {
  const before = trials.length
  try {
    await run({
      runs,
      exe,
      out: path.join(out, name),
      only: id,
      emit: (r) => {
        trials.push({ ...r, run: trials.length + 1 })
        console.log(
          id,
          trials.length,
          r.ok ? 'verified' : 'failed',
          r.visibleMs,
          'ms to visible PDF,',
          r.liveMs,
          'ms to Live',
        )
        if (!valid(r)) throw Error('Trial failed verification or exceeded its latency limit.')
      },
    })
    if (trials.length !== before + runs) throw Error('Missing observations.')
  } catch (error) {
    log.failure = error.message.slice(0, 300)
    persist('Invalid or failed trial. Stopped.')
    throw error
  }
}
function persist(status) {
  log.status = status
  fs.writeFileSync(path.join(out, 'gate.json'), JSON.stringify(log, null, 2) + '\n')
  console.log(status)
}
function valid(r) {
  return (
    r.id === id &&
    r.ok === true &&
    Number.isFinite(r.visibleMs) &&
    Number.isFinite(r.liveMs) &&
    r.visibleMs > 0 &&
    r.visibleMs < 500 &&
    r.liveMs >= r.visibleMs
  )
}
function improved() {
  // The screening observation decides whether to spend more. Exclude it from confirmation.
  const observations = trials.length === 4 ? trials.slice(1) : trials
  const median = (k) =>
    observations.map((r) => r[k]).sort((a, b) => a - b)[Math.floor(observations.length / 2)]
  const first = {
    median: median('visibleMs'),
    worst: Math.max(...observations.map((r) => r.visibleMs)),
  }
  log.improvementPercent = Math.round(1000 * (1 - first.median / base)) / 10
  const live = { median: median('liveMs') }
  if (first.median > limit || live.median > anchor.live.median * 1.2) {
    persist('No qualifying speedup. Skipping broader tests.')
    return false
  }
  if (trials.length === 4) {
    log.timings = [{ id, lane, firstKey: 'visibleMs', first, live, passed: true }]
    persist('Confirmed improvement.')
  } else persist('Pilot cleared the threshold.')
  return true
}

await measure('pilot', 1)
if (improved() && (args.confirm || args.full)) {
  await measure('confirmation', 3)
  if (improved() && args.full) {
    // Keep the release checks explicit and sequential. A failed test stops expansion.
    for (const argv of [
      ['--test', 'followups.mjs'],
      ['../tools-smoke.cjs'],
      ['sequence.mjs'],
      [
        'run.mjs',
        '--exe',
        exe,
        '--out',
        path.join(out, 'suite'),
        '--compare',
        path.join(suite, 'baseline-0.5.1.json'),
      ],
    ]) {
      const result = spawnSync(process.execPath, ['--experimental-transform-types', ...argv], {
        cwd: suite,
        env: { ...process.env, STUDIO_TEST_EXE: exe },
        windowsHide: true,
        stdio: 'inherit',
      })
      if (result.status !== 0) {
        process.exitCode = 1
        break
      }
    }
  }
}
