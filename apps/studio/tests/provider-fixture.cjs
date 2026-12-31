// Disposable ACP v1 agent. Only called by the stock T3 provider test.
// Reject every workspace except the ephemeral fixture's staging copy and
// never evaluate an instruction, accept arbitrary file names or open a socket.
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const readline = require('node:readline')

const root = process.argv[2],
  expected = process.argv[3]
if (
  !root ||
  !expected ||
  !/^studio-provider-[A-Za-z0-9]{6}$/.test(path.basename(expected)) ||
  fs.realpathSync(expected) !== expected ||
  !fs.existsSync(path.join(expected, 'test-studio-profile'))
) {
  process.exitCode = 2
  throw Error('The provider fixture needs an isolated profile.')
}
const file = path.join(root, 'main.tex')
const trace = (msg) => fs.appendFileSync(path.join(expected, 'fixture-events.log'), msg + '\n')
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
const sessions = new Map()
// T3's ACP adapter emits appContext notes as separate text blocks. The first
// user message has a T3 instructions envelope. Later messages can be bare.
// Never treat an example, source passage or tool instruction as a request.
const note =
  /^<external_studio_paper_([1-9]\d*)(?: updated_at="[^"\n]+")?>([\s\S]*)<\/external_studio_paper_\1>$/
const envelope =
  /^<t3_code_instructions>[\s\S]*?<\/t3_code_instructions>\s*<user_request>\r?\n([\s\S]*)\r?\n<\/user_request>$/
const markPrompt = 'Add a DRAFT watermark to every page'
const titlePrompt = 'Replace the sample title with Wave Packet Dynamics'

function inspectPrompt(blocks) {
  const notes = new Map()
  const requests = []
  for (const block of blocks) {
    if (block.type !== 'text') continue
    const item = block.text.trim()
    const context = note.exec(item)
    if (context) {
      const key = Number(context[1])
      if (notes.has(key)) return { error: 'Duplicate Studio paper context.' }
      notes.set(key, context[2].replace(/^Snapshot [0-9a-f]{16} part \d+\/\d+\n/, ''))
      continue
    }
    if (item.startsWith('<external_studio_paper_'))
      return { error: 'Malformed Studio paper context.' }
    if (item.startsWith('<external_') || item.startsWith('<runtime_info>')) continue
    requests.push(envelope.exec(item)?.[1] ?? item)
  }
  const request = requests.length === 1 ? requests[0] : ''
  if (request !== markPrompt && request !== titlePrompt) return {}
  const mark = request === markPrompt
  // Keep only named checks in the log, never the underlying paper or prompt.
  const context = [...notes]
    .sort(([a], [b]) => a - b)
    .map(([, value]) => value)
    .join('')
  // The tag may contain a description. The JSON object has no field-order contract.
  let paper
  const begin = context.indexOf('{')
  const end = context.lastIndexOf('}')
  if (begin < 0 || end <= begin) return { error: 'Missing Studio paper object.' }
  try {
    paper = JSON.parse(context.slice(begin, end + 1))
  } catch {
    return { error: 'Invalid Studio paper JSON.' }
  }
  const source = paper?.source
  const facts = {
    notes: notes.size,
    revision: paper?.revision,
    build: paper?.build,
    root: source?.root === 'main.tex',
    article: source?.class === 'article',
    package: source?.packages?.includes('amsmath'),
    includes:
      source?.includes?.includes('sections/methods.tex') &&
      source.includes.includes('sections/results.tex'),
    outline:
      source?.outline?.some((h) => h.includes('Numerical method')) &&
      source.outline.some((h) => h.includes('Free propagation')),
    bibliography: source?.bibliography?.includes('references.bib'),
    toolchain: paper?.toolchain?.engine === 'pdfLaTeX' && paper.toolchain.resolver === 'latexmk',
    watermarkPackage: paper?.toolchain?.availablePackages?.includes('draftwatermark'),
    currentSelection: source?.selection === '\\documentclass[11pt]{article}',
    independent: !context.includes(request),
  }
  trace((mark ? 'watermark' : 'title') + ' context ' + JSON.stringify(facts))
  return { mark }
}
// The sample already includes graphicx. Use the kernel's per-page hook and
// the bundled color package so the test works offline on a fresh install.
const watermark = [
  '\\usepackage{color}',
  '\\AddToHook{shipout/background}{%',
  '  \\put(.5\\paperwidth,-.5\\paperheight){%',
  '    \\makebox(0,0){\\rotatebox{34}{%',
  '      \\color[rgb]{0.97,0.78,0.73}%',
  '      \\sffamily\\bfseries\\scalebox{11}{DRAFT}}}}}',
].join('\n')
const meta = {
  models: {
    currentModelId: 'test-model',
    availableModels: [{ modelId: 'test-model', name: 'Paper fixture' }],
  },
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params = {} } = JSON.parse(line)
  if (!method || id === undefined) return
  trace('method ' + method)
  const reply = (result) => send({ id, result })
  const fail = (message) => send({ id, error: { code: -32603, message } })
  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { embeddedContext: true } },
        agentInfo: { name: 'studio-fixture', title: 'Studio fixture', version: '1.0.0' },
        authMethods: [],
      })
    case 'session/new':
    case 'session/load': {
      const sessionId = params.sessionId || randomUUID()
      sessions.set(sessionId, params.cwd)
      trace(params.cwd === root ? 'paper session' : 'other session')
      return reply({ sessionId, ...meta })
    }
    case 'session/list':
      return reply({ sessions: [] })
    case 'session/set_model':
    case 'session/set_mode':
      return reply({})
    case 'session/prompt': {
      const { sessionId } = params
      const cwd = sessions.get(sessionId)
      const { mark, error } = inspectPrompt(params.prompt)
      if (error) return fail(error)
      const requested = mark !== undefined
      let response = 'Test answer'
      if (requested) {
        if (
          !cwd ||
          path.resolve(cwd) !== root ||
          fs.realpathSync(cwd) !== root ||
          fs.realpathSync(file) !== file ||
          fs.lstatSync(file).nlink !== 1 ||
          !path
            .relative(expected, root)
            .startsWith(path.join('profile', 'writing-copies') + path.sep)
        )
          return fail('Expected disposable test workspace.')
        const before = fs.readFileSync(file, 'utf8')
        const title = 'Spreading of a Gaussian Wave Packet'
        if (!before.includes(title) || before.includes('shipout/background'))
          return fail('Expected unmodified test paper.')
        const result = mark
          ? before.replace('\\title', watermark + '\n\\title')
          : before.replace(title, 'Wave Packet Dynamics')
        fs.writeFileSync(file, result)
        trace((mark ? 'watermark' : 'title') + ' written ' + Date.now())
        response = mark
          ? 'Added a diagonal DRAFT watermark to every page.'
          : 'Updated the title in main.tex.'
      }
      const finish = () => {
        if (requested) trace((mark ? 'watermark' : 'title') + ' reply ' + Date.now())
        send({
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: response },
            },
          },
        })
        reply({ stopReason: 'end_turn' })
      }
      // Simulate slow agent prose after a completed file edit. The PDF must
      // already show that edit when this first reply arrives.
      return mark ? setTimeout(finish, 5000) : finish()
    }
    default:
      return send({ id, error: { code: -32601, message: 'Unknown request' } })
  }
})
