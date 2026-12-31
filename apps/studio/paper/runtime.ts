import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, dirname, win32 } from 'node:path'
import type { PaperChannel } from './agent-context'
import { packagesFor } from '../src/tex-packages.ts'

// Give T3 and its children exactly the TeX distribution that Studio ships.
// Never change Electron's environment. On Windows even Path and PATH together
// can silently drop an installed agent when passed to spawn().
export function windowsAgentEnvironment(
  exe: string,
  cwd: string,
  inherited: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const env = { ...inherited }
  const bin = win32.join(win32.dirname(exe), '..', 'TinyTeX', 'bin', 'windows')
  if (!win32.isAbsolute(bin) || bin.includes(';'))
    throw Error('Open Studio from an absolute installation path without a semicolon.')
  const paths = new Set([bin])
  for (const key of Object.keys(env)) {
    if (/^path$/i.test(key)) {
      for (const raw of (env[key] ?? '').split(';')) {
        const entry = raw.trim().replace(/^"(.+)"$/, '$1')
        // Empty, relative, drive-relative and project entries can resolve
        // commands against files in an untrusted working copy.
        if (!/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(entry) || entry.includes('"')) continue
        const relative = win32.relative(cwd, entry)
        if (!win32.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..\\'))
          continue
        paths.add(entry)
      }
      delete env[key]
    }
    if (/^(NoDefaultCurrentDirectoryInExePath|TEXLIVE_WINDOWS_TRY_EXTERNAL_PERL)$/i.test(key))
      delete env[key]
  }
  env.PATH = [...paths].join(';')
  env.NoDefaultCurrentDirectoryInExePath = '1'
  env.TEXLIVE_WINDOWS_TRY_EXTERNAL_PERL = '0'
  return env
}

// T3 owns the HTTP/WebSocket surface, sign-in, sessions, tools and every turn.
// The launcher knows the server's one-use loopback URL, never the conversations.
async function localPort(preferred = 0): Promise<number> {
  const server = createServer()
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(preferred, '127.0.0.1', () => {
      const address = server.address()
      server.close((error) => {
        if (error || !address || typeof address === 'string') reject(Error('No free local port.'))
        else resolve(address.port)
      })
    })
  })
}
export function pairing(line: string, origin: string): string | undefined {
  const match = /\bpairingUrl:\s*(\S+)/.exec(line)
  if (!match) return
  try {
    const url = new URL(match[1])
    if (
      url.origin === origin &&
      !url.username &&
      !url.password &&
      url.pathname === '/pair' &&
      new URLSearchParams(url.hash.slice(1)).get('token')
    )
      return url.href
  } catch {}
}
export class Runtime {
  private child?: ChildProcess
  private stopped = false
  constructor(
    private readonly exe: string,
    private readonly home: string,
    private readonly cwd: string,
    private readonly channel?: PaperChannel,
  ) {}
  async start(onExit: () => void, warmOnly = false): Promise<string> {
    await mkdir(this.home, { recursive: true })
    // Browser storage is scoped by origin. Preserve T3's own draft and layout
    // storage when possible. A busy port always gets a fresh local address.
    const file = join(this.home, 'studio-port')
    const desired = Number(await readFile(file, 'utf8').catch(() => ''))
    const port =
      Number.isSafeInteger(desired) && desired >= 1024 && desired <= 65535
        ? await localPort(desired).catch(() => localPort())
        : await localPort()
    const origin = 'http://127.0.0.1:' + port
    const packages = packagesFor(join(dirname(this.exe), '..', 'TinyTeX', 'bin', 'windows'))
    await packages?.initialized()
    const env =
      process.platform === 'win32'
        ? windowsAgentEnvironment(this.exe, this.cwd, process.env)
        : { ...process.env }
    for (const name of Object.keys(env)) {
      if (packages && /^(TEXMFHOME|TEXMFVAR|TEXFONTMAPS|VARTEXFONTS)$/i.test(name)) delete env[name]
      if (/^(T3CODE_|T3_CODE_|OTEL_|ELECTRON_|NODE_OPTIONS$|VITE_|STUDIO_TEST_)/i.test(name))
        delete env[name]
    }
    Object.assign(env, packages?.env)
    env.T3CODE_HOME = this.home
    env.T3CODE_TELEMETRY_ENABLED = 'false'
    // Product analytics and tracing have independent switches. Neither a
    // shell exporter nor a stored T3 tracing endpoint should activate here.
    env.T3CODE_OTEL_SDK_DISABLED = 'true'
    env.OTEL_SDK_DISABLED = 'true'
    env.NO_COLOR = '1'
    delete env.STUDIO_PAPER_LINK
    delete env.STUDIO_PREVIEW_LINK
    delete env.STUDIO_FIGURE_ROOT
    delete env.STUDIO_WARM_ONLY
    if (warmOnly) env.STUDIO_WARM_ONLY = '1'
    if (this.stopped) throw Error('Studio is closing.')
    if (this.channel) {
      env.STUDIO_PAPER_LINK = await this.channel.start()
      env.STUDIO_PREVIEW_LINK = this.channel.previewLink
      env.STUDIO_FIGURE_ROOT = this.cwd
    }
    if (this.stopped) {
      this.channel?.close()
      throw Error('Studio is closing.')
    }
    const proc = (this.child = spawn(
      this.exe,
      [
        ...(this.channel ? [join(dirname(this.exe), 'bin.mjs')] : []),
        'start',
        '--mode',
        'web',
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--no-browser',
        '--base-dir',
        this.home,
        '--auto-bootstrap-project-from-cwd',
        this.cwd,
      ],
      { cwd: this.cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    ))
    proc.stderr!.resume()
    return new Promise<string>((resolve, reject) => {
      let started = false
      const timeout = setTimeout(() => {
        reject(Error('The agent took too long to start. Try again.'))
        void this.stop()
      }, 45000)
      const done = () => {
        clearTimeout(timeout)
        if (!started) reject(Error('Studio could not start the agent. Try again.'))
        else if (!this.stopped) onExit()
      }
      proc.once('error', done)
      proc.once('exit', done)
      const output = createInterface({ input: proc.stdout! })
      output.on('line', (line) => {
        if (this.stopped || started) return
        const url = pairing(line, origin)
        if (!url) return
        started = true
        clearTimeout(timeout)
        output.close()
        proc.stdout!.resume()
        void writeFile(file, String(port), { mode: 0o600 }).catch(() => {})
        resolve(url)
      })
    })
  }
  async stop() {
    this.stopped = true
    this.channel?.close()
    const child = this.child
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill()
        resolve()
      }, 3500)
      const done = () => {
        clearTimeout(timer)
        resolve()
      }
      child.once('exit', done)
      // Dispose only the dedicated runtime and its descendants. This also
      // closes its provider processes when the last desktop window exits.
      if (process.platform === 'win32') {
        const close = spawn(
          join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
          ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true, stdio: 'ignore' },
        )
        close.once('error', () => child.kill())
      } else child.kill()
    })
  }
}
