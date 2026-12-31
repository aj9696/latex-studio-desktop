import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Diagnostics, routes } from '../src/diagnostics.ts'
import { percentile, safeTotals } from '../src/diagnostic-schema.ts'
import { combine } from '../scripts/beta-report.mjs'

const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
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
  assert.equal(result[version].reports,2)
  assert.equal(result[version].incidents.rendererCrash,2)
  assert.equal(result[version].timings.firstPage.median,'≤ 250 ms')
  assert.equal(result[version].timings.firstPage.samples,2)
  assert(!JSON.stringify(result).includes(secret))
  assert.throws(() => combine([paths[0],paths[0]]))
  assert.throws(() => combine([file]))
})
function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'studio-health-'))
  const calls = []
  const instances = []
  const init = (dest = endpoints, dnt = false, send = async (url, init) => {
    calls.push({ url, init })
    return { ok: true }
  }) => {
    const d = new Diagnostics(root, version, dest, send, dnt)
    instances.push(d)
    return d
  }
  t.after(() => {
    for (const d of instances) d.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { init, calls, file: join(root,'studio-diagnostics.json') }
}
test('background saves keep the first-run choice open until an explicit decline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { init, calls, file } = fixture(t)
  const d = init()
  const off = { analytics: false, crashes: false }
  assert.equal(d.view().showFirstRunChoice, true)
  assert.deepEqual(d.view().sharing, off)
  d.count('previewOk')
  t.mock.timers.tick(5000)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).counts.previewOk, 1)
  await d.incident('rendererError')
  await d.flush()
  d.close()
  fs.mkdirSync(join(file, '..', 'Wave packet dynamics'))
  const next = init()
  assert.equal(next.view().showFirstRunChoice, true)
  next.setFirstRun(off)
  assert.equal(next.view().showFirstRunChoice, false)
  assert.throws(() => next.setFirstRun({ analytics: true, crashes: true }))
  next.clear()
  next.close()
  const reopened = init()
  assert.equal(reopened.view().showFirstRunChoice, false)
  assert.deepEqual(reopened.view().sharing, off)
  assert.deepEqual(calls, [])
})

test('first-run opt-ins are atomic, per service and prospective', async t => {
  const { init, calls, file } = fixture(t)
  const analyticsOnly = { posthog: endpoints.posthog }
  const d = init(analyticsOnly)
  const original = fs.readFileSync(file, 'utf8')
  assert.equal(d.view().showFirstRunChoice, true)
  assert.throws(() => d.setFirstRun({ analytics: true, crashes: true }))
  assert.throws(() => d.setFirstRun({ analytics: true, crashes: 'false' }))
  assert.throws(() => d.setFirstRun({ analytics: true }))
  assert.equal(fs.readFileSync(file, 'utf8'), original)
  assert.equal(d.view().showFirstRunChoice, true)
  assert.deepEqual(d.view().sharing, { analytics: false, crashes: false })
  d.count('agentEdit')
  const choice = { analytics: true, crashes: false }
  d.setFirstRun({ ...choice, other: secret })
  assert.equal(d.view().showFirstRunChoice, false)
  assert.deepEqual(d.view().sharing, choice)
  assert(!fs.readFileSync(file, 'utf8').includes(secret))
  assert(!('firstRunPending' in d.view().report))
  d.count('previewOk')
  await d.incident('rendererError')
  await d.flush()
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(calls[0].init.body).properties.counts, { previewOk: 1 })
  d.close()
  const next = init(analyticsOnly)
  assert.deepEqual(next.view().sharing, choice)
  assert.equal(next.view().showFirstRunChoice, false)
  next.close()
  const changed = init()
  assert.equal(changed.view().showFirstRunChoice, false)
  assert.deepEqual(changed.view().sharing, { analytics: false, crashes: false })
})

test('first-run responses cannot override existing preferences or prompt older Studio profiles', t => {
  const { init, file } = fixture(t)
  const choice = { analytics: false, crashes: true }
  const d = init()
  d.set('crashes', true)
  assert.equal(d.view().showFirstRunChoice, false)
  assert.throws(() => d.setFirstRun({ analytics: true, crashes: false }))
  d.close()
  const record = JSON.parse(fs.readFileSync(file, 'utf8'))
  delete record.firstRunPending
  for (const sharing of [choice, { analytics: false, crashes: false }]) {
    fs.writeFileSync(file, JSON.stringify({ ...record, ...sharing, version: '0.6.0' }))
    const next = init()
    assert.equal(next.view().showFirstRunChoice, false)
    assert.deepEqual(next.view().sharing, sharing)
    next.close()
  }
  fs.unlinkSync(file)
  fs.mkdirSync(join(file, '..', 'Wave packet dynamics'))
  assert.equal(init().view().showFirstRunChoice, false)
})

test('a failed first-run save enables neither service and leaves the choice open for retry', async t => {
  const { init, file, calls } = fixture(t)
  const d = init()
  const both = { analytics: true, crashes: true }
  fs.renameSync(file, file + '.previous')
  fs.mkdirSync(file)
  d.setFirstRun(both)
  assert.equal(d.view().writable, false)
  assert.deepEqual(d.view().sharing, { analytics: false, crashes: false })
  d.count('previewOk')
  await d.incident('gpuCrash')
  await d.flush()
  assert.deepEqual(calls, [])
  fs.rmdirSync(file)
  fs.renameSync(file + '.previous', file)
  d.close()
  const next = init()
  assert.equal(next.view().showFirstRunChoice, true)
  next.setFirstRun(both)
  next.close()
  const saved = init()
  assert.deepEqual(saved.view().sharing, both)
  assert.equal(saved.view().showFirstRunChoice, false)
  assert.deepEqual(calls, [])
})

test('first-run choice stays unavailable under Do Not Track or without a reporting route', t => {
  for (const [dest, dnt] of [[{}, false], [endpoints, true]]) {
    const { init } = fixture(t)
    const d = init(dest, dnt)
    assert.equal(d.view().showFirstRunChoice, false)
    assert.throws(() => d.setFirstRun({ analytics: true, crashes: true }))
    d.close()
    assert.equal(init().view().showFirstRunChoice, false)
  }
  const { init } = fixture(t)
  const d = init()
  d.set('local', false)
  assert.equal(d.view().showFirstRunChoice, false)
  assert.throws(() => d.setFirstRun({ analytics: true, crashes: true }))
  d.set('local', true)
  assert.equal(d.view().showFirstRunChoice, false)
})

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
  assert.equal(event.environment, 'beta')
  assert.deepEqual(event.fingerprint, ['studio', 'gpuCrash'])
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

test('delivery checks cannot create a false first occurrence of a real issue', async t => {
  const { file, calls } = fixture(t)
  const probe = new Diagnostics(join(file, '..'), '0.0.0', endpoints, async (_, init) => {
    calls.push(init)
    return { ok: true }
  }, false)
  probe.set('crashes', true)
  await probe.incident('rendererError')
  probe.close()
  const event = JSON.parse(calls[0].body.trim().split('\n')[2])
  assert.equal(event.environment, 'synthetic')
  assert.equal(event.message, 'Studio delivery test')
  assert.deepEqual(event.fingerprint, ['studio', 'delivery-test'])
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

test('an incident before consent never consumes the first report after consent', async t => {
  const { init, calls } = fixture(t)
  const d = init()
  d.incident('rendererCrash')
  d.set('crashes', true)
  assert.equal(calls.length, 0)
  await d.incident('rendererCrash')
  await d.incident('rendererCrash')
  assert.equal(calls.length, 1)
  assert.equal(d.view().report.incidents.rendererCrash, 3)
})

test('connection failures and rejected requests expose only local per-service flags', async t => {
  const { init, file } = fixture(t)
  let online = false
  const d = init(endpoints, false, async url => {
    if (online) return new Response(null, {status: 200})
    if (url.includes('sentry.io')) throw Error(secret)
    return new Response(secret, {status: 403})
  })
  d.set('analytics', true)
  d.set('crashes', true)
  await d.incident('rendererError')
  d.count('agentEdit')
  await d.flush()
  assert.deepEqual(d.view().failed, {analytics:true,crashes:true})
  assert(!JSON.stringify(d.view()).includes(secret))
  assert(!fs.readFileSync(file,'utf8').includes(secret))
  assert(!('failed' in d.view().report))
  online = true
  d.count('previewOk')
  await d.flush()
  assert.deepEqual(d.view().failed, {analytics:false,crashes:true})
  d.clear()
  assert.deepEqual(d.view().failed, {analytics:false,crashes:false})
})

