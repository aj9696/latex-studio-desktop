import { app, BrowserWindow, dialog, Menu, nativeTheme, safeStorage } from 'electron'
import { editorChannels, restrictPermissions } from './renderer-security'
import { randomUUID, createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Compiler, type BuildResult } from './compiler'
import { configurePackages } from './tex-packages'
import { Diagnostics, type Destinations } from './diagnostics'
import type { DiagnosticAction } from './diagnostic-schema'
declare const __STUDIO_REPORTING__: Destinations
let health: Diagnostics
import { ResumeStore } from './resume'
import { LastProject } from './last-project'
import { SnapshotSession } from './snapshot-session'
import { Recovery } from './recovery'
import type { RecoveryInput, RecoveryReply } from './snapshot-types'
import type { FreezeInput, PointAction } from './snapshot-types'
import { pack } from './sync-wire'
import { offlineFix } from './local-fix'
import {
  createFolder,
  createProject,
  createSource,
  exportPdf,
  relative,
  readProject,
  saveFiles,
} from './project'
import type { Request, Review, ReviewResult, Files, PdfVersion, WorkspacePosition } from './bridge'
import { invalidProjectName, sourceName } from './file-actions'
import type { TemplateAction, TemplateStart } from './template-model'
import { TemplateLibrary } from './template-library'
import { templateCommand } from './template-ipc'
import { brandProfile } from './brand-store'
import type { Brand } from './brand'
import type { FigureChanges } from './bridge'
import { identify, readAsset } from './assets'
import { notes } from './pin-store'
import { gitCommand } from './git-ipc'
import { clearFileCheckpoints, fileGeneration } from './file-checkpoints'
import type { GitAction } from './git-actions'
import { readHistory, readHistoryTree, readHistoryFile, commonRevision } from './git-reader'

import { PaperHost } from '../paper/host'
let host: PaperHost
let win: BrowserWindow
const ipcMain = editorChannels(() => win)
ipcMain.on('diagnosticSignal', (event, kind, ms) => {
  if (kind === 'firstPage' || kind === 'editToPage') health.measure(kind, ms)
  if (kind === 'rendererError' || kind === 'rendererRejection') health.incident(kind)
  if (kind === 'gitOpened' || kind === 'agentUndo') health.count(kind)
})
ipcMain.handle('diagnostics', async (event, action: DiagnosticAction) => {
  if (action === 'export') {
    const snapshot = health.view()
    const choice = await dialog.showSaveDialog(win, {
      title: 'Export local diagnostics',
      defaultPath: path.join(app.getPath('downloads'), 'studio-diagnostics.json'),
      filters: [{ name: 'Diagnostics', extensions: ['json'] }],
    })
    if (choice.canceled || !choice.filePath) return { ...snapshot, exported: false }
    if (path.extname(choice.filePath).toLowerCase() !== '.json') throw Error('Choose a JSON file.')
    await fs.writeFile(choice.filePath, JSON.stringify(snapshot.report, null, 2), { flag: 'wx' })
    return { ...snapshot, exported: true }
  }
  if (action === 'clear') health.clear()
  else if (action && typeof action === 'object') {
    if (action.option === 'firstRun') health.setFirstRun(action)
    else health.set(action.option, action.value)
  }
  return health.view()
})
let dirty = false
let changeCount = 0
let current: Awaited<ReturnType<typeof readProject>>
const lastProject = new LastProject(
  path.join(app.getPath('userData'), 'last-project.dpapi'),
  safeStorage,
)
const canRemember = () => process.platform === 'win32' && safeStorage.isEncryptionAvailable()
const tools = path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'tools')
let packages: ReturnType<typeof configurePackages>
ipcMain.handle('texPackages', (event, enabled?: boolean | 'retry') => {
  if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
    throw Error('Invalid sender.')
  return enabled === undefined ? packages.state : packages.setEnabled(enabled)
})
const live = new Compiler(tools),
  proposal = new Compiler(tools)
const validate = (id: string) => {
  if (!current || current.project.id !== id) throw Error('The project has changed.')
  return current.project
}
// Serialize disk writes and project switches, independent of the live compiler.
let io = Promise.resolve()
function exclusive<T>(action: () => Promise<T>): Promise<T> {
  const result = io.then(action)
  io = result.then(
    () => {},
    () => {},
  )
  return result
}
function historyRoot(event: Electron.IpcMainInvokeEvent, id: string) {
  if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
    throw Error('Invalid sender.')
  return validate(id).root
}
ipcMain.handle('gitCommand', (event, id: string, q: GitAction) =>
  exclusive(async () => {
    historyRoot(event, id)
    const start = changeCount
    const assertClean = () => {
      if (dirty || changeCount !== start || id !== current.project.id)
        throw Error('Save your work before updating the branch.')
    }
    const result = await gitCommand(win, current.project, q, {
      disk: current.disk,
      store: () => frozen.store(current),
      tools,
      assertClean,
    })
    if (q.kind === 'commit' && result.notice?.startsWith('Committed')) health.count('gitCommit')
    if (result.updated) {
      const next = await readProject(current.project.root, current.project.sample)
      next.project.id = id
      if (Object.hasOwn(next.project.files, current.project.main))
        next.project.main = current.project.main
      current = next
      frozen.clear()
      if (!current.project.sample && canRemember()) await lastProject.remember(current)
      result.project = current.project
    }
    if (result.created) {
      current.disk[result.created] = current.project.files[result.created]
      await lastProject.saved(current, [result.created])
    }
    return result
  }),
)
const frozen = new SnapshotSession(app.getPath('userData'), tools, () => {
  if (!canRemember()) throw Error('Windows encryption is unavailable for project history.')
  return safeStorage
})
ipcMain.handle('freeze', (event, id: string, input: FreezeInput) =>
  exclusive(() => {
    historyRoot(event, id)
    return frozen.freeze(current, input)
  }),
)
ipcMain.handle('renderFrozen', (event, id: string, token: string) => {
  historyRoot(event, id)
  const { item } = frozen.get(id, token)
  if (
    dialog.showMessageBoxSync(win, {
      title: 'LaTeX Studio',
      message: 'Trust and rebuild this version?',
      detail:
        item.view.label +
        '  ·  ' +
        item.view.main +
        '\n\nStudio runs local TeX on a separate copy with shell escape disabled. Only rebuild document inputs you trust. The output may differ from an earlier PDF.',
      buttons: ['Rebuild version', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    }) !== 0
  )
    return null
  return frozen.render(id, token)
})
ipcMain.handle('checkpoints', (event, id: string, action?: PointAction) =>
  exclusive(() => {
    historyRoot(event, id)
    return frozen.points(current, action)
  }),
)
ipcMain.handle('recover', (event, id: string, input: RecoveryInput) =>
  exclusive(async (): Promise<RecoveryReply> => {
    const root = historyRoot(event, id)
    const recovery = new Recovery(root, frozen.store(current))
    const status = await recovery.status()
    if (input.kind === 'inspect') return { status }
    const paths = input.kind === 'apply' ? input.paths : status?.paths
    if (!paths?.length) throw Error('Select a change to review.')
    if (input.kind === 'apply') frozen.requireReview(id, input.draft, input.target, input.paths)
    const proposed =
      input.kind === 'apply' ? frozen.get(id, input.target).item.proposed : status?.proposed
    const verb = {
      apply: proposed ? 'Save proposed files' : 'Save restored files',
      undo: proposed ? 'Undo proposal' : 'Undo restore',
      rollback: 'Roll back',
      resume: 'Resume restore',
    }[input.kind]
    if (!verb) throw Error('Unknown recovery operation.')
    const start = changeCount
    if (
      dialog.showMessageBoxSync(win, {
        type: 'warning',
        message: verb + ' in ' + current.project.name + '?',
        detail:
          'This changes files on disk and may change unsaved text. Only use sources you trust.\n\n' +
          paths.slice(0, 12).join('\n') +
          (paths.length > 12 ? '\n… and ' + (paths.length - 12) + ' more' : ''),
        buttons: [verb, 'Cancel'],
        cancelId: 1,
        defaultId: 1,
      }) !== 0
    )
      return { status }
    if (changeCount !== start) throw Error('Draft changed. Review again.')
    const result =
      input.kind === 'apply'
        ? await recovery.start(
            frozen.get(id, input.draft).item,
            frozen.get(id, input.target).item,
            paths,
            input.files,
            current.disk,
          )
        : await recovery.continue(input.kind, input.files)
    const next = await readProject(root, current.project.sample)
    next.project.id = id
    if (Object.hasOwn(next.project.files, result.main)) next.project.main = result.main
    const changed = new Set(result.paths)
    const buffers = { ...next.project.files }
    for (const file of Object.keys(buffers)) {
      if (changed.has(file)) {
        if (result.reverse && Object.hasOwn(result.dirty, file)) buffers[file] = result.dirty[file]
      } else if (
        Object.hasOwn(input.files, file) &&
        input.files[file] !== current.project.files[file]
      )
        buffers[file] = input.files[file]
      else if (input.kind !== 'apply' && input.kind !== 'undo' && Object.hasOwn(result.dirty, file))
        buffers[file] = result.dirty[file]
    }
    current = next
    dirty = Object.keys(buffers).some((name) => buffers[name] !== current.project.files[name])
    frozen.clear()
    if (!current.project.sample && canRemember()) await lastProject.remember(current)
    return { project: current.project, buffers }
  }),
)
ipcMain.handle('revisions', (event, id: string, query?: import('./history-types').HistoryQuery) =>
  readHistory(historyRoot(event, id), undefined, query),
)
ipcMain.handle('commonRevision', (event, id: string, left: string, right: string) =>
  commonRevision(historyRoot(event, id), left, right),
)
ipcMain.handle('revisionLabels', (event, id: string, commit?: string, label?: string) =>
  exclusive(async () => {
    const root = historyRoot(event, id)
    if (!canRemember()) throw Error('Encrypted labels unavailable.')
    const name = 'labels-' + createHash('sha256').update(root).digest('hex') + '.dpapi'
    const file = path.join(app.getPath('userData'), name)
    const raw = await fs.readFile(file).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    const all: Record<string, string> = raw ? JSON.parse(safeStorage.decryptString(raw)) : {}
    if (commit === undefined) return all
    if (
      typeof commit !== 'string' ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) ||
      typeof label !== 'string' ||
      label.length > 80 ||
      /[\x00-\x1f]/.test(label)
    )
      throw Error('Check revision and label.')
    if (label.trim()) all[commit] = label.trim()
    else delete all[commit]
    if (Object.keys(all).length > 1000) throw Error('Remove an existing label first.')
    const tmp = file + '.' + randomUUID()
    try {
      await fs.writeFile(tmp, safeStorage.encryptString(JSON.stringify(all)), { flag: 'wx' })
      await fs.rename(tmp, file)
    } finally {
      await fs.unlink(tmp).catch(() => {})
    }
    return all
  }),
)
ipcMain.handle('pins', (event, id: string, action?: import('./pins').PinAction) =>
  exclusive(async () => {
    const root = historyRoot(event, id)
    if (!canRemember()) throw Error('Encrypted review notes are unavailable.')
    return notes(root, app.getPath('userData'), safeStorage, action)
  }),
)
ipcMain.handle('revisionTree', (event, id: string, commit: string) =>
  readHistoryTree(historyRoot(event, id), commit),
)
ipcMain.handle('revisionFile', (event, id: string, commit: string, file: string) =>
  readHistoryFile(historyRoot(event, id), commit, file),
)
ipcMain.handle('asset', (event, id: string, name: string, version?: string) =>
  exclusive(async () => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
      throw Error('Invalid sender.')
    if (version) {
      const bytes = host.stage.figure(validate(id), name, version)
      return { mime: identify(name, bytes), bytes }
    }
    return readAsset(validate(id), name)
  }),
)
// The decision only covers the draft shown in the prompt. A later edit must
// invalidate it, including edits arriving from a still-running agent.
ipcMain.handle('leaveRevision', (event, id: string) => {
  historyRoot(event, id)
  return changeCount
})
let closingRevision: number | undefined
ipcMain.on('finishClose', (event, id: string, discardRevision?: number) => {
  if (
    win.isDestroyed() ||
    current?.project.id !== id ||
    event.sender !== win.webContents ||
    event.senderFrame !== win.webContents.mainFrame
  ) return
  closingRevision = discardRevision
  try {
    win.close()
  } finally {
    closingRevision = undefined
  }
})
ipcMain.on('dirty', (event, value) => {
  if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return
  dirty = !!value
  changeCount++
})
ipcMain.on('rememberPosition', (event, id: string, position: WorkspacePosition) => {
  if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return
  void exclusive(async () => {
    if (current?.project.id === id) await lastProject.position(current.project, position)
  })
})
ipcMain.on('theme', (event, night: boolean) => {
  if (
    event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame &&
    process.platform === 'win32'
  ) {
    // Make the agent's "System" theme follow this application. An explicit
    // light or dark choice inside T3 continues to take priority.
    nativeTheme.themeSource = night ? 'dark' : 'light'
    win.setTitleBarOverlay({
      color: night ? '#171819' : '#f2f6f3',
      symbolColor: night ? '#dce6eb' : '#243033',
      height: 47,
    })
  }
})
ipcMain.on('cancelBuild', () => live.cancel())
ipcMain.on('anticipate', (_, id, file, offset) => {
  if (current?.project.id === id && typeof file === 'string' && Number.isSafeInteger(offset))
    live.anticipate(current.project.root, file, offset)
})
ipcMain.handle('sample', () =>
  exclusive(async () => {
    if (current) return current.project
    const restored = canRemember() ? await lastProject.restore() : undefined
    if (restored?.data) {
      current = restored.data
      return current.project
    }
    const dest = path.join(app.getPath('userData'), 'Wave packet dynamics')
    try {
      await fs.access(dest)
    } catch {
      await fs.cp(path.join(app.getAppPath(), 'sample'), dest, {
        recursive: true,
        errorOnExist: true,
        force: false,
      })
    }
    current = await readProject(dest, true)
    return restored?.notice
      ? { ...current.project, startupNotice: restored.notice }
      : current.project
  }),
)
let parentFolder: string | undefined
const templates = new TemplateLibrary(
  path.join(app.getPath('userData'), 'templates.dpapi'),
  safeStorage,
  tools,
)
ipcMain.handle('template', (event, action: TemplateAction) => {
  if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
    throw Error('Invalid sender.')
  return exclusive(() => templateCommand(win, templates, action))
})
ipcMain.handle('brand', (event, id: string, profile?: Brand) => {
  if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
    throw Error('Invalid sender.')
  return exclusive(() =>
    brandProfile(app.getPath('userData'), safeStorage, validate(id).root, profile),
  )
})
ipcMain.handle('projectLocation', (_, browse: boolean) =>
  exclusive(async () => {
    if (!browse) return (parentFolder ??= app.getPath('documents'))
    const pick = await dialog.showOpenDialog(win, {
      title: 'Choose a parent folder',
      defaultPath: parentFolder,
      buttonLabel: 'Select folder',
      properties: ['openDirectory'],
    })
    if (pick.canceled || !pick.filePaths[0]) return null
    return (parentFolder = await fs.realpath(pick.filePaths[0]))
  }),
)
async function switchProject(
  discardRevision?: number,
  create?: { name: string; parent: string; starter: TemplateStart },
) {
  if (dirty && discardRevision !== changeCount) throw Error('Newer edits are still unsaved. Try again.')
  const initial = changeCount
  let next: typeof current
  if (create) {
    if (!parentFolder || create.parent !== parentFolder) throw Error('Choose a parent folder.')
    const issue = invalidProjectName(create.name)
    if (issue) throw Error(issue)
    const recipe =
      typeof create.starter === 'string'
        ? create.starter
        : templates.approved(create.starter.token, create.name)
    next = await createProject(path.join(parentFolder, create.name), recipe)
  } else {
    const pick = await dialog.showOpenDialog(win, {
      title: 'Open a trusted LaTeX project',
      properties: ['openDirectory'],
    })
    if (pick.canceled) return null
    const folder = pick.filePaths[0]
    if (
      dialog.showMessageBoxSync(win, {
        title: 'LaTeX Studio',
        message: 'Trust this folder and typeset its files?',
        detail:
          folder + '\n\nTeX runs locally with shell escape disabled. Only open projects you trust.',
        buttons: ['Open project', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
      }) !== 0
    )
      return null
    next = await readProject(folder)
  }
  if (changeCount !== initial && dirty) throw Error('Newer edits are still unsaved. Try again.')
  host.detach()
  current = next
  frozen.clear()
  dirty = false
  if (canRemember() && !(await lastProject.remember(current)))
    return {
      ...current.project,
      startupNotice: 'Automatic reopening is unavailable for this project.',
    }
  return current.project
}
ipcMain.handle('open', (_, revision?: number) => exclusive(() => switchProject(revision)))
ipcMain.handle(
  'newProject',
  (_, name: string, parent: string, starter: TemplateStart, revision?: number) =>
    exclusive(() => switchProject(revision, { name, parent, starter })),
)
ipcMain.handle('save', (_, id: string, files: Files, figures: FigureChanges = {}) =>
  exclusive(async () => {
    const project = validate(id)
    const edits = Object.entries(figures).map(([name, change]) => ({
      name,
      before: host.stage.figure(project, name, change.before),
      after: host.stage.figure(project, name, change.after),
    }))
    const result = await saveFiles(project.root, current.disk, files, edits)
    const sources = result.saved.filter((n) => Object.hasOwn(files, n))
    for (const name of sources) current.project.files[name] = files[name]
    if (sources.length) await lastProject.saved(current, sources)
    for (const edit of edits)
      if (result.saved.includes(edit.name))
        await lastProject.saved(current, [], {
          file: path.join(project.root, edit.name),
          bytes: edit.after,
        })
    return result
  }),
)
ipcMain.handle('createFolder', (event, id: string, parent: string, name: string) =>
  exclusive(() => {
    historyRoot(event, id)
    return createFolder(current.project, parent, name)
  }),
)
ipcMain.handle('create', (event, id: string, folder: string, file: string) =>
  exclusive(async () => {
    const root = historyRoot(event, id)
    const { folders } = current.project
    if (folder !== '' && !folders.includes(folder)) throw Error('Choose a project folder.')
    const parent = path.join(root, folder)
    if ((await fs.realpath(parent)) !== parent)
      throw Error('The folder changed. Reopen the project.')
    const name = await createSource(root, current.disk, path.join(parent, sourceName(file)))
    current.project.files[name] = ''
    await lastProject.saved(current, [name])
    return name
  }),
)
ipcMain.handle('export', (_, id: string, bytes: Uint8Array, main: string, version: PdfVersion) =>
  exclusive(async () => {
    const { root } = validate(id)
    if (!Object.hasOwn(current.disk, main)) throw Error('Choose a project root file first.')
    const original = path.basename(main, path.extname(main))
    const suffix = version === 'current' ? '' : version === 'plan' ? '-proposed' : '-' + version
    const title =
      version === 'proposed' || version === 'plan'
        ? 'Export proposed PDF'
        : version === 'last-good'
          ? 'Export last good PDF'
          : 'Export PDF'
    const pick = await dialog.showSaveDialog(win, {
      title,
      defaultPath: path.join(
        version === 'plan' ? app.getPath('downloads') : root,
        original + suffix + '.pdf',
      ),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    })
    if (pick.canceled || !pick.filePath) return null
    if (version === 'plan') {
      const destination = path.join(
        await fs.realpath(path.dirname(pick.filePath)),
        path.basename(pick.filePath),
      )
      const relative = path.relative(root, destination)
      if (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
        throw Error('Choose a folder outside this project to keep your reviewed inputs unchanged.')
    }
    if (
      suffix &&
      path.resolve(pick.filePath).toLowerCase() === path.join(root, original + '.pdf').toLowerCase()
    )
      throw Error('Choose a separate filename to keep the original PDF.')
    await exportPdf(pick.filePath, bytes)
    health.count('exportPdf')
    await lastProject.saved(current, [], { file: pick.filePath, bytes })
    return pick.filePath
  }),
)
ipcMain.handle('build', async (event, q: Request) => {
  const project = validate(q.id)
  const { root } = project
  const assetBuffers = host.stage.buffers(project, q.figureEdits)
  const buffers = new Map(Object.entries(q.files))
  if (
    !buffers.has(q.main) ||
    [...buffers.keys()].some((name) => !Object.hasOwn(current.disk, name))
  )
    throw Error('Invalid project snapshot.')
  const saved =
    !assetBuffers &&
    !q.trial &&
    process.platform === 'win32' &&
    safeStorage.isEncryptionAvailable() &&
    buffers.size === Object.keys(current.disk).length &&
    [...buffers].every(([name, text]) => current.disk[name].replace(/\r\n/g, '\n') === text)
  const store = saved
    ? new ResumeStore(path.join(app.getPath('userData'), 'last-book.bin'), safeStorage)
    : undefined
  const wire = (result: BuildResult) => ({
    ...result,
    log: result.log.slice(-12000),
    sync: [],
    packed: pack(result.sync, (file) => relative(root, file)),
    diagnostics: result.diagnostics.map((p) => ({ ...p, file: relative(root, p.file) })),
  })
  if (q.trial && q.mode === 'fast' && q.agentTrial && !assetBuffers &&
      event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame) {
    const proof = await host.takeTrial(project, q)
    validate(q.id)
    if (proof) return wire(proof)
  }
  const result = await (q.trial ? proposal : live).build({
    resolvePackages: event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame,
    onProgress:
      !q.trial && q.mode === 'fast' && Number.isSafeInteger(q.initialRevision)
        ? (data) => {
            if (!win.isDestroyed() && current.project.id === q.id)
              win.webContents.send('previewProgress', q.id, q.initialRevision, wire(data))
          }
        : undefined,
    root,
    main: q.main,
    buffers,
    assetBuffers,
    mode: q.mode,
    store,
  })
  if (!q.trial && !result.restored && !/cancelled|canceled|aborted/i.test(result.diagnostics[0]?.message ?? '')) {
    const fast = result.mode === 'fast'
    health.count(fast ? result.ok ? 'previewOk' : 'previewFailed' : result.ok ? 'fullOk' : 'fullFailed')
    if (result.ok) health.measure(fast ? 'fastBuild' : 'fullBuild', result.durationMs)
  }
  return wire(result)
})
function historyFile(root: string, versions: boolean) {
  return path.join(
    app.getPath('userData'),
    (versions ? 'versions-' : 'review-') +
      createHash('sha256').update(root).digest('hex') +
      '.dpapi',
  )
}
ipcMain.handle('clearFileCheckpoints', (event, id: string, generation: string) =>
  exclusive(async () => {
    const root = historyRoot(event, id)
    if (!canRemember()) throw Error('History encryption unavailable.')
    return clearFileCheckpoints(
      historyFile(root, true),
      root,
      generation,
      (bytes) => safeStorage.decryptString(bytes),
      (options) => dialog.showMessageBoxSync(win, options),
    )
  }),
)
ipcMain.handle('versions', (event, id: string, entry?: import('./bridge').Snapshot) =>
  exclusive(async () => {
    const file = historyFile(historyRoot(event, id), true)
    if (!canRemember()) throw Error('History encryption unavailable.')
    let raw: Buffer | undefined = await fs.readFile(file).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return undefined
    })
    const entries = raw ? JSON.parse(safeStorage.decryptString(raw)) : []
    if (entry !== undefined) {
      if (
        !entry ||
        !Object.hasOwn(current.project.files, entry.file) ||
        typeof entry.text !== 'string'
      )
        throw Error('Unknown file.')
      if (JSON.stringify(entry).length > 4000000) throw Error('Entry too large.')
      entries.push(entry)
      while (entries.length > 12 || JSON.stringify(entries).length > 8000000) entries.shift()
      const tmp = file + '.' + randomUUID()
      try {
        raw = safeStorage.encryptString(JSON.stringify(entries))
        await fs.writeFile(tmp, raw, { flag: 'wx' })
        await fs.rename(tmp, file)
      } finally {
        await fs.unlink(tmp).catch(() => {})
      }
    }
    return { entries, generation: fileGeneration(raw) }
  }),
)
ipcMain.handle('suggest', (event, q: Review): ReviewResult => {
  if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
    throw Error('Unknown window.')
  return { proposal: offlineFix(q.text, q.line, q.selection, q.start, q.diagnostic) }
})
// Only one writer may own the working copies and T3 data of a profile.
if (!app.requestSingleInstanceLock()) app.quit()
else
  app.whenReady().then(() => {
    health = new Diagnostics(app.getPath('userData'), app.getVersion(), __STUDIO_REPORTING__)
    process.on('uncaughtExceptionMonitor', () => health.incident('mainException'))
    app.on('render-process-gone', (_, contents, details) => {
      if (!['crashed', 'oom', 'abnormal-exit', 'launch-failed', 'integrity-failure'].includes(details.reason)) return
      const main = win && !win.isDestroyed() && contents === win.webContents
      health.incident(!main ? 'agentViewCrash' :
        details.reason === 'oom' ? 'rendererOutOfMemory' : 'rendererCrash')
    })
    app.on('child-process-gone', (_, details) => {
      if (details.reason !== 'crashed' && details.reason !== 'oom') return
      if (details.type === 'GPU' || details.type === 'Utility')
        health.incident(details.type === 'GPU' ? 'gpuCrash' : 'utilityCrash')
    })
    app.on('will-quit', () => health.close())
    packages = configurePackages(tools, app.getPath('userData'), (state) => {
      if (win && !win.isDestroyed()) win.webContents.send('texPackages', state)
    }, name => health.count(name))
    app.on('second-instance', () => {
      if (!win || win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    })
    Menu.setApplicationMenu(null)
    win = new BrowserWindow({
      width: 1580,
      height: 990,
      minWidth: 1000,
      minHeight: 620,
      icon: path.join(__dirname, 'studio.ico'),
      backgroundColor: '#f2f6f3',
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#f2f6f3', symbolColor: '#243033', height: 47 },
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    })
    host = new PaperHost(win, () => current?.project, tools, name => health.count(name))
    win.on('unresponsive', () => health.incident('rendererUnresponsive'))
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    win.webContents.on('will-redirect', (e) => e.preventDefault())
    restrictPermissions(win.webContents)
    win.on('close', (e) => {
      if (!dirty || closingRevision === changeCount || win.webContents.isCrashed()) return
      e.preventDefault()
      win.webContents.focus()
      win.webContents.send('requestClose')
    })
    win.once('ready-to-show', () => win.show())
    return win.loadFile(path.join(__dirname, 'index.html'))
  })
app.on('window-all-closed', async () => {
  await Promise.allSettled([io, live.dispose(), proposal.dispose(), host?.release(),
    Promise.race([health?.flush(), new Promise(resolve => setTimeout(resolve, 550))])])
  app.quit()
})
