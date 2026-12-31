import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { safeStorage } from 'electron'
import { defaultBrand, validatedBrand, type Brand } from './brand.ts'

export async function brandProfile(
  base: string,
  protect: typeof safeStorage,
  project: string,
  value?: Brand,
) {
  if (!protect.isEncryptionAvailable())
    throw Error('Windows encryption is unavailable. Your profile remains closed.')
  const key = createHash('sha256').update(project).digest('hex')
  const file = path.join(base, 'brand-' + key + '.dpapi')
  if (value === undefined) {
    const stat = await fs.lstat(file).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (!stat) return defaultBrand()
    if (!stat.isFile() || stat.size > 32768) throw Error('Invalid brand profile.')
    return validatedBrand(JSON.parse(protect.decryptString(await fs.readFile(file))))
  }
  const profile = validatedBrand(value)
  const tmp = file + '.' + randomUUID() + '.tmp'
  const data = protect.encryptString(JSON.stringify(profile))
  try {
    await fs.writeFile(tmp, data, { flag: 'wx', flush: true })
    await fs.rename(tmp, file)
  } finally {
    await fs.unlink(tmp).catch(() => {})
  }
  return profile
}
