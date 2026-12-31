// Frozen grammar for historical benchmark inspection only. No production imports.
type Files=Record<string,string>
const hues = new Map<string, number[]>([
  ['green', [0, 1, 0.22]],
  ['red', [1, 0, 0.04]],
  ['blue', [0, 0.38, 1]],
  ['teal', [0, 0.95, 1]],
  ['purple', [0.54, 0, 1]],
  ['orange', [1, 0.46, 0]],
  ['pink', [1, 0, 0.55]],
  ['yellow', [1, 0.86, 0]],
  ['cyan', [0, 1, 1]],
  ['magenta', [1, 0, 1]],
  ['violet', [0.42, 0, 1]],
])

// Parse the target, requested ink and hue independently. "color" can be a
// general property or stand for the lines when paired with shading. Require
// every word to be consumed. Unrequested components must never be inferred
// from a partial match such as "change only the lines".
function scope(phrase: string, role: 'target' | 'only' | 'including' = 'target'): boolean {
  const ink = role === 'target' ? phrase.replace(/^(?:just|only) /, '') : phrase

  const parts = ink
    .replace(/^both /, '')
    .replace(/\bthe /g, '')
    .split(' and ')
  const kind = (term: string) => {
    if (/^colou?rs?$/.test(term)) return 'color'
    if (/^(?:lines?|curves?|strokes?)(?: colou?rs?)?$/.test(term)) return 'line'
    if (/^(?:shading|shades?|fills?|filled area)(?: colou?rs?)?$/.test(term)) return 'fill'
  }
  const terms = parts.map(kind)
  if (terms.length === 1) {
    // An inclusion can confirm part of a whole-plot edit. A restriction must
    // name both components because the converter always changes both.
    if (role === 'including') return terms[0] === 'line' || terms[0] === 'fill'
    return role === 'target' && terms[0] === 'color'
  }
  return (
    terms.length === 2 &&
    terms.includes('fill') &&
    (terms.includes('color') || terms.includes('line'))
  )
}

function plotQualifier(suffix: string): boolean {
  const note = /^(?:[.,:]| —| -)? (.+)$/.exec(suffix)?.[1]
  if (!note) return false
  const limit = /^(?:just|only) (.+)$/.exec(note)
  if (limit) return scope(limit[1], 'only')
  const extra = /^(?:including (.+)|(?:with )?(.+) included)$/.exec(note)
  return !!extra && scope(extra[1] ?? extra[2], 'including')
}

function plotTarget(phrase: string) {
  const before = phrase.replace(/^(?:the |this )/, '')
  const target = /^(?:graph|plot|chart|figure)(?:'s)?(?: (.+))?$/.exec(before)
  if (target) return !target[1] || scope(target[1])
  const property = /^(.+?) (?:of|on|in|for) (?:the |this )?(?:graph|plot|chart|figure)$/.exec(
    before,
  )
  return !!property && scope(property[1])
}

export function graphRequest(request: string): string | undefined {
  if (request.length > 300 || /[\x00-\x1f?]/.test(request)) return
  const text = request
    .trim()
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/\s*&\s*/g, ' and ')
    .replace(/ +/g, ' ')
    .replace(/^(?:please )?(?:go ahead and )?(?:now )?/, '')
    .replace(/[.!]$/, '')
    .replace(/,? please$/, '')
  const colors = Array.from(text.matchAll(/[a-z]+/g)).filter((m) => hues.has(m[0]))
  if (colors.length !== 1) return
  const { 0: color, index } = colors[0]
  if (!index || text[index - 1] !== ' ') return
  const before = text.slice(0, index - 1)
  const suffix = text.slice(index + color.length)
  if (before === 'use' || before === 'apply') {
    const target = (before === 'use' ? /^ (?:for|on) (.+)$/ : /^ to (.+)$/).exec(suffix)
    return target && plotTarget(target[1]) ? color : undefined
  }
  const verb =
    /^(?:change|set|make|turn|switch|update|(?:re)?colou?r|i(?:'d like| would like| want)) (.+)$/.exec(
      before,
    )
  if (!verb || (suffix && !plotQualifier(suffix))) return
  const subject = verb[1].replace(/ (?:to be|to|in|as)$/, '')
  return plotTarget(subject) ? color : undefined
}


export function singlePlot(files: Files, assets: readonly string[]) {
  const targets = new Set<string>()
  for (const [name, contents] of Object.entries(files)) {
    if (!/\.(?:tex|ltx)$/i.test(name)) continue
    const source = contents.replace(/\\\\|\\%|%[^\r\n]*/g, (token) =>
      token[0] === '%' ? '' : token,
    )
    // A native drawing competes for the same words ("plot", "figure") as
    // an imported graphic. Defer the whole edit if a target is ambiguous.
    if (
      /\\(?:graphicspath|pgfplotsset|addplot|tikz\b|begin\s*\{\s*(?:picture|pspicture\*?|tikzpicture|axis|polaraxis|groupplot|pgfpicture)\s*\})/.test(
        source,
      )
    )
      return
    for (const match of source.matchAll(/\\includegraphics\*?\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g)) {
      const ref = match[1].replace(/^\.\//, '')
      const hits = assets.filter((n) => n === ref || n.replace(/\.(pdf|png|jpe?g)$/i, '') === ref)
      if (hits.length !== 1 || !/\.pdf$/i.test(hits[0])) return
      targets.add(hits[0])
    }
  }
  return targets.size === 1 ? [...targets][0] : undefined
}
