import { fromEditor, restrictPermissions } from '../src/renderer-security'
import {
  app,
  BrowserWindow,
  ipcMain,
  safeStorage,
  WebContentsView,
  shell,
  dialog,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron'
import { basename, join } from 'node:path'
import { watch, type FSWatcher } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { paperHome, preparePreference, previousCodexCopy } from './agent-startup'
import type {
  Project,
  Files,
  PaperState,
  PaperRect,
  PaperFocus,
  ProjectMemory,
  Request,
} from '../src/bridge'
import { ContextEngine, PaperChannel } from './agent-context'
import { ProjectMemoryStore } from './project-memory-store'
import { PaperStage } from './staging'
import { Runtime } from './runtime'
type WindowState = {
  runtime: Runtime
  status: PaperState['status']
  message?: string
  view?: WebContentsView
}
type Event = IpcMainEvent | IpcMainInvokeEvent
export class PaperHost {
  private readonly store = join(app.getPath('userData'), 'writing-copies')
  readonly stage = new PaperStage(this.store)
  private readonly context: ContextEngine
  private readonly windows = new Map<string, WindowState>()
  private preparing?: { root: string; activate: () => void; expiry: NodeJS.Timeout }
  private epoch = 0
  private watcher?: FSWatcher
  private current?: string
  private rect?: PaperRect
  private closing = false
  constructor(
    private win: BrowserWindow,
    private getProject: () => Project | undefined,
    private tools: string,
    private count?: (name: 'agentEdit' | 'agentRejected') => void,
  ) {
    this.context = new ContextEngine(
      this.stage,
      tools,
      (id) => {
        if (!this.closing && !win.isDestroyed() && getProject()?.id === id)
          win.webContents.send('paper.changed', id, true)
      },
      (project, rev, page, image) => this.page(project, rev, page, image),
    )
    const check = (event: Event, id: string) => {
      const p = getProject()
      if (
        win.isDestroyed() ||
        this.closing ||
        !p ||
        p.id !== id ||
        !fromEditor(win, event)
      )
        throw Error('This paper is no longer open.')
      return p
    }
    const memories = new ProjectMemoryStore(app.getPath('userData'), safeStorage)
    ipcMain.handle('paper.preparePreference', async (event, id: string, enabled?: boolean) => {
      const project = check(event, id)
      if (enabled !== undefined && typeof enabled !== 'boolean') throw Error('Invalid option.')
      if (enabled === false) this.stopPreparing()
      const result = await preparePreference(app.getPath('userData'), project, enabled)
      check(event, id)
      return result
    })
    ipcMain.handle('paper.prepare', async (event, id: string) => {
      const project = check(event, id)
      if (this.current || this.preparing) return
      const epoch = this.epoch
      const root = await previousCodexCopy(app.getPath('userData'), this.store, project)
      check(event, id)
      if (!root || this.epoch !== epoch || this.current || this.preparing || this.windows.has(root))
        return
      // Do not mirror, recover drafts, attach a watcher or mount a client here.
      // Only an explicit Agent activation may do those things.
      this.start(root, true)
    })
    ipcMain.handle('paper.memory', async (event, id: string) => {
      const result = await memories.load(check(event, id))
      check(event, id)
      return result
    })
    ipcMain.handle(
      'paper.memory.save',
      async (event, id: string, expected: ProjectMemory, next: ProjectMemory) => {
        const current = () => check(event, id)
        const memory = await memories.save(current(), expected, next, current)
        current()
        this.context.updateMemory(id, memory)
        return memory
      },
    )
    const snapshot = (
      event: Event,
      id: string,
      files: Files,
      main: string,
      figureEdits?: Files,
    ) => {
      const project = check(event, id)
      const names = Object.keys(project.files)
      if (
        !Object.hasOwn(project.files, main) ||
        Object.keys(files).length !== names.length ||
        names.some((n) => !Object.hasOwn(files, n) || typeof files[n] !== 'string')
      )
        throw Error('The open source files changed. Refresh the draft.')
      return { ...project, main, figureEdits }
    }
    ipcMain.handle(
      'paper.sync',
      async (
        event,
        id: string,
        files: Files,
        main: string,
        focus?: PaperFocus,
        figures?: Files,
      ): Promise<PaperState> => {
        const p = snapshot(event, id, files, main, figures)
        const stage = await this.stage.sync(p, files)
        const { root, token, changes, unsupported, conflicts } = stage
        check(event, id)
        const memory = await memories.load(p).catch((error) => {
          check(event, id)
          this.context.update()
          throw error
        })
        check(event, id)
        this.context.update(focus ? { project: p, files, focus, stage, memory } : undefined)
        if (this.current !== root || !this.watcher) this.observe(root)
        this.current = root
        const surface = this.windows.get(root) ?? this.start(root)
        if (this.preparing?.root === root) this.stopPreparing(true)
        this.layout()
        return {
          status: surface.status,
          verification: this.context.verification(),
          message: surface.message,
          token,
          changes,
          figures: stage.figures,
          conflictSources: stage.conflictSources,
          recovery: stage.recovery,
          hasBackups: stage.hasBackups,
          unsupported,
          conflicts,
        }
      },
    )
    ipcMain.handle(
      'paper.accept',
      async (event, id: string, files: Files, main: string, token: string, figures?: Files) => {
        const changes = await this.stage.accept(
          snapshot(event, id, files, main, figures),
          files,
          token,
        )
        check(event, id)
        return changes
      },
    )
    ipcMain.handle(
      'paper.reject',
      (event, id: string, files: Files, main: string, token: string, figures?: Files) =>
        this.stage.reject(snapshot(event, id, files, main, figures), files, token),
    )
    ipcMain.handle(
      'paper.keepDraft',
      async (event, id: string, files: Files, main: string, token: string, figures?: Files) => {
        const project = snapshot(event, id, files, main, figures)
        await this.stage.keepDraft(project, files, token)
        check(event, id)
        this.win.webContents.send('paper.changed', id, true)
      },
    )
    ipcMain.handle('paper.revealBackup', async (event, id: string) => {
      const folder = await this.stage.recoveryFolder(check(event, id))
      check(event, id)
      // The renderer supplies only the project ID, never a file or directory path.
      const error = await shell.openPath(folder)
      if (error) throw Error('Could not open the backup folder.')
    })
    ipcMain.handle('paper.retry', async (event, id: string) => {
      check(event, id)
      const root = this.current
      if (!root) return
      const old = this.windows.get(root)
      if (!old || old.status !== 'error') return
      await this.dispose(old)
      check(event, id)
      if (this.current === root && this.windows.get(root) === old) this.start(root)
    })
    ipcMain.on('paper.bounds', (event, id: string, rect: PaperRect | null, focus: boolean) => {
      try {
        check(event, id)
      } catch {
        return
      }
      this.rect =
        rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ? rect : undefined
      this.layout(focus)
    })
    win.on('resize', () => this.layout())
    win.webContents.on('did-start-navigation', (_e, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) this.detach()
    })
    win.on('closed', () => {
      void this.release()
    })
  }
  private page(project: string, revision: number, page: number, image: boolean) {
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      if (this.closing || this.win.isDestroyed() || this.getProject()?.id !== project)
        return reject(Error('Paper closed.'))
      const key = randomUUID(),
        channel = 'paper.page.' + key
      const cleanup = () => {
        clearTimeout(timer)
        ipcMain.removeListener(channel, receive)
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(Error('Page unavailable. Check the PDF pane.'))
      }, 5000)
      const receive = (event: IpcMainEvent, reply: Record<string, unknown> | null) => {
        if (
          !fromEditor(this.win, event)
        )
          return
        cleanup()
        if (
          !reply ||
          reply.page !== page ||
          this.getProject()?.id !== project ||
          (!image && reply.dataUrl)
        )
          return reject(
            Error('The PDF changed or the page is unavailable. Retry after it renders.'),
          )
        resolve(reply)
      }
      ipcMain.on(channel, receive)
      this.win.webContents.send('paper.inspect', key, project, revision, page, image)
    })
  }
  private stopPreparing(attach = false) {
    this.epoch++
    const pending = this.preparing
    if (!pending) return
    this.preparing = undefined
    clearTimeout(pending.expiry)
    if (!attach) {
      const surface = this.windows.get(pending.root)
      this.windows.delete(pending.root)
      if (surface) void this.dispose(surface)
    }
    pending.activate()
  }
  private start(root: string, warmOnly = false) {
    const home = paperHome(app.getPath('userData'), root)
    const context = basename(home)
    const surface: WindowState = {
      status: 'starting',
      runtime: new Runtime(
        join(this.tools, 't3-server', 'node.exe'),
        home,
        root,
        new PaperChannel(
          async (request, connected) => {
            const answer = await this.context.query(root, request, connected)
            if (request.tool === 'latex_edit' && answer)
              this.count?.('changed' in answer && answer.changed === true ? 'agentEdit' : 'agentRejected')
            return answer
          },
          (connected) => this.context.previewStatus(root, connected),
        ),
      ),
    }
    this.windows.set(root, surface)
    const attach = warmOnly && new Promise<void>((activate) => {
      this.preparing = {
        root,
        activate,
        expiry: setTimeout(() => this.stopPreparing(), 4 * 60 * 1000),
      }
    })
    const fail = () => {
      if (this.closing || this.windows.get(root) !== surface) return
      if (this.preparing?.root === root) return this.stopPreparing()
      surface.status = 'error'
      surface.message = 'Studio lost its connection to the agent. Your paper is still open.'
      if (!this.win.isDestroyed()) surface.view?.setVisible(false)
    }
    void surface.runtime
      .start(fail, warmOnly)
      .then(async (url) => {
        if (attach) await attach
        if (this.closing || this.win.isDestroyed() || this.windows.get(root) !== surface) return
        const origin = new URL(url).origin
        // Never expose Studio's preload/IPC or the author's actual folder to the client.
        const view = (surface.view = new WebContentsView({
          webPreferences: {
            // Chromium creates deeply nested LevelDB and cache files. Keep
            // the old origin intact for ordinary profiles and shorten only
            // the client directory when a long Windows profile needs room.
            partition:
              'persist:paper-' +
              (app.getPath('userData').length > 78 ? context.slice(0, 32) : context),
            sandbox: true,
            nodeIntegration: false,
            contextIsolation: true,
            webSecurity: true,
            backgroundThrottling: true,
            spellcheck: true,
          },
        }))
        const web = view.webContents
        restrictPermissions(web, origin)
        view.setVisible(false)
        this.win.contentView.addChildView(view)
        const external = async (href: string) => {
          let target: URL
          try {
            target = new URL(href)
          } catch {
            return
          }
          if (
            target.origin === origin ||
            this.win.isDestroyed() ||
            target.protocol !== 'https:' ||
            target.username ||
            target.password
          )
            return
          const answer = await dialog.showMessageBox(this.win, {
            message: 'Open this link in your browser?',
            detail: target.origin,
            buttons: ['Open link', 'Cancel'],
            defaultId: 1,
            cancelId: 1,
          })
          if (answer.response === 0) await shell.openExternal(target.href).catch(() => {})
        }
        web.setWindowOpenHandler(({ url }) => {
          void external(url)
          return { action: 'deny' }
        })
        web.on('will-navigate', (e, href) => {
          if (!href.startsWith(origin + '/')) {
            e.preventDefault()
            void external(href)
          }
        })
        web.on('will-frame-navigate', (details) => {
          if (!details.isMainFrame && !details.url.startsWith(origin + '/')) details.preventDefault()
        })
        web.on('will-redirect', (e, href) => {
          if (!href.startsWith(origin + '/')) e.preventDefault()
        })
        web.on('render-process-gone', fail)
        // T3's welcome screen can extend below the bottom of a narrow dock.
        // Keep the native action row reachable without choosing an agent,
        // importing other projects, or changing the user's preferences.
        web.on('dom-ready', () => {
          if (!web.getURL().startsWith(origin + '/')) return
          void web
            .insertCSS(
              `
          main[aria-label="Welcome"] .scrollbar-gutter-both > .mx-auto {
            padding-top: 1.25rem !important;
          }
          @media (max-height: 700px) {
            main[aria-label="Welcome"] .scrollbar-gutter-both > .mx-auto {
              padding: 12px 16px !important;
            }
            main[aria-label="Welcome"] h1 { font-size: 18px; line-height: 1.25; }
            main[aria-label="Welcome"] .mt-10 { margin-top: 12px; }
            main[aria-label="Welcome"] section.py-4 { padding-block: 8px; }
            main[aria-label="Welcome"] .mt-6 { margin-top: 10px; }
            main[aria-label="Welcome"] .pt-12.mt-auto { padding-top: 8px; }
          }
          main[aria-label="Welcome"] .scrollbar-gutter-both > .mx-auto > .mt-6.flex-wrap.justify-between:has(> .flex > button.bg-primary) {
            position: sticky;
            bottom: 0;
            z-index: 1;
            background: var(--background, Canvas);
            border-top: 1px solid var(--border, ButtonBorder);
            padding: 12px 0;
          }
          `,
            )
            .catch(() => {})
        })
        await web.loadURL(url)
        if (
          this.closing ||
          this.win.isDestroyed() ||
          web.isDestroyed() ||
          surface.status === 'error'
        )
          return
        surface.status = 'ready'
        this.layout()
      })
      .catch(fail)
    return surface
  }
  private layout(focus = false) {
    if (this.win.isDestroyed() || this.closing) return
    const rect = this.rect,
      scale = this.win.webContents.getZoomFactor()
    const [width, height] = this.win.getContentSize()
    for (const [root, state] of this.windows) {
      const view = state.view
      if (!view || view.webContents.isDestroyed()) continue
      if (root !== this.current || !rect || state.status !== 'ready') {
        view.setVisible(false)
        continue
      }
      const x = Math.max(0, Math.round(rect.x * scale)),
        y = Math.max(0, Math.round(rect.y * scale))
      const w = Math.min(width - x, Math.round(rect.width * scale)),
        h = Math.min(height - y, Math.round(rect.height * scale))
      if (w < 100 || h < 60) {
        view.setVisible(false)
        continue
      }
      const old = view.getBounds()
      if (old.x !== x || old.y !== y || old.width !== w || old.height !== h)
        view.setBounds({ x, y, width: w, height: h })
      if (!view.getVisible()) view.setVisible(true)
      if (focus && !view.webContents.isFocused()) view.webContents.focus()
    }
  }
  // Editors and T3 often replace files atomically. Watch the directory, and
  // treat events only as invalidations. Only the checked snapshot is trusted.
  private observe(root: string) {
    this.watcher?.close()
    this.watcher = undefined
    try {
      const watcher = watch(root, { recursive: true, persistent: false }, (_event, file) => {
        if (this.closing || this.win.isDestroyed() || this.current !== root) return
        if (file && !/\.(tex|ltx|sty|cls|bib|bst|tikz|pdf|png|jpe?g)$/i.test(file)) return
        const project = this.getProject()
        if (project) this.win.webContents.send('paper.changed', project.id)
      })
      this.watcher = watcher
      watcher.on('error', () => {
        if (this.watcher === watcher) this.watcher = undefined
        watcher.close()
      })
    } catch {
      /* the periodic refresh below the view covers unavailable watchers */
    }
  }
  takeTrial(project: Project, request: Request) {
    return this.context.takeTrial(project, request)
  }
  detach() {
    this.stopPreparing()
    this.context.update()
    this.watcher?.close()
    this.watcher = undefined
    this.current = undefined
    this.rect = undefined
    this.layout()
  }
  private async dispose(state: WindowState) {
    const view = state.view
    state.view = undefined
    if (view && !view.webContents.isDestroyed()) {
      if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view)
      view.webContents.close()
    }
    await state.runtime.stop()
  }
  private stopped?: Promise<void>
  release() {
    this.context.update()
    if (!this.stopped) {
      this.closing = true
      this.stopPreparing(true)
      this.watcher?.close()
      this.watcher = undefined
      this.stopped = Promise.allSettled(
        [...this.windows.values()].map((s) => this.dispose(s)),
      ).then(() => this.windows.clear())
    }
    return this.stopped
  }
}
