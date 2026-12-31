import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Diagnostics, routes } from '../src/diagnostics.ts'
import { percentile, safeTotals } from '../src/diagnostic-schema.ts'
import { combine } from '../scripts/beta-report.mjs'

const endpoints = {
  posthog: 'phc_' + 'x'.repeat(40), region: 'eu',
  sentry: 'https://' + 'a'.repeat(32) + '@o12.ingest.us.sentry.io/123',
}
const secret = 'private-source-DO-NOT-REPORT'
test('offline beta report combines only fixed measurements, without exposing filenames or unknown fields', t => {
  const {init,file} = fixture(t)
  const d = init()
  d.measure('firstPage',210)
  d.incident('rendererCrash')
  const report = d.view().report
  const paths = [1,2].map(n => file+secret+n+'.json')
  for (const path of paths) fs.writeFileSync(path,JSON.stringify({...report,other:secret,counts:{launch:1,[secret]:42}}))
  const result = combine(paths)
  assert.equal(result['0.6.0'].reports,2)
  assert.equal(result['0.6.0'].incidents.rendererCrash,2)
  assert.equal(result['0.6.0'].timings.firstPage.median,'≤ 250 ms')
  assert.equal(result['0.6.0'].timings.firstPage.samples,2)
  assert(!JSON.stringify(result).includes(secret))
  assert.throws(() => combine([paths[0],paths[0]]))
  assert.throws(() => combine([file]))
})
function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'studio-health-'))
  const calls = []
  const instances = []
  const init = (dest = endpoints, dnt = false) => {
    const d = new Diagnostics(root, '0.6.0', dest, async (url, init) => calls.push({ url, init }), dnt)
    instances.push(d)
    return d
  }
  t.after(() => {
    for (const d of instances) d.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { init, calls, file: join(root,'studio-diagnostics.json') }
}
test('closed vocabulary and histogram bins exclude text, timestamps, IDs and paths', async t => {
  const { init, calls, file } = fixture(t)
  const d = init()
  d.count('previewOk')
  d.count(secret)
  d.incident(secret)
  d.incident('rendererError', new Error(secret))
  d.measure('editToPage', 141)
  d.measure('editToPage', 170)
  d.measure('editToPage', 498)
  d.measure('editToPage', Infinity)
  d.measure('editToPage', -1)
  d.measure(secret, 123)
  await d.flush()
  const { report } = d.view()
  assert.equal(percentile(report.timings.editToPage, .5), '≤ 250 ms')
  assert.equal(percentile(report.timings.editToPage, .95), '≤ 500 ms')
  assert.deepEqual(report.counts, { launch: 1, previewOk: 1 })
  assert.deepEqual(report.incidents, { rendererError: 1 })
  assert.deepEqual(calls, [])
  d.close()
  const disk = fs.readFileSync(file, 'utf8')
  assert(!disk.includes(secret) && !disk.includes(endpoints.posthog) && !disk.includes('sentry.io'))
  const tampered = JSON.parse(disk)
  tampered.counts[secret] = 99
  tampered.incidents.rendererCrash = secret
  tampered.timings.fastBuild = [secret]
  fs.writeFileSync(file, JSON.stringify(tampered))
  const next = init()
  assert(!JSON.stringify(next.view()).includes(secret))
  assert.equal(next.view().report.counts.uncleanExit, undefined)
  assert.deepEqual(safeTotals(null), { counts: {}, incidents: {}, timings: {} })
})

test('consent is per destination, prospective, interruptible and scoped to the release configuration', async t => {
  const { init, calls } = fixture(t)
  const d = init()
  d.count('agentEdit')
  d.set('analytics', true)
  d.count('previewOk')
  d.incident('rendererCrash')
  await d.flush()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://eu.i.posthog.com/i/v0/e/')
  const payload = JSON.parse(calls[0].init.body)
  assert.deepEqual(payload.properties.counts, { previewOk: 1 })
  assert.equal(payload.properties.$process_person_profile, false)
  assert(!calls[0].init.body.includes('rendererCrash'))
  d.set('crashes', true)
  d.incident('gpuCrash', secret)
  d.incident('gpuCrash')
  assert.equal(calls.length, 2)
  assert.equal(calls[1].url, 'https://o12.ingest.us.sentry.io/api/123/envelope/')
  const [head, item, event] = calls[1].init.body.trim().split('\n').map(row => JSON.parse(row))
  assert.equal(event.event_id, head.event_id)
  assert.equal(item.type, 'event')
  assert.equal(event.message, 'gpuCrash')
  assert(!JSON.stringify(calls).includes(secret))
  for (const { init } of calls) {
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
  }
  d.count('fullOk')
  d.set('analytics', false)
  await d.flush()
  assert(calls.every(c => c.init.signal.aborted))
  assert.equal(calls.length, 2)
  d.close()
  const reopened = init()
  assert.deepEqual(reopened.view().sharing, { analytics: false, crashes: true })
  reopened.close()
  const changed = init({ ...endpoints, region: 'us' })
  assert.deepEqual(changed.view().sharing, { analytics: false, crashes: false })
})

test('no endpoints or Do Not Track prevents uploads, clearing and local opt-out persist', async t => {
  const { init, calls } = fixture(t)
  for (const d of [init({}), init(endpoints, true)]) {
    assert.throws(() => d.set('analytics', true))
    assert.throws(() => d.set('crashes', true))
    assert.throws(() => d.set('__proto__', true))
    d.incident('rendererCrash')
    d.clear()
    assert.deepEqual(d.view().report.incidents, {})
    d.close()
  }
  const d = init()
  d.set('analytics', true)
  d.count('agentUndo')
  d.set('local', false)
  d.incident('mainException')
  await d.flush()
  d.close()
  const next = init()
  assert.equal(next.view().local, false)
  assert.deepEqual(next.view().report.counts, {})
  assert.deepEqual(next.view().report.incidents, {})
  assert.deepEqual(calls, [])
  assert.deepEqual(routes({ posthog:'phx_invalid', sentry: endpoints.sentry + '?next=host' }),
    { analytics: null, crashes: null })
})

test('unclean termination is separate from a confirmed crash and never a retroactive upload', t => {
  const { init, calls } = fixture(t)
  const d = init()
  d.incident('mainException')
  const next = init()
  assert.equal(next.view().report.counts.uncleanExit, 1)
  assert.equal(next.view().report.incidents.mainException, 1)
  assert.deepEqual(calls, [])
})

