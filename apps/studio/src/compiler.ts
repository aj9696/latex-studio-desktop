import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { ResumeStore } from './resume'
import { pack, unpack } from './sync-wire.ts'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { missingTexDependencies } from './tex-catalog.ts'
import { packagesFor } from './tex-packages.ts'

export interface BuildRequest {
  // Only the active document and a requested agent trial can provision packages.
  resolvePackages?: boolean
  onPackages?: () => void
  onRule?: (rule: string) => void
  onProgress?: (result: BuildResult) => void
  store?: ResumeStore
  root: string
  main: string
  buffers: ReadonlyMap<string, string>
  /** Unsaved replacements for existing figures. Paths are relative to the project. */
  assetBuffers?: ReadonlyMap<string, Uint8Array>
  mode: 'fast' | 'full'
}

export interface BuildDiagnostic {
  packageAction?: 'enable' | 'retry' | 'manual'
  file: string
  line: number
  message: string
  severity: 'error' | 'warning'
}

/** One-based line and page. PDF points from the top-left corner. */
export interface SyncPoint {
  file: string
  line: number
  page: number
  x: number
  y: number
}

export interface BuildResult {
  overflows?: number
  opening?: boolean
  restored?: boolean
  focus?: boolean
  chapter?: string
  pageOffset?: number
  ok: boolean
  pdf?: Buffer
  /** Replaced figures recorded as inputs and shipped by pdfTeX in this pass. */
  usedFigures?: string[]
  diagnostics: BuildDiagnostic[]
  sync: SyncPoint[]
  log: string
  durationMs: number
  engine: string
  mode: BuildRequest['mode']
}

function inside(dir: string, file: string): boolean {
  const rel = path.relative(dir, file)
  return !!rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
}

// The log and SyncTeX use paths in the temporary mirror. Ignore system packages
// and never turn an arbitrary path returned by the engine into an editor URI.
type ResolveSource = (name: string) => string | undefined

function diagnosticsFrom(log: string, main: string, source: ResolveSource): BuildDiagnostic[] {
  const diagnostics: BuildDiagnostic[] = []
  const lines = log.split(/\r?\n/)
  const stack: string[] = []
  for (let i = 0; i < lines.length; i++) {
    // pdfTeX brackets each input with parentheses. Warnings carry line numbers
    // but usually omit filenames, unlike -file-line-error diagnostics.
    for (const marker of lines[i].matchAll(
      /\(("\.?\/[^()"]+?\.(?:tex|ltx)"|\.\/[^()"]+?\.(?:tex|ltx))?|\)/gi,
    )) {
      if (marker[0] === ')') stack.pop()
      else stack.push((marker[1] && source(marker[1])) || stack.at(-1) || main)
    }
    const err = /^(.+?):(\d+):\s*(.+)$/.exec(lines[i])
    if (err && !err[3].startsWith('==>')) {
      const file = source(err[1])
      let message = err[3].trim()
      if (/Undefined control sequence/.test(message)) {
        const cmd = lines[i + 1]?.match(/(\\[a-zA-Z@]+)\s*$/)?.[1]
        if (cmd) message = 'Undefined control sequence ' + cmd + '.'
      }
      diagnostics.push({ file: file ?? main, line: file ? +err[2] : 1, message, severity: 'error' })
      break
    }
    const warning = /^(?:LaTeX|Package \S+) Warning: (.+)/.exec(lines[i])
    if (warning) {
      const line = /on input line (\d+)/.exec(warning[1])
      diagnostics.push({
        file: line ? stack.at(-1) || main : main,
        line: line ? +line[1] : 1,
        message: warning[1],
        severity: 'warning',
      })
    }
  }
  return diagnostics.sort(
    (a, b) => Number(a.severity === 'warning') - Number(b.severity === 'warning'),
  )
}

// With -file-line-error a missing input has two records. The first names the
// missing file. The later "Emergency stop" supplies the project source location.
// Keep both pieces without treating a filename in the error text as a disk path.
function explainMissingInput(issue: BuildDiagnostic, request: BuildRequest) {
  const missing = /^(?:LaTeX Error: )?File [\x60'"](.+?)['"] not found\.?$/i.exec(issue.message)
  if (!missing) return
  const name = missing[1]
  const kind = /\.sty$/i.test(name) ? 'LaTeX package' : /\.cls$/i.test(name) ? 'document class' : ''
  if (!kind) {
    issue.message = 'Missing file “' + name + '”. Check its name and path in the project.'
    return
  }
  issue.message =
    'Missing ' + kind + ' “' + name + '”. Check the name or add the file to your project.'

  // LaTeX reads ahead for optional arguments and often stops on the next
  // command. Point back only when a nearby literal declaration names this file.
  const text = [...request.buffers].find(
    ([file]) => path.resolve(request.root, file).toLowerCase() === issue.file.toLowerCase(),
  )?.[1]
  if (!text) return
  const lines = text.split(/\r?\n/, issue.line)
  const start = Math.max(0, lines.length - 12)
  const nearby = lines
    .slice(start)
    .map((line) => line.split('%', 1)[0])
    .join('\n')
  const declarations =
    /\\(usepackage|RequirePackage|documentclass|LoadClass)\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g
  for (const match of nearby.matchAll(declarations)) {
    const suffix = /class$/i.test(match[1]) ? '.cls' : '.sty'
    if (match[2].split(',').some((item) => item.trim() + suffix === name))
      issue.line = start + nearby.slice(0, match.index).split('\n').length
  }
}

export function forwardSync(sync: SyncPoint[], file: string, line: number): SyncPoint | undefined {
  let best: SyncPoint | undefined
  const target = path.normalize(file).toLowerCase()
  for (const p of sync) {
    if (p.file.toLowerCase() !== target) continue
    if (p.line === line) return p
    if (!best || Math.abs(p.line - line) < Math.abs(best.line - line)) best = p
  }
  return best
}

export function inverseSync(
  sync: SyncPoint[],
  page: number,
  x: number,
  y: number,
): SyncPoint | undefined {
  let best: SyncPoint | undefined
  let distance = Infinity
  for (const point of sync) {
    if (point.page !== page) continue
    // 'x' records sit at the baseline. Prioritize the text row, then its nearest word.
    const d = Math.abs(point.y - y - 3) + Math.abs(point.x - x) / 12
    if (d < distance) {
      distance = d
      best = point
    }
  }
  return best
}

const unzip = promisify(gunzip)
async function syncPoints(file: string, source: ResolveSource): Promise<SyncPoint[]> {
  const text = (
    await unzip(await fs.readFile(file), { maxOutputLength: 64 * 1024 * 1024 })
  ).toString('utf8')
  const pages: SyncPoint[] = []
  const names = new Map<number, string>()
  let page = 0,
    unit = 1,
    magnification = 1000,
    offsetX = 0,
    offsetY = 0
  // pdfTeX emits scaled TeX points (65536 sp per pt, 72.27 pt per inch).
  const scale = 72 / (72.27 * 65536)
  for (const row of text.split(/\r?\n/)) {
    if (row.startsWith('Input:')) {
      const entry = /^Input:(\d+):(.+)/.exec(row)
      if (!entry) continue
      const file = source(entry[2])
      if (file && /\.(tex|ltx)$/i.test(file)) names.set(+entry[1], file)
    } else if (row.startsWith('Unit:')) unit = +row.slice(5)
    else if (row.startsWith('Magnification:')) magnification = +row.slice(14)
    else if (row.startsWith('X Offset:')) offsetX = +row.slice(9)
    else if (row.startsWith('Y Offset:')) offsetY = +row.slice(9)
    else if (row.startsWith('{')) page = +row.slice(1)
    else if (row.startsWith('x') && page > 0) {
      const atom = /^x(\d+),(\d+)(?:,\d+)?:(-?\d+),(-?\d+)/.exec(row)
      if (!atom) continue
      const file = names.get(+atom[1])
      if (!file || !+atom[2]) continue
      const sp = (unit * magnification) / 1000
      const x = (+atom[3] * sp + offsetX) * scale
      const y = (+atom[4] * sp + offsetY) * scale
      if (Number.isFinite(x) && Number.isFinite(y)) pages.push({ file, page, line: +atom[2], x, y })
    }
  }
  return pages
}

// Only document inputs enter the project mirror. Never copy a project's binary
// tools, configuration scripts, hidden folders, symlinks or previous build state.
export const inputFile =
  /\.(tex|ltx|bib|bst|sty|cls|clo|def|cfg|tikz|pgf|pdf|eps|png|jpe?g|mps|svg|csv|tsv|dat|txt|dtx|fd|tfm|map|bbx|cbx|lbx|ist)$/i
export const mirrorOutput = (main: string) => main.replace(/\.(tex|ltx)$/i, '.pdf').toLowerCase()
export const skippedDirs = new Set([
  'node_modules',
  'tinytex',
  'release',
  'dist',
  'out',
  'target',
  'build',
  '__pycache__',
])

class Mirror {
  readonly root: string
  readonly dir: string
  private cache = new Map<string, string>()
  private names = new Map<string, string>()

  private readonly assets?: BuildRequest['assetBuffers']

  constructor(root: string, dir: string, assets?: BuildRequest['assetBuffers']) {
    this.root = root
    this.dir = dir
    this.assets = assets
  }

  // An asset switch, including Undo or Save, changes the complete set of
  // dependencies. Never reuse a TeX job or a warm pass from another set.
  matches(assets: BuildRequest['assetBuffers']) {
    if (this.assets?.size !== assets?.size) return false
    if (!assets) return true
    for (const [name, bytes] of assets) {
      const previous = this.assets?.get(name)
      if (!previous || Buffer.compare(previous, bytes)) return false
    }
    return true
  }

  async prepare(main: string, buffers: BuildRequest['buffers'], indexOnly = false) {
    if (
      !inside(this.root, main) ||
      !/^[\p{L}\p{N}_][\p{L}\p{N}_ .-]*\.(tex|ltx)$/iu.test(path.basename(main))
    ) {
      throw new Error('Choose a .tex root file in this project with a simple filename.')
    }
    const target = path.join(this.dir, path.relative(this.root, main))
    const output = mirrorOutput(target)
    const names = new Map<string, string>()
    const overrides = new Map<string, string | Uint8Array>()
    const register = (file: string) => {
      const key = path.join(this.dir, path.relative(this.root, file)).toLowerCase()
      if (key !== output && inputFile.test(file)) names.set(key, file)
    }

    async function walk(folder: string) {
      for (const e of await fs.readdir(folder, { withFileTypes: true })) {
        if (e.name.startsWith('.') || e.isSymbolicLink()) continue
        const file = path.join(folder, e.name)
        if (e.isDirectory() && !skippedDirs.has(e.name.toLowerCase())) await walk(file)
        else if (e.isFile()) register(file)
        if (names.size > 5000)
          throw new Error('Open a smaller project folder (up to 5,000 source files and assets).')
      }
    }
    await walk(this.root)
    for (const [name, bytes] of this.assets ?? []) {
      const file = path.resolve(this.root, name)
      const relative = path.relative(this.root, file)
      if (
        !/\.(pdf|png|jpe?g)$/i.test(name) ||
        /[:\\\x00-\x1f]/.test(name) ||
        !inside(this.root, file) ||
        relative.split(path.sep).join('/') !== name ||
        names.get(path.join(this.dir, relative).toLowerCase()) !== file
      )
        throw Error('Choose an existing PDF, PNG or JPEG figure in this project.')
      const stat = await fs.lstat(file)
      if (!stat.isFile() || stat.nlink !== 1 || path.relative(file, await fs.realpath(file)))
        throw Error('A changed figure must be a regular file inside the project.')
      overrides.set(file.toLowerCase(), bytes)
    }
    for (const [name, text] of buffers) {
      const file = path.resolve(this.root, name)
      if (!inside(this.root, file) || path.relative(this.root, file).includes(':')) {
        throw new Error('The edited file must be inside the current project.')
      }
      if (overrides.has(file.toLowerCase()))
        throw Error('A project file cannot have two edited versions.')
      register(file)
      overrides.set(file.toLowerCase(), text)
    }
    if (!names.has(target.toLowerCase()))
      throw new Error('The root file is missing from the project.')
    if (indexOnly) {
      this.names = names
      return target
    }
    for (const key of this.cache.keys()) {
      if (!names.has(key)) {
        await fs.rm(key, { force: true })
        this.cache.delete(key)
      }
    }
    for (const [key, file] of names) {
      const data = overrides.get(file.toLowerCase())
      const dest = path.join(this.dir, path.relative(this.root, file))
      let stamp: string
      if (data === undefined) {
        const attrs = await fs.stat(file)
        stamp = 'disk:' + attrs.mtimeMs + ':' + attrs.size
      } else stamp = typeof data === 'string' ? 'buffer:' + data : 'asset'
      if (this.cache.get(key) === stamp) continue
      await fs.mkdir(path.dirname(dest), { recursive: true })
      if (data !== undefined) await fs.writeFile(dest, data)
      else await fs.copyFile(file, dest)
      this.cache.set(key, stamp)
    }
    this.names = names
    return target
  }

  source(cwd: string): ResolveSource {
    return (name) => this.names.get(path.resolve(cwd, name.replace(/^"|"$/g, '')).toLowerCase())
  }

  get buffersOnly() {
    return (
      !this.assets &&
      this.names.size > 0 &&
      [...this.names.keys()].every((key) => this.cache.get(key)?.startsWith('buffer:'))
    )
  }

  async fingerprint(main: string, buffers?: BuildRequest['buffers'], packages = '') {
    const h = createHash('sha256').update(JSON.stringify(['studio-book-v1', main, packages]))
    for (const file of [...this.names.values()].sort()) {
      const name = path.relative(this.root, file)
      const relative = name.split(path.sep).join('/')
      const edited = buffers?.get(relative) ?? this.assets?.get(relative)
      const data =
        edited === undefined
          ? await fs.readFile(buffers ? file : path.join(this.dir, name))
          : typeof edited === 'string'
            ? Buffer.from(edited)
            : edited
      h.update(JSON.stringify([name, data.length])).update(data)
    }
    return h.digest('hex')
  }

  async usedFigures(stem: string, log: string) {
    const cwd = path.dirname(stem)
    const input = await fs.readFile(stem + '.fls', 'utf8')
    const opened = new Set<string>()
    const resolve = (file: string) => path.resolve(cwd, file.replace(/^"|"$/g, '')).toLowerCase()
    for (const line of input.split(/\r?\n/)) {
      if (line.startsWith('INPUT ')) opened.add(resolve(line.slice(6)))
    }
    // An input may have been measured in a box that was never printed.
    // pdfTeX logs <./path.ext> when shipping image data to the page.
    const shipped = new Set<string>()
    for (const entry of log.matchAll(/<([^<>]{1,1024}\.(?:pdf|png|jpe?g))>/gi))
      shipped.add(resolve(entry[1].replace(/[\r\n]/g, '')))
    return [...(this.assets?.keys() ?? [])].filter((name) => {
      const file = path.join(this.dir, name).toLowerCase()
      return opened.has(file) && shipped.has(file)
    })
  }

  async cleanup() {
    const parent = path.resolve(tmpdir())
    if (
      path.dirname(this.dir) === parent &&
      /^latex-studio-[\w-]{6}$/.test(path.basename(this.dir))
    ) {
      await fs.rm(this.dir, { recursive: true, force: true, maxRetries: 4 })
    }
  }
}

function typeset(
  bin: string,
  engine: string,
  main: string,
  cwd: string,
  signal: AbortSignal,
  gate?: Promise<void>,
  prepared?: () => void,
  firstPass?: () => void,
  onRule?: (rule: string) => void,
  record = false,
) {
  const executable = path.join(bin, engine + '.exe')
  const win = process.env.SystemRoot || 'C:\\Windows'
  const system = path.join(win, 'System32')
  // Start with an explicit environment to avoid project-specific TeX search
  // paths, Perl hooks or secrets from the host process.
  const env: NodeJS.ProcessEnv = {
    SystemRoot: win,
    WINDIR: win,
    ComSpec: path.join(system, 'cmd.exe'),
    PATH: [bin, system, win].join(path.delimiter),
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    TEMP: tmpdir(),
    TMP: tmpdir(),
    LANG: 'C',
    LC_ALL: 'C',
    NoDefaultCurrentDirectoryInExePath: '1',
    openin_any: 'p',
    openout_any: 'p',
    shell_escape: 'f',
    max_print_line: '1000',
    TEXLIVE_WINDOWS_TRY_EXTERNAL_PERL: '0',
    ...packagesFor(bin)?.env,
  }
  const full = engine === 'latexmk'
  // The PDF is removed for every requested render. Let latexmk decide which
  // secondary tools need rerunning from their tracked input dependencies.
  const flags = full ? ['-norc', '-pdf'] : []
  if (record) flags.push('-recorder')
  flags.push(
    '-no-shell-escape',
    '-interaction=nonstopmode',
    '-halt-on-error',
    '-file-line-error',
    '-synctex=1',
    main,
  )

  return new Promise<{ success: boolean; output: string }>((resolve, reject) => {
    const child = spawn(executable, flags, { cwd, env, shell: false, windowsHide: true })
    child.stdin.on('error', () => {})
    if (gate) void gate.then(() => child.stdin.end('go\n'))
    else child.stdin.end()
    let output = ''
    let tail = ''
    const collect = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-180_000)
      if (onRule) {
        const lines = (tail + chunk.toString()).split('\n')
        tail = lines.pop()!.slice(-512)
        for (const line of lines) {
          const hit = /^Run number \d+ of rule '([^']+)'/.exec(line)
          if (hit) onRule(hit[1])
        }
      }
      if (
        firstPass &&
        output.includes('Transcript written on ') &&
        output.includes('Output written on ')
      ) {
        firstPass()
        firstPass = undefined
      }
      if (prepared && output.slice(-chunk.length - 64).includes('STUDIO-PREAMBLE-READY')) {
        prepared()
        prepared = undefined
      }
    }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    let timedOut = false
    function stop() {
      if (child.exitCode !== null || child.signalCode !== null) return
      // latexmk spawns perl and pdflatex. Stop the entire tree before reusing a mirror.
      if (process.platform === 'win32' && child.pid) {
        const kill = spawn(
          path.join(system, 'taskkill.exe'),
          ['/T', '/F', '/PID', String(child.pid), '/FI', 'IMAGENAME eq ' + engine + '.exe'],
          {
            windowsHide: true,
            stdio: 'ignore',
          },
        )
        kill.once('error', () => child.kill())
        kill.once('close', (code) => {
          if (code) child.kill()
        })
      } else child.kill()
    }
    signal.addEventListener('abort', stop, { once: true })
    const timer = setTimeout(
      () => {
        timedOut = true
        stop()
      },
      full || gate ? 240_000 : 60_000,
    )
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop)
      clearTimeout(timer)
      if (signal.aborted) reject(new Error('Build superseded by a newer edit.'))
      else if (timedOut)
        reject(new Error('TeX timed out. Check for recursive commands or a very large document.'))
      else resolve({ success: code === 0, output })
    })
  })
}

/** One private, reusable scratch directory per document. Builds never race
 * inside a mirror. The UI handles coalescing and accepting only current results. */
type Checkpoints = {
  books: Map<string, string>
  main: string
  files: Map<string, string>
  units: Map<string, string>
  aux: Map<string, Buffer>
  pages: Map<string, number>
}

// Replay only a restricted book body in a private mirror. Keep part transitions
// (including their counter effects) but discard their physical pages.
function bookPreview(text: string, unit: string) {
  const clean = text.replace(/%[^\n]*/g, '')
  const start = clean.indexOf('\\begin{document}')
  const body = clean.split('\\begin{document}')[1]?.split('\\mainmatter')
  if (start < 0 || body?.length !== 2 || !body[1].includes('\\include{' + unit + '}')) return
  const prefix = body[1].split('\\include{' + unit + '}')[0]
  if (
    prefix
      .replace(
        /\\(?:include|pagestyle|label|part)\{[^{}\\]*\}|\\(?:glsresetall|cleardoublepage|clearpage)\b/g,
        '',
      )
      .trim()
  )
    return
  return (
    text.slice(0, text.indexOf('\\begin{document}')) +
    '\\includeonly{' +
    unit +
    '}\n' +
    '\\AddToHook{shipout/before}[studio]{\\DiscardShipoutBox}\n' +
    '\\begin{document}\\mainmatter\n' +
    prefix +
    '\\clearpage\\RemoveFromHook{shipout/before}[studio]\\include{' +
    unit +
    '}\\end{document}'
  )
}

async function checkpoints(
  req: BuildRequest,
  main: string,
  stem: string,
  result: BuildResult,
): Promise<Checkpoints | undefined> {
  const text = req.buffers.get(req.main)
  if (!text || /\\includeonly\b/.test(text)) return
  const body = text
    .replace(/%[^\n]*/g, '')
    .split('\\begin{document}')[1]
    ?.split('\\end{document}')[0]
  if (!body) return
  const units = new Map<string, string>()
  const rest = body.replace(/\\include\{([a-zA-Z0-9_/-]+)\}/g, (_, unit: string) => {
    const name = path.posix.join(path.posix.dirname(req.main), unit + '.tex')
    if (unit.startsWith('/') || !req.buffers.has(name) || units.has(name)) return 'unsupported'
    units.set(name, unit)
    return ''
  })
  if (units.size < 2 || rest.includes('unsupported')) return
  const books = new Map<string, string>()
  if (rest.trim()) {
    for (const unit of units.values()) {
      const preview = bookPreview(text, unit)
      if (preview) books.set(unit, preview)
    }
    if (!books.size) return
  }
  const pages = new Map<string, number>()
  for (const point of result.sync) {
    const f = path.relative(req.root, point.file).split(path.sep).join('/')
    if (!pages.has(f)) pages.set(f, point.page)
  }
  const aux = new Map<string, Buffer>()
  const names = [path.basename(stem), ...units.values()]
  for (const unit of names) {
    const file = unit + '.aux'
    const data = await fs.readFile(path.join(path.dirname(stem), file))
    if (unit !== names[0] && !data.includes('\\@setckpt')) return
    aux.set(file, data)
  }
  const bbl = await fs.readFile(stem + '.bbl').catch(() => undefined)
  if (bbl) aux.set(names[0] + '.bbl', bbl)
  if (rest.trim()) for (const [name, unit] of units) if (!books.has(unit)) units.delete(name)
  return { main, units, books, pages, files: new Map(req.buffers), aux }
}

// Keep complete paragraphs beyond the edit so TeX can break the edited page.
// Avoid cutting through environments, including floats and verbatim material.
function focusSource(before: string, after: string) {
  let end = after.length,
    old = before.length
  while (end && old && after[end - 1] === before[old - 1]) {
    end--
    old--
  }
  // A generated bibliography can take longer than the entire chapter body.
  // Drop it only when it is terminal, unchanged and outside the edited span.
  const refs = /^([ \t]*\\printbibliography(?:\[[^\]\n]*\])?)\s*(\\end\{refsection\})?\s*$/m
  const terminal = refs.exec(after)
  if (
    terminal &&
    terminal.index > end &&
    !after.slice(terminal.index + terminal[0].length).trim()
  ) {
    const head = after.slice(0, terminal.index)
    if (head.length - end < 4800) return head + (terminal[2] ?? '') + '\n'
  }
  const boundary = /\r?\n\s*\r?\n/g
  boundary.lastIndex = end + 4800
  while (boundary.exec(after) && boundary.lastIndex < after.length - 1800) {
    const head = after.slice(0, boundary.lastIndex)
    const clean = head.replace(/%[^\n]*/g, '')
    const stack: string[] = []
    for (const m of clean.matchAll(/\\(begin|end)\{([^{}]+)\}/g)) {
      if (m[1] === 'begin') stack.push(m[2])
      else if (stack.pop() !== m[2]) return
    }
    if (!stack.length || (stack.length === 1 && stack[0] === 'refsection'))
      return head + (stack.length ? '\\end{refsection}\n' : '')
  }
}

type Prediction = { chapter: string; unit: string; prefix: string }
class WaitingPass {
  private markReady!: () => void
  readonly prepared = new Promise<void>((resolve) => {
    this.markReady = resolve
  })
  private controller = new AbortController()
  private resume!: () => void
  private gate = new Promise<void>((resolve) => {
    this.resume = resolve
  })
  private mirror?: Mirror
  private edit!: { chapter: string; text: string; unit: string }
  private done: Promise<BuildResult | undefined>
  prediction?: Prediction
  constructor(bin: string, root: string, base: Checkpoints, prediction?: Prediction) {
    this.prediction = prediction
    this.done = this.start(bin, root, base)
      .catch(() => undefined)
      .finally(() => {
        this.markReady()
        this.controller.abort()
        this.resume()
        return this.mirror?.cleanup().catch(() => {})
      })
  }
  async stop() {
    this.controller.abort()
    this.resume()
    await this.done
  }
  run(chapter: string, text: string, unit: string) {
    this.edit = { chapter, text, unit }
    this.resume()
    return this.done
  }
  private async start(
    bin: string,
    root: string,
    base: Checkpoints,
  ): Promise<BuildResult | undefined> {
    const mirror = (this.mirror = new Mirror(
      root,
      await fs.mkdtemp(path.join(tmpdir(), 'latex-studio-')),
    ))
    const target = await mirror.prepare(base.main, base.files)
    const cwd = path.dirname(target),
      stem = target.slice(0, -4)
    const signal = this.controller.signal
    for (const [file, data] of base.aux) await fs.writeFile(path.join(cwd, file), data)
    const preamble = [...base.books.values()][0].split('\\includeonly{')[0]
    const driver = 'studio-resume.tex'
    const rest = 'studio-continuation.tex'
    const prediction = this.prediction
    const pause =
      '\\typeout{STUDIO-PREAMBLE-READY}\n\\errorstopmode\\read-1 to\\studioResume\\nonstopmode\n'
    const writeDriver = async (unit: string) => {
      const tail = base.books.get(unit)!.split('\\begin{document}\\mainmatter\n')[1]
      await fs.writeFile(
        path.join(cwd, driver),
        '\\makeatletter\\edef\\@partlist{\\detokenize{' + unit + '}}\\makeatother\n' + tail,
      )
    }
    if (await fs.stat(path.join(cwd, driver)).catch(() => false)) return
    if (prediction) {
      if (await fs.stat(path.join(cwd, rest)).catch(() => false)) return
      await writeDriver(prediction.unit)
      await fs.writeFile(
        path.join(mirror.dir, prediction.chapter),
        prediction.prefix + pause + '\\input{' + rest + '}',
      )
    }
    await fs.writeFile(
      target,
      preamble +
        String.raw`\includeonly{}
\AddToHook{shipout/before}[studio]{\DiscardShipoutBox}
\begin{document}\mainmatter
` +
        (prediction ? '' : pause) +
        '\\input{' +
        driver +
        '}',
    )
    if (signal.aborted) return
    const ready = this.gate
      .then(async () => {
        if (signal.aborted) return
        const { chapter, unit, text } = this.edit
        if (prediction) {
          if (chapter !== prediction.chapter || !text.startsWith(prediction.prefix))
            throw Error('Cursor moved')
          await fs.writeFile(path.join(cwd, rest), text.slice(prediction.prefix.length))
          return
        }
        await fs.writeFile(path.join(mirror.dir, chapter), text)
        await writeDriver(unit)
      })
      .catch(() => this.controller.abort())
    const { success, output } = await typeset(
      bin,
      'pdflatex',
      path.basename(target),
      cwd,
      signal,
      ready,
      this.markReady,
    )
    if (!success || !this.edit || signal.aborted) return
    await ready
    const source = mirror.source(cwd)
    const continuation = path.join(cwd, rest)
    const sync = await syncPoints(stem + '.synctex.gz', (name) =>
      prediction && path.resolve(cwd, name) === continuation ? continuation : source(name),
    )
    if (prediction) {
      const lines = prediction.prefix.split('\n').length - 1
      let mapped = false
      for (const point of sync)
        if (point.file === continuation) {
          mapped = true
          point.line += lines
          point.file = path.join(root, prediction.chapter)
        }
      if (!mapped) return
    }
    const pdf = await fs.readFile(stem + '.pdf')
    if (!pdf.subarray(0, 5).equals(Buffer.from('%PDF-'))) return
    return {
      ok: true,
      mode: 'fast',
      engine: 'pdflatex',
      pdf,
      sync,
      log: output,
      durationMs: 0,
      diagnostics: diagnosticsFrom(await fs.readFile(stem + '.log', 'utf8'), base.main, source),
    }
  }
}

// Only shorten a disposable copy. Prefer natural divisions, and decline to
// guess where a complex environment, group or conditional ends.
export function openingSource(request: BuildRequest) {
  const text = request.buffers.get(request.main)
  if (!text || /\\includeonly\b/.test(text)) return
  const seen = new Set<string>()
  const visit = (name: string): number => {
    if (seen.has(name) || seen.size >= 500) return 0
    seen.add(name)
    const s = request.buffers.get(name) ?? ''
    let size = s.length
    for (const [, ref] of s
      .replace(/%[^\n]*/g, '')
      .matchAll(/\\(?:input|include)\{([a-zA-Z0-9_./-]+)\}/g)) {
      size += visit(
        path.posix.join(
          path.posix.dirname(request.main),
          ref.endsWith('.tex') ? ref : ref + '.tex',
        ),
      )
    }
    return size
  }
  if (visit(request.main) < 60000) return
  const start = /^[ \t]*\\begin\{document\}/m.exec(text)
  if (!start) return
  const offset = start.index + start[0].length
  const body = text.slice(offset)
  const cuts = [
    ...body.matchAll(/^[ \t]*\\(?:mainmatter\b|(?:input|include|chapter|section)\*?\{)/gm),
  ]
  const options = cuts.filter(
    (m) =>
      m.index! < 18000 &&
      (m.index! > 5200 ||
        (/\\mainmatter/.test(m[0]) &&
          /\\(?:frontmatter|end\{titlepage\})/.test(body.slice(0, m.index))) ||
        /\\(?:include|input)\{/.test(body.slice(0, m.index))),
  )
  const paragraph = /\r?\n[ \t]*\r?\n/g
  paragraph.lastIndex = 6000
  const split = paragraph.exec(body)
  const candidates = [
    ...options.map((m) => m.index!),
    ...(split && split.index < 18000 ? [split.index] : []),
  ]
  for (const cut of candidates) {
    const head = body.slice(0, cut)
    const clean = head.replace(/%[^\n]*/g, '')
    if (
      /\\(?:(?:if\w*|else|fi)\b|end\{document\}|begin\{(?:verbatim|lstlisting|minted)\})/.test(
        clean,
      )
    )
      continue
    let depth = 0
    const stack: string[] = []
    for (const m of clean.matchAll(/\\(?:begin|end)\{([^{}]+)\}|\\[{}]|[{}]/g)) {
      if (m[0] === '{') depth++
      else if (m[0] === '}') depth--
      else if (m[0].startsWith('\\begin')) stack.push(m[1])
      else if (m[0].startsWith('\\end') && stack.pop() !== m[1]) {
        depth = -1
        break
      }
      if (depth < 0) break
    }
    if (!depth && !stack.length && clean.trim())
      return text.slice(0, offset + cut) + '\n\\end{document}\n'
  }
}

// Only authorize a narrow ordinary-prose edit to reuse a previous dependency
// database. A changed argument (including a citation key) forces clean state.
function plainEdit(before: string, after: string) {
  let a = 0,
    b = before.length,
    c = after.length
  while (a < b && a < c && before[a] === after[a]) a++
  while (a < b && a < c && before[b - 1] === after[c - 1]) {
    b--
    c--
  }
  const prefix = before.slice(0, a)
  if (!/^[\p{L}\p{N} ,.!?;:'"-]*$/u.test(before.slice(a, b) + after.slice(a, c))) return false
  if (/\\[A-Za-z@]*$/.test(prefix)) return false
  const clean = prefix.replace(/%[^\n]*/g, '').replace(/\\[{}]/g, '')
  if ((clean.match(/{/g)?.length ?? 0) !== (clean.match(/}/g)?.length ?? 0)) return false
  if (prefix.lastIndexOf('[') > prefix.lastIndexOf(']')) return false
  return !before.includes('\\begin{document}') || prefix.includes('\\begin{document}')
}
export class Compiler {
  private dependencyBase?: { main: string; files: Map<string, string> }
  private ahead?: WaitingPass
  anticipate(root: string, chapter: string, offset: number) {
    const base = this.baseline
    const unit = base?.units.get(chapter)
    if (
      this.closed ||
      !base ||
      !unit ||
      !base.books.has(unit) ||
      !inside(root, base.main) ||
      this.skipPending
    )
      return
    const text = base.files.get(chapter)!
    const pos = text.lastIndexOf('\n\n', Math.min(text.length, offset) - 300)
    if (pos < 8000) return
    const prefix = text.slice(0, pos + 2)
    if (this.ahead?.prediction?.chapter === chapter && this.ahead.prediction.prefix === prefix)
      return
    void this.ahead?.stop()
    this.ahead = new WaitingPass(this.bin, root, base, { chapter, unit, prefix })
  }
  private waiting?: WaitingPass
  private skipPending?: () => void
  private baseline?: Checkpoints
  private resolved?: {
    id: string
    main: string
    day: string
    result: BuildResult
    persisted: boolean
  }
  private partial?: Compiler
  private seed?: Map<string, Buffer>
  private readonly bin: string
  private queue = Promise.resolve()
  private mirror?: Mirror
  private closed = false
  private full?: AbortController
  private opening?: Compiler
  private cancellable = false
  private packageVersion = ''
  private classDeclaration?: string
  private revision = 0
  private skipInstall?: () => void

  constructor(
    tools = process.env.LATEX_STUDIO_TOOLS || path.resolve('tools'),
    cancelFastPass = false,
  ) {
    this.cancellable = cancelFastPass
    this.bin = path.resolve(tools, 'TinyTeX', 'bin', 'windows')
  }

  get bufferedInputsOnly() {
    return this.mirror?.buffersOnly === true
  }

  async build(request: BuildRequest): Promise<BuildResult> {
    // A caller may discard its working copy while this build is queued.
    // Pin the bytes as well as the keys. Only a trusted figure snapshot enters TeX.
    const assetBuffers = request.assetBuffers?.size ? new Map<string, Buffer>() : undefined
    if (assetBuffers) {
      let total = 0
      for (const [name, bytes] of request.assetBuffers!) {
        if (
          !(bytes instanceof Uint8Array) ||
          !bytes.length ||
          bytes.length > 24 * 1024 * 1024 ||
          (total += bytes.length) > 128 * 1024 * 1024
        )
          throw Error('Edited figures must be nonempty and at most 24 MiB each, 128 MiB in total.')
        assetBuffers.set(name, Buffer.from(bytes))
      }
    }
    const snapshot = { ...request, buffers: new Map(request.buffers), assetBuffers }
    const revision = this.revision
    const pending = this.queue.then(() => this.render(snapshot, revision))
    this.queue = pending.then(
      () => {},
      () => {},
    )
    return pending
  }

  /** Stop a resolved build on new input. A fast preview already in flight is
   * allowed to finish so a rapid keystroke sequence cannot starve the viewer. */
  cancel(): void {
    this.revision++
    this.skipInstall?.()
    this.full?.abort()
    this.opening?.cancel()
    this.skipPending?.()
  }

  async dispose(): Promise<void> {
    this.closed = true
    this.cancel()
    await this.queue
    await this.waiting?.stop()
    await this.ahead?.stop()
    await this.partial?.dispose()
    await this.mirror?.cleanup()
    this.mirror = undefined
  }

  private async render(request: BuildRequest, revision: number): Promise<BuildResult> {
    const packages = packagesFor(this.bin)
    const start = performance.now()
    await packages?.initialized()
    const declaration = request.buffers.get(request.main)
      ?.match(/^[ \t]*\\documentclass\s*(?:\[[^\]]*\]\s*)?\{[^{}]+\}/m)?.[0] ?? ''
    const active = () => !this.closed && revision === this.revision
    const attempted = new Set<string>()
    for (;;) {
      if ((packages?.version ?? '') !== this.packageVersion ||
          (this.classDeclaration !== undefined && this.classDeclaration !== declaration)) {
        // Old checkpoints, auxiliary files and waiting TeX processes may have
        // been built with a different class, font map or conditional branch.
        this.packageVersion = packages?.version ?? ''
        this.resolved = this.baseline = this.dependencyBase = undefined
        void this.ahead?.stop()
        void this.waiting?.stop()
        this.ahead = this.waiting = undefined
        await this.mirror?.cleanup().catch(() => {})
        this.mirror = undefined
      }
      this.classDeclaration = declaration
      const result = await this.compile(request)
      result.durationMs = Math.round(performance.now() - start)
      if (result.ok || !packages || !request.resolvePackages || !active() || attempted.size >= 6) return result
      const missing = missingTexDependencies(result.log, request).filter(f => !attempted.has(f))
      if (!missing.length) return result
      const issue = result.diagnostics[0]
      if (issue) issue.packageAction = 'manual'
      for (const name of missing) attempted.add(name)
      // A newer revision can proceed immediately. A shared verified download
      // may complete for the next build, but never republishes this result.
      try {
        const changed = await Promise.race([
          packages.version !== this.packageVersion || packages.repair(missing, request, active),
          new Promise<false>(resolve => { this.skipInstall = () => resolve(false) }),
        ])
        if (!changed || !active()) return result
      } catch (e) {
        const detail = e instanceof Error ? e.message : 'Check your connection and try again.'
        if (issue) {
          issue.message = 'Missing ' + missing[0] + '. ' + detail
          issue.packageAction = packages.state.enabled ? 'retry' : 'enable'
        }
        result.log += '\nStudio packages: ' + detail
        return result
      } finally {
        this.skipInstall = undefined
      }
    }
  }

  private async compile(request: BuildRequest): Promise<BuildResult> {
    const start = performance.now()
    const { mode } = request
    const root = path.resolve(request.root)
    const main = path.resolve(root, request.main)
    const figuresChanged = !!this.mirror && !this.mirror.matches(request.assetBuffers)
    if (request.assetBuffers || (this.baseline && this.baseline.main !== main)) {
      void this.ahead?.stop()
      this.ahead = undefined
      void this.waiting?.stop()
      this.baseline = this.waiting = undefined
    }
    if (request.assetBuffers && this.partial) {
      const previous = this.partial
      this.partial = undefined
      await previous.dispose()
    }
    if (figuresChanged || this.resolved?.main !== main) this.resolved = undefined
    const base = this.baseline
    if (mode === 'fast' && base?.main === main && base.files.size === request.buffers.size) {
      const changed = [...request.buffers.keys()].filter(
        (f) => base.files.get(f) !== request.buffers.get(f),
      )
      const chapter = changed[0],
        unit = base.units.get(chapter)
      const page = base.pages.get(chapter)
      if (changed.length === 1 && unit && page) {
        const buffers = new Map(request.buffers)
        buffers.set(
          request.main,
          base.books.get(unit) ?? '\\includeonly{' + unit + '}' + buffers.get(request.main),
        )
        const child = (this.partial ??= new Compiler(path.resolve(this.bin, '../../..')))
        child.seed = base.aux
        let preview: BuildResult | undefined
        if (this.waiting && base.books.has(unit)) {
          const text = buffers.get(chapter)!
          const head = focusSource(base.files.get(chapter)!, text)
          const predicted = this.ahead?.prediction
          const useAhead =
            predicted &&
            predicted.chapter === chapter &&
            (head ?? text).startsWith(predicted.prefix)
          const waiter = useAhead ? this.ahead! : this.waiting
          // Keep the process for the next revision if more typing arrives during startup.
          const skipped = new Promise<boolean>((resolve) => {
            this.skipPending = () => resolve(true)
          })
          let timer: ReturnType<typeof setTimeout> | undefined
          const timeout = new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), 3500)
          })
          const stale = await Promise.race([waiter.prepared, skipped, timeout])
          clearTimeout(timer)
          this.skipPending = undefined
          if (stale) throw Error('Build superseded by a newer edit.')
          if (useAhead)
            this.ahead = this.closed ? undefined : new WaitingPass(this.bin, root, base, predicted)
          else this.waiting = this.closed ? undefined : new WaitingPass(this.bin, root, base)
          preview = await waiter.run(chapter, head ?? text, unit)
          if (!preview && useAhead && this.waiting) {
            const backup = this.waiting
            this.waiting = this.closed ? undefined : new WaitingPass(this.bin, root, base)
            preview = await backup.run(chapter, head ?? text, unit)
          }
          if (preview) preview.focus = !!head
        }
        preview ??= await child.build({ ...request, buffers, resolvePackages: false })
        const first = preview.sync.find((p) => p.file === path.resolve(root, chapter))
        if (preview.ok && first && first.page <= page)
          return {
            ...preview,
            chapter,
            pageOffset: page - first.page,
            durationMs: Math.round(performance.now() - start),
          }
        // Confirm failures against the full source before reporting a diagnostic.
      }
    }
    const engine = mode === 'fast' ? 'pdflatex' : 'latexmk'
    const result: BuildResult = {
      ok: false,
      mode,
      engine,
      diagnostics: [],
      sync: [],
      log: '',
      durationMs: 0,
    }
    const controller = new AbortController()
    if (mode === 'full' || request.onProgress || this.cancellable) this.full = controller
    try {
      if (this.closed) throw new Error('This project is closed.')
      await fs.access(path.join(this.bin, engine + '.exe')).catch(() => {
        throw new Error('Portable TeX is missing. Restore the bundled tools/TinyTeX folder.')
      })
      if (!this.mirror || this.mirror.root !== root || figuresChanged) {
        this.dependencyBase = undefined
        await this.mirror?.cleanup()
        this.mirror = new Mirror(
          root,
          await fs.mkdtemp(path.join(tmpdir(), 'latex-studio-')),
          request.assetBuffers,
        )
      }
      // Never let an unsaved figure enter a disk-only resume or chapter checkpoint.
      const store = request.assetBuffers ? undefined : request.store
      // Reuse only this session's complete output after checking actual source
      // and asset bytes. A restored preview cannot satisfy an export.
      const last = this.resolved
      if (
        mode === 'full' &&
        last &&
        last.day === new Date().toDateString() &&
        (!store || last.persisted)
      ) {
        await this.mirror.prepare(main, request.buffers, true)
        const id = await this.mirror.fingerprint(main, request.buffers, this.packageVersion)
        if (!controller.signal.aborted && id === last.id) {
          this.full = undefined
          return {
            ...last.result,
            durationMs: Math.round(performance.now() - start),
            log: last.result.log + '\nReused verified session PDF.',
          }
        }
      }
      if (
        store &&
        mode === 'fast' &&
        !this.baseline &&
        request.buffers.size >= 3 &&
        (await store.available())
      ) {
        await this.mirror.prepare(main, request.buffers, true)
        const cached = await this.mirror
          .fingerprint(main, request.buffers, this.packageVersion)
          .then((id) => store.read(id))
          .catch(() => undefined)
        if (cached?.result?.pdf && cached.base?.main === main && !this.closed) {
          const checkpoint: Checkpoints = { ...cached.base, files: new Map(request.buffers) }
          this.baseline = checkpoint
          this.full = undefined
          if (checkpoint.books.size) this.waiting = new WaitingPass(this.bin, root, checkpoint)
          return {
            ...cached.result,
            sync: cached.packed ? unpack(cached.packed) : cached.result.sync,
            mode: 'fast',
            restored: true,
            durationMs: Math.round(performance.now() - start),
          }
        }
      }
      if (request.onProgress && mode === 'fast' && !controller.signal.aborted) {
        const short = openingSource(request)
        if (short) {
          const child = (this.opening = new Compiler(path.resolve(this.bin, '../../..')))
          child.cancellable = true
          const progress = request.onProgress
          let active = true,
            advanced = false
          const brief = child
            .build({
              root,
              main: request.main,
              mode: 'fast',
              buffers: new Map(request.buffers).set(request.main, short),
              assetBuffers: request.assetBuffers,
            })
            .then((r) => {
              if (active && !advanced && r.ok && !controller.signal.aborted)
                progress({
                  ...r,
                  opening: true,
                  diagnostics: [],
                  durationMs: Math.round(performance.now() - start),
                })
            })
            .catch(() => {})
            .finally(() => child.dispose())
          try {
            return await this.compile({
              ...request,
              mode: 'full',
              onProgress: (r) => {
                advanced = true
                if (active) progress(r)
              },
            })
          } finally {
            active = false
            child.cancel()
            this.opening = undefined
            await brief.catch(() => {})
            this.full = undefined
          }
        }
      }
      const previous = this.dependencyBase
      if (mode === 'full' && previous) {
        const delta = [...request.buffers].filter(
          ([name, text]) => previous.files.get(name) !== text,
        )
        let ordinary =
          previous.main === main &&
          previous.files.size === request.buffers.size &&
          delta.every(
            ([name, text]) =>
              /\.tex$/i.test(name) &&
              previous.files.has(name) &&
              plainEdit(previous.files.get(name)!, text),
          )
        if (ordinary && last) {
          // Rehash old source with current on-disk assets. A changed asset may
          // have the same size and timestamp, so invalidate even then.
          await this.mirror.prepare(main, request.buffers, true)
          ordinary = last.id === (await this.mirror.fingerprint(main, previous.files, this.packageVersion))
        }
        if (!ordinary) {
          this.dependencyBase = undefined
          await this.mirror.cleanup()
          this.mirror = new Mirror(
            root,
            await fs.mkdtemp(path.join(tmpdir(), 'latex-studio-')),
            request.assetBuffers,
          )
        }
      }
      const target = await this.mirror.prepare(main, request.buffers)
      const stem = target.slice(0, -4)
      const cwd = path.dirname(target)
      const source = this.mirror.source(cwd)
      if (this.seed)
        for (const [file, data] of this.seed) await fs.writeFile(path.join(cwd, file), data)

      // Never mistake a previous PDF or source map for output of this revision.
      for (const ext of ['.pdf', '.synctex.gz', '.log']) await fs.rm(stem + ext, { force: true })
      if (request.assetBuffers) await fs.rm(stem + '.fls', { force: true })
      if (controller.signal.aborted) throw new Error('Build superseded by a newer edit.')
      let running = true
      const interim = async () => {
        if (!request.onProgress || mode !== 'full') return
        const before = await fs.stat(stem + '.pdf')
        const pdf = await fs.readFile(stem + '.pdf')
        if (!pdf.subarray(-128).includes('%%EOF')) return
        const sync = await syncPoints(stem + '.synctex.gz', source)
        const after = await fs.stat(stem + '.pdf')
        if (
          before.mtimeMs !== after.mtimeMs ||
          before.size !== after.size ||
          pdf.length !== after.size
        )
          return
        if (running && !controller.signal.aborted && sync.length)
          request.onProgress({
            ...result,
            mode: 'fast',
            engine: 'pdflatex',
            ok: true,
            pdf,
            sync,
            durationMs: Math.round(performance.now() - start),
          })
      }
      const { success, output } = await typeset(
        this.bin,
        engine,
        path.basename(target),
        cwd,
        controller.signal,
        undefined,
        undefined,
        request.onProgress && mode === 'full' ? () => void interim().catch(() => {}) : undefined,
        request.onRule,
        !!request.assetBuffers,
      ).finally(() => {
        running = false
      })
      result.log = output
      const log = await fs.readFile(stem + '.log', 'utf8').catch(() => output)
      result.diagnostics = diagnosticsFrom(log, main, source)
      if (mode === 'full') result.overflows = log.match(/^Overfull \\[hv]box/gm)?.length ?? 0
      const first = result.diagnostics[0]
      if (!success || first?.severity === 'error') {
        const cause =
          log.match(/^! (LaTeX Error: .+)$/m)?.[1] ||
          log.match(/^!(?![ \t]*(?:==>|Emergency stop))[ \t]+(.+)$/m)?.[1]
        if (first?.severity !== 'error') {
          const message =
            cause ||
            output.match(/^.*(?:error|failed|not found|could not).*$/im)?.[0] ||
            engine + ' failed. See the build log for details.'
          result.diagnostics.unshift({ file: main, line: 1, severity: 'error', message })
        } else if (cause && /^Emergency stop\b/i.test(first.message)) first.message = cause
        explainMissingInput(result.diagnostics[0], request)
        throw new Error(result.diagnostics[0].message)
      }
      const pdf = await fs.readFile(stem + '.pdf').catch(() => {
        throw new Error('No PDF was produced. Add visible content to the document.')
      })
      if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('TeX produced an invalid PDF.')
      result.sync = await syncPoints(stem + '.synctex.gz', source).catch(() => [])
      if (request.assetBuffers)
        result.usedFigures = await this.mirror.usedFigures(stem, log).catch(() => [])
      result.pdf = pdf
      result.ok = true
      if (mode === 'full') {
        this.dependencyBase = { main, files: new Map(request.buffers) }
        void this.ahead?.stop()
        this.ahead = undefined
        void this.waiting?.stop()
        this.baseline = request.assetBuffers
          ? undefined
          : await checkpoints(request, main, stem, result).catch(() => undefined)
        const id = await this.mirror.fingerprint(main, undefined, this.packageVersion).catch(() => undefined)
        const saved = !!store
        if (store && id && this.baseline && !controller.signal.aborted) {
          const base = { ...this.baseline, files: undefined }
          await store
            .write(id, { base, result: { ...result, sync: [] }, packed: pack(result.sync) })
            .catch(() => {})
        }
        if (id && !controller.signal.aborted)
          this.resolved = { id, main, day: new Date().toDateString(), result, persisted: saved }
        this.waiting =
          !this.closed && this.baseline?.books.size
            ? new WaitingPass(this.bin, root, this.baseline)
            : undefined
      }
    } catch (error) {
      this.resolved = undefined
      const message = error instanceof Error ? error.message : String(error)
      if (!result.diagnostics.some((d) => d.severity === 'error')) {
        result.diagnostics.unshift({ file: main, line: 1, severity: 'error', message })
      }
      if (!result.log) result.log = message
      // A broken auxiliary file must not poison the next edit.
      await this.mirror?.cleanup().catch(() => {})
      this.mirror = undefined
    }
    this.full = undefined
    result.durationMs = Math.round(performance.now() - start)
    return result
  }
}
