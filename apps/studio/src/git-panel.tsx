import { useState, useLayoutEffect, useRef } from 'react'
import {
  GitBranch,
  X,
  History,
  RefreshCw,
  ArrowRight,
  GitCommitHorizontal,
  Cloud,
  FolderGit2,
  CheckCircle2,
  Save,
} from 'lucide-react'
import type { Workspace } from './workspace'
import { newProfile, type GitAction, type GitResult } from './git-actions'
import { HostedReview } from './host-review-panel'
import type { GitProfile } from './git-remote'
import { Resolution } from './conflicts'
import { PairViewer } from './compare-panel'
import type { Choice } from './git-actions'
import { folderNote } from './folder-note'
import { commitSubject, reconcileSelection } from './git-workflow'
import { GitDiff } from './git-diff'
import type { FileDiff } from './git-local'
import './git-panel.css'

type Page = 'Changes' | 'Destination' | 'Sync' | 'Variants'
// Keep an interrupted review only for this open project. The agent receives no form contents.
const handoffs = new WeakMap<
  NonNullable<Workspace['project']>,
  {
    token: string
    selected: string[]
    draft?: string
    fields: GitProfile
  }
>()
export function GitPanel({ w, close }: { w: Workspace; close: (history?: boolean) => void }) {
  const p = w.project!
  const el = useRef<HTMLDialogElement>(null)
  const [tab, page] = useState<Page>('Changes')
  const [loaded, setLoaded] = useState<GitResult>({})
  const [fields, edit] = useState(newProfile())
  const [busy, run] = useState(false)
  const [draft, say] = useState<string>()
  const [preview, showDiff] = useState<{ file: string; diff: FileDiff }>()
  const [notice, feedback] = useState('')
  const [selected, select] = useState<string[]>([])
  const [folder, name] = useState('')
  const [branch, setBranch] = useState('')
  const [base, setBase] = useState('')
  const [fresh, mark] = useState(false)
  const [choices, choose] = useState<Record<string, Choice>>({})
  const [trial, proof] = useState<GitResult>({})
  const [created, setCreated] = useState('')
  const [point, compare] = useState('')
  const { state, profile, exchange } = loaded
  const url = profile?.url || ''
  const dirty = w.unsaved.map(([n]) => n)
  const suggestion = commitSubject(state?.rows ?? [], selected)
  const message = draft ?? suggestion
  const call = async (q: GitAction | { kind: 'save' }) => {
    if (busy) return
    run(true)
    feedback('')
    showDiff(undefined)
    try {
      if (q.kind === 'diff') {
        const { diff } = await window.studio.gitCommand(p.id, q)
        if (diff) showDiff({ file: q.file, diff })
        return
      }
      let saved = ''
      if (q.kind === 'save') {
        if (w.switching || w.project !== p) throw Error('Wait for the project to open.')
        const issue = await w.saveChanges()
        if (w.project !== p) throw Error('The project has changed.')
        w.notify()
        saved = issue || 'Saved. Select the files to include in your commit.'
        q = { kind: 'inspect' }
      }
      if (
        Object.keys(p.figureEdits ?? {}).length &&
        ['sync', 'trial', 'prepareSync', 'commit'].includes(q.kind)
      )
        throw Error('Save or undo the figure changes first to include the correct graphics.')
      const result = await window.studio.gitCommand(p.id, q)
      if (result.project) w.recovered(result.project, result.project.files)
      if (result.point) compare(result.point)
      if (q.kind === 'prepareSync' || q.kind === 'check' || result.updated) {
        proof(result)
        choose({})
      }
      if (q.kind === 'trial') proof({ ...trial, pdf: result.pdf })
      if (result.created) {
        p.files[result.created] = w.disk[result.created] = folderNote
        w.notify()
      }
      if (result.folder) setCreated(result.folder)
      const refresh =
        q.kind === 'inspect' ? result : await window.studio.gitCommand(p.id, { kind: 'inspect' })
      setLoaded(refresh)
      const handoff = !state && q.kind === 'inspect' ? handoffs.get(p) : undefined
      if (handoff && refresh.state) {
        handoffs.delete(p)
        const same = handoff.token === refresh.state.token
        edit(handoff.fields)
        say(handoff.draft)
        select(reconcileSelection(refresh.state, same ? handoff.selected : []))
        if (!same) feedback('Files changed while you were away. Review the selection again.')
        return
      }
      if (!state || q.kind === 'profile' || q.kind === 'forget') {
        edit(refresh.profile ?? newProfile(refresh.state?.branch))
      }
      if (q.kind === 'check') mark(!!result.exchange)
      else if (!['trial', 'prepareSync', 'sync'].includes(q.kind) || result.updated) mark(false)
      const committed = q.kind === 'commit' && result.notice?.startsWith('Committed')
      if (committed) say(undefined)
      const sameBranch =
        state?.branch === refresh.state?.branch && state?.head === refresh.state?.head
      select(reconcileSelection(refresh.state, sameBranch && !committed ? selected : []))
      feedback(saved || result.notice || '')
    } catch (e) {
      if (q.kind === 'trial') proof({ plan: trial.plan })
      else mark(false)
      feedback(
        (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''),
      )
    } finally {
      run(false)
    }
  }
  useLayoutEffect(() => {
    const dialog = el.current!
    dialog.showModal()
    void call({ kind: 'inspect' })
    return () => {
      dialog.close()
      w.editor.focus()
    }
  }, [])
  // Disabling the focused control during Git I/O can move focus to the inert page.
  useLayoutEffect(() => {
    if (!busy && document.activeElement === document.body)
      el.current
        ?.querySelector<HTMLButtonElement>('.vc-nav [aria-pressed="true"]')
        ?.focus({ preventScroll: true })
  }, [busy])
  const update = (patch: Partial<GitProfile>) => {
    edit({ ...fields, ...patch })
    mark(false)
  }
  const identity = (
    <div className="vc-grid">
      <label>
        Author name
        <input
          value={fields.author.name}
          onChange={(e) => update({ author: { ...fields.author, name: e.target.value } })}
          maxLength={120}
        />
      </label>
      <label>
        Author email
        <input
          type="email"
          value={fields.author.email}
          onChange={(e) => update({ author: { ...fields.author, email: e.target.value } })}
        />
      </label>
    </div>
  )
  const destination = exchange && profile && exchange.profile ? profile.url : ''
  const reviewed =
    !!fresh &&
    state?.head === exchange?.local &&
    exchange?.target === 'refs/heads/' + profile?.branch
  return (
    <dialog
      ref={el}
      className="vc"
      aria-label="Version control"
      onKeyDown={(e) => {
        if (e.ctrlKey && e.key.toLowerCase() === 's' && tab === 'Changes') {
          e.preventDefault()
          if (dirty.length) void call({ kind: 'save' })
        }
      }}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <div className="vc-head">
        <GitBranch />
        <strong>Version control</strong>
        <span>{p.name}</span>
        <span className="grow" />
        <button className="btn" disabled={busy} onClick={() => close(true)}>
          <History />
          History
        </button>
        <button
          className="icon"
          disabled={busy}
          aria-label="Close version control"
          onClick={() => close()}
        >
          <X />
        </button>
      </div>
      <div className="vc-body">
        <div className="vc-nav">
          {(['Changes', 'Destination', 'Sync', 'Variants'] as const).map((t, i) => (
            <button
              key={t}
              disabled={busy}
              aria-pressed={tab === t}
              onClick={() => {
                page(t)
                feedback('')
              }}
            >
              {[<GitCommitHorizontal />, <FolderGit2 />, <Cloud />, <GitBranch />][i]}
              {t}
            </button>
          ))}
          <div className="grow" />
          <small>{state?.branch || 'Local project'}</small>
          <small>{state?.head.slice(0, 8) || 'No commits yet'}</small>
          <button disabled={busy} onClick={() => call({ kind: 'inspect' })}>
            <RefreshCw />
            Refresh
          </button>
        </div>
        <div className="vc-content">
          <fieldset disabled={busy}>
            {['Sync', 'Destination'].includes(tab) &&
              loaded.notes?.map((note) => (
                <p className="vc-warn" key={note}>
                  {note}
                </p>
              ))}
            {tab === 'Changes' && (
              <>
                <h2>{state?.initial ? 'Start local history' : 'Git changes'}</h2>
                <p className="vc-path" title={p.root}>
                  {p.root}
                </p>
                {state?.warning && <p className="vc-warn">{state.warning}</p>}
                {!!dirty.length && (
                  <div className="vc-save">
                    <div>
                      <strong>Unsaved edits</strong>
                      <p>{dirty.join(', ')}</p>
                    </div>
                    <button
                      className="btn"
                      title="Save all edits, then reload changes (Ctrl+S)"
                      onClick={() => call({ kind: 'save' })}
                    >
                      <Save />
                      Save &amp; refresh
                    </button>
                  </div>
                )}
                {state?.initial ? (
                  <>
                    <p>
                      Save versions of this project with Git on this computer. You’ll choose which
                      files to include in your first commit. Nothing is uploaded.
                    </p>
                    <details>
                      <summary>Excluded files</summary>
                      <code>{state.ignore.join(' · ')}</code>
                    </details>
                    <button className="btn primary" onClick={() => call({ kind: 'init' })}>
                      Start local history
                    </button>
                    <small className="vc-local">No account required</small>
                  </>
                ) : (
                  state &&
                  state.branch && (
                    <>
                      {state.token && !state.rows.length && !dirty.length && (
                        <div className="vc-empty">
                          <CheckCircle2 />
                          <strong>No project changes to commit</strong>
                          <p>
                            Save an edit to see it here. Use History to review earlier versions.
                          </p>
                        </div>
                      )}
                      {!!state.rows.length && (
                        <>
                          <div className="vc-count">
                            <strong>
                              {selected.length} of {state.rows.length} selected
                            </strong>
                            {state.staged ? (
                              <small>All staged files are committed together.</small>
                            ) : (
                              !state.warning &&
                              state.rows.length > 1 && (
                                <button
                                  onClick={() =>
                                    select(
                                      selected.length === state.rows.length
                                        ? []
                                        : state.rows.map((row) => row.file),
                                    )
                                  }
                                >
                                  {selected.length === state.rows.length
                                    ? 'Clear selection'
                                    : 'Select all'}
                                </button>
                              )
                            )}
                          </div>
                          <div className="vc-paths">
                            {state.rows.map((r) => (
                              <div key={r.file} className="vc-file">
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={selected.includes(r.file)}
                                    disabled={state.staged || !!state.warning || !!r.blocked}
                                    onChange={(e) =>
                                      select(
                                        e.target.checked
                                          ? [...selected, r.file]
                                          : selected.filter((n) => n !== r.file),
                                      )
                                    }
                                  />
                                  <span>{r.file}</span>
                                  <small>
                                    {r.stage ? 'Staged · ' + r.stage : r.saved}
                                    {r.stage && r.saved ? ' + saved edits' : ''}
                                  </small>
                                </label>
                                {!r.blocked && (
                                  <button
                                    aria-expanded={preview?.file === r.file}
                                    aria-label={
                                      (preview?.file === r.file
                                        ? 'Hide diff for '
                                        : 'View diff for ') + r.file
                                    }
                                    onClick={() =>
                                      preview?.file === r.file
                                        ? showDiff(undefined)
                                        : call({ kind: 'diff', file: r.file, token: state.token })
                                    }
                                  >
                                    {preview?.file === r.file ? 'Hide diff' : 'View diff'}
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                          {preview && (
                            <GitDiff
                              file={preview.file}
                              diff={preview.diff}
                              staged={state.rows.some((r) => r.file === preview.file && !!r.stage)}
                            />
                          )}
                        </>
                      )}
                      {!!state.empty.length && (
                        <details>
                          <summary>Keep empty folders in clones</summary>
                          <p>
                            Git omits empty folders. Add a README and review it before committing.
                          </p>
                          <code>{folderNote}</code>
                          {state.empty.map((folder) => (
                            <button
                              key={folder}
                              className="btn"
                              onClick={() => call({ kind: 'folder', folder })}
                            >
                              Add {folder}/README.md
                            </button>
                          ))}
                        </details>
                      )}
                      {!!state.rows.length && (
                        <>
                          <div className="vc-count">
                            <label htmlFor="vc-message">Commit message</label>
                            {suggestion &&
                              (draft === undefined ? (
                                <small>Suggested locally</small>
                              ) : (
                                <button onClick={() => say(undefined)}>Use suggestion</button>
                              ))}
                          </div>
                          <input
                            id="vc-message"
                            value={message}
                            maxLength={500}
                            onChange={(e) => say(e.target.value)}
                            placeholder="Select files for a suggestion or write your own message"
                          />
                          <details open={!profile?.author.name || !profile.author.email}>
                            <summary>
                              {fields.author.name && fields.author.email
                                ? 'Author · ' +
                                  fields.author.name +
                                  ' <' +
                                  fields.author.email +
                                  '>'
                                : 'Commit author'}
                            </summary>
                            {identity}
                          </details>
                          <button
                            className="btn primary"
                            disabled={
                              !selected.length ||
                              !message.trim() ||
                              !!state.warning ||
                              dirty.some((file) => selected.includes(file)) ||
                              !!Object.keys(p.figureEdits ?? {}).length ||
                              !fields.author.name.trim() ||
                              !fields.author.email.trim()
                            }
                            onClick={() =>
                              call({
                                kind: 'commit',
                                input: {
                                  who: fields.author,
                                  message,
                                  files: selected,
                                  token: state.token,
                                },
                              })
                            }
                          >
                            Review local commit ({selected.length})
                          </button>
                          {!base && !branch && !folder && !trial.plan && (
                            <p className="vc-agent-tip">
                              <button
                                onClick={() => {
                                  handoffs.set(p, { token: state.token, selected, draft, fields })
                                  close()
                                  w.toggleAgent(true)
                                }}
                              >
                                Open Agent
                              </button>{' '}
                              to ask for a review or a commit message.
                            </p>
                          )}
                        </>
                      )}
                    </>
                  )
                )}
              </>
            )}
            {tab === 'Destination' && (
              <>
                <h2>Project profile</h2>
                <p>Only this folder uses this profile. Existing Git remotes stay unchanged.</p>
                {!!loaded.profiles?.length && (
                  <>
                    <label>
                      Saved profiles
                      <select
                        value={
                          loaded.profiles.some((p) => p.label === fields.label) ? fields.label : ''
                        }
                        onChange={(e) => {
                          edit(
                            loaded.profiles?.find((p) => p.label === e.target.value) ?? {
                              ...newProfile(state?.branch),
                              label: '',
                            },
                          )
                          mark(false)
                        }}
                      >
                        <option value="">New profile</option>
                        {loaded.profiles.map((v) => (
                          <option key={v.label} value={v.label}>
                            {v.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <p>
                      Active · {profile?.label || 'None'}. Save to activate a new profile. Saving an
                      existing name replaces its settings.
                    </p>
                  </>
                )}
                <label>
                  Profile name
                  <input value={fields.label} onChange={(e) => update({ label: e.target.value })} />
                </label>
                {identity}
                <label>
                  Repository URL
                  <input
                    value={fields.url}
                    placeholder="https://host/owner/project.git or ssh://git@host/owner/project.git"
                    onChange={(e) => update({ url: e.target.value.trim() })}
                  />
                </label>
                <div className="vc-grid">
                  <label>
                    Destination branch
                    <input
                      value={fields.branch}
                      onChange={(e) => update({ branch: e.target.value })}
                    />
                  </label>
                  <label>
                    HTTPS account hint
                    <input
                      placeholder="Optional username"
                      value={fields.account}
                      onChange={(e) => update({ account: e.target.value })}
                    />
                  </label>
                </div>
                <p>
                  Access unverified. Use an existing Git Credential Manager login or SSH agent. Keep
                  passwords and tokens out of this form.
                </p>
                <div className="actions">
                  <button
                    className="btn primary"
                    onClick={() => call({ kind: 'profile', profile: fields })}
                  >
                    Save profile
                  </button>
                  {profile && (
                    <button className="btn" onClick={() => call({ kind: 'forget' })}>
                      Forget profile
                    </button>
                  )}
                </div>
                <details>
                  <summary>Clone into a fresh folder</summary>
                  <label>
                    New folder name
                    <input value={folder} onChange={(e) => name(e.target.value)} />
                  </label>
                  <button
                    className="btn"
                    disabled={!fields.url || !folder}
                    onClick={() => call({ kind: 'clone', profile: fields, name: folder })}
                  >
                    Choose parent folder…
                  </button>
                </details>
              </>
            )}
            {tab === 'Sync' && (
              <>
                <h2>Review branch history</h2>
                {!url ? (
                  <button className="btn" onClick={() => page('Destination')}>
                    Choose a destination <ArrowRight />
                  </button>
                ) : (
                  <>
                    <code>{url}</code>
                    <p>
                      {state?.branch} → {profile?.branch} · {profile?.account || 'Default access'} ·
                      Unverified
                    </p>
                    <button className="btn" onClick={() => call({ kind: 'check' })}>
                      Check remote
                    </button>
                    {exchange && destination && (
                      <>
                        <p>
                          {reviewed ? 'Checked' : 'Last check'} ·{' '}
                          {new Date(exchange.checked).toLocaleString()} · {exchange.status}
                        </p>
                        {!exchange.outgoing && !exchange.incoming && exchange.status === 'same' && (
                          <p>Both branches are up to date.</p>
                        )}
                        {exchange.outgoing && (
                          <>
                            <h3>Outgoing commits</h3>
                            <pre>{exchange.outgoing}</pre>
                            <p>
                              Review all paths, including files deleted in later commits.
                              Publication sends this history to the destination above.
                            </p>
                            <button
                              className="btn primary"
                              disabled={!reviewed || !['new', 'ahead'].includes(exchange.status)}
                              onClick={() => call({ kind: 'publish' })}
                            >
                              Review publication
                            </button>
                          </>
                        )}
                        {exchange.incoming && (
                          <>
                            <h3>Incoming commits</h3>
                            <pre>{exchange.incoming}</pre>
                          </>
                        )}
                        {['behind', 'diverged'].includes(exchange.status) && (
                          <>
                            {!!dirty.length && <p>Save and commit your changes before updating.</p>}
                            <button
                              className="btn"
                              disabled={!reviewed || !!dirty.length}
                              onClick={() => call({ kind: 'prepareSync' })}
                            >
                              Review incoming files
                            </button>
                            {trial.plan && (
                              <Resolution
                                rows={trial.plan}
                                choices={choices}
                                change={(updated) => {
                                  choose(updated)
                                  proof({ plan: trial.plan })
                                }}
                                call={call}
                                pdf={trial.pdf}
                                ready={reviewed && !dirty.length}
                                merge={exchange.status === 'diverged'}
                              />
                            )}
                          </>
                        )}
                        {exchange.status === 'same' && profile && (
                          <HostedReview
                            key={profile.url + profile.branch}
                            id={p.id}
                            profile={profile}
                            exchange={exchange}
                            reviewed={reviewed}
                            lock={run}
                          />
                        )}
                      </>
                    )}
                  </>
                )}
              </>
            )}
            {tab === 'Variants' && (
              <>
                <h2>Separate draft</h2>
                <p>
                  Start a linked working copy in a new folder. Unsaved edits stay here. Nothing is
                  published.
                </p>
                {loaded.variants?.map((item) => (
                  <details key={item.branch}>
                    <summary>
                      {item.branch} · {item.base.slice(0, 8)}
                    </summary>
                    <code>{item.folder}</code>
                    <button
                      className="btn"
                      onClick={() => call({ kind: 'variantView', branch: item.branch })}
                    >
                      Compare saved draft
                    </button>
                    <button
                      className="btn"
                      onClick={() => call({ kind: 'variantRemove', branch: item.branch })}
                    >
                      Remove untouched copy…
                    </button>
                  </details>
                ))}
                <details>
                  <summary>
                    Base commit · {(base || state?.head || 'No commits yet').slice(0, 12)}
                  </summary>
                  <label>
                    Base commit
                    <input
                      value={base || state?.head || ''}
                      placeholder="Full commit ID"
                      onChange={(e) => setBase(e.target.value)}
                    />
                  </label>
                </details>
                <label>
                  New branch
                  <input value={branch} onChange={(e) => setBranch(e.target.value)} />
                </label>
                <label>
                  New folder name
                  <input value={folder} onChange={(e) => name(e.target.value)} />
                </label>
                <button
                  className="btn primary"
                  disabled={!state?.head || !branch || !folder}
                  onClick={() =>
                    call({ kind: 'variant', branch, name: folder, base: base || state!.head })
                  }
                >
                  Choose parent folder…
                </button>
              </>
            )}
            {created && <p className="vc-path">{created}</p>}
          </fieldset>
          <div role="status">{busy ? 'Working…' : notice}</div>
        </div>
      </div>
      {point && (
        <PairViewer
          w={w}
          initial={{ a: 'point:' + point, b: 'draft', path: w.active, options: [], labels: {} }}
          close={() => close()}
          back={() => compare('')}
        />
      )}
    </dialog>
  )
}
