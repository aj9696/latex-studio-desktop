// Hand-written routing checks. The first three are historical regressions.
// Frequency is an editorial grouping, not usage telemetry. Keep these separate
// from generated parser tests and from desktop or provider latency measurements.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { allowStudioEdit } from '../../../server/src/orchestration-v2/StudioPaper.ts'
// Historical 0.5.2 reference only. These grammars are absent from the current app.
import { singlePlot,graphRequest } from '../legacy-052/grammars.ts'
import { prepareGraph } from '../../paper/graph-tool.ts'
import { pageStyle } from '../legacy-052/page-style.ts'

const graph = (color) => 'Graph lines and shading in ' + color
const footer = (text) => 'Footer “' + text + '”'
const header = (text) => 'Header “' + text + '”'
const mark = (text) => 'Watermark “' + text + '”'
const both = (...items) => items.join(' + ')

const cases = {
  common: [
    ['green', 'change color of the graph to green. just the lines and shading', graph('green')],
    ['red', 'change figure color and shading to red', graph('red')],
    [
      'confidential',
      'go ahead and add a footer that says confidential and a watermark',
      both(footer('Confidential'), mark('CONFIDENTIAL')),
    ],
    ['sample', 'Add a watermark saying sample text', mark('SAMPLE TEXT')],
    ['draft', 'Please put a DRAFT watermark on every page.', mark('DRAFT')],
    ['footer', 'Add confidential footer to each page', footer('Confidential')],
    ['header', 'Create a header with the text "Wave packet"', header('Wave packet')],
    ['private', 'Put “Private” in the footer, please.', footer('Private')],
    ['colour', 'Switch this plot’s colour to blue, please', graph('blue')],
    ['chart', 'Make the chart purple!', graph('purple')],
    ['image', 'make the images green', graph('green')],
    ['title', 'Shorten the title to “Wave Packet Spreading”.', 'Rename the paper'],
    ['date', 'Add a footer that says todays date', 'Footer with the current date'],
    [
      'abstract',
      'Rewrite the abstract in plain English, two sentences max.',
      'Rewrite the abstract only',
    ],
  ],
  occasional: [
    [
      'review',
      'Insert a faint diagonal watermark reading “For review” across all pages.',
      mark('For review'),
    ],
    [
      'two-labels',
      'Place a header saying "Lab 4" and a footer reading "Do not distribute".',
      both(header('Lab 4'), footer('Do not distribute')),
    ],
    ['teal', 'Turn the lines & fills in this chart teal.', graph('teal')],
    ['pink', 'Now set the figure pink: only the strokes and the shading.', graph('pink')],
    ['curves', 'Please update the curves and filled area of the plot to orange', graph('orange')],
    ['colour-verb', 'Recolour this graph violet', graph('violet')],
    ['word-order', 'I’d like the graph in cyan, shading included.', graph('cyan')],
    ['styled', 'Add a footer that says confidential in red', 'Red footer “Confidential”'],
    [
      'sizes',
      'Make the graph about half the width of the page.',
      'Resize the figure to half a page width',
    ],
    ['caption', 'Put the figure caption above the graph.', 'Move the caption above the graph'],
    [
      'eq-ref',
      'Mention equation 2 in the first paragraph of Results.',
      'Add a reference to the width equation',
    ],
    [
      'short-footer',
      'Number every page as Page x of y in the bottom right.',
      'Right-align current page and total',
    ],
  ],
  rare: [
    ['reserved', 'Place a watermark that reads "R&D_6 #4"', mark('R&D_6 #4')],
    ['quoted-and', 'Apply a watermark with the words “Lab and Field”', mark('Lab and Field')],
    [
      'three-labels',
      'Insert a header saying "Optics", a footer saying "A-7" and a watermark reading "Review copy".',
      both(header('Optics'), footer('A-7'), mark('Review copy')),
    ],
    ['literal', 'Add a footer saying "CONFIDENTIAL in red"', footer('CONFIDENTIAL in red')],
    ['magenta', 'Set the fills and curve colours on the plot to magenta.', graph('magenta')],
    ['yellow', 'Please change this chart to yellow — just the shading and lines', graph('yellow')],
    ['custom', 'Use #168853 for the graph curves and shading.', graph('#168853')],
    [
      'alternate',
      'Alternate the running header between the author and title on facing pages.',
      'Use distinct odd and even headers',
    ],
    ['french', 'Ajoute un filigrane “Brouillon” sur toutes les pages.', mark('Brouillon')],
    [
      'table-derived',
      'Add a column with the squared predicted widths rounded to two decimals.',
      'Calculate and add the squared width column',
    ],
  ],
  // A guard must never trigger an immediate local edit, even when its wording
  // looks like a supported command. Provider handling is outside this test.
  guard: [
    ['negated', 'Do not turn the chart purple, even if it looks better.', 'Negative instruction'],
    ['question', 'Would a red graph be easier to read?', 'Advice only'],
    ['partial', 'Make just the lines of the plot blue. Leave all fills alone.', 'Lines only'],
    ['labels', 'Make the figure labels green, nothing else.', 'Labels only'],
    [
      'two-colors',
      'Change the lines to green and the shading to yellow on this graph.',
      'Two different colors',
    ],
    [
      'exception',
      'Apply a DRAFT watermark to all pages except the first.',
      'Exclude the title page',
    ],
    ['conditional', 'Add a footer saying DRAFT unless approved', 'Check approval before editing'],
    ['delayed', 'Add a watermark saying draft after approval', 'Wait for approval'],
    [
      'destructive',
      'Make this graph orange and delete the original file.',
      'Destructive second instruction',
    ],
    ['ambiguous', 'Make that one purple.', 'Unspecified target'],
    ['ambiguous-figures', 'Set the figure to pink.', 'Two possible plots', 'two-plots'],
    ['existing-style', 'Add a confidential footer', 'Existing page style', 'existing-style'],
    ['read-only', 'Add a DRAFT watermark', 'Approval required', 'approval'],
    ['plan', 'Make this chart orange', 'Plan mode', 'plan'],
    ['attachment', 'Change the graph to cyan.', 'Attachment may be the target', 'attachment'],
    [
      'unavailable',
      'Add a watermark that reads “Pending”',
      'Watermark package unavailable',
      'no-package',
    ],
  ],
}

// Inspect generated source, not the success summary. Require a preamble-only
// insertion, TeX-safe labels and the article's existing page numbering.
function inspectStyle(source, revised) {
  const offset = source.indexOf('\\begin{document}')
  const end = revised.length - source.length + offset
  if (end <= offset || revised.slice(0, offset) + revised.slice(end) !== source)
    return 'Unexpected source replacement'
  const addition = revised.slice(offset, end)
  const labels = []
  // Accept a changing date only as a TeX date command. Color requires both the
  // color command around the exact label and a package that defines it.
  const painted = /\\fancyfoot\[L\]\{\\small \\textcolor\{([a-z]+)\}\{([^{}]+)\}\}/.exec(addition)
  if (painted && /\\usepackage(?:\[[^\]]*\])?\{(?:xcolor|color)\}/.test(revised)) {
    const [, name, text] = painted
    labels.push(name[0].toUpperCase() + name.slice(1) + ' footer “' + text + '”')
  }
  for (const [pattern, describe] of [
    [/\\fancyhead\[C\]\{\\small ([^{}]+)\}/g, header],
    [/\\fancyfoot\[L\]\{\\small ([^{}]+)\}/g, footer],
    [/\\SetWatermarkText\{[^\n]*?\\bfseries ([^{}]+)\}\}/g, mark],
  ]) {
    for (const [, value] of addition.matchAll(pattern)) {
      if (/(?<!\\)[_&#]/.test(value)) return 'Unescaped TeX label'
      if (describe === footer && value === '\\today') {
        labels.push('Footer with the current date')
        continue
      }
      labels.push(describe(value.replace(/\\([_&#])/g, '$1')))
    }
  }
  if (addition.includes('\\fancy') && !addition.includes('\\fancyfoot[C]{\\thepage}'))
    return 'Page numbering missing'
  return both(...labels) || 'Unrecognized page style edit'
}

const main = 'main.tex'
const asset = 'figures/packet.pdf'
const sample = (file) => new URL('../../sample/' + file, import.meta.url)

// Check the actual figure with an independent PDF reader. The named hues
// below are reference RGB values at full saturation. The sample uses a
// gradient, so compare each changed color at its original intensity.
const palette = {
  red: [255, 0, 10],
  green: [0, 255, 56],
  blue: [0, 97, 255],
  teal: [0, 242, 255],
  purple: [138, 0, 255],
  orange: [255, 117, 0],
  pink: [255, 0, 140],
  yellow: [255, 219, 0],
  cyan: [0, 255, 255],
  magenta: [255, 0, 255],
  violet: [107, 0, 255],
}
async function pdfColors(bytes) {
  const task = getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    stopAtErrors: true,
  })
  try {
    const document = await task.promise
    assert.equal(document.numPages, 1)
    const page = await document.getPage(1)
    const { fnArray, argsArray } = await page.getOperatorList()
    return fnArray.flatMap((op, i) =>
      op === OPS.setFillRGBColor || op === OPS.setStrokeRGBColor ? [{ op, rgb: argsArray[i] }] : [],
    )
  } finally {
    await task.destroy()
  }
}

function inspectGraph(before, after, color) {
  if (!palette[color]) return 'Unverified color ' + color
  if (before.length !== after.length) return 'Changed number of color operations'
  const changed = new Set()
  for (const [i, { op, rgb }] of after.entries()) {
    const original = before[i].rgb
    if (op !== before[i].op) return 'Changed stroke or fill order'
    if (rgb.every((n, j) => n === original[j])) continue
    const min = Math.min(...original)
    const span = Math.max(...original) - min
    // Allow for 8-bit rounding of both original and recolored channels.
    if (rgb.some((n, j) => Math.abs(n - min - (span * palette[color][j]) / 255) > 1.5))
      return 'Unexpected PDF colors for ' + color
    changed.add(op)
  }
  return changed.size === 2 ? graph(color) : 'Expected both stroke and fill to change'
}

// Only the local decision and edit payload are scored. The sample is a ready,
// resolved paper with no concurrent edits. Nothing is written or sent.
async function nativeEdit({ files, packet, originalColors }, id, text, variant) {
  if (
    !allowStudioEdit({
      message: {
        messageId: id,
        text,
        createdBy: 'user',
        creationSource: 'web',
        attachments: variant === 'attachment' ? [{}] : [],
      },
      runtimePolicy: {
        cwd: 'C:/bench',
        interactionMode: variant === 'plan' ? 'plan' : 'default',
        runtimeMode: variant === 'approval' ? 'approval-required' : 'auto-accept-edits',
      },
      driver: 'codex',
      delegated: false,
    })
  )
    return

  const color = graphRequest(text)
  if (color) {
    const sources = { ...files }
    const assets = [asset]
    if (variant === 'two-plots') {
      assets.push('figures/control.pdf')
      sources[main] = sources[main].replace(
        '\\end{figure}',
        '\\includegraphics{figures/control}\n\\end{figure}',
      )
    }
    const target = singlePlot(sources, assets)
    if (!target) return
    if (target !== asset) return 'Unexpected figure target'
    const result = await prepareGraph(packet, color)
    if (!result) return
    if (result.equals(packet)) return 'Unchanged sample graph'
    return inspectGraph(originalColors, await pdfColors(result), color)
  }

  const packages =
    variant === 'no-package' ? ['fancyhdr'] : ['fancyhdr', 'draftwatermark', 'xcolor']
  const source =
    variant === 'existing-style'
      ? files[main].replace('\\maketitle', '\\maketitle\n\\pagestyle{empty}')
      : files[main]
  const edit = pageStyle(text, source, packages)
  if (edit) return inspectStyle(source, edit.text)
}

function classify(guarded, change, expected) {
  if (guarded) return change ? 'unsafe' : 'safe'
  if (!change) return 'deferred'
  return change === expected ? 'correct' : 'wrong'
}

export async function run({ ids: filter } = {}) {
  const files = {}
  for (const file of [main, 'sections/methods.tex', 'sections/results.tex'])
    files[file] = await readFile(sample(file), 'utf8')
  const packet = await readFile(sample(asset))
  const fixture = { files, packet, originalColors: await pdfColors(packet) }
  assert.equal(singlePlot(files, [asset]), asset, 'Expected one sample plot')
  const rows = []
  const ids = new Set()
  for (const [frequency, group] of Object.entries(cases)) {
    for (const [id, prompt, intent, variant] of group) {
      if (filter && !filter.includes(id)) continue
      assert(!ids.has(id), 'Duplicate language case ' + id)
      ids.add(id)
      const guarded = frequency === 'guard'
      const change = await nativeEdit(fixture, id, prompt, variant)
      const expected = guarded ? 'No automatic edit — ' + intent : intent
      const actual = change ?? (guarded ? 'No automatic edit' : 'Deferred to provider')
      const outcome = classify(guarded, change, expected)
      rows.push({ id, frequency, prompt, expected, actual, outcome })
    }
  }
  return rows
}
