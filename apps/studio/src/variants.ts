import fs from 'node:fs/promises'
import path from 'node:path'
import { repoMeta, parseEntries } from './git-local.ts'
import { branchName, gitText, localFile } from './git-operations.ts'
import { readProject } from './project.ts'
import { draftSnapshot } from './snapshot.ts'
import { readHistory } from './git-reader.ts'
export type Variant = { folder: string; branch: string; base: string }
async function linked(root: string, variant: Variant) {
  const { folder, branch } = variant
  const { git, dir } = await repoMeta(root)
  const info = await readHistory(folder)
  if (!info.linked || info.prefix || !info.head || info.branch !== branchName(branch))
    throw Error('The separate draft moved or changed. Inspect it in Git.')
  const marker = (await fs.readFile(path.join(folder, '.git'), 'utf8')).trim().slice(8)
  const real = await fs.realpath(marker)
  if (
    path.relative(path.join(dir, 'worktrees'), path.dirname(real)) ||
    path.relative(folder, info.root)
  )
    throw Error('This working copy no longer belongs to this repository.')
  return { git, head: info.head }
}
export async function readVariant(root: string, v: Variant) {
  await linked(root, v)
  const { project, disk } = await readProject(v.folder)
  return draftSnapshot(v.folder, project.main, project.files, disk)
}
// Only untouched Studio drafts can be removed. Never force-remove a worktree,
// never delete a branch, and check ignored inputs and empty folders as well.
export async function retireVariant(root: string, v: Variant) {
  const { git, head } = await linked(root, v)
  const refuse = () =>
    Error('The draft has changes or extra files. Keep it and compare its saved contents first.')
  if (head !== v.base) throw refuse()
  const entries = parseEntries(await git(['ls-tree', '-rz', head]))
  const expected = new Set<string>(['.git'])
  for (const [file, record] of entries) {
    if (record.mode !== '100644') throw refuse()
    const bytes = await localFile(v.folder, file)
    if (
      !bytes ||
      (await gitText(git, ['hash-object', '--no-filters', '--stdin'], { input: bytes })) !==
        record.oid
    )
      throw refuse()
    expected.add(file)
    for (let d = path.posix.dirname(file); d !== '.'; d = path.posix.dirname(d)) expected.add(d)
  }
  async function verify(dir: string) {
    for (const item of await fs.readdir(path.join(v.folder, dir), { withFileTypes: true })) {
      const file = dir ? dir + '/' + item.name : item.name
      if (!expected.delete(file) || item.isSymbolicLink()) throw refuse()
      if (item.isDirectory()) await verify(file)
    }
  }
  await verify('')
  if (expected.size || (await linked(root, v)).head !== head) throw refuse()
  await git(['worktree', 'remove', '--', v.folder])
}
