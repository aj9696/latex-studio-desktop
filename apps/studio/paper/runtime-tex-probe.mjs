// A disposable local ACP command, launched by stock T3 during capability detection.
// It receives the provider's real environment and typesets only a synthetic project.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'

const [mode, exe] = process.argv.slice(2)
const home = process.env.USERPROFILE
const pkg = mode === 'package' || mode === 'acp-package'
const hash = (s) => createHash('sha256').update(s).digest('hex')
const profile = join(home, 'profile')
const sample = 'Wave packet dynamics'
const project = pkg
  ? join(profile, 'writing-copies', hash(join(profile, sample).toLowerCase()).slice(0, 24), sample)
  : join(home, 'Sample report')
const result = join(home, 'detected.json')
if (
  !/^studio-tex-[a-z0-9]{6}$/i.test(home.split(/[\\/]/).at(-1)) ||
  !existsSync(join(home, 'test-profile'))
)
  throw Error('A synthetic profile is required.')

if (mode === 'server' || mode === 'package') {
  const base = pkg ? join(profile, 't3', hash(project)) : join(home, 't3')
  mkdirSync(join(base, 'userdata'), { recursive: true })
  const config = {
    providerInstances: {
      codex: { driver: 'codex', enabled: false },
      claudeAgent: { driver: 'claudeAgent', enabled: false },
      probe: {
        driver: 'acpRegistry',
        enabled: true,
        config: {
          source: 'local',
          commandPath: process.execPath,
          commandArgs: [fileURLToPath(import.meta.url), pkg ? 'acp-package' : 'acp'],
        },
      },
    },
  }
  writeFileSync(join(base, 'userdata', 'settings.json'), JSON.stringify(config), { flag: 'wx' })
  let runtime, app
  try {
    if (pkg) {
      const { _electron } = await import('playwright-core')
      app = await _electron.launch({
        executablePath: exe,
        args: ['--user-data-dir=' + profile],
        env: process.env,
        timeout: 20000,
      })
      const page = await app.firstWindow()
      page.setDefaultTimeout(18000)
      await page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor()
      await page.getByRole('button', { name: 'Agent', exact: true }).click()
      const open = page.getByRole('button', { name: 'Open agent', exact: true })
      await open.click()
    } else {
      const { Runtime } = await import('./runtime.ts')
      runtime = new Runtime(exe, base, project)
      await runtime.start(() => {})
    }
    for (let n = 0; n < 200 && !existsSync(result); ++n) await sleep(100)
    if (!existsSync(result)) throw Error('T3 did not launch the test ACP command.')
    console.log(readFileSync(result, 'utf8'))
  } finally {
    await runtime?.stop()
    await app?.close()
  }
} else if (mode === 'acp' || mode === 'acp-package') {
  const stream = createInterface({ input: process.stdin })
  stream.on('line', (line) => {
    const { id, method } = JSON.parse(line)
    if (id === undefined) return
    if (method === 'initialize' && !existsSync(join(home, 'probing'))) {
      writeFileSync(join(home, 'probing'), 'started', { flag: 'wx' })
      const options = { cwd: project, encoding: 'utf8', timeout: 7000, windowsHide: true }
      const versions = ['pdflatex', 'latexmk', 'kpsewhich'].map((name) =>
        execFileSync(name, [name === 'latexmk' ? '-v' : '--version'], options)
          .split(/\r?\n/)
          .find((line) => /pdfTeX|Latexmk|kpathsea/i.test(line)),
      )
      if (!pkg)
        writeFileSync(
          join(project, 'main.tex'),
          '\\documentclass{article}\n\\begin{document}Studio probe\\end{document}\n',
        )
      execFileSync(
        'latexmk',
        [
          '-norc',
          '-pdf',
          '-no-shell-escape',
          '-interaction=nonstopmode',
          '-halt-on-error',
          'main.tex',
        ],
        { ...options, stdio: 'ignore', timeout: 15000 },
      )
      const compiled = readFileSync(join(project, 'main.pdf')).subarray(0, 5).toString() === '%PDF-'
      const article = execFileSync('kpsewhich', ['article.cls'], options).trim()
      const watermark = spawnSync('kpsewhich', ['draftwatermark.sty'], options)
      writeFileSync(
        result,
        JSON.stringify({
          hasPaperLink: Object.hasOwn(process.env,'STUDIO_PAPER_LINK'),
          inheritedExporter: Object.keys(process.env).some(key => /^OTEL_EXPORTER_/i.test(key)),
          compiled,
          versions,
          article: resolve(article),
          draftwatermark: watermark.status,
          bin: process.env.PATH.split(';')[0],
          noCwd: process.env.NoDefaultCurrentDirectoryInExePath,
        }),
      )
    }
    const response =
      method === 'initialize'
        ? { protocolVersion: 1, agentCapabilities: {}, authMethods: [] }
        : method === 'session/new'
          ? { sessionId: 'tex-test' }
          : {}
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: response }) + '\n')
  })
}
