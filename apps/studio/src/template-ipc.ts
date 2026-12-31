import path from 'node:path'
import fs from 'node:fs/promises'
import { dialog, type BrowserWindow } from 'electron'
import type { TemplateAction, TemplateResult } from './template-model'
import { TemplateLibrary } from './template-library'
import { packRecipe, unpackRecipe, maxPackage } from './template-package'

const filters = [{ name: 'LaTeX Studio template', extensions: ['lstemplate'] }]
export async function templateCommand(
  win: BrowserWindow,
  library: TemplateLibrary,
  action: TemplateAction,
): Promise<TemplateResult> {
  if (action.type !== 'import' && action.type !== 'export') return library.run(action)
  const chart = await fs.readFile(path.join(__dirname, 'flow.png'))
  if (action.type === 'import') {
    const choice = await dialog.showOpenDialog(win, {
      title: 'Inspect a template',
      filters,
      properties: ['openFile'],
    })
    if (choice.canceled || !choice.filePaths[0]) return {}
    const file = choice.filePaths[0]
    const stat = await fs.lstat(file)
    if (
      !stat.isFile() ||
      stat.size > maxPackage ||
      path.extname(file).toLowerCase() !== '.lstemplate'
    )
      throw Error('Choose a local .lstemplate file up to 4 MiB.')
    const handle = await fs.open(file, 'r')
    try {
      const data = Buffer.alloc(stat.size + 1)
      let total = 0
      while (total < data.length) {
        const { bytesRead } = await handle.read(data, total, data.length - total)
        if (!bytesRead) break
        total += bytesRead
      }
      if (total !== stat.size) throw Error('File changed during inspection. Select it again.')
      return { incoming: unpackRecipe(data.subarray(0, total), chart) }
    } finally {
      await handle.close()
    }
  }
  const selected = (await library.list()).find(
    (e) => e.id === action.id && e.version === action.version,
  )
  if (!selected?.ready) throw Error('Preview and save a ready version first.')
  const bytes = packRecipe(selected.recipe, chart)
  const pick = await dialog.showSaveDialog(win, {
    title: 'Share a template copy',
    defaultPath: 'Template-v' + selected.version + '.lstemplate',
    filters,
  })
  if (pick.canceled || !pick.filePath) return {}
  if (path.extname(pick.filePath).toLowerCase() !== '.lstemplate')
    throw Error('Use the .lstemplate extension.')
  try {
    await fs.writeFile(pick.filePath, bytes, { flag: 'wx' })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST')
      throw Error('Choose a new name to keep the existing package.')
    throw e
  }
  return { message: 'Saved one version to ' + pick.filePath }
}
