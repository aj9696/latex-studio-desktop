import { build } from 'esbuild'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
const require = createRequire(import.meta.url)
process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const pdfjs = path.dirname(require.resolve('pdfjs-dist/package.json'))
import { cpSync, mkdirSync } from 'node:fs'
mkdirSync('dist', { recursive: true })
await build({
  absWorkingDir: process.cwd(),
  entryPoints: ['scripts/studio-recolor.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  outfile: 'dist/studio-recolor.cjs',
})
// Never bundle an arbitrary environment value or a management API secret.
const { STUDIO_PUBLIC_SENTRY_DSN: sentry, STUDIO_PUBLIC_POSTHOG_KEY: posthog,
  STUDIO_POSTHOG_REGION: region } = process.env
if (sentry && !/^https:\/\/[0-9a-f]{32}@o\d+\.ingest(?:\.(?:us|de))?\.sentry\.io\/\d+$/.test(sentry))
  throw Error('Expected a public Sentry ingestion DSN.')
if (posthog && (!/^phc_[a-zA-Z0-9_-]{16,128}$/.test(posthog) || !['us', 'eu'].includes(region)))
  throw Error('Expected a public PostHog project token and a us or eu region.')
for (const entry of ['main', 'preload'])
  await build({
    absWorkingDir: process.cwd(),
    entryPoints: ['src/' + entry + '.ts'],
    bundle: true,
    platform: 'node',
    target: 'node20',
    external: ['electron'],
    define: entry === 'main' ? {
      __STUDIO_REPORTING__: JSON.stringify({ sentry, posthog, region: posthog ? region : undefined }),
    } : {},
    outfile: 'dist/' + entry + '.cjs',
  })
cpSync('../../LICENSE', 'dist/T3-Code-LICENSE.txt')
await build({
  absWorkingDir: process.cwd(),
  entryPoints: ['src/renderer.tsx'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'chrome140',
  jsx: 'automatic',
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file' },
  outfile: 'dist/renderer.js',
  legalComments: 'eof',
})
for (const name of ['cmaps', 'standard_fonts', 'build/pdf.worker.min.mjs'])
  cpSync(path.join(pdfjs, name), 'dist/' + name.replace('build/', '').replace('.min.mjs', '.mjs'), {
    recursive: true,
  })
cpSync('src/index.html', 'dist/index.html')
cpSync('src/studio.ico', 'dist/studio.ico')
cpSync('src/studio.png', 'dist/studio.png')
cpSync('src/studio-book.svg', 'dist/studio-book.svg')
cpSync('src/flow.png', 'dist/flow.png')
cpSync('src/sample-blank.png', 'dist/sample-blank.png')
cpSync('src/sample-report.png', 'dist/sample-report.png')
