export type Brand = {
  name: string
  appearance: boolean
  guidance: boolean
  voice: string
  color: string
  margin: number
  font: string
  logo: string
}

export const brandFonts = ['Document default', 'Latin Modern', 'Latin Modern Sans']
export const defaultBrand = (): Brand => ({
  name: 'Project style',
  appearance: false,
  guidance: false,
  voice: 'Use active voice. Define specialist terms on first use.',
  color: '#16647b',
  margin: 25,
  font: brandFonts[0],
  logo: '',
})

export function logoPath(path: string) {
  return /^[a-zA-Z0-9][a-zA-Z0-9_. -]*(?:\/[a-zA-Z0-9][a-zA-Z0-9_. -]*)*\.(png|jpe?g|pdf)$/i.test(
    path,
  )
}

// Only the literal choices below may become TeX. Never interpolate profile prose.
export function validatedBrand(value: Brand): Brand {
  const { name, appearance, guidance, voice, color, margin, font, logo } = value
  const text = (s: unknown, max: number) =>
    typeof s === 'string' && s.length <= max && !s.includes('\0')
  if (
    !text(name, 72) ||
    !name.trim() ||
    typeof appearance !== 'boolean' ||
    typeof guidance !== 'boolean' ||
    !text(voice, 1200) ||
    !text(color, 7) ||
    !/^#[0-9a-f]{6}$/i.test(color) ||
    !Number.isSafeInteger(margin) ||
    margin < 10 ||
    margin > 45 ||
    !text(font, 80) ||
    !text(logo, 260) ||
    (logo !== '' && !logoPath(logo))
  )
    throw new Error('Check the profile name and settings. Margins must be 10–45 mm.')
  return { name, appearance, guidance, voice, color, margin, font, logo }
}

export function brandGuidance(profile: Brand, passage: string) {
  if (!profile.guidance || !passage.trim() || !profile.voice.trim()) return ''
  return 'Writing preferences for the selected passage only:\n' + profile.voice.trim()
}

// Restrict removal to an intact generated block. An edited block is ordinary
// author source and must not be silently overwritten on the next profile edit.
const start = '% LaTeX Studio appearance\n'
const end = '% End Studio appearance\n'
function commands(b: Brand) {
  return [
    start.trimEnd(),
    '\\usepackage{geometry}',
    '\\geometry{margin=' + b.margin + 'mm}',
    '\\usepackage{xcolor}',
    '\\definecolor{StudioHeading}{HTML}{' + b.color.slice(1).toUpperCase() + '}',
    '\\usepackage{titlesec}',
    '\\titleformat*{\\section}{\\normalfont\\Large\\bfseries\\color{StudioHeading}}',
    ...(b.font !== brandFonts[0] ? ['\\usepackage{lmodern}'] : []),
    ...(b.font === brandFonts[2] ? ['\\renewcommand{\\familydefault}{\\sfdefault}'] : []),
    ...(b.logo
      ? [
          '\\usepackage{graphicx}',
          '\\AtBeginDocument{\\noindent\\includegraphics[width=22mm]{' + b.logo + '}\\par}',
        ]
      : []),
    end.trimEnd(),
    '',
  ].join('\n')
}
function intact(source: string) {
  const b = defaultBrand()
  b.color = '#' + /\\definecolor\{StudioHeading\}\{HTML\}\{([A-F0-9]{6})\}/.exec(source)?.[1]
  b.margin = Number(/\\geometry\{margin=(\d+)mm\}/.exec(source)?.[1])
  b.font = source.includes('\\sfdefault')
    ? brandFonts[2]
    : source.includes('\\usepackage{lmodern}')
      ? brandFonts[1]
      : brandFonts[0]
  b.logo = /\\includegraphics\[width=22mm\]\{([^{}]+)\}/.exec(source)?.[1] ?? ''
  return commands(b) === source
}
export function stylePatch(profile: Brand, source: string, assets: string[]) {
  const b = validatedBrand(profile)
  const warnings: string[] = []
  const opening = /^[ \t]*\\begin\{document\}/m.exec(source)
  if (!opening) throw Error('Choose a main file with a separate \\begin{document} line.')
  const from = source.includes(start) ? source.indexOf(start) : opening.index
  const to = source.includes(end) ? source.indexOf(end) + end.length : opening.index
  const removed = source.slice(from, to)
  if (
    source.includes('Studio appearance') &&
    (!removed ||
      !intact(removed) ||
      to > opening.index ||
      source.slice(to).includes('Studio appearance'))
  ) {
    throw Error(
      'Studio’s appearance block was edited. Review it in the main file before replacing it.',
    )
  }
  if (b.appearance && !brandFonts.includes(b.font)) {
    warnings.push('That font is unavailable. Using the document font.')
    b.font = brandFonts[0]
  }
  if (b.appearance && b.logo && !assets.includes(b.logo)) {
    warnings.push('Logo unavailable. The preview omits it.')
    b.logo = ''
  }
  const insert = b.appearance ? commands(b) : ''
  const preamble = (source.slice(0, from) + source.slice(to, opening.index)).replace(/%.*/g, '')
  const conflicts = b.appearance
    ? preamble
        .split('\n')
        .filter((line) =>
          /\\(?:geometry|titleformat|setmainfont|familydefault|sectionfont|StudioHeading)\b|\{(?:geometry|titlesec|lmodern|sectsty|StudioHeading)\}/.test(
            line,
          ),
        )
    : []
  return {
    from,
    to,
    insert,
    removed,
    warnings,
    conflicts,
    text: source.slice(0, from) + insert + source.slice(to),
  }
}
