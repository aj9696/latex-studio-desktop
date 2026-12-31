// Disposable Codex protocol peer. The only HTTP destination is the T3
// session on loopback. Never persist its URL, headers or tool arguments.
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const work = process.argv[2]
if (
  !work ||
  !/^studio-provider-\w{6}$/.test(path.basename(work)) ||
  fs.readFileSync(path.join(work, 'test-studio-profile'), 'utf8') !== 'disposable'
)
  process.exit(1)
const trace = (step) => fs.appendFileSync(path.join(work, 'tools.log'), step + '\n')
const wire = require('../../server/src/provider/testFixtures/codexMultiAgentWire.json').responses
const model = {
  id: 'offline-tools',
  model: 'offline-tools',
  displayName: 'Offline studio tools',
  description: 'Local protocol test',
  hidden: false,
  isDefault: true,
  upgrade: null,
  supportedReasoningEfforts: [],
  defaultReasoningEffort: 'low',
  inputModalities: ['text'],
  supportsPersonality: false,
  additionalSpeedTiers: [],
}
function ensure(ok, reason) {
  if (!ok) {
    trace('failed ' + reason)
    throw Error('Test assertion failed.')
  }
}

async function connect(server, direct) {
  ensure(server?.url && server.http_headers?.Authorization, 'missing native service')
  ensure(
    (server.http_headers['t3-direct-tools'] === '1') === direct,
    'unexpected direct tools header',
  )
  const endpoint = new URL(server.url)
  ensure(
    endpoint.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) &&
      !endpoint.username &&
      !endpoint.password &&
      endpoint.port,
    'expected local service',
  )
  const headers = {
    ...server.http_headers,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  }
  const protocolVersion = '2025-06-18'
  let id = 0
  async function rpc(method, params, expectDraftDenial = false) {
    const response = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
      signal: AbortSignal.timeout(20000),
    })
    if (expectDraftDenial) {
      ensure(response.status === 403, 'draft read status ' + response.status)
      ensure((await response.json()).error === 'This chat has not started.', 'draft denial reason')
      return
    }
    ensure(response.ok, 'HTTP ' + response.status)
    if (method === 'initialize') {
      const session = response.headers.get('mcp-session-id')
      ensure(session, 'no session')
      headers['mcp-session-id'] = session
      headers['mcp-protocol-version'] = protocolVersion
    }
    const raw = await response.text()
    const result = response.headers.get('content-type')?.includes('text/event-stream')
      ? raw
          .split(/\r?\n/)
          .filter((row) => row.startsWith('data:'))
          .map((row) => JSON.parse(row.slice(5)))
          .find((r) => r.id === id)
      : JSON.parse(raw)
    ensure(result?.id === id && result.result && !result.error, 'RPC ' + method)
    return result.result
  }
  trace(direct ? 'initialize direct' : 'initialize')
  await rpc('initialize', {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: 'studio-smoke', version: '1' },
  })
  trace(direct ? 'list direct' : 'list')
  const available = (await rpc('tools/list', {})).tools.map((tool) => tool.name)
  return {
    rpc,
    exposes: (name) =>
      available.includes(name) &&
      (!server.enabled_tools || server.enabled_tools.includes(name)) &&
      !server.disabled_tools?.includes(name),
  }
}

async function checkTools(server, directServer, preparedDirect) {
  const names = [
    'latex_read',
    'latex_edit',
    'latex_preview',
    'latex_outline',
    'latex_search',
    'latex_compile',
    'latex_packages',
    'latex_git',
  ]
  // Each registration negotiates its own MCP session, even on the same URL.
  // Earlier builds expose all paper tools on the ordinary registration.
  const clients = [await connect(server, false)]
  if (
    directServer &&
    (!directServer.enabled_tools || names.some((n) => directServer.enabled_tools.includes(n)))
  )
    clients.push(preparedDirect ?? (await connect(directServer, true)))
  const routes = new Map()
  for (const name of names) {
    const matches = clients.filter((client) => client.exposes(name))
    ensure(matches.length === 1, (matches.length ? 'duplicate ' : 'missing ') + name)
    routes.set(name, matches[0].rpc)
  }
  async function call(name, args) {
    trace(name)
    const response = await routes.get(name)('tools/call', { name, arguments: args })
    const block = response.content?.find((item) => item.type === 'text')
    ensure(block?.text, 'missing text ' + name)
    const result = JSON.parse(block.text)
    ensure((response.isError === true) === !result.ok, 'inconsistent tool result')
    if (
      ['pending', 'rendered', 'rejected', 'stale', 'blocked', 'unavailable', 'failed'].includes(
        result.status,
      )
    )
      trace(result.status)
    return result
  }
  const file = 'main.tex'
  const source = await call('latex_read', { file })
  const oldText = '\\author{Mira Shah}'
  ensure(source.snapshot && source.text?.includes(oldText), 'source snapshot')
  const checkGit = fs.existsSync(path.join(work, 'test-studio-git'))
  async function checkStatus(snapshot, unsaved) {
    const result = await call('latex_git', {})
    const change = result.changes?.find((row) => row.file === file)
    ensure(
      result.ok &&
        result.snapshot === snapshot &&
        result.status === 'ready' &&
        result.branch === 'offline-test' &&
        change?.saved === 'New' &&
        !!change.unsaved === unsaved &&
        !change.staged &&
        !/Mira Shah|Rina Cho|\.env|\\author|\.git|studio-provider-/i.test(JSON.stringify(result)),
      'incorrect Git status or unexpected private metadata',
    )
  }
  if (checkGit) await checkStatus(source.snapshot, false)
  const edit = (newText) =>
    call('latex_edit', {
      replace: [oldText, newText],
      checks: { require: ['Rina Cho'], pdf: { page: 1, contains: ['Rina Cho'] } },
    })
  const rejected = await edit('\\author{\\StudioUnknownCommand{Rina Cho}}')
  ensure(
    rejected.ok === false && rejected.changed === false && rejected.status === 'failed',
    'expected rejected proposal',
  )
  ensure(rejected.snapshot === source.snapshot, 'failure changed snapshot')
  ensure(
    rejected.recovery?.action === 'correct' && rejected.recovery.remaining === 2,
    'correction not offered',
  )
  ensure(
    rejected.diagnostics?.some(
      (d) => d.file === file && d.line > 0 && /undefined control sequence/i.test(d.message),
    ),
    'missing TeX diagnostic',
  )
  trace('diagnostic confirmed')
  const corrected = await edit('\\author{Rina Cho}')
  ensure(
    corrected.ok &&
      corrected.changed &&
      corrected.saved === false &&
      corrected.status === 'rendered' &&
      corrected.snapshot !== source.snapshot,
    'correction did not render',
  )
  const preview = await call('latex_preview', { page: 1 })
  ensure(
    preview.ok &&
      preview.status === 'rendered' &&
      preview.page === 1 &&
      preview.text?.replace(/\s/g, '').includes('RinaCho') &&
      !preview.text.replace(/\s/g, '').includes('MiraShah'),
    'corrected preview missing',
  )
  trace('verified preview')
  const resolved = await call('latex_compile', {})
  ensure(
    resolved.ok &&
      resolved.snapshot === corrected.snapshot &&
      resolved.verification?.status === 'checked' &&
      resolved.verification.label === 'PDF text matched',
    'resolved edit check',
  )
  if (checkGit) {
    await checkStatus(corrected.snapshot, true)
    trace('verified read-only Git')
    trace('verification finished')
    return 'Offline check passed. Page one shows Rina Cho. On offline-test, main.tex was new on disk before the edit. The author change is still unsaved and nothing is staged.'
  }
  trace('verification finished')
  return 'Studio tool verification passed.'
}

let server, directServer, preparedDirect
// A warm-start run may also spawn disposable account/model probes. Confirm
// the handshake in the process that actually owns the thread. Never log IDs.
const warmTrace = process.env.STUDIO_PEER_WARM_TRACE === '1'
let initialized = 0,
  nativeId
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
const emit = (method, params) => send({ jsonrpc: '2.0', method, params })
require('node:readline')
  .createInterface({ input: process.stdin })
  .on('line', async (line) => {
    const { id, method, params } = JSON.parse(line)
    if (warmTrace && method === 'initialized') {
      initialized++
      const attempt = Number(process.env.STUDIO_PEER_INSTANCE ?? 0)
      fs.appendFileSync(path.join(work, 'ready.log'), attempt + '\n')
    }
    if (id === undefined) return
    const reply = (result) => send({ id, result })
    if (method === 'initialize')
      return reply({
        userAgent: 'codex/0.210.0',
        codexHome: process.env.CODEX_HOME,
        platformFamily: 'windows',
        platformOs: 'windows',
      })
    if (method === 'account/read')
      return reply({ account: { type: 'apiKey' }, requiresOpenaiAuth: false })
    if (method === 'model/list') return reply({ data: [model], nextCursor: null })
    if (method === 'config/read') return reply({ config: {}, origins: {}, layers: null })
    if (['skills/list', 'thread/list', 'mcpServerStatus/list'].includes(method))
      return reply({ data: [], nextCursor: null })
    if (method === 'thread/start' || method === 'thread/resume') {
      trace('thread')
      server = params.config?.['mcp_servers.t3-code']
      directServer = params.config?.['mcp_servers.t3-code-direct']
      if (warmTrace) {
        nativeId = randomUUID()
        // A draft can negotiate the native catalogue. The very same MCP
        // connection must be denied access to paper data until Send.
        preparedDirect = undefined
        try {
          const draft = await connect(directServer, true)
          ensure(draft.exposes('latex_read'), 'missing draft discovery')
          await draft.rpc('tools/call', { name: 'latex_read', arguments: { file: 'main.tex' } }, true)
          preparedDirect = draft
          trace('warm draft read denied')
        } catch {
          trace('failed draft access test')
          return send({ id, error: { code: -32000, message: 'Draft access test failed' } })
        }
        trace('warm ' + (initialized === 1 ? 'initialized ' : 'bad handshake ') + method)
      }
      const base = wire.threadStart
      const cwd = params.cwd || process.cwd()
      return reply({
        ...base,
        model: model.id,
        cwd,
        runtimeWorkspaceRoots: [cwd],
        instructionSources: [],
        thread: { ...base.thread, cwd, ...(warmTrace ? { id: nativeId } : {}) },
      })
    }
    if (method !== 'turn/start') return reply({})
    const { threadId } = params
    if (warmTrace)
      trace(nativeId && threadId === nativeId ? 'warm turn/claimed' : 'warm turn/unmatched')
    const turn = {
      ...wire.turnStart.turn,
      id: randomUUID(),
      startedAt: Math.floor(Date.now() / 1000),
    }
    reply({ turn })
    emit('turn/started', { threadId, turn })
    let message = 'Studio tool verification failed.'
    try {
      if (warmTrace) ensure(preparedDirect && threadId === nativeId, 'unprepared turn')
      message = await checkTools(server, directServer, preparedDirect)
    } catch {
      trace('tool sequence stopped')
    }
    const item = {
      type: 'agentMessage',
      id: randomUUID(),
      text: message,
      phase: 'final_answer',
    }
    emit('item/started', { threadId, turnId: turn.id, item: { ...item, text: '' } })
    emit('item/agentMessage/delta', {
      threadId,
      turnId: turn.id,
      itemId: item.id,
      delta: item.text,
    })
    emit('item/completed', { threadId, turnId: turn.id, item })
    emit('turn/completed', { threadId, turn: { ...turn, status: 'completed', items: [item] } })
  })
