import { createHash } from 'node:crypto'
import { type Recipe, validateRecipe } from './template-model.ts'
import { checkMaterial } from './capture-template.ts'

const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
export const maxPackage = 4 * 1024 * 1024

// Deterministic UTF-8 data envelope. No executable installer, links or compressed entries.
// Assets are deliberately limited to the bundled example artwork in this first format.
export function packRecipe(recipe: Recipe, chart: Buffer) {
  validateRecipe(recipe)
  checkMaterial(recipe)
  const contents = { recipe, figure: recipe.chart ? chart.toString('base64') : null }
  const result = Buffer.from(
    JSON.stringify({
      format: 'LaTeX Studio template 1',
      sha256: digest(JSON.stringify(contents)),
      contents,
    }),
  )
  if (result.length > maxPackage) throw Error('Template package exceeds 4 MiB.')
  return result
}
export function unpackRecipe(bytes: Buffer, chart: Buffer): Recipe {
  if (bytes.length > maxPackage) throw Error('Template package exceeds 4 MiB.')
  let incoming: Recipe
  try {
    const parsed = JSON.parse(bytes.toString('utf8'))
    incoming = parsed.contents.recipe
    // Round-trip against a freshly constructed manifest. This rejects unknown fields,
    // duplicate JSON keys, altered hashes and mismatched images without extracting files.
    if (!packRecipe(incoming, chart).equals(bytes)) throw Error()
  } catch {
    throw Error('Unsupported or damaged template. Check its paths, contents and format.')
  }
  return incoming
}
