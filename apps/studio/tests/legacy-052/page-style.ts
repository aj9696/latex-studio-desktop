type Kind = 'header' | 'footer' | 'watermark'
const today = Symbol('current date')
type Label = { value: string | typeof today; color?: string }
type Labels = Partial<Record<Kind, Label>>

// Without a quotation or a text cue, an adjective often describes appearance
// ("a transparent watermark"). Only interpret familiar marks as implicit text.
const implicit =
  /^(?:draft|confidential|private|internal(?: use only)?|proprietary|sample(?: text)?|copy|approved|review|preliminary|unofficial|restricted|final|top secret|classified|preview|experimental|proof|test|example|demo|unpublished)$/i
const textCue = /^(?:that (?:says|reads)|saying|reading|with (?:the )?(?:text|words)) /i

// A text cue alone doesn't make a whole clause printable. Accept short names
// such as "Atlas Labs" but require quotes for arbitrary prose or instructions.
function plainLabel(value: string, named: boolean) {
  if (implicit.test(value)) return true
  if (!named || !/^[A-Z][A-Za-z0-9-]*(?: [A-Z0-9][A-Za-z0-9-]*){0,2}$/.test(value)) return false
  if (implicit.test(value.split(' ')[0])) return false
  if (
    /\b(?:if|unless|until|when|once|before|after|while|upon|pending|later|soon|then|tomorrow|next|provided|following|subject|wait|delay|only|except|without|instead)\b/i.test(
      value,
    )
  )
    return false
  return !/\b(?:and|or|also|but|no|not|never|do|ignore|remove|delete|modify|change|replace|edit|write|run|make|send|add|insert|put|move|please|pages?|numbers?|date|today|section|title|author|logo|image|header|footer|watermark|in|on|at|every|each)\b/i.test(
    value,
  )
}

// Only a complete, positive formatting request qualifies. Keep quoted labels
// opaque while splitting the request, and never interpret a label as TeX.
function requestedStyles(request: string): Labels | undefined {
  if (request.length > 300 || /[\\{}$%^\x00-\x1f?~]/.test(request)) return
  const quoted: string[] = []
  const text = request
    .trim()
    .replace(/"([^"]+)"|“([^”]+)”|(?<!\w)'(.+?)'(?!\w)|‘(.+?)’(?!\w)/g, (_, a, b, c, d) => {
      quoted.push(a || b || c || d)
      return '$' + quoted.length
    })
    .replace(/\s+/g, ' ')
    .replace(/[.!]$/, '')
    .replace(/(?:,? please)$/i, '')
  const start =
    /^(?:please,? )?(?:go ahead and )?(?:please )?(?:add|insert|place|put|apply|create) (.+)$/i.exec(
      text,
    )
  if (!start) return
  const labels: Labels = {}
  for (const part of start[1].split(/(?:,? and |, )/i)) {
    const clause = part
      .replace(/^(?:(?:add|insert|place|put|apply|create) )?(?:an? |the )?/i, '')
      .replace(
        / (?:on|to|across|for) (?:(?:every|each) page|all (?:the )?pages|the (?:whole |entire )?document)$/i,
        '',
      )
      .replace(/^page (?=header|footer)/i, '')
      .replace(/^(?:light (?:gr[ae]y )?|faint |gr[ae]y )?(?:diagonal )?(?=watermark\b)/i, '')
    const ink = / in (black|blue|cyan|green|magenta|red|yellow)$/i.exec(clause)
    const color = ink?.[1].toLowerCase()
    const match = /^(?:(.+?) )?(?:page )?(header|footer|watermark)(?: (.+))?$/i.exec(
      clause.slice(0, ink?.index),
    )
    if (!match || (match[1] && match[3])) return
    const kind = match[2].toLowerCase() as Kind
    if (Object.hasOwn(labels, kind) || (color && kind === 'watermark')) return
    const before = (match[1] ?? '').replace(/ (?:in|as|to) (?:the|a)$/i, '')
    const suffix = match[3] ?? ''
    const after = suffix.replace(textCue.test(suffix) ? textCue : /^(?:of|with) /i, '')
    const label = before || after
    if (/^(?:the )?(?:current|today['’]?s) date$/i.test(label)) {
      if (kind === 'watermark') return
      labels[kind] = { value: today, color }
      continue
    }
    const exact = /^\$\d+$/.test(label)
    const value = exact ? quoted[Number(label.slice(1)) - 1] : label
    if (exact && (!value || value !== value.trim())) return
    if (value) {
      if (
        value.length > (kind === 'footer' ? 22 : 35) ||
        !/^[a-zA-Z0-9][a-zA-Z0-9 ._&,'’#:-]*$/.test(value)
      )
        return
      const named = textCue.test(suffix) || (!!before && before !== match[1])
      if (!exact && !plainLabel(value, named)) return
    }
    labels[kind] = {
      color,
      value:
        exact || !value
          ? value
          : kind === 'watermark'
            ? value.toUpperCase()
            : value.charAt(0).toUpperCase() + value.slice(1),
    }
  }
  if (labels.watermark?.value === '') {
    const { header, footer } = labels
    if (header && footer && header.value !== footer.value) return
    const inherited = footer?.value || header?.value || 'DRAFT'
    if (inherited === today) return
    labels.watermark.value = inherited.toUpperCase()
  }
  if (Object.values(labels).some(({ value }) => !value)) return
  return labels
}

function labelTeX({ value, color }: Label) {
  const text = value === today ? '\\today' : value.replace(/[_&#]/g, '\\$&')
  return color ? '\\textcolor{' + color + '}{' + text + '}' : text
}

export function pageStyle(
  request: string,
  source: string,
  available: readonly string[],
): { text: string; summary: string } | undefined {
  const labels = requestedStyles(request)
  if (!labels) return
  const { header, footer, watermark } = labels
  if ((header || footer) && !available.includes('fancyhdr')) return
  if (watermark && !available.includes('draftwatermark')) return

  // Keep offsets exact even with CRLF and commented-out commands.
  const live = source.replace(/\\\\|\\%|%[^\r\n]*/g, (m) =>
    m.startsWith('%') ? ' '.repeat(m.length) : m,
  )
  const cls = /^\s*\\documentclass\s*(?:\[([^\]]*)\]\s*)?\{(article|report)\}/.exec(live)
  if (!cls || /\b(?:twocolumn|twoside|landscape|a5paper)\b/.test(cls[1] || '')) return
  const open = /\\begin\s*\{document\}/g
  const first = open.exec(live)
  if (!first || open.test(live) || !/\\end\s*\{document\}\s*$/.test(live)) return
  const preamble = live.slice(0, first.index)
  if (/\\(?:input|include|subfile|import)\b/.test(preamble)) return
  if (
    /\\(?:thispagestyle|pagestyle|markboth|markright|pagenumbering|fancy\w*|[lcr](?:head|foot)|ps@|SetWatermark\w*|AddToHook|AddToShipoutPicture\w*|AtBeginShipout|chapterstyle|newpagestyle|backgroundsetup)\b/i.test(
      live,
    )
  )
    return
  if (
    /\b(?:fancyhdr|scrlayer-scrpage|titleps|titlesec|draftwatermark|xwatermark|watermark|background|eso-pic|wallpaper|scrpage2)\b/i.test(
      preamble,
    )
  )
    return

  const lines: string[] = []
  if (
    (header?.value === today || footer?.value === today) &&
    /\\(?:renewcommand\*?|def|let)\s*(?:\{\s*)?\\today\b/.test(live)
  )
    return
  if (header?.color || footer?.color) {
    if (/\bmonochrome\b/.test(preamble) || /\\(?:definecolor|colorlet|definecolorset)\b/.test(live))
      return
    const loaded =
      /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{(?:[^,{}]*,)*\s*(x?color)\s*[,}]/.exec(
        preamble,
      )
    const pkg = loaded?.[1] ?? (available.includes('xcolor') ? 'xcolor' : 'color')
    if (!available.includes(pkg)) return
    if (!loaded) lines.push('\\usepackage{' + pkg + '}')
  }
  if (header || footer) {
    lines.push(
      '\\usepackage{fancyhdr}',
      '\\fancypagestyle{plain}{',
      '  \\fancyhf{}',
      '  \\renewcommand{\\headrulewidth}{0pt}',
    )
    if (header) lines.push('  \\fancyhead[C]{\\small ' + labelTeX(header) + '}')
    if (footer) lines.push('  \\fancyfoot[L]{\\small ' + labelTeX(footer) + '}')
    lines.push('  \\fancyfoot[C]{\\thepage}', '}', '\\pagestyle{plain}')
    // report uses the empty style on its own title page. Preserve its lack of a number.
    if (cls[2] === 'report' || /\btitlepage\b/.test(cls[1] ?? '')) {
      lines.push('\\fancypagestyle{empty}[plain]{\\fancyfoot[C]{}}')
    }
  }
  if (watermark) {
    lines.push(
      '\\usepackage{draftwatermark}',
      '\\SetWatermarkFontSize{10pt}',
      '\\SetWatermarkAngle{45}',
      '\\SetWatermarkColor[gray]{0.9}',
      '\\SetWatermarkText{\\resizebox{.80\\paperwidth}{!}{\\sffamily\\bfseries ' +
        labelTeX(watermark) +
        '}}',
    )
  }
  const nl = source.includes('\r\n') ? '\r\n' : '\n'
  const text = source.slice(0, first.index) + lines.join(nl) + nl + nl + source.slice(first.index)
  const summary = Object.entries(labels).map(
    ([kind, { value, color }]) =>
      'a ' +
      kind +
      ' with ' +
      (value === today ? 'the current date' : '“' + value + '”') +
      (color ? ' in ' + color : ''),
  )
  return { text, summary: 'Added ' + summary.join(' and ') + ' throughout the document.' }
}
