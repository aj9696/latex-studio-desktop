import { app, dialog, safeStorage, shell, type BrowserWindow } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { branchName, runner } from './git-operations'
import { HostReview } from './host-review'
import { readHost } from './host-review-http'
import { startRepo, inspectLocal, commitLocal, keepFolder, digest, reviewFile } from './git-local'
import { folderNote } from './folder-note'
import {
  profileKey,
  transferNotes,
  validateProfile,
  cloneProject,
  checkRemote,
  publish,
  separateDraft,
  type GitProfile,
  type Exchange,
} from './git-remote'
import type { GitAction, GitResult } from './git-actions'
import type { Project } from './bridge'
import { invalidProjectName } from './file-actions'
import { planSync, resolveSync, applySync, type Prepared } from './git-sync'
import { renderCapture } from './snapshot'
import type { CheckpointStore } from './checkpoint-store'
import { readVariant, retireVariant, type Variant } from './variants'
type UpdateSession = {
  disk: Project['files']
  store: () => CheckpointStore
  tools: string
  assertClean: () => void
}

const hostReview = new HostReview()
type ProjectSettings = {
  profile?: GitProfile
  exchange?: Exchange
  profiles?: GitProfile[]
  variants?: Variant[]
}
function settingsFile(p: Project) {
  return path.join(app.getPath('userData'), 'git-' + digest(p.root) + '.dpapi')
}
async function load(p: Project): Promise<ProjectSettings> {
  const file = await fs.readFile(settingsFile(p)).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (!file) return {}
  const stored = JSON.parse(safeStorage.decryptString(file)) as ProjectSettings
  if (stored.profile) validateProfile(stored.profile)
  for (const profile of stored.profiles ?? []) validateProfile(profile)
  return stored
}
async function save(p: Project, data: ProjectSettings) {
  const file = settingsFile(p),
    tmp = file + '-' + randomUUID()
  try {
    await fs.writeFile(tmp, safeStorage.encryptString(JSON.stringify(data)), { flag: 'wx' })
    await fs.rename(tmp, file)
  } finally {
    await fs.unlink(tmp).catch(() => {})
  }
}
const describe = (p?: GitProfile) =>
  p
    ? [
        p.label,
        p.author.name + ' <' + p.author.email + '>',
        p.url || 'Local only',
        p.url ? 'Branch ' + p.branch : '',
        p.url ? 'Access · ' + (p.account || 'default') + ' (unverified)' : '',
      ]
        .filter(Boolean)
        .join('\n')
    : 'No saved profile'

let approved: { id: string; range: Exchange; plan?: Prepared; verified?: string } | undefined
export async function gitCommand(
  win: BrowserWindow,
  project: Project,
  q: GitAction,
  session: UpdateSession,
): Promise<GitResult> {
  const { root, id } = project
  if (q.kind === 'diff') return { diff: await reviewFile(project, q.token, q.file) }
  const confirm = (message: string, detail: string, label: string) =>
    dialog.showMessageBoxSync(win, {
      message,
      detail,
      buttons: [label, 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    }) === 0
  const settings = await load(project)
  const { profile, exchange } = settings
  const profiles = settings.profiles ?? (profile ? [profile] : [])
  const variants = settings.variants ?? []
  if (q.kind === 'inspect') {
    const state = await inspectLocal(project)
    const notes = state.branch && !state.initial ? await transferNotes(await runner(root)) : []
    return { state, profile, exchange, profiles, variants, notes }
  }
  const cancel = { notice: 'Canceled. No changes made.' }
  if (q.kind === 'init') {
    const state = await inspectLocal(project)
    if (
      !state.initial ||
      !confirm(
        'Start local history?',
        root +
          '\n\nLocal exclusions\n' +
          state.ignore.join(' · ') +
          '\n\nNo files will be committed. Existing ignore rules stay in place.',
        'Start history',
      )
    )
      return cancel
    await startRepo(project)
    return { notice: 'Local history started.' }
  }
  if (q.kind === 'folder') {
    if (
      !confirm(
        'Create ' + q.folder + '/README.md?',
        folderNote + '\nReview the new file before committing.',
        'Create file',
      )
    )
      return cancel
    await keepFolder(project, q.folder)
    const created = q.folder + '/README.md'
    project.files[created] = folderNote
    return { created, notice: 'README added. Include it in the next commit to keep this folder.' }
  }
  if (q.kind === 'commit') {
    const { who, message, files } = q.input
    const state = await inspectLocal(project)
    if (state.token !== q.input.token || state.warning)
      throw Error('Files changed. Refresh changes and review again.')
    if (
      !confirm(
        'Commit locally to ' + state.branch + '?',
        root +
          '\n' +
          who.name +
          ' <' +
          who.email +
          '>\n\n' +
          message +
          '\n\n' +
          (state.staged ? 'Staged' : 'Saved') +
          ' files · ' +
          files.length +
          '\n' +
          files.join('\n') +
          '\n\nNo upload. Unsaved text is excluded.',
        'Commit locally',
      )
    )
      return cancel
    const sha = await commitLocal(project, q.input)
    approved = undefined
    return { notice: 'Committed ' + sha.slice(0, 8) + ' locally.' }
  }
  if (q.kind === 'profile') {
    validateProfile(q.profile)
    const incoming = q.profile
    const next: GitProfile = {
      label: incoming.label,
      author: { name: incoming.author.name, email: incoming.author.email },
      branch: incoming.branch,
      url: incoming.url,
      account: incoming.account,
    }
    const replaced = profiles.find((p) => p.label === next.label)
    const rest = profiles.filter((p) => p.label !== next.label)
    if (rest.length >= 20) throw Error('Forget an unused profile first.')
    if (
      !confirm(
        'Save this project profile?',
        describe(profile) +
          (replaced ? '\n\nReplace saved profile\n' + describe(replaced) : '') +
          '\n\nUse profile\n' +
          describe(next) +
          '\n\nNo connection or global identity change.',
        'Save profile',
      )
    )
      return cancel
    await save(project, { variants, profiles: [next, ...rest], profile: next })
    approved = undefined
    return { notice: 'Profile saved for this project only.' }
  }
  if (q.kind === 'forget') {
    if (
      !confirm(
        'Forget this profile?',
        describe(profile) + '\nSystem credentials and Git remotes will remain.',
        'Forget',
      )
    )
      return cancel
    await save(project, { variants, profiles: profiles.filter((p) => p.label !== profile?.label) })
    approved = undefined
    return { notice: 'Project profile removed.' }
  }
  if (q.kind === 'variantView' || q.kind === 'variantRemove') {
    const selected = variants.find((v) => v.branch === q.branch)
    if (!selected) throw Error('Separate draft unavailable.')
    const info = selected.branch + ' · ' + selected.base + '\n' + selected.folder
    if (q.kind === 'variantView') {
      if (
        !confirm(
          'Compare saved draft inputs?',
          info +
            '\n\nStudio saves a private checkpoint from this folder. Unsaved text in other windows is unavailable.',
          'Compare saved files',
        )
      )
        return cancel
      const point = await session
        .store()
        .save(
          await readVariant(root, selected),
          ('Separate draft · ' + selected.branch).slice(0, 100),
        )
      return { point }
    }
    if (
      !confirm(
        'Remove this untouched working copy?',
        info +
          '\n\nSave and close the draft in all windows first. Studio checks for changes and extra files. The branch stays in Git.',
        'Remove working copy',
      )
    )
      return cancel
    await retireVariant(root, selected)
    await save(project, { ...settings, variants: variants.filter((v) => v !== selected) })
    return { notice: 'Working copy removed. Branch retained.' }
  }
  if (q.kind === 'clone' || q.kind === 'variant') {
    const issue = invalidProjectName(q.name)
    if (issue) throw Error(issue)
    const select = await dialog.showOpenDialog(win, {
      title: 'Choose a parent for a new folder',
      properties: ['openDirectory'],
    })
    if (select.canceled || !select.filePaths[0]) return cancel
    const parent = await fs.realpath(select.filePaths[0])
    const rel = path.relative(root, parent)
    if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep))
      throw Error('Choose a folder outside the current project.')
    if (q.kind === 'clone') validateProfile(q.profile)
    else branchName(q.branch)
    const note =
      q.kind === 'clone'
        ? describe(q.profile)
        : 'Local branch ' +
          q.branch +
          ' from ' +
          q.base +
          '\nUnsaved text stays in the original draft.'
    if (
      !confirm(
        q.kind === 'clone' ? 'Download this branch?' : 'Create a separate working copy?',
        note + '\n\n' + path.join(parent, q.name) + '\n\nNo automatic opening or typesetting.',
        q.kind === 'clone' ? 'Clone' : 'Create draft',
      )
    )
      return cancel
    const folder =
      q.kind === 'clone'
        ? await cloneProject(parent, q.name, q.profile)
        : await separateDraft(root, parent, q.name, q.base, q.branch)
    if (q.kind === 'variant')
      await save(project, {
        ...settings,
        variants: [...variants, { folder, base: q.base, branch: q.branch }],
      })
    return {
      folder,
      notice: 'Created a separate folder. Inspect its contents before using Open folder.',
    }
  }
  if (!profile?.url) throw Error('Save a project destination first.')
  if (q.kind === 'check') {
    if (
      !confirm(
        'Contact this destination?',
        describe(profile) +
          '\n\nCheck the branch and download objects for review only. The working files stay in place.',
        'Check remote',
      )
    )
      return cancel
    approved = undefined
    const range = await checkRemote(root, profile)
    await save(project, { ...settings, exchange: range })
    approved = { id, range }
    return { exchange: range, notice: 'Checked remote. No changes applied.' }
  }
  if (!approved || approved.id !== id || approved.range.checked !== exchange?.checked)
    throw Error('Check the remote again and review the current result.')
  if (q.kind === 'hostReview') {
    const range = approved.range
    if (
      range.status !== 'same' ||
      range.remote !== range.local ||
      range.profile !== profileKey(profile) ||
      range.target !== 'refs/heads/' + profile.branch ||
      (await inspectLocal(project)).head !== range.local
    )
      throw Error('Check the published branch again before preparing a review.')
    return {
      host: await hostReview.run(
        { url: profile.url, branch: profile.branch, sha: range.local, checked: range.checked },
        q.input,
        {
          confirm,
          get: readHost,
          open: (url) => shell.openExternal(url),
          random: () => randomUUID(),
        },
      ),
    }
  }
  if (q.kind === 'publish') {
    const range = approved.range
    if (
      !confirm(
        'Publish reviewed commits?',
        describe(profile) +
          '\n\n' +
          range.local +
          ' → ' +
          range.target +
          '\n\nAll ancestors are included, even content later deleted. This sends data outside Studio.',
        'Publish branch',
      )
    )
      return cancel
    approved = undefined
    await publish(root, profile, range)
    await save(project, { ...settings, exchange: undefined })
    return { notice: 'Branch confirmed on the remote.' }
  }
  const current = { project, disk: session.disk }
  session.assertClean()
  if (q.kind === 'prepareSync') {
    approved.verified = undefined
    approved.plan = await planSync(current, approved.range)
    return { plan: approved.plan.rows, notice: 'Review all files. Nothing has been applied.' }
  }
  if ((q.kind === 'sync' || q.kind === 'trial') && approved.plan) {
    const plan = approved.plan
    const target = resolveSync(plan, q.choices)
    if (q.kind === 'trial') {
      approved.verified = undefined
      if (
        !confirm(
          'Typeset the proposed update?',
          describe(profile) +
            '\n\nThis runs incoming LaTeX in a separate folder on your computer. Continue only if you trust this source.',
          'Build trial PDF',
        )
      )
        return cancel
      const result = await renderCapture(target, session.tools)
      if (!result.ok || !result.pdf)
        throw Error(
          'Trial failed. No files changed. ' +
            (result.diagnostics[0]?.message ?? 'Check missing inputs.'),
        )
      session.assertClean()
      approved.verified = target.view.hash
      return { pdf: result.pdf, notice: 'Trial PDF ready. Working files unchanged.' }
    }
    if (!approved.verified || target.view.hash !== approved.verified)
      throw Error('Preview these exact choices before applying.')
    const merge = plan.mode === 'diverged'
    const details =
      describe(profile) +
      '\n\n' +
      plan.branch +
      ' · ' +
      plan.range.local +
      '\nIncoming · ' +
      plan.range.remote +
      '\n\n' +
      plan.rows
        .map(
          (r) =>
            r.file + (q.choices[r.file]?.side === 'both' ? ' + ' + q.choices[r.file].text : ''),
        )
        .join('\n') +
      '\n\nRecheck the remote and save a recovery checkpoint before applying. No publication.'
    if (
      !confirm(
        merge ? 'Create a local two-parent merge?' : 'Fast-forward this branch?',
        details,
        merge ? 'Merge locally' : 'Update branch',
      )
    )
      return cancel
    const commit = await applySync(
      current,
      plan,
      target,
      profile,
      session.store(),
      false,
      session.assertClean,
    )
    approved = undefined
    await save(project, { ...settings, exchange: undefined }).catch(() => {})
    return {
      notice:
        'Updated locally to ' +
        commit.slice(0, 8) +
        '. A safety copy is available in project checkpoints.',
      updated: true,
    }
  }
  throw Error('Choose a supported operation.')
}
