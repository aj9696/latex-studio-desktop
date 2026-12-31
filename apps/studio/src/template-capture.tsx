import { useState } from 'react'
import type { Workspace } from './workspace'
import { riskyMaterial } from './capture-template'
import { appendSource, setSource } from './template-edits'
import type { Recipe } from './template-model'

export function CaptureReview({
  w,
  recipe,
  file,
  accept,
}: {
  w: Workspace
  recipe: Recipe
  file: string
  accept: (next: Recipe, origin: string) => void
}) {
  const p = w.project!
  const [source, select] = useState(w.active)
  const [unsaved, useDraft] = useState(false)
  const changed = w.disk[source] !== p.files[source]
  const [excerpt, setExcerpt] = useState('')
  const risk = riskyMaterial(excerpt)
  const text = unsaved ? p.files[source] : w.disk[source]
  return (
    <div className="recipe-capture">
      <strong>Review reusable text</strong>
      <p>
        The template starts with an outline. Only passages you choose will be copied. Leave out
        private data.
      </p>
      <div className="recipe-switches">
        <select
          aria-label="Original file"
          value={source}
          onChange={(e) => {
            select(e.target.value)
            useDraft(false)
            setExcerpt('')
          }}
        >
          {Object.keys(p.files).map((f) => (
            <option key={f}>{f}</option>
          ))}
        </select>
        <button
          aria-pressed={!unsaved}
          onClick={() => {
            useDraft(false)
            setExcerpt('')
          }}
        >
          Saved
        </button>
        {changed && (
          <button
            aria-pressed={unsaved}
            onClick={() => {
              useDraft(true)
              setExcerpt('')
            }}
          >
            Unsaved
          </button>
        )}
      </div>
      <textarea
        spellCheck={false}
        aria-label="Original text"
        readOnly
        key={source + String(unsaved)}
        value={text}
        onSelect={(e) =>
          setExcerpt(text.slice(e.currentTarget.selectionStart, e.currentTarget.selectionEnd))
        }
      />
      {excerpt ? (
        <pre>{excerpt}</pre>
      ) : (
        <p>Select a passage to keep. Check names, comments and rights.</p>
      )}
      {risk && <p role="alert">{risk}</p>}
      <button
        className="btn"
        disabled={!excerpt.trim() || !!risk}
        onClick={() =>
          accept(
            setSource(recipe, file, appendSource(recipe.files[file], excerpt)),
            (unsaved ? 'Unsaved' : 'Saved') + ' · ' + source,
          )
        }
      >
        Include selection in {file}
      </button>
      <details>
        <summary>
          Left out · {p.assets.length} assets and {p.folders.length} folder names
        </summary>
        <pre>{[...p.folders, ...p.assets].join('\n') || 'None'}</pre>
      </details>
    </div>
  )
}
