import { personal, type Recipe } from './template-model.ts'
import { starterText } from './templates.ts'
import type { Files } from './bridge'

// Only the count of section starts enters the recipe. Filenames, titles, labels,
// comments, earlier fields and imported macros can all disclose the original.
export function skeleton(files: Files): Recipe {
  const r = personal('blank')
  r.name = 'Untitled starter'
  const count = Math.min(
    30,
    Math.max(
      1,
      Object.entries(files)
        .filter(([f]) => f.endsWith('.tex'))
        .reduce((n, [, text]) => n + (text.match(/^\s*\\section\*?\s*\{/gm)?.length ?? 0), 0),
    ),
  )
  r.folders = ['sections']
  const refs = []
  for (let i = 1; i <= count; i++) {
    const file = 'sections/part-' + i + '.tex'
    r.files[file] =
      '\\section{' + (i === 1 ? 'Introduction' : 'Part ' + i) + '}\n' + starterText + '\n'
    if (i === 1) r.opening = { file, start: r.files[file].indexOf(starterText), text: starterText }
    refs.push('\\input{' + file.slice(0, -4) + '}')
  }
  r.files['main.tex'] = r.files['main.tex'].replace(
    '\\section{Introduction}\n' + starterText,
    refs.join('\n'),
  )
  return r
}

// These warnings are guardrails. Human review is still required for retained
// material, especially before sharing. They are not a TeX sandbox.
export function riskyMaterial(text: string) {
  if (
    /(?:[a-z]:[\\/]|(?:^|[\s{=])(?:~?\/|\.{1,2}[\\/])|(?:https?|file|ssh):\/\/|\\\\[a-z0-9.-]+\\)/im.test(
      text,
    )
  )
    return 'Remove absolute paths, outside links and parent references.'
  if (
    /(?:api[-_ ]?key|password|secret|access[-_ ]?token|authorization)\s*[:=]|-----BEGIN [\w ]*PRIVATE KEY|(?:sk-|ghp_|github_pat_|AIza)[A-Za-z0-9_-]{14,}/i.test(
      text,
    )
  )
    return 'Remove possible credentials before keeping this material.'
  if (
    /\\(?:write18|openout|openin|catcode|csname|directlua|immediate|special|read|scantokens|inputminted|ShellEscape)\b/.test(
      text,
    ) ||
    /\^\^/.test(text)
  )
    return 'Remove executable commands or dynamic TeX primitives.'
  for (const match of text.matchAll(
    /\\(?:include(?:graphics)?|input|bibliography|addbibresource)\b\s*(?:\[[^\]]*\]\s*)?/gi,
  )) {
    const target = text
      .slice(match.index + match[0].length)
      .match(/^\{([a-z0-9][\w. /,-]*)\}/i)?.[1]
    if (!target || target.split('/').includes('..'))
      return 'Use literal project-relative paths for file references.'
  }
  return ''
}
export function checkMaterial(r: Recipe) {
  for (const [field, body] of Object.entries({
    name: r.name,
    title: r.title,
    author: r.author,
    date: r.date,
    ...r.files,
  })) {
    const issue = riskyMaterial(body)
    if (issue) throw Error(field + ' · ' + issue)
  }
}
