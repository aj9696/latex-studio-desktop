import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
const app = fileURLToPath(new URL('..', import.meta.url))
// The author's development checkout sits next to an existing portable
// toolchain. A standalone clone can build entirely inside apps/studio.
const parent = path.resolve(app, '../../..')
const embedded =
  existsSync(path.join(parent, 'scripts/install-tex.ps1')) &&
  existsSync(path.join(parent, 'tools/TinyTeX'))
export const tools = path.resolve(
  process.env.STUDIO_TOOLS ||
    (embedded && !existsSync(path.join(app, 'tools'))
      ? path.join(parent, 'tools')
      : path.join(app, 'tools')),
)
export const output = path.resolve(
  process.env.STUDIO_OUTPUT ||
    (embedded ? path.join(parent, 'release/studio-061-beta') : path.join(app, 'release')),
)
