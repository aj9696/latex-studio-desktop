// Extract timing only from a disposable Studio benchmark's T3 event stream.
// Neither raw protocol frames, command arguments, server names nor IDs leave the profile.
const fs = require('node:fs'),
  path = require('node:path')
// A fresh benchmark may discover accounts, list models, and prepare the
// actual thread. Starting work before the measured submission is a failure.
const workMethods = new Set([
  'turn/start',
  'turn/started',
  'turn/completed',
  'turn/diff/updated',
  'turn/plan/updated',
  'item/started',
  'item/completed',
  'thread/tokenUsage/updated',
])
const otherWork = new Set([
  'turn/steer',
  'item/tool/call',
  'item/fileChange/requestApproval',
  'item/commandExecution/requestApproval',
  'thread/sample',
  'thread/prediction/request',
  'thread/compact/start',
  'review/start',
  'command/exec',
  'process/spawn',
])
const allowed = new Set([
  'initialize',
  'initialized',
  'thread/start',
  'thread/resume',
  'thread/started',
  ...workMethods,
  'mcpServer/startupStatus/updated',
  'mcpServer/elicitation/request',
  'model/list',
  'account/read',
  'error',
  'config/read',
  'mcpServerStatus/list',
  'thread/status/changed',
])
function inspect(t, sent) {
  if (
    !t.state.startsWith(t.profile + path.sep) ||
    !fs.existsSync(path.join(t.work, 'test-studio-profile'))
  )
    throw Error('Disposable profile required')
  const dir = path.join(t.state, 'logs', 'provider')
  const records = []
  for (const file of fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }) : []) {
    if (!file.endsWith('.log')) continue
    for (const line of fs.readFileSync(path.join(dir, file), 'utf8').split('\n')) {
      const m = line.match(/^\[([^\]]+)\] NTIVE: (.*)$/)
      if (!m) continue
      try {
        const v = JSON.parse(m[2])
        const at = Date.parse(m[1]) - sent
        if (v.event?.stage === 'decoded' && Number.isFinite(at))
          records.push({
            at,
            frame: v.event.payload,
            session: v.providerSessionId,
            direction: v.event.direction,
          })
      } catch {}
    }
  }
  const pending = new Map(),
    native = new Set(),
    violations = new Set(),
    result = []
  let used, prepared
  for (const { at, frame: f, session, direction } of records.sort((a, b) => a.at - b.at)) {
    if (!f) continue
    // IDs may repeat across provider sessions and across JSON-RPC directions.
    const fromServer = f.method ? direction === 'incoming' : direction === 'outgoing'
    const key = f.id == null ? null : JSON.stringify([session, fromServer, f.id])
    if (!f.method && pending.has(key)) {
      const request = pending.get(key)
      result.push({ at, type: request.type + ' reply', ok: !f.error })
      const id = f.result?.thread?.id
      if (request.at < 0 && request.type === 'thread/start' && !f.error && typeof id === 'string')
        native.add(id)
      pending.delete(key)
      continue
    }
    if (!allowed.has(f.method) && !(at < 0 && otherWork.has(f.method))) continue
    if (key !== null) pending.set(key, { at, type: f.method })
    const p = f.params || {},
      row = { at, type: f.method }
    if (f.method === 'thread/start') {
      if (at < 0) prepared = p
      else if (prepared) {
        // Record categories only. Parameters may contain provider credentials.
        const same = require('node:util').isDeepStrictEqual
        row.matchesPrepared = {
          model: same(prepared.model, p.model),
          cwd: same(prepared.cwd, p.cwd),
          effort: same(prepared.config?.model_reasoning_effort, p.config?.model_reasoning_effort),
          shell: same(Object.entries(prepared.config || {}).filter(([k]) => k.startsWith("shell_environment")),
                      Object.entries(p.config || {}).filter(([k]) => k.startsWith("shell_environment"))),
        }
      }
    }
    if (at < 0 && f.method === 'thread/started' && typeof p.thread?.id === 'string')
      native.add(p.thread.id)
    if (at >= 0 && f.method === 'turn/start' && typeof p.threadId === 'string')
      used ??= p.threadId
    if (f.method === 'turn/start')
      row.contextBytes = Buffer.byteLength(JSON.stringify(p.additionalContext || {}))
    if (f.method === 'mcpServer/startupStatus/updated') {
      row.server = ['t3-code', 't3-code-direct'].includes(p.name) ? p.name : 'optional'
      row.status = ['ready', 'starting', 'failed', 'cancelled'].includes(p.status)
        ? p.status
        : 'other'
    }
    if (
      [
        'agentMessage',
        'userMessage',
        'reasoning',
        'commandExecution',
        'mcpToolCall',
        'dynamicToolCall',
        'fileChange',
        'webSearch',
        'plan',
        'toolSearch',
        'contextCompaction',
      ].includes(p.item?.type)
    )
      row.item = p.item.type
    if (typeof p.item?.tool === 'string' && /^latex_[a-z]{1,15}$/.test(p.item.tool))
      row.tool = p.item.tool
    if (row.tool === 'latex_edit' && p.item?.arguments && typeof p.item.arguments === 'object') {
      const args = p.item.arguments
      const size = value => Buffer.byteLength(JSON.stringify(value ?? null))
      row.argumentBytes = size(args)
      row.checkBytes = args.checks ? size(args.checks) : 0
      row.editBytes = size(args.edits ?? args.replace)
      row.editCount = Array.isArray(args.edits) ? args.edits.length :
        Array.isArray(args.replace) ? args.replace.length / 2 : 0
      row.snapshotBytes = typeof args.snapshot === 'string' ? Buffer.byteLength(args.snapshot) : 0
    }
    if (p.tokenUsage?.last)
      for (const key of [
        'inputTokens',
        'cachedInputTokens',
        'outputTokens',
        'reasoningOutputTokens',
      ])
        if (Number.isSafeInteger(p.tokenUsage.last[key])) row[key] = p.tokenUsage.last[key]
    if (at < 0 && (workMethods.has(row.type) || otherWork.has(row.type)))
      violations.add(row.item || row.type)
    result.push(row)
  }
  const before = result.filter((r) => r.at < 0)
  const protocol = result.filter((r) => r.at >= 0)
  return {
    protocol,
    preSend: {
      protocol: before,
      initializes: before.filter((r) => r.type === 'initialize').length,
      threadStarts: before.filter((r) => r.type === 'thread/start').length,
      readyThreads: before.filter((r) => r.type === 'thread/start reply' && r.ok).length,
      // A request made before Send can finish after it. Compare privately,
      // never export native or T3 identifiers, even in a failed run.
      sameNativeThread: native.size && used ? native.has(used) : null,
      violations: [...violations],
      clean: result.length ? violations.size === 0 : null,
    },
  }
}

// Keep existing callers and the positive-time protocol series unchanged.
module.exports = (t, sent) => inspect(t, sent).protocol
module.exports.inspect = inspect
