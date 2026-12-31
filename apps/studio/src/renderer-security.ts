import { ipcMain, type BrowserWindow, type WebContents } from 'electron'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const editorPage = pathToFileURL(path.join(__dirname, 'index.html')).href

export function fromEditor(
  win: BrowserWindow | undefined,
  event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent,
) {
  return !!win && !win.isDestroyed() && event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame && event.senderFrame.url === editorPage
}

// Registration precedes creation of the window. Resolve the current editor on
// each call. The embedded agent and subframes never own the editor's bridge.
export function editorChannels(window: () => BrowserWindow | undefined) {
  return {
    handle(channel: string, listener: Parameters<typeof ipcMain.handle>[1]) {
      ipcMain.handle(channel, (event, ...args) => {
        if (!fromEditor(window(), event)) throw Error('Unknown window.')
        return listener(event, ...args)
      })
    },
    on(channel: string, listener: Parameters<typeof ipcMain.on>[1]) {
      ipcMain.on(channel, (event, ...args) => {
        if (fromEditor(window(), event)) listener(event, ...args)
      })
    },
  }
}

// Both the editor and each persistent agent partition need their own policy.
// Permit deliberate copy operations. Ordinary OS paste does not require reads.
export function restrictPermissions(web: WebContents, origin?: string) {
  const allowed = (sender: WebContents | null, permission: string,
    frame: { isMainFrame: boolean; requestingUrl?: string }) =>
    sender === web && !web.isDestroyed() && frame.isMainFrame &&
    permission === 'clipboard-sanitized-write' && web.isFocused() &&
    (origin ? frame.requestingUrl?.startsWith(origin + '/') === true : frame.requestingUrl === editorPage)
  web.session.setPermissionCheckHandler((sender, permission, _origin, details) =>
    allowed(sender, permission, details))
  web.session.setPermissionRequestHandler((sender, permission, respond, details) =>
    respond(allowed(sender, permission, details)))
}
