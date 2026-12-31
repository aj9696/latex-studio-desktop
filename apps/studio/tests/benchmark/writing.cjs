// Offline writing trials for the packaged Studio. Export and independent parsing
// are intentionally outside the measured keyboard-to-painted-page interval.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { _electron } = require('playwright-core')
const setup = require('../setup-fixture.cjs')

const article = String.raw`\documentclass{article}
\usepackage[margin=0.85in]{geometry}
\begin{document}
\section*{Calibration}
Observation 0

Sequence zero

\[ E = 1234 \]

Baseline zero

\input{results}
\end{document}
`
const included = 'Measurement zero\n'

// This function lives in the renderer. Sample only when a complete new sheet
// is mounted. A burst can publish intermediate text, so credit the earliest
// painted frame whose pixels match the final Live version.
function startProbe() {
  const sheet = () => document.querySelector('#preview .ls-pdf-page canvas')
  const original = sheet()
  const width = original.width
  const height = Math.floor(original.height * 0.4)
  const visible = (canvas) => {
    const box = canvas.getBoundingClientRect()
    const port = canvas.closest('.ls-pdf-viewport').getBoundingClientRect()
    return (
      canvas.width === width &&
      box.width &&
      box.left >= Math.max(port.left, 0) &&
      box.right <= Math.min(port.right, innerWidth) &&
      box.top >= Math.max(port.top, 0) &&
      box.top + box.height * 0.4 <= Math.min(port.bottom, innerHeight)
    )
  }
  if (!visible(original)) throw Error('Calibration lines are outside the visible PDF viewport')
  const read = (c) => c.getContext('2d').getImageData(0, 0, width, height).data
  const before = read(original)
  let previous, pending
  const frames = []
  return (error) => {
    const current = sheet()
    const state = document.querySelector('#preview .ls-pdf-state')?.textContent
    if (!current || !visible(current)) return false
    if (error) {
      if (
        state !== 'Last good PDF' ||
        !document.querySelector('.ls-pdf-notice .ls-pdf-message')?.textContent
      )
        return false
    } else if (
      current === original ||
      current === previous ||
      !['Quick preview', 'Live'].includes(state)
    )
      return false
    // The same sheet must survive a paint opportunity before we count it.
    if (pending !== current) {
      pending = current
      return false
    }
    const when = Date.now()
    const pixels = read(current)
    let changed = 0
    for (let i = 0; i < pixels.length; i += 4) {
      if (Math.abs(pixels[i] - before[i]) > 12) changed++
    }
    if (error) {
      if (changed) throw Error('Last good PDF changed after a broken edit')
      return { visible: when, live: null, changed }
    }
    previous = current
    if (changed < 8) return false
    if (state !== 'Live') {
      frames.push({ when, pixels })
      return false
    }
    const match = frames.find((f) => f.pixels.every((value, i) => value === pixels[i]))
    return { visible: match?.when ?? when, live: when, changed }
  }
}

async function readExport(page, app, filePath, error) {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, filePath)
  await page
    .getByRole('button', { name: error ? 'Export last good PDF' : 'Export PDF', exact: true })
    .click()
  await page
    .locator('.message')
    .filter({ hasText: path.basename(filePath) })
    .first()
    .waitFor()
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({
    data: new Uint8Array(fs.readFileSync(filePath)),
    useSystemFonts: true,
    isEvalSupported: false,
  })
  try {
    const pdf = await task.promise
    assert.equal(pdf.numPages, 1)
    const text = await (await pdf.getPage(1)).getTextContent()
    return text.items
      .map((x) => x.str)
      .join('')
      .replace(/\s/g, '')
  } finally {
    await task.destroy()
  }
}

exports.run = async ({ runs, out, exe, emit, only }) => {
  if (only && !['prose', 'burst'].includes(only)) throw Error('Unsupported isolated writing trial')
  fs.mkdirSync(out, { recursive: true })
  const test = setup()
  let app
  try {
    fs.mkdirSync(test.dir, { recursive: true })
    fs.writeFileSync(test.source, article)
    const results = path.join(test.dir, 'results.tex')
    fs.writeFileSync(results, included)
    app = await _electron.launch({
      executablePath: exe,
      env: test.env,
      colorScheme: null,
      timeout: 25000,
      args: ['--user-data-dir=' + test.profile, '--disable-background-timer-throttling'],
    })
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), test.profile)
    const page = await app.firstWindow()
    page.setDefaultTimeout(16000)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 930))
    await page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 30000 })
    const editor = page.locator('.cm-content').first()
    const key = (k) => page.keyboard.press(k)
    const select = async (line) => {
      await editor.focus()
      await key('Control+Home')
      for (let i = 1; i < line; i++) await key('ArrowDown')
      await key('End')
      await key('Shift+Home')
    }
    // Expected PDF reading order, independent of the editor and prior exports.
    // Broken edits leave this last-good page unchanged, including its footer.
    const expected = {
      title: 'Calibration',
      prose: 'Observation0',
      burst: 'Sequencezero',
      equation: 'E=1234',
      repair: 'Baselinezero',
      include: 'Measurementzero',
      page: '1',
    }
    for (let run = 1; run <= runs; run++) {
      const sequence = 'Sequence repeated ' + run
      const cases = [
        ['prose', 5, 'Observation ' + run],
        ['burst', 7, sequence],
        ['equation', 9, '\\[ E = ' + (4000 + run) + ' \\]'],
        ['error', 11, '\\unknownStudioCommand'],
        ['repair', 11, 'Recovered ' + run],
        ['include', 1, 'Measurement ' + run],
      ]
      for (const [id, line, replacement] of cases) {
        if (only && only !== id) continue
        const error = id === 'error'
        let probe
        try {
          if (id === 'include') await page.locator('.row[title="results.tex"]').click()
          if (!only && id === 'prose' && run > 1)
            await page.locator('.tab').filter({ hasText: 'main.tex' }).click()
          await select(line)
          probe = await page.evaluateHandle(startProbe)
          const begin = Date.now()
          if (id === 'burst') await page.keyboard.type(sequence.slice(0, -1), { delay: 20 })
          const start = Date.now()
          if (id === 'burst') await key(sequence.at(-1))
          else await page.keyboard.insertText(replacement)
          const value = await page.waitForFunction(
            ({ probe, error }) => probe(error),
            { probe, error },
            { polling: 'raf' },
          )
          const { visible, live, changed } = await value.jsonValue()
          await value.dispose()
          assert.ok(
            visible >= start && (error ? live === null : live >= visible),
            'Invalid paint timestamp',
          )
          const text = await readExport(
            page,
            app,
            path.join(test.work, id + '-' + run + '.pdf'),
            error,
          )
          if (error) {
            assert.match(
              await page.locator('.ls-pdf-notice').innerText(),
              /undefined control sequence|unknownStudioCommand/i,
            )
          } else {
            expected[id] = id === 'equation' ? 'E=' + (4000 + run) : replacement.replace(/\s/g, '')
          }
          assert.equal(text, Object.values(expected).join(''), 'Unexpected full page after ' + id)
          assert.equal(fs.readFileSync(test.source, 'utf8'), article)
          assert.equal(fs.readFileSync(results, 'utf8'), included)
          if (run === 1 && ['error', 'include'].includes(id))
            await page.screenshot({ path: path.join(out, 'writing-' + id + '.png') })
          emit({
            id,
            run,
            ok: true,
            visibleMs: visible - start,
            liveMs: live === null ? null : live - start,
            changedPixels: changed,
            ...(id === 'burst' ? { typingMs: start - begin, characters: sequence.length } : {}),
            detail: error
              ? 'Diagnostic visible, last-good pixels and exported text unchanged'
              : (id === 'burst' ? 'Final key to matching pixels. ' : '') +
                'Verified full exported page including ' +
                expected[id],
          })
        } catch (err) {
          await page.screenshot({ path: path.join(out, 'writing-failure.png') }).catch(() => {})
          emit({
            id,
            run,
            ok: false,
            visibleMs: null,
            liveMs: null,
            detail: err.message.slice(0, 300),
          })
          throw err
        } finally {
          await probe?.dispose()
        }
      }
    }
  } finally {
    if (app) {
      const handle = app.process()
      await app
        .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.destroy())
        .catch(() => {})
      await Promise.race([
        app.waitForEvent('close').catch(() => {}),
        new Promise((r) => setTimeout(r, 1600)),
      ])
      if (handle.exitCode === null) await app.close().catch(() => {})
    }
    test.cleanup()
  }
}
