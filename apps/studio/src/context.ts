import type { Project } from './bridge'
export function projectIndex(p: Project) {
  const labels = new Set<string>(),
    citations = new Set<string>(),
    macros = new Set<string>()
  const headings: string[] = [],
    tex: string[] = [],
    graphics = p.assets.filter((n) => /\.(png|jpg|jpeg|pdf)$/i.test(n))
  for (const [name, source] of Object.entries(p.files)) {
    if (name.endsWith('.bib')) {
      for (const m of source.matchAll(/^\s*@\w+\s*[{(]\s*([^,\s}]+)\s*,/gm)) citations.add(m[1])
      continue
    }
    if (!name.endsWith('.tex')) continue
    tex.push(name)
    const content = source.replace(/(^|[^\\])%.*/gm, '$1')
    for (const m of content.matchAll(
      /\\(label|section|subsection|chapter|title|input|include|bibliography|usepackage|includegraphics)\*?(?:\[[^\]]*\])?\{([^{}\n]{1,160})\}/g,
    )) {
      if (m[1] === 'label') labels.add(m[2])
      else if (headings.length < 90) headings.push(name + ' · ' + m[1] + ' · ' + m[2])
    }
    for (const m of content.matchAll(
      /\\(?:newcommand|renewcommand|providecommand)\*?\s*\{\\([A-Za-z]+)\}/g,
    ))
      macros.add(m[1])
  }
  const list = (s: Set<string>) => [...s].slice(0, 65).join(', ')
  const outline = [
    'Root ' + p.main,
    'Files ' + tex.slice(0, 50).join(', '),
    'Labels ' + list(labels),
    'Citations ' + list(citations),
    'Commands ' + list(macros),
    ...headings,
  ]
    .join('\n')
    .slice(0, 5500)
  return { outline, labels, citations, macros, tex, graphics }
}
export async function comparison(left: string, right: string) {
  const canvas = document.createElement('canvas')
  const imgs = await Promise.all(
    [left, right].map(async (data) => {
      const img = new Image()
      img.src = data
      await img.decode()
      return img
    }),
  )
  const width = Math.max(...imgs.map((i) => i.width))
  canvas.width = 2 * (width + 12)
  canvas.height = Math.max(...imgs.map((i) => i.height)) + 48
  const c = canvas.getContext('2d')!
  c.fillStyle = '#e6edf0'
  c.fillRect(0, 0, canvas.width, canvas.height)
  c.fillStyle = '#164555'
  c.font = 'bold 24px sans-serif'
  imgs.forEach((img, i) => {
    const x = i * (width + 12) + 6
    c.fillText(i ? 'PROPOSED' : 'ORIGINAL', x + 12, 30)
    c.drawImage(img, x, 41)
  })
  return canvas.toDataURL()
}

// Rank by explicit TeX links before prose. Excerpts stay local until selected.
export function related(p: Project, selection: string, instruction: string, active: string) {
  const terms = [
    ...new Set((instruction + ' ' + selection).toLowerCase().match(/[\p{L}\d-]{5,}/gu) || []),
  ]
    .filter(
      (t) =>
        ![
          'these',
          'their',
          'about',
          'please',
          'begin',
          'include',
          'section',
          'figure',
          'equation',
          'which',
          'there',
          'using',
        ].includes(t),
    )
    .slice(0, 18)
  const keys = [
    ...selection.matchAll(/\\(?:[a-zA-Z]*ref|[cC]ite\w*|label)(?:\[[^\]]*\])?\{([^}]+)\}/g),
  ]
    .flatMap((m) =>
      m[1]
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean),
    )
    .slice(0, 15)
  const ranked: { score: number; content: string }[] = []
  for (const [file, text] of Object.entries(p.files)) {
    if (!/\.(tex|bib|sty|cls)$/i.test(file)) continue
    const lines = text.split('\n')
    let best = 0,
      at = 0
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].split('%')[0].trim().slice(0, 1000)
      if (!line || (file === active && selection.includes(line))) continue
      const lower = line.toLowerCase()
      const score =
        (keys.some((k) => line.includes('{' + k + '}') || line.includes('{' + k + ',')) ? 50 : 0) +
        terms.reduce((n, t) => n + Number(lower.includes(t)), 0)
      if (score > best) {
        best = score
        at = i
      }
    }
    if (best)
      ranked.push({
        score: best,
        content:
          file +
          ' · line ' +
          (at + 1) +
          '\n' +
          lines
            .slice(at, at + 7)
            .map((line) => line.split('%')[0])
            .join('\n')
            .slice(0, 820),
      })
  }
  return ranked
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((x) => x.content)
    .join('\n\n')
    .slice(0, 3000)
}
