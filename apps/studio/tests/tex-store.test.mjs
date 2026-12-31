import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { tools } from '../scripts/paths.mjs'
import { loadTexCatalog } from '../src/tex-catalog.ts'
import { canInstall, TeXStore } from '../src/tex-store.ts'
import { archiveName } from '../src/tex-store-archive.ts'

const tex = path.join(tools, 'TinyTeX')
const catalog = await loadTexCatalog(tex)
const pkg = catalog.packages.get('draftwatermark')
const fixture = await fs.readFile(
  new URL('../vendor/draftwatermark/draftwatermark.tar.xz', import.meta.url),
)
const offline = { offline: true }

async function setup(t, extra = []) {
  const profile = await fs.mkdtemp(path.join(await fs.realpath(tmpdir()), 'studio private tex-'))
  t.after(() => fs.rm(profile, { recursive: true, force: true, maxRetries: 3 }))
  const db = { ...catalog, packages: new Map(catalog.packages) }
  for (const other of extra) db.packages.set(other.name, other)
  const root = path.join(profile, 'tex-packages', String(db.release))
  const cache = path.join(root, 'archives')
  const reload = () => new TeXStore(tex, profile, db)
  const save = async (item, bytes = fixture) => {
    await fs.mkdir(cache, { recursive: true })
    await fs.writeFile(path.join(cache, archiveName(item)), bytes)
  }
  return { profile, root, save, reload, store: reload() }
}

function run(store, dir, tool, args) {
  const cache = path.join(dir, 'fonts-cache').replaceAll('\\', '/')
  return execFileSync(path.join(tex, 'bin', 'windows', tool + '.exe'), args, {
    cwd: dir,
    windowsHide: true,
    timeout: 20_000,
    env: {
      ...process.env,
      TEXMFHOME: store.texmfHome,
      TEXFONTMAPS: store.texmfHome + '/fonts/map//;',
      TEXMFVAR: cache,
      VARTEXFONTS: cache + '/fonts',
    },
  }).toString()
}

test('only catalogued TeX runtime data and supported font map declarations qualify', async (t) => {
  assert.equal(canInstall(pkg), true)
  for (const invalid of [
    { name: 'a/../outside' },
    { name: 'NUL' },
    { size: 1e10 },
    { checksum: '' },
    { execute: ['addMap not-present.map'] },
    { execute: ['AddFormat arbitrary'] },
    ...[
      'bin/script.exe',
      'tex/latex/a.exe',
      'tex/latex/../bad.sty',
      'tex/latex/aux.sty',
      'tex/latex/CON/a.sty',
      'tex/latex/x:stream.sty',
    ].map((p) => ({ files: ['RELOC/' + p] })),
  ])
    assert.equal(canInstall({ ...pkg, ...invalid }), false)
  const unsupported = { ...pkg, name: 'testclass', dependencies: ['bad-backend'] }
  const { store } = await setup(t, [unsupported])
  assert.equal(store.canResolve('testclass'), false)
  assert.equal(store.canResolve('jknapltx'), true)
  await assert.rejects(store.install(['testclass'], offline), /outside the bundled/)
})

test('offline verified archive extracts only approved runtime files, compiles and survives restart', async (t) => {
  const { store, save, profile, reload } = await setup(t)
  await save(pkg)
  await store.open()
  assert.equal(store.texmfHome, undefined)
  const [a, b] = await Promise.all([
    store.install([pkg.name], offline),
    store.install([pkg.name], offline),
  ])
  assert.deepEqual(a, [pkg.name])
  assert.deepEqual(b, [])
  const next = reload()
  await next.open()
  assert.equal(next.texmfHome, store.texmfHome)
  assert.deepEqual(await fs.readdir(next.texmfHome).then((x) => x.sort()), ['.studio-texmf', 'tex'])
  const resolved = run(next, profile, 'kpsewhich', ['draftwatermark.sty']).trim()
  assert.ok(resolved.toLowerCase().startsWith(next.texmfHome.toLowerCase() + '/tex/'))
  await fs.writeFile(
    path.join(profile, 'test.tex'),
    String.raw`\documentclass{article}\usepackage{draftwatermark}\begin{document}A local copy.\end{document}`,
  )
  run(next, profile, 'pdflatex', [
    '-no-shell-escape',
    '-interaction=nonstopmode',
    '-halt-on-error',
    'test.tex',
  ])
  assert.ok((await fs.stat(path.join(profile, 'test.pdf'))).size > 1000)
})

test('offline cache corruption, missing packages and cancellation cannot publish an overlay', async (t) => {
  const { store, save, root } = await setup(t)
  t.mock.method(globalThis, 'fetch', async () => {
    throw Error('unexpected request')
  })
  await assert.rejects(store.install([pkg.name], offline), /Connect to the internet/)
  const corrupt = Buffer.from(fixture)
  corrupt[0] ^= 1
  await save(pkg, corrupt)
  await assert.rejects(store.install([pkg.name], offline), /verification/)
  await assert.rejects(store.install([pkg.name], { signal: AbortSignal.abort() }), {
    name: 'AbortError',
  })
  assert.equal(globalThis.fetch.mock.callCount(), 0)
  assert.equal(store.texmfHome, undefined)
  assert.deepEqual(await fs.readdir(root), ['archives'])
})

test('download rejects bad bytes, honors the exact revision and retries trusted HTTPS mirrors', async (t) => {
  const { store, root } = await setup(t)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options })
    return new Response(calls.length === 1 ? Buffer.alloc(pkg.size) : fixture)
  })
  await store.install([pkg.name])
  assert.equal(calls.length, 2)
  for (const { url, options } of calls) {
    assert.equal(new URL(url).protocol, 'https:')
    assert.equal(new URL(url).search, '')
    assert.ok(url.endsWith('/' + archiveName(pkg)))
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
  }
  assert.deepEqual(await fs.readFile(path.join(root, 'archives', archiveName(pkg))), fixture)
})

test('failed transitive install keeps the last generation, later installs retire it only at startup', async (t) => {
  // Reuse disjoint subsets of one real tarball to exercise the transaction offline.
  const one = { ...pkg, name: 'test-one', files: pkg.files.slice(0, 1) }
  const two = { ...pkg, name: 'test-two', files: pkg.files.slice(1), dependencies: [one.name] }
  const broken = { ...pkg, name: 'test-bad', files: ['RELOC/tex/latex/missing.sty'] }
  const { store, reload, root, save } = await setup(t, [one, two, broken])
  for (const item of [one, two, broken]) await save(item)
  await store.install([one.name], offline)
  const old = store.texmfHome
  await assert.rejects(store.install([two.name, broken.name], offline), /Unexpected archive/)
  const next = reload()
  await next.open()
  assert.equal(next.texmfHome, old)
  assert.deepEqual([...next.installed], [one.name])
  await next.install([two.name], offline)
  assert.notEqual(next.texmfHome, old)
  assert.ok((await fs.stat(old)).isDirectory())
  const unrelated = path.join(root, 'tree-00000000-0000-0000-0000-000000000000')
  await fs.mkdir(unrelated)
  const resumed = reload()
  await resumed.open()
  await resumed.collectGarbage()
  assert.deepEqual([...resumed.installed], [one.name, two.name])
  await assert.rejects(fs.stat(old), { code: 'ENOENT' })
  assert.ok((await fs.stat(unrelated)).isDirectory())
  assert.ok((await fs.stat(resumed.texmfHome)).isDirectory())
})

test(
  'live TeX Live class, bibliography and font map compile in an isolated profile',
  {
    skip:
      process.env.STUDIO_TEX_STORE_NETWORK !== '1' &&
      'Run with STUDIO_TEX_STORE_NETWORK=1 for real public HTTPS archives',
  },
  async (t) => {
    const { store, profile } = await setup(t)
    const requests = [
      'IEEEtran.cls',
      'cite.sty',
      'mathrsfs.sty',
      'exam.cls',
      'nicefrac.sty',
      'enumitem.sty',
    ]
    await store.install(requests.map((name) => catalog.lookup(name).name))
    assert.ok(store.installed.has('rsfs'))
    for (const file of [...requests, 'IEEEtran.bst', 'rsfs10.pfb', 'pdftex.map']) {
      const found = run(store, profile, 'kpsewhich', [file]).trim().toLowerCase()
      assert.ok(found.startsWith(store.texmfHome.toLowerCase() + '/'), file)
    }
    await fs.writeFile(
      path.join(profile, 'paper.tex'),
      String.raw`\documentclass[conference]{IEEEtran}
\usepackage{cite,mathptmx,mathrsfs}
\begin{document}\title{A local test}\author{Author}\maketitle
Here is $\mathscr{F}(x) = 2x$.\end{document}`,
    )
    const result = run(store, profile, 'pdflatex', [
      '-no-shell-escape',
      '-interaction=nonstopmode',
      '-halt-on-error',
      'paper.tex',
    ])
    assert.match(result, /rsfs10\.pfb/)
    assert.match(result, /Output written on paper\.pdf/)
    // Exercises a different class, translated dictionaries and icons loaded
    // by package internals, plus carry-over of the previous font map.
    await store.install([catalog.lookup('beamer.cls').name])
    await fs.writeFile(
      path.join(profile, 'slides.tex'),
      String.raw`\documentclass{beamer}
\usetheme{Madrid}
\usepackage{mathrsfs}
\begin{document}
\begin{frame}{A shift in perspective}
Here is $\mathscr{F}(x) = 2x$.
\end{frame}
\end{document}`,
    )
    const slides = run(store, profile, 'pdflatex', [
      '-no-shell-escape',
      '-interaction=nonstopmode',
      '-halt-on-error',
      'slides.tex',
    ])
    assert.match(slides, /rsfs10\.pfb/)
    assert.match(slides, /Output written on slides\.pdf/)
  },
)
