// Maintainer tool. Read only the exports explicitly selected by the owner.
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { emptyTotals, limits, percentile, safeTotals } from '../src/diagnostic-schema.ts'

export function combine(files) {
  if (!files.length || files.length > 500) throw Error('Choose between 1 and 500 exported reports.')
  const versions = new Map()
  const seen = new Set()
  for (const file of files) {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.size > 16384 || stat.nlink !== 1 || !/\.json$/i.test(file))
      throw Error('Invalid report file.')
    const key = realpathSync(file)
    if (seen.has(key)) throw Error('Duplicate export.')
    seen.add(key)
    const data = JSON.parse(readFileSync(file,'utf8'))
    if (data?.schema !== 1 || data.platform !== 'windows' || typeof data.version !== 'string' ||
        !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(data.version) || 'running' in data ||
        JSON.stringify(data.upperBoundsMs) !== JSON.stringify([...limits,null]))
      throw Error('Expected an exported Studio report.')
    const row = versions.get(data.version) ?? { reports: 0, ...emptyTotals() }
    row.reports++
    const safe = safeTotals(data)
    for (const kind of ['counts','incidents']) {
      for (const [name,n] of Object.entries(safe[kind])) row[kind][name] = (row[kind][name] ?? 0) + n
    }
    for (const [name,bins] of Object.entries(safe.timings)) {
      row.timings[name] = bins.map((n,i) => (row.timings[name]?.[i] ?? 0) + n)
    }
    versions.set(data.version,row)
  }
  for (const row of versions.values()) {
    for (const [name,bins] of Object.entries(row.timings))
      row.timings[name] = { samples: bins.reduce((a,b) => a+b,0), median: percentile(bins,0.5), p95: percentile(bins,0.95) }
  }
  return Object.fromEntries(versions)
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try { console.log(JSON.stringify(combine(process.argv.slice(2)),null,2)) }
  catch {
    console.error('Select one valid JSON export per test profile and version. No reports processed.')
    process.exitCode = 1
  }
}
