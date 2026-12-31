// Local Codex protocol peer. No network, shell execution or document writes.
// Read only the stock T3 protocol fixtures, return deterministic replies.
const fs = require('node:fs'),
  path = require('node:path')
const dir = process.argv[2]
if (
  !dir ||
  !/^studio-provider-\w{6}$/.test(path.basename(dir)) ||
  fs.readFileSync(path.join(dir, 'test-studio-profile'), 'utf8') !== 'disposable'
)
  process.exit(1)
const trace = (s) => fs.appendFileSync(path.join(dir, 'style.log'), s + '\n')
const wire = require('../../server/src/provider/testFixtures/codexMultiAgentWire.json').responses
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
const emit = (method, params) => send({ jsonrpc: '2.0', method, params })
const info = {
  id: 'offline-style',
  model: 'offline-style',
  displayName: 'Offline style',
  description: 'Local fixture',
  hidden: false,
  isDefault: true,
  upgrade: null,
  supportedReasoningEfforts: [],
  defaultReasoningEffort: 'low',
  inputModalities: ['text'],
  supportsPersonality: false,
  additionalSpeedTiers: [],
}
require('node:readline')
  .createInterface({ input: process.stdin })
  .on('line', (line) => {
    const { id, method, params } = JSON.parse(line)
    if (id === undefined) return
    trace(method)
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
    if (method === 'model/list') return reply({ data: [info], nextCursor: null })
    if (method === 'skills/list' || method === 'mcpServerStatus/list' || method === 'thread/list')
      return reply({ data: [], nextCursor: null })
    if (method === 'thread/start' || method === 'thread/resume') {
      const cwd = params.cwd || process.cwd()
      const base = wire.threadStart
      return reply({
        ...base,
        model: info.model,
        cwd,
        runtimeWorkspaceRoots: [cwd],
        instructionSources: [],
        thread: { ...base.thread, cwd },
      })
    }
    if (method === 'turn/start') {
      const { threadId, additionalContext: context = {} } = params
      if (context.studio_paper_1) trace('paper attached')
      if (context.studio_format_result) trace('format applied')
      if (context.studio_format_pending) trace('format pending')
      const { turn } = wire.turnStart
      reply({ turn })
      emit('turn/started', { threadId, turn })
      const item = {
        type: 'agentMessage',
        id: 'fixture',
        text: 'Offline fixture received the turn.',
        phase: 'final_answer',
      }
      emit('item/completed', { threadId, turnId: turn.id, item })
      emit('turn/completed', { threadId, turn: { ...turn, status: 'completed', items: [item] } })
      return
    }
    reply({})
  })
