import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BookMarked, X } from 'lucide-react'
import type { Project, ProjectMemory } from './bridge'
import { SaveChanges } from './save-changes'
import {
  hasMemory,
  NOTE_LIMIT,
  PHRASE_LIMIT,
  PHRASE_LENGTH,
  validateMemory,
} from './project-memory'
import './project-memory.css'

type Props = { project: Project; saved: (message: string) => void }
const readable = (error: unknown) =>
  error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    : 'Project memory is unavailable.'

export function MemoryDialog({
  project,
  saved,
  close,
  changed,
}: Props & { close: () => void; changed: (active: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [initial, setInitial] = useState<ProjectMemory>()
  const [notes, setNotes] = useState('')
  const [phrases, setPhrases] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [discard, setDiscard] = useState(false)
  const dirty =
    initial && (initial.notes !== notes || initial.protectedPhrases.join('\n') !== phrases)
  const requestClose = () => {
    if (saving) return
    if (dirty) setDiscard(true)
    else close()
  }
  useLayoutEffect(() => {
    let current = true
    const element = dialog.current!
    element.showModal()
    void window.studio.projectMemory(project.id).then(
      (memory) => {
        if (!current) return
        setInitial(memory)
        setNotes(memory.notes)
        setPhrases(memory.protectedPhrases.join('\n'))
      },
      (e) => {
        if (current) setError(readable(e))
      },
    )
    return () => {
      current = false
      element.close()
    }
  }, [project.id])
  useEffect(() => {
    if (!dirty) return
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = false
      if (!saving) setDiscard(true)
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [dirty, saving])
  let issue = ''
  let memory: ProjectMemory | undefined
  try {
    memory = validateMemory({
      notes,
      protectedPhrases: phrases.split('\n').filter((s) => s.trim()),
    })
  } catch (e) {
    issue = readable(e)
  }
  const clearing = initial && hasMemory(initial) && memory && !hasMemory(memory)
  const save = async () => {
    if (!initial || !memory || saving) return issue || 'Project memory is unavailable.'
    setSaving(true)
    try {
      const result = await window.studio.saveProjectMemory(project.id, initial, memory)
      changed(hasMemory(result))
      saved(hasMemory(result) ? 'Project memory saved.' : 'Project memory cleared.')
      return ''
    } catch (e) {
      setSaving(false)
      return readable(e)
    }
  }
  const commit = async () => {
    if (!initial || !memory || saving) return
    const result = await save()
    if (result) setError(result)
    else close()
  }
  return (
    <dialog
      className="project-memory"
      aria-label="Project memory"
      ref={dialog}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        requestClose()
      }}
      onKeyDown={(e) => {
        if (e.ctrlKey && e.key.toLowerCase() === 's') {
          e.preventDefault()
          if (!discard && dirty) void commit()
        }
      }}
    >
      <div className="paper-diff-head">
        <BookMarked />
        <strong>Project memory</strong>
        <span className="grow" />
        <button className="icon" aria-label="Close memory" onClick={requestClose} disabled={saving}>
          <X />
        </button>
      </div>
      <div className="memory-fields">
        <p>
          Your model receives these notes in chats for <strong>{project.name}</strong>.
          Leave out secrets.
        </p>
        {initial ? (
          <>
            <div className="memory-label">
              <label htmlFor="writing-notes">Writing notes</label>
              <span>
                {notes.length} / {NOTE_LIMIT}
              </span>
            </div>
            <textarea
              id="writing-notes"
              rows={4}
              autoFocus
              disabled={saving}
              value={notes}
              placeholder="Use British spelling and cite sources with author and year."
              onChange={(e) => {
                setError('')
                setNotes(e.target.value)
              }}
            />
            <div className="memory-label">
              <label htmlFor="protected-text">Protected text</label>
              <span>One phrase per line</span>
            </div>
            <textarea
              id="protected-text"
              rows={3}
              disabled={saving}
              spellCheck={false}
              value={phrases}
              aria-describedby="protected-hint"
              placeholder="Enter exact source text to preserve"
              onChange={(e) => {
                setError('')
                setPhrases(e.target.value)
              }}
            />
            <p id="protected-hint">
              Studio checks that each phrase appears as often after an edit. Other tools can
              still change them. Up to {PHRASE_LIMIT} case-sensitive phrases, {PHRASE_LENGTH}{' '}
              characters each.
            </p>
          </>
        ) : !error ? (
          <p role="status">Opening memory…</p>
        ) : null}
        {error || issue ? (
          <p role="alert">{error || issue}</p>
        ) : clearing ? (
          <p role="status">
            Clearing memory affects future requests. Existing chats keep previous messages.
          </p>
        ) : null}
      </div>
      <div className="paper-diff-actions">
        {initial && hasMemory(initial) && !clearing && (
          <button
            className="btn clear-memory"
            disabled={saving}
            onClick={() => {
              setNotes('')
              setPhrases('')
              setError('')
            }}
          >
            Clear fields
          </button>
        )}
        <span className="grow" />
        <button className="btn" onClick={requestClose} disabled={saving}>
          Cancel
        </button>
        <button
          className="btn primary"
          onClick={() => void commit()}
          disabled={!dirty || !!issue || saving}
        >
          {saving ? 'Saving…' : clearing ? 'Clear memory' : 'Save memory'}
        </button>
      </div>
      {discard && (
        <SaveChanges
          prompt={{
            closing: true,
            memory: true,
            disabled: !!issue,
            project: project.name,
            files: [],
            save,
            finish: (choice) => {
              if (choice === 'cancel') setDiscard(false)
              else close()
            },
          }}
        />
      )}
    </dialog>
  )
}
