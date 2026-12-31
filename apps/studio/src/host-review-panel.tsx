import { useEffect, useState } from 'react'
import type { GitProfile, Exchange } from './git-remote'
import { destination, reviewTarget, type HostReply, type HostRequest } from './host-review'
type Props = {
  id: string
  profile: GitProfile
  exchange: Exchange
  reviewed: boolean
  lock: (busy: boolean) => void
}
export function HostedReview({ id, profile, exchange, reviewed, lock }: Props) {
  const info = destination(profile.url)
  const [approved, choose] = useState(false)
  const [base, update] = useState(profile.branch === 'main' ? '' : 'main')
  const [title, name] = useState('')
  const [body, write] = useState('')
  const [preview, show] = useState(false)
  const [result, set] = useState<HostReply>()
  const [feedback, say] = useState('')
  useEffect(() => {
    set(undefined)
    say('')
  }, [exchange.checked, reviewed])
  if (!info)
    return <p>Standard Git destination. Open your provider directly to arrange a review.</p>
  const { adapter, host } = info
  const self = adapter === 'self'
  const github = adapter === 'github'
  const selected = !self || approved
  const input = {
    adapter,
    url: profile.url,
    head: profile.branch,
    base,
    sha: exchange.local,
    checked: exchange.checked,
  }
  let target: ReturnType<typeof reviewTarget> | undefined
  try {
    if (selected) target = reviewTarget(input)
  } catch {}
  const inspection = result?.inspection
  const request = async (action: HostRequest) => {
    lock(true)
    say('')
    try {
      const { host } = await window.studio.gitCommand(id, { kind: 'hostReview', input: action })
      set(host)
    } catch (e) {
      set(undefined)
      say((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      lock(false)
    }
  }
  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value)
      say(label + ' copied. Paste it into the host form after checking the destination.')
    } catch {
      say('Clipboard unavailable. Select the text here and copy it manually.')
    }
  }
  const reset = () => {
    set(undefined)
    say('')
    show(false)
  }
  return (
    <details>
      <summary>
        {self
          ? 'Choose review host'
          : github
            ? 'Prepare a GitHub pull request'
            : 'Prepare a GitLab merge request'}
      </summary>
      {self && (
        <>
          <p>
            Standard Git is available. Enable host reviews only for a GitLab instance you recognize.
          </p>
          <label>
            <input
              type="checkbox"
              checked={approved}
              onChange={(e) => {
                reset()
                choose(e.target.checked)
              }}
            />{' '}
            Use self-managed GitLab at {host}
          </label>
        </>
      )}
      {selected && (
        <>
          <p>
            {info.web} · Published head {exchange.local.slice(0, 10)}
          </p>
          <div className="vc-grid">
            <label>
              {github ? 'Head branch' : 'Source branch'}
              <input value={profile.branch} readOnly />
            </label>
            <label>
              {github ? 'Base branch' : 'Target branch'}
              <input
                value={base}
                maxLength={220}
                placeholder="Target branch"
                onChange={(e) => {
                  reset()
                  update(e.target.value)
                }}
              />
            </label>
          </div>
          {!target && <p>Choose a valid target different from the published branch.</p>}
          <label>
            Review title
            <input
              value={title}
              maxLength={160}
              onChange={(e) => {
                name(e.target.value)
                show(false)
              }}
            />
          </label>
          <label>
            Review description
            <textarea
              rows={3}
              maxLength={12000}
              value={body}
              onChange={(e) => {
                write(e.target.value)
                show(false)
              }}
            />
          </label>
          <p>
            Draft text stays here until you copy it. Leaving this tab clears it. Studio does not
            include local edits, review pins or chats.
          </p>
          {!reviewed && <p>Check remote to verify the published branch again.</p>}
          <button
            className="btn"
            disabled={!target || !title.trim()}
            onClick={() => show(!preview)}
          >
            {preview ? 'Hide request preview' : 'Preview request'}
          </button>
          {preview && target && (
            <>
              <h3>
                {github ? 'Pull request' : 'Merge request'} · {profile.branch} → {base}
              </h3>
              <code>
                {info.web}
                {'\n'}
                {title.trim()}
                {'\n\n'}
                {body.trim() || 'No description'}
              </code>
              <button className="btn" onClick={() => copy(title.trim(), 'Title')}>
                Copy title
              </button>{' '}
              <button
                className="btn"
                disabled={!body.trim()}
                onClick={() => copy(body.trim(), 'Description')}
              >
                Copy description
              </button>
              <h3>Visibility · {inspection?.visibility || 'Unverified'}</h3>
              <p>
                Check for duplicate requests and changed files. Uses the host’s public API after
                confirmation, without your Git credentials.
              </p>
              <button
                className="btn"
                disabled={!reviewed}
                onClick={() => request({ ...input, kind: 'check' })}
              >
                Check existing reviews
              </button>
              {result && <p aria-live="polite">{result.notice}</p>}
              {inspection?.token && (
                <>
                  {!inspection.existing && (
                    <>
                      <h3>Changed files{inspection.partial ? ' · May be incomplete' : ''}</h3>
                      <pre>{inspection.files.join('\n')}</pre>
                    </>
                  )}
                  <code>{inspection.url}</code>
                  <p>
                    {inspection.existing
                      ? 'Inspect the existing request.'
                      : 'Check the account and branch tips, paste your title and description, then submit on the host. No automatic creation.'}
                  </p>
                  <button
                    className="btn primary"
                    disabled={!reviewed}
                    onClick={() => request({ ...input, kind: 'open', token: inspection.token! })}
                  >
                    {inspection.existing
                      ? 'Open existing #' + inspection.existing
                      : 'Continue in browser'}
                  </button>
                </>
              )}
              {reviewed && !inspection && (
                <details>
                  <summary>Offline or private repository</summary>
                  <p>
                    Check for an existing review manually. Branches and visibility remain
                    unverified. This link contains repository and branch names only.
                  </p>
                  <code>{target.create}</code>
                  <button className="btn" onClick={() => copy(target.create, 'Comparison link')}>
                    Copy comparison link
                  </button>
                </details>
              )}
              {feedback && <p aria-live="polite">{feedback}</p>}
            </>
          )}
        </>
      )}
    </details>
  )
}
