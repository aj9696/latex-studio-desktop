// Tally author-verified outcomes. The evaluator, not this function, inspects
// content and rendering against the independently sealed criteria.
export function tally(plan, records) {
  const digest = /^[a-f\d]{64}$/i
  if (!digest.test(plan?.build) || !digest.test(plan?.manifest))
    throw Error('Require SHA-256 hashes of the build and evaluator manifests.')
  const { ids } = plan
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => typeof id !== 'string' || !id.trim())
  )
    throw Error('Expected unique case IDs.')
  const keyed = new Map()
  for (const row of records) {
    if (!ids.includes(row.id) || keyed.has(row.id)) throw Error('Unknown or repeated case.')
    if (row.build !== plan.build || row.manifest !== plan.manifest)
      throw Error('Keep evidence separate for each frozen release and manifest.')
    if (!['passed', 'failed', 'blocked', 'unrun'].includes(row.verdict))
      throw Error('Missing verdict.')
    if (typeof row.evidence !== 'string' || !row.evidence.trim()) throw Error('Missing evidence.')
    if (typeof row.edit !== 'boolean') throw Error('Record whether the case requested an edit.')
    if (row.verdict === 'passed') {
      if (row.checked !== true || row.protected !== true)
        throw Error('Validate the requested result and preserved content before crediting success.')
      if (row.edit && !(Number.isFinite(row.visibleMs) && row.visibleMs > 0))
        throw Error('Missing time to the first verified change.')
    }
    keyed.set(row.id, row)
  }
  if (keyed.size !== ids.length) throw Error('Report every case, including tasks left unrun.')
  const rows = ids.map((id) => keyed.get(id))
  const count = (verdict) => rows.filter((r) => r.verdict === verdict).length
  return {
    planned: ids.length,
    submitted: ids.length - count('unrun'),
    passed: count('passed'),
    failed: count('failed'),
    blocked: count('blocked'),
    unrun: count('unrun'),
    verifiedEditsUnder5s: rows.filter((r) => r.edit && r.verdict === 'passed' && r.visibleMs < 5000)
      .length,
  }
}
