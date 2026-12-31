import { useLayoutEffect, useRef, useState } from 'react'
import { BookOpen, ChevronRight, FileText, Folder, FolderOpen, X } from 'lucide-react'
import { invalidProjectName } from './file-actions'
import { TemplateEditor } from './template-editor'
import { reportTitle, starterFiles, type Starter } from './templates'
import type { Workspace } from './workspace'
import './new-project.css'

function Inventory({ starter }: { starter: Starter }) {
  const { files, folders, assets } = starterFiles(starter, 'River study')
  const paths = [...Object.keys(files), ...assets]
  return (
    <details className="new-contents">
      <summary>
        <ChevronRight />
        {paths.length === 1 ? '1 file' : paths.length + ' files'}
        {folders.length > 0 &&
          ' · ' + folders.length + (folders.length === 1 ? ' folder' : ' folders')}
      </summary>
      <ul className="new-inventory" aria-label="Files to create">
        <li>
          <FileText />
          main.tex <span>Root</span>
        </li>
        {folders.map((folder) => {
          const children = paths.filter((f) => f.startsWith(folder + '/'))
          return (
            <li key={folder}>
              <Folder />
              {folder}/
              <span>
                {children.length
                  ? children.map((f) => f.slice(folder.length + 1)).join(' · ')
                  : 'Empty'}
              </span>
            </li>
          )
        })}
        {files['references.bib'] && (
          <li>
            <BookOpen />
            references.bib
          </li>
        )}
      </ul>
    </details>
  )
}

export function NewProject({ w }: { w: Workspace }) {
  const [library, showLibrary] = useState<Starter | 'mine' | 'capture'>()
  const [name, setName] = useState('My paper')
  const [starter, setStarter] = useState<Starter>('blank')
  const [problem, setProblem] = useState('')
  const [choosing, setChoosing] = useState(false)
  const box = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const location = useRef<HTMLInputElement>(null)
  const busy = choosing || w.switching
  useLayoutEffect(() => {
    const dialog = box.current!
    dialog.showModal()
    input.current?.focus()
    input.current?.select()
    return () => {
      dialog.close()
    }
  }, [])

  // Re-enable keyboard submission after returning from the native folder picker
  // or a cancelled save prompt, without disturbing the starter selection.
  useLayoutEffect(() => {
    if (!busy && !library) input.current?.focus()
  }, [busy, library])
  useLayoutEffect(() => {
    const field = location.current
    if (field) field.scrollLeft = field.scrollWidth
  }, [w.creating, library])

  const close = () => {
    if (busy) return
    w.creating = undefined
    w.notify()
  }
  const choose = async () => {
    setChoosing(true)
    try {
      const parent = await window.studio.projectLocation(true)
      if (parent) {
        w.creating = parent
        setProblem('')
        w.notify()
      }
    } catch {
      setProblem('Could not open the folder picker. Please try again.')
    } finally {
      setChoosing(false)
    }
  }
  const invalid = invalidProjectName(name)
  const alternative = name.replace(/(?: (\d{1,4}))?$/, (_, n) => ' ' + (n ? Number(n) + 1 : 2))
  const create = async () => {
    if (busy || invalid) return
    setProblem('')
    try {
      await w.changeProject(name, starter)
    } catch (error) {
      setProblem(
        String(error).replace(/^Error: (?:Error invoking remote method .*?: Error: )?/, ''),
      )
    }
  }
  return (
    <dialog
      className={library ? 'new-project recipe-project' : 'new-project'}
      ref={box}
      aria-label="New project"
      onCancel={(e) => {
        e.preventDefault()
        if (!library) close()
      }}
    >
      {library ? (
        <TemplateEditor
          w={w}
          entry={library}
          name={name}
          rename={setName}
          back={() => showLibrary(undefined)}
        />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void create()
          }}
        >
          <div className="new-heading">
            <h2>New project</h2>
            <button
              className="icon"
              aria-label="Close new project"
              type="button"
              disabled={busy}
              onClick={close}
            >
              <X />
            </button>
          </div>
          <div className="new-body">
            <div>
              <label htmlFor="paper-name">Project name</label>
              <input
                ref={input}
                id="paper-name"
                type="text"
                required
                spellCheck="false"
                value={name}
                disabled={busy}
                onChange={(e) => {
                  setName(e.target.value)
                  setProblem('')
                }}
              />
              <label htmlFor="paper-location">Save in</label>
              <div className="new-location">
                <input
                  id="paper-location"
                  ref={location}
                  title={w.creating}
                  value={w.creating}
                  readOnly
                />
                <button className="btn" type="button" onClick={choose} disabled={busy}>
                  <FolderOpen />
                  Browse
                </button>
              </div>
              <div className="new-caption">
                Template
                <button type="button" disabled={busy} onClick={() => showLibrary(starter)}>
                  Customize…
                </button>
              </div>
              <div role="group" aria-label="Starter" className="new-starters">
                {(['blank', 'report'] as const).map((id) => (
                  <button
                    type="button"
                    key={id}
                    aria-pressed={id === starter}
                    disabled={busy}
                    onClick={() => setStarter(id)}
                  >
                    {id === 'blank' ? 'Blank' : 'Report'}
                  </button>
                ))}
                <button type="button" disabled={busy} onClick={() => showLibrary('mine')}>
                  My templates
                </button>
              </div>
              <Inventory starter={starter} />
            </div>
            <figure className="new-preview">
              <img
                src={'sample-' + starter + '.png'}
                alt={
                  starter === 'report'
                    ? 'Report with a chart, a citation and references'
                    : 'Blank article with an introduction'
                }
              />
              <figcaption>{starter === 'report' ? 'Report' : 'Blank article'}</figcaption>
            </figure>
          </div>
          {starter === 'report' && reportTitle(name) !== name && !invalid && (
            <p>The title starts as “Sample report” for font compatibility. Edit it in main.tex.</p>
          )}
          {invalid || problem ? (
            <p role="alert">
              {invalid || problem}
              {problem.includes('already exists') && !invalidProjectName(alternative) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setName(alternative)
                    setProblem('')
                    input.current?.focus()
                  }}
                >
                  Use {alternative}
                </button>
              )}
            </p>
          ) : null}
          <div className="new-buttons">
            <button type="button" className="btn" disabled={busy} onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={busy || !!invalid}>
              Create project
            </button>
          </div>
        </form>
      )}
    </dialog>
  )
}
