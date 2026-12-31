import { contextBridge, ipcRenderer } from 'electron'
import type { Studio } from './bridge'
const api: Studio = {
  diagnostics: action => ipcRenderer.invoke('diagnostics', action),
  signal: (name, elapsed) => ipcRenderer.send('diagnosticSignal', name, elapsed),
  texPackages: (enabled) => ipcRenderer.invoke('texPackages', enabled),
  onPackages: (fn) => {
    const changed = (_: Electron.IpcRendererEvent, state: import('./bridge').PackageState) => fn(state)
    ipcRenderer.on('texPackages', changed)
    return () => { ipcRenderer.removeListener('texPackages', changed) }
  },
  gitCommand: (id, action) => ipcRenderer.invoke('gitCommand', id, action),
  freeze: (id, input) => ipcRenderer.invoke('freeze', id, input),
  renderFrozen: (id, token) => ipcRenderer.invoke('renderFrozen', id, token),
  checkpoints: (id, action) => ipcRenderer.invoke('checkpoints', id, action),
  recover: (id, input) => ipcRenderer.invoke('recover', id, input),
  revisions: (id, query) => ipcRenderer.invoke('revisions', id, query),
  revisionLabels: (id, commit, label) => ipcRenderer.invoke('revisionLabels', id, commit, label),
  pins: (id, action) => ipcRenderer.invoke('pins', id, action),
  commonRevision: (id, left, right) => ipcRenderer.invoke('commonRevision', id, left, right),
  revisionTree: (id, commit) => ipcRenderer.invoke('revisionTree', id, commit),
  revisionFile: (id, commit, file) => ipcRenderer.invoke('revisionFile', id, commit, file),
  rememberPosition: (id, position) => ipcRenderer.send('rememberPosition', id, position),
  asset: (id, name, version) => ipcRenderer.invoke('asset', id, name, version),
  onInspectPdf: (handler) => {
    const inspect = async (
      _event: Electron.IpcRendererEvent,
      key: string,
      id: string,
      revision: number,
      page: number,
      image: boolean,
    ) => {
      if (!/^[0-9a-f-]{36}$/.test(key)) return
      try {
        ipcRenderer.send('paper.page.' + key, await handler(id, revision, page, image))
      } catch {
        ipcRenderer.send('paper.page.' + key, null)
      }
    }
    ipcRenderer.on('paper.inspect', inspect)
    return () => {
      ipcRenderer.removeListener('paper.inspect', inspect)
    }
  },
  onPaperChanged: (fn) => {
    const changed = (_event: Electron.IpcRendererEvent, id: string, published?: boolean) =>
      fn(id, published === true)
    ipcRenderer.on('paper.changed', changed)
    return () => {
      ipcRenderer.removeListener('paper.changed', changed)
    }
  },
  projectMemory: (id) => ipcRenderer.invoke('paper.memory', id),
  paperPreparePreference: (id, enabled) => ipcRenderer.invoke('paper.preparePreference', id, enabled),
  paperPrepare: (id) => ipcRenderer.invoke('paper.prepare', id),
  saveProjectMemory: (id, expected, next) =>
    ipcRenderer.invoke('paper.memory.save', id, expected, next),
  paperSync: (id, files, main, focus, figures) =>
    ipcRenderer.invoke('paper.sync', id, files, main, focus, figures),
  paperAccept: (id, files, main, token, figures) =>
    ipcRenderer.invoke('paper.accept', id, files, main, token, figures),
  paperReject: (id, files, main, token, figures) =>
    ipcRenderer.invoke('paper.reject', id, files, main, token, figures),
  keepPaperDraft: (id, files, main, token, figures) =>
    ipcRenderer.invoke('paper.keepDraft', id, files, main, token, figures),
  revealPaperBackup: (id) => ipcRenderer.invoke('paper.revealBackup', id),
  paperRetry: (id) => ipcRenderer.invoke('paper.retry', id),
  paperBounds: (id, rect, focus) => ipcRenderer.send('paper.bounds', id, rect, focus),
  versions: (id, entry) => ipcRenderer.invoke('versions', id, entry),
  clearFileCheckpoints: (id, generation) =>
    ipcRenderer.invoke('clearFileCheckpoints', id, generation),
  progress: (callback) => {
    ipcRenderer.on('previewProgress', (_, id, rev, data) => callback(id, rev, data))
  },
  anticipate: (id, file, offset) => ipcRenderer.send('anticipate', id, file, offset),
  cancelBuild: () => ipcRenderer.send('cancelBuild'),
  sample: () => ipcRenderer.invoke('sample'),
  open: (revision) => ipcRenderer.invoke('open', revision),
  projectLocation: (browse) => ipcRenderer.invoke('projectLocation', browse),
  newProject: (name, parent, starter, revision) =>
    ipcRenderer.invoke('newProject', name, parent, starter, revision),
  template: (action) => ipcRenderer.invoke('template', action),
  brand: (id, value) => ipcRenderer.invoke('brand', id, value),
  leaveRevision: (id) => ipcRenderer.invoke('leaveRevision', id),
  onRequestClose: (callback) => ipcRenderer.on('requestClose', () => callback()),
  finishClose: (id, revision) => ipcRenderer.send('finishClose', id, revision),
  save: (id, files, figures) => ipcRenderer.invoke('save', id, files, figures),
  create: (id, folder, file) => ipcRenderer.invoke('create', id, folder, file),
  createFolder: (id, parent, name) => ipcRenderer.invoke('createFolder', id, parent, name),
  exportPdf: (id, bytes, main, version) => ipcRenderer.invoke('export', id, bytes, main, version),
  build: (q) => ipcRenderer.invoke('build', q),
  suggest: (q) => ipcRenderer.invoke('suggest', q),
  theme: (night) => ipcRenderer.send('theme', night),
  dirty: (value) => ipcRenderer.send('dirty', value),
}
contextBridge.exposeInMainWorld('studio', api)
