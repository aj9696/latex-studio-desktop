import { useState } from 'react'
import { FirstPage } from './checkpoints'
import type { Choice, GitAction, SyncFile } from './git-actions'

export function Resolution({
  rows,
  choices,
  change,
  pdf,
  call,
  merge,
  ready,
}: {
  rows: SyncFile[]
  choices: Record<string, Choice>
  change: (choices: Record<string, Choice>) => void
  pdf?: Uint8Array
  call: (q: GitAction) => void
  merge: boolean
  ready: boolean
}) {
  const [page, setPage] = useState(1)
  const [max, setMax] = useState(1)
  const pending = rows.filter((r) => r.conflict && !choices[r.file]).length
  const set = (file: string, value: Choice) => {
    setPage(1)
    change({ ...choices, [file]: value })
  }
  return (
    <section className="resolutions">
      <h3>{merge ? 'Review a local merge' : 'Review a fast-forward'}</h3>
      <p>The trial uses a separate local copy. Studio saves a checkpoint before updating files.</p>
      {rows.map(({ file, conflict, before, local, incoming, art }) => (
        <details key={file} open={conflict || undefined}>
          <summary>
            {file} · {conflict ? (choices[file]?.side ?? 'Choose a version') : 'Incoming'}
          </summary>
          {before !== undefined && conflict && (
            <details>
              <summary>Common base</summary>
              <pre>{before}</pre>
            </details>
          )}
          <div className="vc-grid">
            {(['local', 'incoming'] as const).map((side, i) => (
              <div key={side}>
                <strong>{i ? 'Incoming' : 'Local'}</strong>
                {art?.[i] ? (
                  <img src={art[i]} alt={side + ' ' + file} />
                ) : (
                  <pre>{(i ? incoming : local) ?? 'Absent or binary file'}</pre>
                )}
                {conflict && (
                  <button
                    type="button"
                    className="btn"
                    aria-pressed={choices[file]?.side === side}
                    onClick={() => set(file, { side })}
                  >
                    Use {side}
                  </button>
                )}
              </div>
            ))}
          </div>
          {conflict && art?.every(Boolean) && (
            <details>
              <summary>Keep both images</summary>
              <label>
                Keep both · new name for incoming image
                <input
                  value={choices[file]?.side === 'both' ? choices[file].text : ''}
                  placeholder={file.replace(/(\.[^.]+)$/, '-incoming$1')}
                  onChange={(e) => set(file, { side: 'both', text: e.target.value })}
                />
                <small>
                  Keep the local image at its current path. Update the manuscript reference if
                  needed.
                </small>
              </label>
            </details>
          )}
          {conflict && local !== undefined && incoming !== undefined && (
            <details>
              <summary>Combine versions</summary>
              <label>
                Combined text
                <textarea
                  spellCheck={false}
                  rows={5}
                  placeholder="Type to use a custom version"
                  value={choices[file]?.side === 'edit' ? choices[file].text : local}
                  onChange={(e) => set(file, { side: 'edit', text: e.target.value })}
                />
              </label>
            </details>
          )}
        </details>
      ))}
      {pending > 0 && <p>{pending} unresolved. Choose a version for each conflict.</p>}
      <button
        className="btn"
        disabled={!ready || !!pending}
        onClick={() => call({ kind: 'trial', choices })}
      >
        Build trial PDF
      </button>
      {pdf && (
        <>
          <div className="actions">
            <button className="btn" disabled={page < 2} onClick={() => setPage(page - 1)}>
              Previous
            </button>
            Page {page} of {max}
            <button className="btn" disabled={page >= max} onClick={() => setPage(page + 1)}>
              Next
            </button>
          </div>
          <FirstPage pdf={pdf} page={page} label="Proposed branch update" count={setMax} />
          <button
            className="btn primary"
            disabled={!ready}
            onClick={() => call({ kind: 'sync', choices })}
          >
            {merge ? 'Confirm merge…' : 'Confirm update…'}
          </button>
        </>
      )}
    </section>
  )
}
