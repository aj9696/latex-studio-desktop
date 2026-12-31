import { useLayoutEffect, useRef, useState } from 'react'
import { FilePenLine } from 'lucide-react'
import './save-changes.css'

export type LeavePrompt = {
  closing: boolean
  memory?: boolean
  disabled?: boolean
  project: string
  files: string[]
  save(): Promise<string>
  finish(choice: 'cancel' | 'discard' | 'saved'): void
}

export function SaveChanges({ prompt }: { prompt: LeavePrompt }) {
  const box = useRef<HTMLDialogElement>(null)
  const primary = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const typed = useRef(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const { files, closing, finish, memory } = prompt
  useLayoutEffect(() => {
    const dialog = box.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  useLayoutEffect(() => {
    if (saving) box.current?.focus()
    else if (prompt.disabled) cancel.current?.focus()
    else primary.current?.focus()
  }, [saving, prompt.disabled])

  const save = async () => {
    if (saving || prompt.disabled) return
    setSaving(true)
    try {
      const issue = await prompt.save()
      if (!issue) return finish('saved')
      setError(issue)
    } catch {
      setError('Studio couldn’t write to the project folder. Check that you can edit its files.')
    }
    setSaving(false)
  }

  return (
    <dialog
      ref={box}
      className="save-changes"
      aria-labelledby="leave-title"
      aria-describedby="leave-detail"
      aria-busy={saving}
      onCancel={(e) => {
        e.preventDefault()
        if (!saving) finish('cancel')
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Tab') {
          typed.current = false
          const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')
          const first = buttons[0]
          const last = buttons[buttons.length - 1]
          if (!buttons.length || document.activeElement === (e.shiftKey ? first : last)) {
            e.preventDefault()
            ;(e.shiftKey ? last : first)?.focus()
          }
        } else if (e.ctrlKey || e.metaKey || e.repeat) {
          e.preventDefault()
        } else if (e.key.length === 1) {
          // A space in a word typed as the dialog opens must not save or dismiss it.
          if (e.key !== ' ') typed.current = true
          if (typed.current) e.preventDefault()
        }
      }}
    >
      <div className="leave-message">
        <FilePenLine aria-hidden="true" />
        <div>
          <h2 id="leave-title">
            {error
              ? 'Couldn’t save changes'
              : memory
                ? 'Save changes to project memory?'
                : closing
                  ? 'Save changes before closing?'
                  : 'Save changes before switching projects?'}
          </h2>
          {error ? (
            <p id="leave-detail" role="alert">
              {error}
            </p>
          ) : memory ? (
            <p id="leave-detail">
              If you discard your edits, the previous memory for <bdi>{prompt.project}</bdi> will
              stay in use.
            </p>
          ) : (
            <p id="leave-detail">
              You’ll lose your edits to{' '}
              <bdi>{files.length === 1 ? files[0] : files.length + ' files'}</bdi> in{' '}
              <bdi>{prompt.project}</bdi> if you discard them.
            </p>
          )}
          {files.length > 1 && !error && (
            <ul aria-label="Unsaved files">
              {files.map((file) => (
                <li key={file}>
                  <bdi>{file}</bdi>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <div className="leave-actions">
        {!error && (
          <button className="leave-discard" disabled={saving} onClick={() => finish('discard')}>
            Discard changes
          </button>
        )}
        <button
          ref={cancel}
          className="leave-cancel"
          disabled={saving}
          onClick={() => finish('cancel')}
        >
          {memory ? 'Keep editing' : error ? 'Go back' : 'Cancel'}
        </button>
        <button
          ref={primary}
          className="leave-save"
          disabled={saving || prompt.disabled}
          onClick={save}
        >
          {saving
            ? 'Saving…'
            : error
              ? 'Try again'
              : memory
                ? 'Save changes'
                : closing
                  ? 'Save and close'
                  : 'Save and continue'}
        </button>
      </div>
    </dialog>
  )
}
