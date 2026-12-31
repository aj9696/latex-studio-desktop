import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { lstat, readFile, realpath, unlink, writeFile } from 'node:fs/promises'
import type { Project } from '../src/bridge'
import { projectIdentity } from './project-memory-store.ts'
import { workingCopyLocation } from './staging.ts'

type Folder = Pick<Project, 'root'>
export const paperHome = (profile: string, root: string) =>
  join(profile, 't3', createHash('sha256').update(root).digest('hex'))

async function existing(file: string, directory = false, limit = Infinity) {
  const stat = await lstat(file)
  if (
    stat.isSymbolicLink() ||
    (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1 || stat.size > limit) ||
    (await realpath(file)) !== file
  ) throw Error('Invalid session path.')
}

async function smallText(file: string, limit: number) {
  await existing(file, false, limit)
  return readFile(file, 'utf8')
}

// The copy disclosure's localStorage key is a layout hint. Only an explicit
// choice for this folder identity and a previously used Codex qualify here.
export async function preparePreference(profile: string, project: Folder, value?: boolean) {
  const file = join(profile, 'prepare-codex-' + (await projectIdentity(project.root)))
  if (value === true) {
    await writeFile(file, 'enabled', { flag: 'wx', mode: 0o600 }).catch((e) => {
      if (e.code !== 'EEXIST') throw e
    })
  } else if (value === false) {
    await unlink(file).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    return false
  }
  return (await smallText(file, 7).catch(() => '')) === 'enabled'
}

// Recovery can dispatch unread steers or delegated results after a run ends.
// Query only recovery state and return a boolean, never a prompt or credential.
async function idle(file: string) {
  await existing(file)
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return !db.prepare(`
      SELECT 1 WHERE EXISTS (SELECT 1 FROM scheduled_tasks WHERE enabled != 0)
        OR EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox WHERE status IN ('pending', 'running'))
        OR EXISTS (SELECT 1 FROM orchestration_v2_projection_runs
          WHERE completed_at IS NULL OR json_type(payload_json, '$.delegatedCompletion.delivery') = 'object')
        OR EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_turns WHERE completed_at IS NULL)
        OR EXISTS (SELECT 1 FROM orchestration_v2_projection_runtime_requests WHERE status = 'pending')
        OR EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items
          WHERE status IN ('pending', 'running', 'waiting')
            AND type IN ('user_message', 'command_execution', 'dynamic_tool', 'subagent'))
        OR EXISTS (SELECT 1 FROM orchestration_v2_projection_subagents
          WHERE origin = 'app_owned' AND (json_extract(payload_json, '$.result') IS NULL
            OR json_extract(payload_json, '$.completionDelivery.state') IN ('pending', 'claimed')))
        OR EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_threads
          WHERE json_array_length(payload_json, '$.pendingBackgroundTasks') > 0)
    `).get()
  } finally {
    db.close()
  }
}

type Settings = {
  defaultModelSelection?: { instanceId: string } | null
  providerInstances?: { codex?: { enabled?: boolean; driver?: string } }
  projectSettingsOverrides?: Record<string, Settings>
}
function allowsCodex(settings: Settings) {
  const instance = settings.providerInstances?.codex
  return (
    (!settings.defaultModelSelection || settings.defaultModelSelection.instanceId === 'codex') &&
    (!instance?.driver || instance.driver === 'codex') && instance?.enabled !== false
  )
}

export async function previousCodexCopy(profile: string, store: string, project: Folder) {
  try {
    if (!(await preparePreference(profile, project))) return
    const { root, manifest } = await workingCopyLocation(store, project)
    const home = paperHome(profile, root)
    const data = join(home, 'userdata')
    await existing(root, true)
    await existing(manifest)
    await existing(data, true)
    if ((await smallText(join(home, 'studio-last-driver'), 32)).trim() !== 'codex') return
    const text = await smallText(join(data, 'settings.json'), 1024 * 1024).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return '{}'
    })
    const settings: Settings = JSON.parse(text)
    if (
      !allowsCodex(settings) ||
      !Object.values(settings.projectSettingsOverrides ?? {}).every(allowsCodex)
    ) return
    if (await idle(join(data, 'statev2.sqlite'))) return root
  } catch {
    // A missing, locked, replaced or unfamiliar profile takes the ordinary path.
  }
}
