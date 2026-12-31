import { memo } from 'react'
import type { FileDiff } from './git-local'
import { comparison } from './history-view'

export const GitDiff = memo(function GitDiff({
  file,
  diff,
  staged,
}: {
  file: string
  diff: FileDiff
  staged: boolean
}) {
  const changes = 'note' in diff ? undefined : comparison(diff.before, diff.after)
  return (
    <section className="vc-diff" aria-label={'Changes to ' + file}>
      <div className="vc-diff-title">
        <strong>{file}</strong>
        <span>{staged ? 'Staged' : 'Saved'}</span>
        {changes && (
          <>
            <span className="added">+{changes.added}</span>
            <span className="removed">−{changes.removed}</span>
          </>
        )}
      </div>
      {!changes ? (
        <p>{'note' in diff ? diff.note : 'This comparison is too large to preview.'}</p>
      ) : (
        <div className="vc-lines" tabIndex={0}>
          {changes.rows.map((line, i, rows) => {
            if (!line.change && !rows[i - 1]?.change && !rows[i + 1]?.change)
              return rows[i - 2]?.change && i < rows.length - 1 ? <div key={i}>…</div> : null
            return (
              <div key={i} className={line.change}>
                <span>{line.left}</span>
                <span>{line.right}</span>
                <b>{line.change === 'added' ? '+' : line.change === 'removed' ? '−' : ''}</b>
                <span>
                  {line.content.replace(/\n$/, '')}
                  {!line.content.endsWith('\n') && <small> ⏎ Missing final newline</small>}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
})
