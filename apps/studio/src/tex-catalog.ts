import fs from 'node:fs/promises'
import path from 'node:path'
import { setImmediate } from 'node:timers/promises'

export interface TexPackage {
  name: string
  revision: number
  size: number
  checksum: string
  relocated: boolean
  files: string[]
  dependencies: string[]
  execute: string[]
}

export interface TexCatalog {
  release: number
  packages: ReadonlyMap<string, TexPackage>
  installed: ReadonlySet<string>
  lookup(file: string): TexPackage | undefined
}

// Only a bare runtime filename can trigger resolution. Project inputs, graphics,
// bibliography data, paths, shell fragments and user-defined macros are ignored.
const resource = /^[a-z0-9][a-z0-9_.+-]{0,119}\.(?:cls|sty|clo|def|cfg|bst|bbx|cbx|lbx|fd|tfm|vf|pfb|enc|map)$/i
const runtime = /^(?:RELOC|texmf-dist)\/(?:tex\/(?:latex|generic|plain|fonts)|bibtex\/bst|fonts\/(?:tfm|vf|type1|enc|map))\//
const excluded = /\/(?:docs?|sources?|examples?|samples?|tests?|demos?)\//i

function releaseOf(db: string) {
  const config = db.split('\n\n', 1)[0]
  if (!config.startsWith('name 00texlive.config\n')) return
  return Number(/^depend release\/(\d{4})$/m.exec(config)?.[1])
}

// Keep the unmodified runfile manifest for archive validation, but index only
// files kpathsea can actually find in a pdfLaTeX job. Names are folded for Windows.
export async function parseTexCatalog(database: string, installedDb: string): Promise<TexCatalog> {
  const db = database.replace(/\r/g, '')
  const local = installedDb.replace(/\r/g, '')
  const release = releaseOf(db)
  if (!release || releaseOf(local) !== release)
    throw Error('The TeX package catalog and bundled compiler must be from the same release.')
  const installed = new Set([...local.matchAll(/^name (\S+)$/gm)].map((m) => m[1]))
  const packages = new Map<string, TexPackage>()
  const owners = new Map<string, TexPackage | undefined>()
  let batch = 0
  for (const record of db.split('\n\n')) {
    // The index can exceed 17 MB. Give IPC and stale-build cancellation time
    // to run even when parsing the first project that needs a download.
    if (++batch % 256 === 0) await setImmediate()
    if (!record.includes('\ncategory Package\n')) continue
    const name = /^name ([a-z0-9][a-z0-9+_.-]*)\n/i.exec(record)?.[1]
    const revision = Number(/^revision (\d+)$/m.exec(record)?.[1])
    const size = Number(/^containersize (\d+)$/m.exec(record)?.[1])
    const checksum = /^containerchecksum ([a-f0-9]{128})$/im.exec(record)?.[1]
    if (!name || !checksum || !Number.isSafeInteger(size) || !Number.isSafeInteger(revision) || !size || !revision)
      throw Error('The TeX package catalog is incomplete.')
    if (packages.has(name)) throw Error('Duplicate entry in the TeX package catalog.')
    const files = /^runfiles [^\n]+((?:\n [^\n]+)*)/m.exec(record)?.[1].split('\n ').slice(1) ?? []
    const pkg: TexPackage = {
      name, revision, size, checksum, files,
      relocated: record.includes('\nrelocated 1\n'),
      dependencies: [...record.matchAll(/^depend (.+)$/gm)].map((m) => m[1]),
      execute: [...record.matchAll(/^execute (.+)$/gm)].map((m) => m[1]),
    }
    packages.set(name, pkg)
    for (const file of files) {
      const base = file.slice(file.lastIndexOf('/') + 1)
      if (!resource.test(base) || !runtime.test(file) || excluded.test(file)) continue
      if (/\/(?:\.{1,2}|)\/|[:\\]/.test(file)) continue
      const key = base.toLowerCase()
      if (!owners.has(key)) owners.set(key, pkg)
      else if (owners.get(key) !== pkg) owners.set(key, undefined)
    }
  }
  if (!packages.size) throw Error('The TeX package catalog is empty.')
  return { release, installed, packages, lookup: (file) => owners.get(file.toLowerCase()) }
}

// The bundled distribution is immutable. Concurrent builds share a single
// index, and a failed disk read never poisons subsequent attempts.
const catalogs = new Map<string, Promise<TexCatalog>>()
export function loadTexCatalog(texRoot: string): Promise<TexCatalog> {
  const dir = path.resolve(texRoot, 'tlpkg')
  const cached = catalogs.get(dir)
  if (cached) return cached
  const loading = fs.readdir(dir).then(async (names) => {
    const db = names.filter((name) => /^texlive\.tlpdb\.main\.[\da-f]+$/i.test(name))
    if (db.length !== 1) throw Error('Cannot identify the bundled TeX package catalog.')
    const [remote, local] = await Promise.all(
      [db[0], 'texlive.tlpdb'].map((name) => fs.readFile(path.join(dir, name), 'utf8')),
    )
    return parseTexCatalog(remote, local)
  })
  catalogs.set(dir, loading)
  loading.catch(() => catalogs.delete(dir))
  return loading
}

interface Inputs {
  main: string
  buffers: ReadonlyMap<string, string>
  root?: string
}

function projectInputs({ main, buffers, root = '.' }: Inputs) {
  const keys = new Map<string, string>()
  const resolve = (name: string) => path.resolve(root, name.replaceAll('\\', '/'))
  const dir = path.dirname(resolve(main))
  for (const [name, text] of buffers) {
    const key = path.relative(dir, resolve(name)).replaceAll('\\', '/').toLowerCase()
    keys.set(key, text)
  }
  return keys
}

function groupEnd(text: string, pos: number) {
  const close = text[pos] === '[' ? ']' : '}'
  let nested = 0
  for (let i = pos + 1; i < text.length; i++) {
    const c = text[i]
    if (c === '\\') i++
    else if (!nested && c === close) return i + 1
    else if (c === '{') nested++
    else if (c === '}') nested--
  }
  return text.length + 1
}

const extension = new Map([
  ['documentclass', 'cls'], ['LoadClass', 'cls'], ['LoadClassWithOptions', 'cls'],
  ['usepackage', 'sty'], ['RequirePackage', 'sty'], ['RequirePackageWithOptions', 'sty'],
  ['bibliographystyle', 'bst'],
])

// A conservative preflight, not a TeX interpreter. Follow literal project
// inputs only. Unknown macros, conditional branches, and arbitrary groups
// are left to the compiler, which can request a missing resource on failure.
export function scanTexDependencies(request: Inputs): string[] {
  const files = projectInputs(request)
  const seen = new Set<string>()
  const required = new Map<string, string>()
  let remaining = 256 * 1024
  let inBody = false
  function visit(name: string) {
    const source = files.get(name)
    if (!source || seen.has(name) || seen.size >= 64 || remaining <= 0) return
    seen.add(name)
    const slice = source.slice(0, remaining)
    remaining -= slice.length
    const text = slice.replace(/\\.|%[^\r\n]*\r?\n?/g, (s) => s[0] === '%' ? '' : s)
    const token = /\\([a-zA-Z@]+|.)|\{/g
    let conditional = 0
    let match
    while (required.size < 64 && (match = token.exec(text))) {
      const cmd = match[1]
      if (!cmd) {
        token.lastIndex = groupEnd(text, match.index)
        continue
      }
      if (cmd === 'verb') {
        if (text[token.lastIndex] === '*') token.lastIndex++
        const stop = text.indexOf(text[token.lastIndex], token.lastIndex + 1)
        if (stop < 0) return
        token.lastIndex = stop + 1
        continue
      }
      if (cmd === 'newif') {
        if (!token.exec(text)) return
        continue
      }
      if (cmd.startsWith('if')) {
        conditional++
        continue
      }
      if (cmd === 'fi' && conditional) conditional--
      if (conditional) continue
      if (cmd === 'endinput') return
      const ext = extension.get(cmd)
      if (!ext && !['input', 'include', 'begin', 'end'].includes(cmd)) continue
      let i = token.lastIndex
      while (/\s/.test(text[i])) i++
      if (ext && text[i] === '[') {
        i = groupEnd(text, i)
        while (/\s/.test(text[i])) i++
        token.lastIndex = i
      }
      if (text[i] !== '{') continue
      const end = groupEnd(text, i)
      token.lastIndex = end
      if (end > text.length) return
      const arg = text.slice(i + 1, end - 1).trim()
      if (cmd === 'begin' || cmd === 'end') {
        if (arg === 'document') {
          if (cmd === 'end') return
          inBody = true
        } else if (cmd === 'begin' && /^(?:verbatim\*?|Verbatim|lstlisting|minted|comment|filecontents\*?)$/.test(arg)) {
          const marker = '\\end{' + arg + '}'
          const stop = text.indexOf(marker, end)
          if (stop < 0) return
          token.lastIndex = stop + marker.length
        }
      } else if (!ext) {
        if (/^[a-z0-9_./ -]{1,255}$/i.test(arg)) {
          const input = path.posix.normalize(arg).toLowerCase()
          visit(files.has(input) ? input : input + '.tex')
        }
      } else if (!inBody || ext === 'bst') {
        for (const part of arg.split(',')) {
          const file = part.trim() + '.' + ext
          if (required.size >= 64) return
          if (!resource.test(file)) continue
          const key = file.toLowerCase()
          if (files.has(key)) {
            if (ext !== 'bst') visit(key)
          } else if (!required.has(key)) required.set(key, file)
        }
      }
    }
  }
  visit(path.basename(request.main.replaceAll('\\', '/')).toLowerCase())
  return [...required.values()]
}

export function missingTexDependencies(log: string, request?: Inputs): string[] {
  const local = request && projectInputs(request)
  const names = new Map<string, string>()
  function add(file: string) {
    const key = file.toLowerCase()
    if (resource.test(file) && !local?.has(key) && !names.has(key) && names.size < 32)
      names.set(key, file)
  }
  const tail = log.slice(-128 * 1024)
  for (const line of tail.split(/\r?\n/)) {
    const msg = line.trim().replace(/^(?:.{1,512}:\d+:\s*|!\s*)/, '')
    const file = /^(?:LaTeX Error: )?File [\x60'"]([^'"]+)['"] not found\.?$/i.exec(msg)
      ?? /^I can't find file [\x60'"]([^'"]+)['"]\.?$/i.exec(msg)
      ?? /^I couldn't open style file (\S+\.bst)\b/i.exec(msg)
      ?? /^Missing (?:LaTeX package|document class|file) “([^”]+)”\./.exec(msg)
      ?? /^.*?\(file ([^() ]+)\): cannot open (?:encoding|Type 1 font|map) file/i.exec(msg)
    if (file) add(file[1])
  }
  // TeX routinely wraps this message midway through the error description.
  const unwrapped = tail.replace(/\r?\n/g, '')
  for (const m of unwrapped.matchAll(/\bFont [^=]{1,140}=([a-z0-9_.+-]{1,120})(?: (?:at|scaled) [\d.pt]+)? not loadable:\s*Metric \(TFM\) file not found/gi))
    add(m[1] + '.tfm')
  return [...names.values()]
}
