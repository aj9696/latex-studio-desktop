import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const names = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENSE-MIT', 'LICENSE-MIT.txt']

// The renderer bundles transitive modules too. Preserve each package's own
// copyright notice, even when the license text is otherwise identical.
export function runtimeLicenses(app, verify = false) {
  const { packages } = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'))
  let notices = 0
  for (const [dir, entry] of Object.entries(packages)) {
    if (!dir || entry.dev) continue
    if (!/^(?:node_modules\/(?:@[\w.-]+\/)?[\w.-]+\/?)+$/.test(dir) || dir.split('/').includes('..'))
      throw Error('Unexpected runtime dependency path: ' + dir)
    const source = path.join(root, dir)
    // PDF.js uses Chromium's canvas. The optional native Node canvas is not shipped.
    if (entry.optional && dir.startsWith('node_modules/@napi-rs/canvas')) continue
    if (JSON.parse(readFileSync(path.join(source, 'package.json'), 'utf8')).version !== entry.version)
      throw Error('Reinstall the locked version of ' + dir)
    const folder = path.join(app, 'licenses', dir.slice('node_modules/'.length))
    const found = names.filter(name => existsSync(path.join(source, name)))
    if (!found.length) throw Error('Missing license for ' + dir)
    for (const name of found) {
      const bytes = readFileSync(path.join(source, name))
      const target = path.join(folder, name)
      if (!bytes.length) throw Error('Empty license for ' + dir)
      if (!verify) {
        mkdirSync(folder, { recursive: true })
        writeFileSync(target, bytes)
      }
      if (!readFileSync(target).equals(bytes)) throw Error('License mismatch for ' + dir)
      notices++
    }
  }
  return notices
}
