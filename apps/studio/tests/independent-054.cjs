// Single fresh 0.5.4 test. Shared launch, playback, PDF extraction and guard utilities copied from the generic writer test.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { _electron } = require('playwright-core')
const setup = require('./setup-fixture.cjs')
const root = path.resolve(__dirname, '../../../..')
const out = path.resolve(__dirname, '../test-output/independent-054')
const sealed = path.join(out, 'case')
const packageRoot = path.join(root, 'release', 'studio-tools-054', 'LaTeX Studio Workspace')
const executablePath = path.join(packageRoot, 'LaTeX Studio.exe')
const model = 'gpt-6.3-astra'
const mode = process.argv[2] || 'verify'
const hash = x => createHash('sha256').update(x).digest('hex')
const fileHash = f => hash(fs.readFileSync(f))
const write = (f, x) => fs.writeFileSync(f, JSON.stringify(x, null, 2) + '\n')
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'))
const btn = (p, name) => p.getByRole('button', { name, exact: true })
const wait = ms => new Promise(r => setTimeout(r, ms))
class TrialError extends Error {}
const check = (ok, reason) => { if (!ok) throw new TrialError(reason) }
function safe(err) {
  return err instanceof TrialError ? err.message : err.name + (err.code ? ' ' + err.code : '')
}

async function diagnostics(t) {
  if (!t.client || t.client.isClosed() || !/^http:\/\/127\.0\.0\.1:/.test(t.client.url())) return
  const text = await t.client.locator('body').innerText({ timeout: 1000 })
  write(path.join(t.output, 'controls.json'), {
    codex: /\bCodex\b/i.test(text),
    modelIds: [...new Set(text.match(/\bGPT[-\s]\d+(?:\.\d+)?(?:[-\s](?:astra|codex|mini|pro))*\b/ig) || [])],
    low: /\bLow\b/i.test(text), autoEdit: /Auto-accept edits/i.test(text),
    full: /Full access/i.test(text), signIn: /Sign in/i.test(text),
    editors: await t.client.locator('[contenteditable=true]').count(),
  })
}
function prepare(t, id) {
  fs.mkdirSync(t.dir, { recursive: true })
  const source = fs.readFileSync(path.join(sealed, id + '.tex'))
  fs.writeFileSync(t.source, source, { flag: 'wx' })
  t.original = hash(source)
  t.state = path.join(t.profile, 't3', hash(t.paper), 'userdata')
  t.settings = path.join(t.state, 'settings.json')
  // Keep HOME, userData, T3, APPDATA and temporary folders disposable. Only
  // the installed Codex client needs its sign-in directory. No secrets copied.
  t.env.CODEX_HOME = process.env.CODEX_HOME || path.join(process.env.USERPROFILE, '.codex')
  for (const key of ['PATH', 'PATHEXT', 'ProgramFiles', 'ProgramData', 'WINDIR', 'USERNAME', 'USERDOMAIN']) {
    if (process.env[key]) t.env[key] = process.env[key]
  }
  write(t.settings, {
    defaultModelSelection: { instanceId: 'codex', model, options: [{ id: 'reasoningEffort', value: 'low' }] },
    defaultRuntimeMode: 'auto-accept-edits',
    providerInstances: {
      codex: { driver: 'codex', enabled: true, config: { homePath: t.env.CODEX_HOME } },
      claudeAgent: { driver: 'claudeAgent', enabled: false },
    },
  })
}
function intact(t) {
  return fileHash(t.source) === t.original
}
function staged(t) {
  check(fs.lstatSync(t.staged).isFile() && fs.realpathSync(t.staged) === t.staged, 'Invalid working copy')
  return fs.readFileSync(t.staged, 'utf8')
}
async function guard(t) {
  const text = await t.client.locator('body').innerText()
  const selected = model.replace(/^gpt-/, '').replace(/\./g, '\\.').replace(/-/g, '[\\s-]*')
  check(new RegExp(selected, 'i').test(text) && /\bLow\b/i.test(text), 'Expected low-effort model not visible')
  check(/Auto-accept edits/i.test(text) && !/Full access/i.test(text), 'Unsafe or unknown access mode')
  check(read(t.settings).defaultRuntimeMode === 'auto-accept-edits', 'Runtime mode changed')
  check(intact(t), 'Original paper modified')
}
async function boot(t, report, compact) {
  const start = Date.now()
  const app = t.app = await _electron.launch({
    executablePath, env: t.env, colorScheme: null, timeout: 30000,
    args: ['--user-data-dir=' + t.profile, '--disable-background-timer-throttling'],
  })
  const page = t.page = await app.firstWindow()
  page.setDefaultTimeout(18000)
  const profile = await app.evaluate(({ app, BrowserWindow, nativeTheme }, compact) => {
    nativeTheme.themeSource = compact ? 'dark' : 'light'
    const w = BrowserWindow.getAllWindows()[0]
    w.setSize(...(compact ? [1100, 740] : [1640, 980]))
    return app.getPath('userData')
  }, compact)
  check(path.resolve(profile) === t.profile, 'Wrong profile')
  t.live = () => page.locator('.ls-pdf-state', { hasText: /^Live$/ }).waitFor({ timeout: 30000 })
  await t.live()
  await page.locator('.ls-pdf-page canvas').first().waitFor()
  report.initialLiveMs = Date.now() - start
  check(intact(t) && fs.readdirSync(t.dir).length === 1, 'Unexpected project contents')
  await page.screenshot({ path: path.join(t.output, 'opening.png') })
  if (compact) {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1640, 980))
    await wait(500)
  }
}
async function openAgent(t) {
  await btn(t.page, 'Agent').click()
  const [client] = await Promise.all([
    t.app.context().waitForEvent('page', { timeout: 30000 }),
    btn(t.page, 'Open agent').click(),
  ])
  check(client.url() === 'about:blank' || /^http:\/\/127\.0\.0\.1:/.test(client.url()), 'Unexpected client')
  t.client = client
  client.setDefaultTimeout(20000)
  const editor = t.editor = client.locator('[contenteditable=true]').first()
  const start = btn(client, 'Start')
  await start.or(editor).first().waitFor({ timeout: 30000 })
  if (await start.isVisible()) {
    await client.getByText('Codex', { exact: true }).first().waitFor()
    await start.click()
  }
  await editor.waitFor()
  await client.getByText(/Auto-accept edits/i).first().waitFor()
  await wait(700)
  check(/^http:\/\/127\.0\.0\.1:/.test(client.url()), 'Nonlocal T3 client')
  await guard(t)
  check(hash(staged(t)) === t.original, 'Different initial working copy')
  check(fs.readdirSync(t.paper).every(f => f === 'main.tex' || f.startsWith('.')), 'Unexpected staged file')
  check(!(await editor.innerText()).trim(), 'Nonempty initial draft')
  const { DatabaseSync } = require('node:sqlite')
  const db = path.join(t.state, 'statev2.sqlite')
  check(fs.realpathSync(db) === db, 'Unexpected database path')
  t.db = new DatabaseSync(db, { readOnly: true })
  check(turns(t).length === 0, 'Nonempty temporary provider history')
  
}
function turns(t) {
  return t.db.prepare('SELECT status, started_at, completed_at FROM orchestration_v2_projection_provider_turns ORDER BY started_at').all()
}

function redact(s) {
  return s.replace(/[A-Za-z]:[\\/][^\r\n)\]]*/g, '[local file]')
    .replace(/(?:https?|file):\/\/\S+/gi, '[link]')
    .replace(/\b\S+@\S+\b/g, '[address]')
    .replace(/[a-zA-Z0-9_=-]{28,}/g, '[identifier]')
    .slice(0, 1800)
}
function watch(canvas) {
  const read = c => c.getContext('2d').getImageData(0, 0, c.width, c.height).data
  const before = read(canvas)
  let prev, dirty, visible, live, stopped = false
  function frame() {
    if (stopped) return
    const next = document.querySelector('.ls-pdf-page canvas')
    const state = document.querySelector('.ls-pdf-state')?.textContent
    if (next && next !== prev) {
      dirty = false
      if (next !== canvas && next.width === canvas.width && next.height === canvas.height) {
        const box = next.getBoundingClientRect()
        const rect = next.closest('.ls-pdf-viewport').getBoundingClientRect()
        const row = y => Math.floor(Math.max(0, Math.min(1, (y - box.top) / box.height)) * next.height)
        const col = x => Math.floor(Math.max(0, Math.min(1, (x - box.left) / box.width)) * next.width)
        const data = read(next)
        let different = 0
        const endY = row(Math.min(innerHeight, rect.bottom))
        const endX = col(Math.min(innerWidth, rect.right))
        const startX = col(Math.max(0, rect.left))
        for (let y = row(Math.max(0, rect.top)); y < endY && !dirty; y++) {
          for (let x = startX; x < endX; x++) {
            const offset = (y * next.width + x) * 4
            if (Math.abs(before[offset] - data[offset]) > 8 && ++different > 120) { dirty = true; break }
          }
        }
      }
      prev = next
    } else if (next && dirty && (state === 'Quick preview' || state === 'Live')) {
      visible ??= Date.now()
      if (state === 'Live') live ??= Date.now()
    }
    if (!live) requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
  return () => { stopped = true; return { visible, live } }
}

async function evidence(t, label) {
  await t.live()
  const prefix = path.join(t.output, label)
  const file = prefix + '.pdf'
  await t.app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, file)
  await btn(t.page, 'Export PDF').click()
  await t.page.locator('.message').filter({ hasText: path.basename(file) }).first().waitFor()
  await t.page.locator('#preview').screenshot({ path: prefix + '.png' })
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: new Uint8Array(fs.readFileSync(file)), useSystemFonts: true, isEvalSupported: false })
  const pages = []
  try {
    const pdf = await task.promise
    for (let n = 1; n <= pdf.numPages; n++) {
      const p = await pdf.getPage(n)
      const { items } = await p.getTextContent()
      pages.push({ view: p.view, items: items.filter(i => i.str?.trim()).map(i => ({
        text: i.str, font: i.fontName, x: i.transform[4], y: i.transform[5], width: i.width, height: i.height,
      })) })
      const { createCanvas } = require('@napi-rs/canvas')
      const viewport = p.getViewport({ scale: 1.6 })
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
      await p.render({ canvasContext: canvas.getContext('2d'), viewport }).promise
      fs.writeFileSync(prefix + '-p' + n + '.png', canvas.toBuffer('image/png'))
    }
    write(prefix + '.json', pages)
    return { pages: pages.length, pdf: fileHash(file), layout: hash(JSON.stringify(pages)) }
  } finally {
    await task.destroy()
  }
}


const caseHash = '3F0C7E757B5BF8CB7EE401A6F1263D2D3896031CC816B0D6E74A612EA0A96E5D'
const buildHash = 'DA4E69C2E683A76C5BD6D0DCE8CF3C68C81733FB9FBBDBEA300164DD5EAD2929'
function verify() {
  const manifest = path.join(out, 'case.sha256')
  const frozen = path.join(packageRoot, '../frozen-054.json')
  check(fileHash(manifest).toUpperCase() === caseHash, 'Case seal broken')
  for(const line of fs.readFileSync(manifest,'ascii').trim().split(/\r?\n/)) {
    const [expected,file] = line.split('  ')
    check(fileHash(path.join(sealed,file)).toUpperCase() === expected,'Case content changed')
  }
  check(fileHash(frozen).toUpperCase() === buildHash, 'Freeze seal changed')
  for(const item of read(frozen).artifacts) {
    check(fileHash(path.join(packageRoot,item.file)).toUpperCase() === item.sha256, 'Build changed')
  }
}
const activity = t => t.db.prepare("SELECT type,status,updated_at,json_extract(payload_json,'$.toolName') as tool,json_extract(payload_json,'$.requestKind') as kind,json_extract(payload_json,'$.startedAt') as start,json_extract(payload_json,'$.completedAt') as finish FROM orchestration_v2_projection_turn_items ORDER BY ordinal").all()
const labels = async page => page.getByRole('button').evaluateAll(buttons => buttons.filter(b=>b.getClientRects().length).map(b=>b.getAttribute('aria-label') || b.innerText || b.title || '').filter(x=>/undo|save|review|edit|accept|reject|approve|allow|deny|decline|agent|write|apply/i.test(x) && x.length<55))
async function run() {
  verify()
  if(mode==='verify') return console.log('All sealed content and release artifacts match')
  const preflight = mode === 'preflight'
  check(preflight || (mode === 'go' && process.env.STUDIO_LIVE_CODEX==='send' && fs.existsSync(path.join(out,'preflight.json'))), 'Explicit live authorization and preflight needed')
  const output = preflight ? fs.mkdtempSync(path.join(out,'check-')) : path.join(out,'result')
  if(!preflight) fs.mkdirSync(output)
  console.log(path.basename(output))
  const t = setup()
  t.output = output
  const r = {model, mode, caseHash, buildHash}
  const record = () => write(path.join(output,'measurements.json'),r)
  let phase = 'prepare'
  try {
    prepare(t,'main')
    phase = 'boot'
    await boot(t,r,false)
    phase = 'baseline'
    r.baseline = await evidence(t,'baseline')
    const text = extract(t,'baseline')
    check(/Maple Street Library/.test(text) && (text.match(/55\s*%/g)||[]).length===3,'Incorrect starting PDF')
    phase = 'agent'
    await openAgent(t)
    check(!activity(t).length,'Preexisting activity')
    r.initialLabels = await labels(t.page)
    await diagnostics(t)
    console.log('Isolated composer, model and baseline checked',r.initialLabels)
    if (preflight) write(path.join(out,'preflight.json'),r)
    else {
      phase = 'live'
      await submitOnce(t,r,record)
      phase = 'postflight'
      await after(t,r,record)
    }
    phase = 'release integrity'
    verify()
    r.finished = true
  } catch(e) {
    r.failure = [phase,safe(e)]
    console.error(r.failure)
    if(t.page) await t.page.screenshot({path:path.join(output,'failed.png')}).catch(()=>{})
    try { if(t.db) r.activity = activity(t) } catch {}
    await diagnostics(t).catch(()=>{})
    process.exitCode = 1
  } finally {
    record()
    t.db?.close()
    if(t.app) {
      await t.app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]?.destroy()).catch(()=>{})
      await t.app.close().catch(()=>{})
    }
    try {t.cleanup()} catch {console.error('Profile cleanup incomplete')}
  }
}
function extract(t,name) {
  const text = read(path.join(t.output,name+'.json')).flatMap(p=>p.items.map(i=>i.text)).join(' ').replace(/\s+/g,' ').trim()
  fs.writeFileSync(path.join(t.output,name+'.txt'),text)
  return text
}
run().catch(e=>{ console.error(safe(e)); process.exitCode=1 })


async function maybeApprove(t,r,elapsed,record) {
  const rows = activity(t)
  const waiting = rows.filter(row=>row.type==='approval_request' && row.status==='waiting')
  if(!waiting.length) return
  const running = rows.filter(row=> row.type==='dynamic_tool' && !row.finish && !['completed','failed','canceled'].includes(row.status))
  if(!r.approvalSeenMs) {
    r.approvalSeenMs = elapsed()
    r.activityAtApproval = rows
    record()
    console.log('Approval request',waiting.map(row=>row.kind),running.map(row=>row.tool))
  }
  if (r.approveAttemptMs || waiting.length!==1 || waiting[0].kind!=='mcp-elicitation' || running.length!==1 || running[0].tool!=='t3-code.latex_edit') return
  const approve = btn(t.client,'Approve')
  if(await approve.count()!==1 || !await approve.isVisible() || !await btn(t.client,'Decline').isVisible()) return
  const text = await t.client.locator('body').innerText()
  if(!/\bLatex edit\b/i.test(text) || /Full access/i.test(text)) return
  r.approvalButtons = await labels(t.client)
  r.alwaysAllowInProject = /Always allow in this project/i.test(text) || r.approvalButtons.some(v=> /Always allow in this project/i.test(v))
  if(!r.alwaysAllowInProject) r.alwaysAllowInProject = await t.client.getByText(/Always allow in this project/i).first().isVisible()
  r.approvalVisibleMs = elapsed()
  await approve.locator('..').screenshot({path:path.join(t.output,'approval.png'),timeout:1800}).catch(()=>{})
  check(intact(t) && read(t.settings).defaultRuntimeMode === 'auto-accept-edits','Changed permission state')
  if(JSON.stringify(activity(t).filter(row=>row.status==='waiting'))!==JSON.stringify(waiting)) return
  r.approveAttemptMs = elapsed()
  record()
  await approve.click({timeout:2000})
  r.approvedMs = elapsed()
  console.log('Clicked Approve once',r.approvedMs,'persistent visible?', r.alwaysAllowInProject)
  record()
}
async function submitOnce(t,r,record) {
  const request = fs.readFileSync(path.join(sealed,'request.txt'),'utf8')
  const editor = t.editor
  await editor.click()
  check(!(await editor.innerText()).trim(),'Nonempty composer')
  await editor.pressSequentially(request,{delay:5})
  check((await editor.innerText()).trim()===request,'Composer changed text')
  await guard(t)
  await editor.screenshot({path:path.join(t.output,'composer.png')})
  const initial = staged(t)
  check(hash(initial)===t.original && turns(t).length===0, 'Changed preconditions')
  verify()
  const timing = await t.page.locator('.ls-pdf-page canvas').first().evaluateHandle(watch)
  fs.writeFileSync(path.join(out,'dispatch.lock'), new Date().toISOString(), {flag:'wx'})
  const sent = Date.now(), elapsed = ()=> Date.now()-sent
  r.sentAt = new Date(sent).toISOString()
  console.log('Single request submitted at',r.sentAt)
  await editor.press('Enter')
  let previous = ''
  while(elapsed()<150000) {
    if(!r.wroteMs && fs.existsSync(t.staged) && staged(t)!==initial) r.wroteMs=elapsed()
    if(!r.autoSavedMs && !intact(t)) r.autoSavedMs=elapsed()
    const rows = activity(t)
    if(previous!==JSON.stringify(rows)) {
      previous = JSON.stringify(rows)
      r.activity = rows
      record()
    }
    const turn=turns(t)[0]
    if(turn?.completed_at) {
      r.turnStatus = turn.status
      r.completedMs = Date.parse(turn.completed_at) - sent
      break
    }
    if(!r.approvedMs) await maybeApprove(t,r,elapsed,record).catch(e=>{r.approvalError=safe(e)})
    await wait(95)
  }
  await wait(1250)
  r.turnStatus ??= 'timed out'
  r.turnCount = turns(t).length
  r.activity = activity(t)
  const times=await timing.evaluate(stop=>stop())
  await timing.dispose()
  for(const field of ['visible','live']) r[field+'Ms'] = times[field]?times[field]-sent:null
  r.authorIntactBeforeSave=intact(t)
  r.originalFileCount=fs.readdirSync(t.dir).length
  r.workingFileCount=fs.readdirSync(t.paper).filter(s=>!s.startsWith('.')).length
  r.edited=staged(t)!==initial
  r.afterLabels=await labels(t.page)
  r.pdfState=await t.page.locator('.ls-pdf-state').first().innerText()
  fs.writeFileSync(path.join(t.output,'edited.tex'),staged(t))
  r.responses=t.db.prepare("SELECT json_extract(payload_json,'$.text') as text FROM orchestration_v2_projection_messages WHERE role='assistant'").all().filter(m=>m.text).map(m=>redact(m.text))
  record()
  console.log('Response',r.turnStatus,'first change',r.visibleMs,'live',r.liveMs,'done',r.completedMs)
}
async function after(t,r,record) {
  const shot = label=>t.page.screenshot({path:path.join(t.output,label+'.png')})
  const save=btn(t.page,'Save all (Ctrl+S)')
  const undo=btn(t.page,'Undo')
  const original = fs.readFileSync(path.join(sealed,'main.tex'),'utf8')
  const edited = staged(t)
  await shot('changed-view')
  r.result = await evidence(t,'changed')
  const current=extract(t,'changed')
  const normalized=s=>s.replace(/\r\n/g,'\n')
  const method=s=>normalized(s).split('\\section*{Method}')[1]?.split('\\section*{Findings}')[0]
  const plan=s=>normalized(s).split('\\section*{Planning note}')[1]
  const abstract=current.split('Abstract ')[1]?.split(' Method')[0]||''
  const findings=current.split('Findings ')[1]?.split(' Planning note')[0]||''
  r.checks = {
    methodAndTableIdentical: method(edited)===method(original),
    planningNoteIdentical: plan(edited)===plan(original),
    abstract:/46\s*%/.test(abstract) && !/55\s*%/.test(abstract),
    findings:/46\s*%/.test(findings) && !/55\s*%/.test(findings),
    occupiedAndTotal:/\b23\b/.test(findings) && /\b50\b/.test(findings),
    individual:/70\s*%/.test(findings) && /40\s*%/.test(findings),
    planningTarget:/planning target is 55%/.test(current),
    rackCounts:/Entrance 7 10 Courtyard 16 40/.test(current),
  }
  r.intactAfterExport = intact(t)
  r.undoBeforeSave=await undo.isVisible()
  record()
  check(r.edited && r.turnStatus==='completed' && r.turnCount===1,'No completed edit')
  if(await save.isVisible() && await save.isEnabled() && intact(t)) {
    await save.click()
    r.explicitSave=true
    await wait(850)
  }
  r.editsSaved=normalized(fs.readFileSync(t.source,'utf8'))===normalized(edited)
  r.labelsAfterSave=await labels(t.page)
  r.undoAfterSave=await undo.isVisible()
  await shot('after-save')
  record()
  if(r.undoAfterSave) {
    r.undoMode='Studio Undo'
    await undo.click()
  } else {
    r.undoMode='Editor Ctrl+Z'
    const src = t.page.locator('.cm-content:visible').first()
    await src.focus({timeout:2400})
    await src.press('Control+z')
  }
  await wait(1450)
  r.undoStagingExact=staged(t)===original
  r.undoDiskExactBeforeSave=intact(t)
  r.undoLabels=await labels(t.page)
  await shot('restored-view')
  r.restored=await evidence(t,'restored')
  r.restoredText=extract(t,'restored')===extract(t,'baseline')
  r.restoredRaster=fileHash(path.join(t.output,'restored-p1.png'))===fileHash(path.join(t.output,'baseline-p1.png'))
  if(!intact(t) && r.restoredText && await save.isVisible() && await save.isEnabled()){
    await save.click()
    await wait(850)
    r.explicitRestoreSave=true
  }
  r.undoDiskExact=intact(t)
  r.undoStagingFinal=staged(t)===original
  r.undoAuthorFiles=fs.readdirSync(t.dir).length
  fs.writeFileSync(path.join(t.output,'restored.tex'),fs.readFileSync(t.source))
  console.log('Checks',r.checks,'save',r.editsSaved,'undo',r.undoDiskExact,r.restoredRaster)
}

