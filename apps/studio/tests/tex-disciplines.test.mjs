import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Compiler } from '../src/compiler.ts'
import { configurePackages } from '../src/tex-packages.ts'
import { tools } from '../scripts/paths.mjs'

const cases = [
  ['chemistry', 'article', '\\usepackage[version=4]{mhchem}', '\\ce{2H2 + O2 -> 2H2O}'],
  ['physics', 'extarticle', '\\usepackage{braket}', '$\\braket{a|b}$'],
  ['electronics', 'article', '\\usepackage{circuitikz}',
    '\\begin{circuitikz}\\draw (0,0) to[R=$R$] (3,0);\\end{circuitikz}'],
  ['graphics', 'standalone', '\\usepackage{tikz}', '\\tikz{\\draw (0,0) -- (1,1);}'],
]

test('unrelated disciplines compile directly from source declarations and reopen offline', {
  skip: process.platform !== 'win32' || process.env.STUDIO_TEX_STORE_NETWORK !== '1',
  timeout: 120000,
}, async t => {
  const scratch = await mkdtemp(join(await realpath(tmpdir()), 'tex-disciplines-'))
  const profile = join(scratch, 'profile')
  const root = join(scratch, 'paper')
  t.after(() => rm(scratch, { recursive: true, force: true, maxRetries: 4 }))
  await mkdir(profile)
  await mkdir(root)
  const main = 'main.tex'
  const saved = 'Existing work stays untouched.'
  await writeFile(join(root, main), saved)
  for (const offline of [false, true]) {
    const manager = configurePackages(tools, profile, () => {})
    await manager.initialized()
    if (offline) {
      await manager.setEnabled(false)
      t.mock.method(globalThis, 'fetch', () => { throw Error('Unexpected network request') })
    }
    const compiler = new Compiler(tools)
    try {
      for (const [subject, cls, style, body] of cases) {
        const text = ['\\documentclass{' + cls + '}', style, '\\begin{document}', body, '\\end{document}'].join('\n')
        const buffers = new Map([[main, text]])
        for (const mode of ['fast', 'full']) {
          const result = await compiler.build({ main, root, mode, buffers, resolvePackages: true })
          assert(result.ok, subject + ' ' + mode + ' ' + result.diagnostics[0]?.message)
          assert.equal(result.pdf.subarray(0, 5).toString(), '%PDF-')
          t.diagnostic([subject, offline ? 'cached' : 'first use', mode, result.durationMs + ' ms'].join(' · '))
        }
      }
      assert.equal(await readFile(join(root, main), 'utf8'), saved)
    } finally { await compiler.dispose() }
  }
  assert.equal(globalThis.fetch.mock.callCount(), 0)
})
