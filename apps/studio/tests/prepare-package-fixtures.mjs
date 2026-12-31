// Explicit network opt-in for developers. Runtime builds never use this directory.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tools } from '../scripts/paths.mjs'
import { loadTexCatalog } from '../src/tex-catalog.ts'
import { archiveName, download, verified } from '../src/tex-store-archive.ts'

const catalog = await loadTexCatalog(join(tools, 'TinyTeX'))
const out = process.env.STUDIO_QA_ARCHIVES || join(dirname(tools), 'test-output', 'tex-store-qa')
await mkdir(out, { recursive: true })
for (const name of ['exam', 'units', 'enumitem', 'blindtext', 'lipsum', 'rsfs', 'ieeetran', 'jknapltx']) {
  const pkg = catalog.packages.get(name)
  const file = join(out, archiveName(pkg))
  const existing = await readFile(file).catch(() => undefined)
  if (existing && verified(pkg, existing)) continue
  const bytes = await download(pkg, catalog.release, AbortSignal.timeout(40_000))
  await writeFile(file, bytes, { flag: 'wx' })
}
console.log('Verified offline test fixtures in', out)
