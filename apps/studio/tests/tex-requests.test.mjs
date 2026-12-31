import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, mkdtemp, rm, mkdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { tools } from '../scripts/paths.mjs'
import { Compiler } from '../src/compiler.ts'
import { configurePackages } from '../src/tex-packages.ts'

async function setup(t) {
  const profile = await mkdtemp(join(await realpath(tmpdir()), 'tex-request-'))
  t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 5 }))
  const states = []
  const manager = configurePackages(tools, profile, s => states.push(s))
  await manager.initialized()
  return { manager, profile, states }
}

test('lookups report classes, styles, fonts and local files without writing or downloading', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network') })
  const { manager, states } = await setup(t)
  const names = ['article.cls', 'plain.bst', 'IEEEtran', 'IEEEtran.cls', 'IEEEtran.bst',
    'nicefrac', 'rsfs10.tfm', 'house.cls', 'case-study.bib']
  const result = await manager.describe(names, ['house.cls'])
  assert(result.installed['article.cls'] && result.installed['plain.bst'])
  assert(result.installed['house.cls'])
  assert.equal(result.available['case-study.bib'], false)
  for (const n of names.slice(2, 7)) {
    assert.equal(result.installed[n], false)
    assert.equal(result.available[n], true)
  }
  await manager.setEnabled(false)
  const disabled = await manager.describe(names, ['house.cls'])
  assert.equal(disabled.available.nicefrac, false)
  assert.equal(disabled.available['house.cls'], true)
  assert(!states.some(s => s.installing || s.installed))
  assert.equal(fetch.mock.callCount(), 0)
})

test('an obsolete request unblocks typing while a shared verified package finishes', {
  skip: process.platform !== 'win32', timeout: 20000,
}, async t => {
  const { manager, profile } = await setup(t)
  const root = join(profile, 'paper')
  await mkdir(root)
  const fixture = await readFile(new URL('../vendor/draftwatermark/draftwatermark.tar.xz', import.meta.url))
  const original = '\\documentclass{article}\n\\usepackage{draftwatermark}\n\\begin{document}A\\end{document}'
  const main = 'main.tex'
  await writeFile(join(root, main), original)
  const build = (compiler, text) => compiler.build({
    root, main, mode: 'fast', buffers: new Map([[main, text]]), resolvePackages: true,
  })
  const gate = Promise.withResolvers()
  const downloading = Promise.withResolvers()
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    downloading.resolve()
    await gate.promise
    return new Response(fixture)
  })
  const first = new Compiler(tools)
  const second = new Compiler(tools)
  try {
    const obsolete = build(first, original)
    await Promise.race([downloading.promise, obsolete.then(() => assert.fail('Expected a download'))])
    const shared = build(second, original)
    first.cancel()
    const newer = build(first, original.replace('\\usepackage{draftwatermark}', '').replace('}A', '}B'))
    assert.equal((await obsolete).ok, false)
    assert.equal((await newer).ok, true)
    await sleep(50)
    assert.equal(manager.state.installed, 0)
    gate.resolve()
    assert.equal((await shared).ok, true)
    assert.equal(fetch.mock.callCount(), 1)
    assert.equal(manager.state.installed, 1)
    assert.equal(await readFile(join(root, main), 'utf8'), original)
  } finally {
    gate.resolve()
    await first.dispose()
    await second.dispose()
  }
})
