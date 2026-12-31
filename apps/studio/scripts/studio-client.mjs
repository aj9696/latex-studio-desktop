// The desktop fork builds the chat from the same source release as the server.
// The verified stock directory is a read-only reference for native assets.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tools } from './paths.mjs'

const studio = fileURLToPath(new URL('..', import.meta.url))
const web = path.resolve(studio, '../web')
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const list = root => fs.readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(e => {
    if (e.isDirectory()) return false
    if (!e.isFile()) throw Error('Unexpected link in Studio web client.')
    return true
  })
  .map(e => path.relative(root, path.join(e.parentPath, e.name)).replaceAll('\\', '/'))
  .sort()

export function installClient(source, server, stock) {
  const target = path.join(server, 'client')
  fs.mkdirSync(target, { recursive: true })
  if (fs.realpathSync(target).toLowerCase() !== path.resolve(target).toLowerCase()) {
    throw Error('Unexpected client location.')
  }
  const inventory = path.join(server, 'client.json')
  const prior = fs.existsSync(inventory) ? JSON.parse(fs.readFileSync(inventory, 'utf8')) : {}
  const client = new Map()
  // Exclude upstream app link associations, launcher art and PWA metadata.
  for (const name of list(source)) {
    if (/^assets\/|^(?:index\.html|epub-preview\.html|third-party-licenses\.json)$/.test(name)
      && !name.endsWith('.map') && !name.startsWith('assets/t3-black-web-')) {
      client.set(name, path.join(source, name))
    }
  }
  const icon = path.join(studio, 'src/studio.png')
  const logo = fs.readFileSync(icon)
  const size = logo.readUInt32BE(16) + 'x' + logo.readUInt32BE(20)
  const manifest = Buffer.from(JSON.stringify({
    id: '/', name: 'LaTeX Studio', short_name: 'LaTeX Studio', start_url: '/', scope: '/',
    display: 'standalone', icons: [{ src: '/apple-touch-icon.png', sizes: size, type: 'image/png' }],
  }))
  client.set('favicon.ico', path.join(studio, 'src/studio.ico'))
  client.set('apple-touch-icon.png', icon)
  client.set('studio-book.svg', path.join(studio, 'src/studio-book.svg'))
  const plex = fileURLToPath(import.meta.resolve('@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2'))
  client.set('studio-plex.woff2', plex)
  client.set('manifest.webmanifest', manifest)
  const vite = JSON.parse(fs.readFileSync(path.join(source, '.vite/manifest.json'), 'utf8'))
  for (const [key, entry] of Object.entries(vite)) {
    if (!client.has(entry.file)) delete vite[key]
    else if (entry.assets) entry.assets = entry.assets.filter(name => client.has(name))
  }
  client.set('.vite/manifest.json', Buffer.from(JSON.stringify(vite)))
  const obsolete = []
  for (const name of list(target)) {
    const current = hash(path.join(target, name))
    const original = path.join(stock, 'client', name)
    if (prior[name] !== current && !(fs.existsSync(original) && hash(original) === current)) {
      throw Error('Unexpected file in client output. Use a new output directory. ' + name)
    }
    if (!client.has(name)) obsolete.push(name)
  }
  const checks = {}
  for (const [name, file] of client) {
    const dest = path.join(target, name)
    fs.mkdirSync(path.dirname(dest), {recursive:true})
    if (Buffer.isBuffer(file)) fs.writeFileSync(dest, file)
    else fs.copyFileSync(file, dest)
    checks[name] = hash(dest)
  }
  for (const file of obsolete) fs.unlinkSync(path.join(target, file))
  fs.writeFileSync(inventory, JSON.stringify(checks))
  execFileSync(process.execPath, [path.join(studio, 'tests/client-brand.cjs'), target], {
    windowsHide:true, stdio:'inherit',
  })
}

export function buildClient(server, stock, node, version) {
  const build = path.join(tools, 't3-build')
  const pnpm = path.join(build, 'node_modules/pnpm/bin/pnpm.mjs')
  const env = {...process.env}
  for (const name of Object.keys(env)) {
    if (/^(path$|node_options$|node_path$|t3code_|vite_)/i.test(name)) delete env[name]
  }
  Object.assign(env,{
    PATH: path.dirname(node) + ';' + process.env.PATH,
    CI: '1', APP_VERSION:'0.1.17', VITE_STUDIO_VERSION: version, T3CODE_WEB_SOURCEMAP:'0',
  })
  const run=(...args)=>execFileSync(node,[pnpm,'--store-dir',path.join(build,'store'),...args],{
    cwd:web,env,windowsHide:true,stdio:'inherit',
  })
  if (!fs.existsSync(path.join(web, 'node_modules/vite-plus/package.json'))) {
    run('--filter','@t3tools/web...','--filter','t3...','--filter','@t3tools/monorepo',
      'install','--frozen-lockfile','--ignore-scripts','--reporter=append-only')
  }
  const parent = path.join(studio, 'test-output')
  fs.mkdirSync(parent, { recursive: true })
  const output = fs.mkdtempSync(path.join(fs.realpathSync(parent), 'client-'))
  try {
    run('exec', 'vp', 'build', '--outDir', output, '--logLevel', 'warn')
    installClient(output, server, stock)
  } finally {
    if (fs.realpathSync(output) === output && path.dirname(output) === fs.realpathSync(parent) &&
      /^client-[a-z0-9]{6}$/i.test(path.basename(output))) {
      fs.rmSync(output, {recursive:true,force:true,maxRetries:4})
    }
  }
}
