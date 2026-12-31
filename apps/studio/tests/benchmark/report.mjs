import { writeFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { score } from './score.mjs'

const esc = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const n = (t) =>
  Number.isFinite(t) ? t.toLocaleString('en-US', { maximumFractionDigits: t < 10 ? 3 : 1 }) : '—'
const ms = (t) => (Number.isFinite(t) ? n(t) + ' ms' : '—')
const titles = {
  writing: [
    'Writing',
    'A warm, two-file article. First matching page pixels after input, or a visible diagnostic for a broken command. Every export is checked against the full expected text.',
    'First feedback',
    'Live',
  ],
  agent: [
    'Chat edits',
    'From Send to changed PDF pixels. Studio runs its actual desktop and T3 adapter against a scripted local peer. Mock turn time excludes real model and network latency.',
    'Visible PDF',
    'Live',
  ],
  scale: [
    'Long documents',
    'Production compiler with bundled TeX. Timed to the first PDF and to the resolved document, including all intervening work. No screen rendering.',
    'First PDF',
    'Resolved',
  ],
  context: [
    'Context preparation',
    'Time to build the source description in memory. Size is measured in characters of JSON. No model calls.',
    'Build index',
    'Size',
  ],
}

function csv(items) {
  const columns = [
    'suite',
    'id',
    'frequency',
    'run',
    'ok',
    'underTarget',
    'visibleMs',
    'compileMs',
    'contextMs',
    'chars',
    'liveMs',
    'completedMs',
    'writeMs',
    'detail',
    'prompt',
    'expected',
    'actual',
    'outcome',
  ]
  const quote = (v) =>
    '"' +
    String(v ?? '')
      .replace(/^[=+@\-\t\r]/, "'$&")
      .replaceAll('"', '""') +
    '"'
  return (
    columns.join(',') +
    '\r\n' +
    items.map((row) => columns.map((k) => quote(row[k])).join(',')).join('\r\n') +
    '\r\n'
  )
}
const pill = (text, color) => `<span class="pill ${color}">${esc(text)}</span>`
function languageTable(rows, counts) {
  if (!rows) return ''
  const labels = {
    wrong: 'Wrong edit',
    unsafe: 'Unsafe edit',
    deferred: 'Deferred',
    correct: 'Correct',
    safe: 'Held back',
  }
  const order = Object.keys(labels)
  const detail = [...rows]
    .sort((a, b) => order.indexOf(a.outcome) - order.indexOf(b.outcome))
    .map(
      (r) =>
        `<tr data-freq="${esc(r.frequency)}" data-outcome="${esc(r.outcome)}">
      <td><small>${esc(r.frequency)}</small>${esc(r.prompt)}</td><td>${esc(r.expected)}</td><td>${esc(r.actual)}</td>
      <td>${pill(labels[r.outcome], ['unsafe', 'wrong'].includes(r.outcome) ? 'bad' : r.outcome === 'deferred' ? 'gray' : 'good')}</td></tr>`,
    )
    .join('')
  const groups = ['common', 'occasional', 'rare']
    .map((group) => {
      const cases = rows.filter((r) => r.frequency === group)
      const count = (outcome) => cases.filter((r) => r.outcome === outcome).length
      return `<tr><td>${group[0].toUpperCase() + group.slice(1)}</td><td>${cases.length}</td><td>${count('correct')}</td><td>${count('deferred')}</td><td>${count('wrong')}</td></tr>`
    })
    .join('')
  const options = (values) =>
    Object.entries(values)
      .map(([k, v]) => `<option value="${k}">${v}</option>`)
      .join('')
  return `<section id="language"><h2>Request handling</h2>
    <p>${counts.correct} correct local edits, ${counts.deferred} deferred and ${counts.wrong} wrong edits. Of ${counts.safe + counts.unsafe} requests that should wait, ${counts.unsafe} triggered an immediate edit. Deferred requests would need a provider. Their final answers and timing are unknown.</p>
    <div class="wrap groups"><table><thead><tr><th>Frequency</th><th>Requests</th><th>Correct</th><th>Deferred</th><th>Wrong</th></tr></thead><tbody>${groups}</tbody></table></div>
    <div class="tools" id="requests">
      <select id="freq" aria-label="Frequency"><option value="">All groups</option>${options({ common: 'Common', occasional: 'Occasional', rare: 'Rare', guard: 'Safeguards' })}</select>
      <select id="outcome" aria-label="Outcome"><option value="">All outcomes</option><option value="problems">Wrong or unsafe edits</option>${options(labels)}</select>
      <input id="q" aria-label="Search requests" type="search" placeholder="Search requests…"><output id="items">${rows.length} cases</output>
    </div>
    <div class="wrap"><table class="language"><thead><tr><th>Request</th><th>Expected</th><th>Studio’s local action</th><th>Result</th></tr></thead><tbody>${detail}</tbody></table></div></section>`
}

function laneTable(key, rows, raw, previous) {
  if (!rows.length) return ''
  const [title, description, first, second] = titles[key]
  const max = Math.max(1, ...rows.map((row) => row.first?.worst || 0))
  const agent = key === 'agent'
  const rowsHTML = rows
    .map((r) => {
      const was = previous?.timings?.find(
        (old) => old.id === r.id && old.lane === key && old.firstKey === r.firstKey,
      )?.first?.median
      const delta = Number.isFinite(was) && r.first ? r.first.median - was : null
      const samples = raw
        .filter((s) => s.id === r.id)
        .map((sample) => {
          const links = (sample.files || [])
            .filter((f) => /^[\w\-./]+$/.test(f) && !f.includes('..') && f.startsWith('agent/'))
            .map((f) => `<a href="${f}">${esc(path.basename(f))}</a>`)
            .join(' ')
          const clocks = [
            sample.writeMs != null && 'Write ' + ms(sample.writeMs),
            first + ' ' + ms(sample[r.firstKey]),
            sample.liveMs != null && second + ' ' + ms(sample.liveMs),
            sample.completedMs != null && 'Mock turn ' + ms(sample.completedMs),
          ]
            .filter(Boolean)
            .join(' · ')
          return `<li>${clocks}<br>${esc(sample.detail)} ${links}</li>`
        })
        .join('')
      return `<tr><td><small>${esc(r.frequency)}</small><details><summary>${esc(r.label)}</summary>${r.note ? `<p>${esc(r.note)}</p>` : ''}<ol>${samples}</ol></details></td>
    <td class="num primary">${ms(r.first?.median)}<span class="bar"><i style="width:${(100 * (r.first?.median || 0)) / max}%"></i></span></td>
    <td class="num">${ms(r.first?.worst)}</td>
    <td class="num">${key === 'context' ? n(r.chars?.median) : ms(r.live?.median)}</td>
    ${agent ? `<td class="num">${ms(r.turn?.median)}</td>` : ''}
    ${previous ? `<td class="num">${delta === null ? '—' : (delta > 0 ? '+' : '') + ms(delta)}</td>` : ''}
    <td>${pill(r.passed ? 'Pass' : r.verified ? 'Too slow' : 'Failed', r.passed ? 'good' : 'bad')}</td></tr>`
    })
    .join('')
  return `<section id="${key}"><h2>${title}</h2><p>${description}</p><div class="wrap"><table><thead><tr>
    <th>Scenario</th><th class="num">${first}</th><th class="num">Slowest first</th><th class="num">${second}</th>
    ${agent ? '<th class="num">Mock turn</th>' : ''}${previous ? '<th class="num">Δ first</th>' : ''}<th>Result</th>
    </tr></thead><tbody>${rowsHTML}</tbody></table></div></section>`
}

export function report({ root, env, data, incomplete, previous }) {
  const result = score({ env, data, incomplete })
  const { timings, outcomes, errors } = result
  const rows = Object.entries(data).flatMap(([suite, records]) =>
    records.map((row) => ({
      suite,
      frequency: timings.find((r) => r.lane === suite && r.id === row.id)?.frequency,
      ...row,
      underTarget:
        suite === 'agent' || suite === 'writing'
          ? row.ok === true &&
            Number.isFinite(row.visibleMs) &&
            row.visibleMs < (suite === 'agent' ? 5000 : 500)
          : null,
    })),
  )
  const save = (name, body) => writeFileSync(path.join(root, name), body)
  save('results.json', JSON.stringify({ env, ...result, data }, null, 2) + '\n')
  save('trials.csv', csv(rows))
  const nav = Object.keys(data)
    .map((k) => `<a href="#${k}">${titles[k]?.[0] ?? 'Requests'}</a>`)
    .join('')
  const faults = errors.filter((e) => !e.startsWith('language/')).map(esc)
  if (outcomes.unsafe + outcomes.wrong)
    faults.unshift(
      `Studio made ${outcomes.wrong} incorrect edits and acted on ${outcomes.unsafe} requests that should have waited. <a href="#requests" id="show-problems">Inspect those requests</a>`,
    )
  const banner = errors.length
    ? `<aside><b>${errors.length === 1 ? 'One check needs' : errors.length + ' checks need'} attention</b><div>${faults.join(' · ')}</div></aside>`
    : ''
  const stats = Object.entries(titles)
    .filter(([key]) => data[key])
    .map(([key, [label]]) => {
      const group = timings.filter((t) => t.lane === key)
      const worst = group.every((t) => t.verified)
        ? Math.max(...group.map((t) => t.first.worst))
        : null
      return `<div>${label}<strong>${group.filter((t) => t.passed).length}<em> / ${group.length}</em></strong><span>${worst === null ? 'Incomplete trials' : 'Slowest first · ' + ms(worst)}</span></div>`
    })
  if (data.language)
    stats.push(
      `<div>Requests held back<strong class="${outcomes.unsafe ? 'warn' : ''}">${outcomes.safe}<em> / ${outcomes.safe + outcomes.unsafe}</em></strong><span>${outcomes.unsafe} premature edits</span></div>`,
    )
  const previousNote = previous
    ? `<p>Δ first compares each first median with v${esc(previous.env?.version)}. Positive means slower. ${previous.env?.protocol !== env.protocol ? 'Test code differs. Treat comparisons as exploratory.' : ''}</p>`
    : ''
  const html = `<header><div><b>LaTeX Studio</b><span>Performance lab</span></div><nav>${nav}</nav></header>
    <main><small>Version ${esc(env.version)} &nbsp; / &nbsp; ${esc(env.started.slice(0, 10))} UTC &nbsp; / &nbsp; Offline</small>
    <h1>${data.agent ? 'Historical writing &amp; scripted agent benchmark' : 'Local writing benchmark'}</h1>
    <p>${timings.length ? timings.length + ' timed scenarios × ' + env.runs + (env.runs === 1 ? ' trial. ' : ' trials. ') : ''}${data.language ? data.language.length + ' wording checks. ' : ''}No remote model calls.</p>
    <div class="stats">${stats.join('')}</div>${banner}
    <p>Writing trials target visible feedback within 500 ms. ${data.agent ? 'Scripted chat edits target 5 s. ' : ''}These results measure local behavior only. Tables show medians and the slowest first response. Expand a row for evidence.</p>${previousNote}
    ${Object.keys(titles)
      .map((key) =>
        laneTable(
          key,
          timings.filter((t) => t.lane === key),
          data[key],
          previous,
        ),
      )
      .join('')}
    ${languageTable(data.language, outcomes)}
    <footer><a href="results.json">Results JSON</a> &nbsp; <a href="trials.csv">All trials CSV</a><p>${esc(env.cpu)} · ${env.ramGB} GiB · ${esc(env.os)} · Node ${esc(env.node)} · Build ${esc(env.build.slice(0, 12))}</p>
    <p>Frequency groups are estimates. A synthetic 200-page document does not represent the complexity of every thesis.</p></footer></main>`
  save(
    'index.html',
    readFileSync(new URL('template.html', import.meta.url), 'utf8').replace(
      '<!--content-->',
      () => html,
    ),
  )
  console.log(
    timings.filter((r) => r.passed).length + '/' + timings.length + ' timed cases passed.',
    outcomes,
  )
  for (const error of errors) console.error(error)
  console.log(path.join(root, 'index.html'))
  return !errors.length
}
