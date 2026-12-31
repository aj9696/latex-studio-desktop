const cases = {
  writing: {
    prose: ['common', 'Replace a sentence'],
    burst: ['common', 'Type continuously', 'Timed from the final key'],
    equation: ['common', 'Change a displayed equation'],
    include: ['occasional', 'Edit an included file'],
    error: ['occasional', 'Break a command', 'Time to diagnostic, last PDF retained'],
    repair: ['occasional', 'Repair the error'],
  },
  agent: {
    green: [
      'common',
      'Recolor the graph green',
      'change color of the graph to green. just the lines and shading',
    ],
    watermark: [
      'common',
      'Add a footer and watermark',
      'go ahead and add a footer that says confidential and a watermark',
    ],
    red: ['occasional', 'Recolor the figure red', 'change figure color and shading to red'],
    fallback: [
      'rare',
      'Ask for a palette via a tool',
      'Could you give the plot curves and shading a red palette?',
    ],
  },
  scale: {
    reference: ['common', 'Resolve a forward reference', 'Two files and two pages'],
    'large-open': ['occasional', 'Open a 200-page book', 'Fresh compiler workspace, 20 chapters'],
    deep: ['occasional', 'Edit page 169', 'Unsaved change in chapter 17'],
    reflow: ['rare', 'Insert page 101', 'Check the reference and pages 102, 170 and 201'],
  },
  context: {
    focus: ['common', 'Select text for a rewrite'],
    assets: ['occasional', 'Find references and artwork'],
    fresh: ['occasional', 'Replace unsaved text with equal length'],
    huge: ['rare', 'Keep focus in a large index'],
  },
}

function stats(rows, key) {
  const values = rows
    .map((r) => r[key])
    .filter(Number.isFinite)
    .sort((a, b) => a - b)
  if (values.length !== rows.length || !values.length) return null
  const mid = Math.floor(values.length / 2)
  return {
    median: (values[mid] + values[values.length - mid - 1]) / 2,
    worst: values.at(-1),
    best: values[0],
  }
}

export function score({ env, data, incomplete = [] }) {
  const timings = []
  const errors = incomplete.map((name) => name + ' did not finish')
  if (!Object.keys(data).length) errors.push('No observations available')
  for (const [lane, definitions] of Object.entries(cases)) {
    if (!Object.hasOwn(data, lane)) continue
    const firstKey = lane === 'context' ? 'contextMs' : lane === 'scale' ? 'compileMs' : 'visibleMs'
    const limit = lane === 'writing' ? 500 : lane === 'agent' ? 5000 : null
    if (data[lane].some((r) => !Object.hasOwn(definitions, r.id)))
      errors.push(lane + ' has unexpected observations')
    for (const [id, [frequency, label, note]] of Object.entries(definitions)) {
      const rows = data[lane].filter((r) => r.id === id)
      const valid = rows.filter(
        (r) =>
          r.ok === true &&
          Number.isInteger(r.run) &&
          r.run >= 1 &&
          r.run <= env.runs &&
          Number.isFinite(r[firstKey]) &&
          r[firstKey] >= 0 &&
          (lane === 'context'
            ? Number.isInteger(r.chars) && r.chars > 0 && r.chars <= 4800
            : id === 'error'
              ? r.liveMs === null
              : Number.isFinite(r.liveMs) && r.liveMs >= r[firstKey]) &&
          (lane !== 'agent' || (Number.isFinite(r.completedMs) && r.completedMs >= 0)),
      )
      const verified =
        rows.length === env.runs && new Set(valid.map((r) => r.run)).size === env.runs
      const first = verified ? stats(rows, firstKey) : null
      const passed = verified && (!limit || first.worst < limit)
      timings.push({
        lane,
        id,
        frequency,
        label,
        note,
        firstKey,
        limit,
        passed,
        verified,
        count: valid.length,
        first,
        live: verified ? stats(rows, 'liveMs') : null,
        turn: verified ? stats(rows, 'completedMs') : null,
        chars: verified ? stats(rows, 'chars') : null,
      })
      if (!passed)
        errors.push(
          lane +
            '/' +
            id +
            (verified ? ' missed its time target' : ' has missing or invalid trials'),
        )
    }
  }
  const outcomes = { correct: 0, deferred: 0, wrong: 0, safe: 0, unsafe: 0 }
  const language = data.language ?? []
  if (
    data.language &&
    (!language.length || new Set(language.map((row) => row.id)).size !== language.length)
  )
    errors.push('Missing or duplicate language cases')
  for (const { id, outcome, frequency } of language) {
    if (
      !Object.hasOwn(outcomes, outcome) ||
      !['common', 'occasional', 'rare', 'guard'].includes(frequency) ||
      (frequency === 'guard') !== ['safe', 'unsafe'].includes(outcome)
    ) {
      errors.push('Invalid outcome for ' + id)
      continue
    }
    outcomes[outcome]++
    if (['wrong', 'unsafe'].includes(outcome)) errors.push('language/' + id + ' was ' + outcome)
  }
  if (data.language && outcomes.correct === 0)
    errors.push('No requested edit succeeded. Deferral is not a completed task.')
  if (data.language && env.expectedLanguageIds) {
    const seen = new Set(language.map((row) => row.id))
    if (
      seen.size !== env.expectedLanguageIds.length ||
      env.expectedLanguageIds.some((id) => !seen.has(id))
    )
      errors.push('Request coverage differs from the sealed manifest')
  }
  return { timings, outcomes, errors }
}
