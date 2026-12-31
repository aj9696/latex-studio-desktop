import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import type { Snapshot } from './bridge'

export function fileGeneration(bytes?: Buffer) {
  return bytes ? createHash('sha256').update(bytes).digest('hex') : ''
}

// The renderer can request the native prompt, never supply its decision. Use
// the exact encrypted store, not the count (old entries rotate out at twelve).
export async function clearFileCheckpoints(
  file: string,
  root: string,
  generation: string,
  decrypt: (bytes: Buffer) => string,
  choose: (options: Electron.MessageBoxSyncOptions) => number,
) {
  const stale = () => Error('File checkpoints changed. Review the updated list.')
  if (!generation) throw stale()
  const original = await fs.readFile(file)
  if (fileGeneration(original) !== generation) throw stale()
  const entries: Snapshot[] = JSON.parse(decrypt(original))
  if (!Array.isArray(entries) || !entries.length || entries.length > 12) throw stale()
  const counts = new Map<string, number>()
  for (const { file: name } of entries) {
    if (typeof name !== 'string' || !name || /[\x00-\x1f]/.test(name)) throw stale()
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  const count = entries.length
  const files = Array.from(counts, ([name, n]) => (n > 1 ? name + ' × ' + n : name)).join('\n')
  const answer = choose({
    type: 'warning',
    title: 'File checkpoints',
    message:
      'Permanently delete ' + count + (count === 1 ? ' file checkpoint?' : ' file checkpoints?'),
    detail: [
      root,
      files,
      'This cannot be undone. Rewind links that use these checkpoints will stop working.',
      'Your files, unsaved edits, project checkpoints, chats and Git history will stay intact.',
    ].join('\n\n'),
    buttons: ['Keep', 'Delete file checkpoints'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  })
  // All Studio history writes and project switches share the same queue. Also
  // detect replacement by another process while the native prompt was open.
  if (!(await fs.readFile(file)).equals(original)) throw stale()
  if (answer !== 1) return false
  await fs.unlink(file)
  return true
}
