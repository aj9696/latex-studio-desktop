// Offline extractor checks only. No app launch, profile access or provider.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const trace = require('./trace-codex.cjs')
const sent = Date.UTC(2026, 0, 1)
const secret = 'hidden-123'
const parent = fs.realpathSync(require('node:os').tmpdir())
const work = fs.mkdtempSync(path.join(parent, 'trace-'))
const profile = path.join(work, 'profile')
const state = path.join(profile, 'state')
const dir = path.join(state, 'logs', 'provider')
const t = { work, profile, state }
function frame(at, direction, payload, session = secret) {
  return '[' + new Date(sent + at).toISOString() + '] NTIVE: ' + JSON.stringify({
    providerSessionId: session, event: { stage: 'decoded', direction, payload },
  })
}
const request = (at, method, params = {}, id = 5, session) =>
  frame(at, 'outgoing', { id, method, params }, session)
const reply = (at, result, id = 5, session) => frame(at, 'incoming', { id, result }, session)
const run = (...lines) => {
  fs.writeFileSync(path.join(dir, 'sample.log'), lines.join('\n'))
  const result = trace.inspect(t, sent)
  assert(!JSON.stringify(result).includes(secret))
  assert.deepEqual(trace(t, sent), result.protocol)
  return result
}
try {
  fs.mkdirSync(dir, { recursive: true })
  assert.throws(() => trace.inspect(t, sent), /Disposable profile/)
  fs.writeFileSync(path.join(work, 'test-studio-profile'), 'disposable')
  assert.equal(run().preSend.clean, null)
  const open = request(-80, 'thread/start', { config: { private: secret } })
  const ok = reply(-60, { thread: { id: secret } })
  const turn = request(0, 'turn/start', { threadId: secret, input: [secret] })
  const { preSend, protocol } = run(
    request(-110, 'initialize'), reply(-90, {}), open,
    request(-70, 'model/list', {}, 5, secret + '2'),
    reply(-65, { data: [secret] }, 5, secret + '2'), ok,
    frame(-50, 'incoming', { method: 'thread/started', params: { thread: { id: secret } } }),
    turn, reply(5, {}), request(10, 'item/started', { item: { type: 'userMessage', text: secret } }),
  )
  assert.equal(preSend.clean, true)
  assert.equal(preSend.initializes, 1)
  assert.equal(preSend.threadStarts, 1)
  assert.equal(preSend.readyThreads, 1)
  assert.equal(preSend.sameNativeThread, true)
  assert.deepEqual(preSend.protocol.map(r => r.at), [-110, -90, -80, -70, -65, -60, -50])
  assert.deepEqual(protocol.map(r => r.at), [0, 5, 10])
  assert.equal(run(open, ok, request(0, 'turn/start', { threadId: 'different' })).preSend.sameNativeThread, false)
  const cold = run(request(20, 'thread/start'), reply(40, { thread: { id: secret } }))
  assert.equal(cold.preSend.threadStarts, 0)
  assert.equal(cold.preSend.sameNativeThread, null)
  const late = run(open, reply(12, { thread: { id: secret } }), request(20, 'turn/start', { threadId: secret }))
  assert.equal(late.preSend.readyThreads, 0)
  assert.equal(late.preSend.sameNativeThread, true)
  for (const type of ['userMessage', 'agentMessage', 'fileChange', 'commandExecution', 'mcpToolCall']) {
    const item = { type, text: secret, tool: 'latex_edit', arguments: { replace: [secret, secret] } }
    assert.deepEqual(run(request(-1, 'item/started', { item })).preSend.violations, [type])
  }
  for (const method of ['turn/start', 'thread/tokenUsage/updated', 'command/exec', 'thread/sample', 'item/tool/call']) {
    const details = run(request(-1, method, { content: secret, tokenUsage: { last: { inputTokens: 1 } } }))
    assert.equal(details.preSend.clean, false)
    assert.deepEqual(details.preSend.violations, [method])
  }
  console.log('Synthetic native startup trace checks passed')
} finally {
  if (path.dirname(work) === parent && fs.realpathSync(work) === work && /^trace-[a-zA-Z0-9]{6}$/.test(path.basename(work)))
    fs.rmSync(work, { recursive: true, force: true })
}
