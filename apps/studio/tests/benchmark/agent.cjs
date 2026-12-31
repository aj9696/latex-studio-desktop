const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

// Deliberately closed list. No live-provider entry point or caller-supplied command.
const trials = [
  ['green', 'graph-turn.cjs', 'offline-graph', 'green'],
  ['watermark', 'style-turn.cjs', '', 'style'],
  ['red', 'graph-red.cjs', 'offline-graph-red', 'red'],
  ['fallback', 'graph-fallback.cjs', 'offline-fallback', 'red'],
]

exports.run = async function run({ runs, out, exe, emit, only }) {
  for (let run = 1; run <= runs; run++) {
    for (let j = 0; j < trials.length; j++) {
      const [id, script, folder, proof] = trials[(j + run - 1) % trials.length]
      if (only && id !== only) continue
      const dir = path.join(out, id + '-' + run)
      const result = path.join(dir, folder, 'result.json')
      fs.mkdirSync(dir, { recursive: true })
      const child = spawnSync(process.execPath, [path.join(__dirname, '..', script)], {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 200000,
        env: {
          ...process.env,
          STUDIO_TEST_EXE: exe,
          STUDIO_TEST_SHOTS: dir,
          STUDIO_LIVE_CODEX: 'disabled',
          STUDIO_BENCHMARK_RESULT: result,
        },
      })
      fs.writeFileSync(
        path.join(dir, 'test.log'),
        [child.stdout, child.stderr, child.error?.message].filter(Boolean).join('\n'),
      )
      let r
      try {
        r = JSON.parse(fs.readFileSync(result, 'utf8'))
      } catch {
        r = {}
      }
      const proofOK =
        id === 'watermark' ||
        (r.exports?.unchangedOutsidePlot === true &&
          r.exports?.unchangedText === true &&
          r.exports?.pages === 2 &&
          r.receipt?.paper === true &&
          r.receipt.previewCommand === true &&
          (id === 'fallback' ? r.receipt.workingCopyWritten === true : r.receipt.rendered === true) &&
          Object.values(r.receipt).every(Boolean) &&
          (id !== 'green' || r.savedReopened === true))
      const verified =
        r.verified === true &&
        proofOK &&
        r.model === 'offline-style' &&
        r.turnStatus === 'completed' &&
        [r.visibleMs, r.liveMs, r.completedMs].every((t) => Number.isFinite(t) && t >= 0)
      const ok = Boolean(
        verified &&
          (child.status === 0 ||
            (child.status === 1 &&
              r.visibleMs >= 5000 &&
              /missed the five-second target/.test(child.stdout + child.stderr))),
      )
      const files = [
        'test.log',
        ...[
          'result.json',
          proof + '.pdf',
          id === 'watermark' ? 'style-proof.png' : proof + '.png',
          'restored.pdf',
          'failure.png',
        ].map((f) => path.join(folder, f)),
      ].filter((f) => fs.existsSync(path.join(dir, f)))
      emit({
        id,
        run,
        ok,
        visibleMs: r.visibleMs ?? null,
        liveMs: r.liveMs ?? null,
        completedMs: r.completedMs ?? null,
        writeMs: r.writeMs ?? null,
        detail: ok
          ? id === 'watermark'
            ? 'Footer, diagonal watermark, numbering and Undo on two pages.'
            : 'Curves and fills changed. Text and pixels outside the plot preserved. Undo verified.' +
              (id === 'green' ? ' Verified Save and reopen.' : '')
          : 'Incomplete verification. See test.log.',
        files: files.map((f) =>
          path.relative(path.dirname(out), path.join(dir, f)).replaceAll('\\', '/'),
        ),
      })
    }
  }
}
