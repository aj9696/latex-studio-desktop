import { useEffect, useState, useRef } from 'react'
import {
  ArrowLeft,
  BookOpen,
  ChevronRight,
  Ellipsis,
  Files,
  Folder,
  FileText,
  Plus,
  Upload,
  Archive,
  Check,
  FileImage,
  Copy,
} from 'lucide-react'
import type { Workspace } from './workspace'
import {
  personal,
  chartPath,
  validateRecipe,
  type Edition,
  type Recipe,
  type TemplateAction,
  type TemplateResult,
} from './template-model'
import { skeleton } from './capture-template'
import { insertItem, omitItem, setSource } from './template-edits'
import { invalidProjectName } from './file-actions'
import { TemplatePreview } from './template-preview'
import { CaptureReview } from './template-capture'
import './template-editor.css'

type Entry = 'blank' | 'report' | 'mine' | 'capture'
type Origin = { recipe: Recipe; edition?: Edition; imported?: boolean; capture?: boolean }
type Panel = 'Source' | 'Preview' | 'Capture' | 'Review'
type Props = {
  w: Workspace
  entry: Entry
  name: string
  rename: (value: string) => void
  back: () => void
}
const first = (w: Workspace, entry: Entry): Origin | undefined =>
  entry === 'mine'
    ? undefined
    : entry === 'capture'
      ? { recipe: skeleton(w.project!.files), capture: true }
      : { recipe: personal(entry) }
const errorMessage = (e: unknown) =>
  String(e).replace(/^Error: (?:Error invoking remote method .*?: Error: )?/, '')
function changes(a: Recipe, b: Recipe) {
  const items = new Set([...Object.keys(a.files), ...Object.keys(b.files)])
  const fields = (
    ['name', 'title', 'author', 'date', 'root', 'folders', 'chart', 'opening'] as const
  ).filter((field) => JSON.stringify(a[field]) !== JSON.stringify(b[field]))
  return [...fields, ...[...items].filter((f) => a.files[f] !== b.files[f])]
}
function Library({
  editions,
  open,
  load,
  run,
  w,
}: {
  editions: Edition[]
  open: (item: Origin) => void
  load: (e: Edition[]) => void
  run: (action: TemplateAction) => Promise<TemplateResult>
  w: Workspace
}) {
  const [archived, show] = useState(false)
  const [actions, showActions] = useState<string>()
  const [remove, setRemove] = useState<Edition>()
  const heads = editions.filter(
    (e, i) => e.archived === archived && editions.findIndex((item) => item.id === e.id) === i,
  )
  const update = (action: TemplateAction) =>
    void run(action).then((result) => {
      if (result.editions) {
        load(result.editions)
        setRemove(undefined)
        showActions(undefined)
      }
    })
  return (
    <div className="recipe-library">
      <div className="recipe-flex">
        <button
          className="btn"
          aria-pressed={archived}
          onClick={() => {
            show(!archived)
            showActions(undefined)
            setRemove(undefined)
          }}
        >
          <Archive />
          {archived ? 'Active' : 'Archived'}
        </button>
        <span className="grow" />
        <button
          className="btn"
          onClick={() =>
            void run({ type: 'import' }).then(({ incoming }) => {
              if (incoming) open({ recipe: incoming, imported: true })
            })
          }
        >
          <Upload />
          Import
        </button>
        <button className="btn" onClick={() => open(first(w, 'capture')!)}>
          <Copy />
          Save project as template
        </button>
        <button className="btn primary" onClick={() => open(first(w, 'blank')!)}>
          <Plus />
          New template
        </button>
      </div>
      {heads.map((e) => (
        <div className="recipe-record" key={e.id}>
          <button
            className="recipe-link"
            title={e.recipe.name}
            aria-label={'Open ' + e.recipe.name}
            onClick={() => open({ recipe: e.recipe, edition: e })}
          >
            <Files />
            <span>{e.recipe.name}</span>
            <small>
              v{e.version} · {e.ready ? 'Ready' : 'Draft'}
            </small>
            <ChevronRight />
          </button>
          <button
            aria-expanded={actions === e.id}
            aria-label={'Manage ' + e.recipe.name}
            onClick={() => {
              showActions(actions === e.id ? undefined : e.id)
              setRemove(undefined)
            }}
          >
            <Ellipsis />
          </button>
          {actions === e.id && (
            <>
              <button onClick={() => update({ type: 'archive', id: e.id })}>
                {archived ? 'Restore' : 'Archive'}
              </button>
              <button onClick={() => setRemove(e)}>Delete</button>
            </>
          )}
          {remove?.id === e.id && (
            <section className="recipe-danger" role="alert">
              <p>
                Delete “{remove.recipe.name}” and all its local versions? This cannot be undone.
              </p>
              <p>
                {editions
                  .filter((e) => e.id === remove.id)
                  .map((e) => 'v' + e.version + ' · ' + e.recipe.name)
                  .join(' / ')}
              </p>
              <button className="btn" autoFocus onClick={() => setRemove(undefined)}>
                Keep template
              </button>
              <button className="btn" onClick={() => update({ type: 'delete', id: remove.id })}>
                Delete all versions
              </button>
            </section>
          )}
        </div>
      ))}
      {!heads.length && (
        <div className="recipe-empty">
          <BookOpen />
          <strong>{archived ? 'No archived templates' : 'Your personal library is empty'}</strong>
          {!archived && <p>Start with a blank template or reuse a project’s structure.</p>}
        </div>
      )}
    </div>
  )
}

export function TemplateEditor({ w, entry, name, rename, back }: Props) {
  const [editions, load] = useState<Edition[]>([])
  const [origin, setOrigin] = useState(() => first(w, entry))
  const [item, setItem] = useState<Recipe | undefined>(origin?.recipe)
  const [file, focus] = useState(origin?.recipe.root ?? 'main.tex')
  const [panel, setPanel] = useState<Panel>(origin?.capture ? 'Capture' : 'Source')
  const [message, notify] = useState('')
  const [problem, report] = useState('')
  const [busy, wait] = useState(false)
  const [preview, proof] = useState<TemplateResult>()
  const [leaving, confirm] = useState(false)
  const [reviewed, approve] = useState(false)
  const [kind, selectKind] = useState<'section' | 'file' | 'folder'>('section')
  const [path, editPath] = useState('sections/method.tex')
  const [retained, keep] = useState<string[]>([])
  const code = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    window.studio.template({ type: 'list' }).then(
      (result) => load(result.editions ?? []),
      (e) => report(errorMessage(e)),
    )
  }, [])
  const open = (o?: Origin) => {
    setOrigin(o)
    setItem(o?.recipe)
    focus(o?.recipe.root ?? 'main.tex')
    setPanel(o?.capture ? 'Capture' : o?.imported ? 'Review' : 'Source')
    notify('')
    report('')
    proof(undefined)
    approve(false)
    confirm(false)
    keep([])
  }
  const changed = origin?.recipe !== item
  const leave = () => {
    if (busy) return
    if (changed) {
      confirm(true)
      return
    }
    if (item) open()
    else back()
  }
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (leaving) confirm(false)
      else leave()
    }
    document.addEventListener('keydown', escape, true)
    return () => document.removeEventListener('keydown', escape, true)
  })
  const run = async (action: TemplateAction) => {
    wait(true)
    report('')
    notify('')
    try {
      const result = await window.studio.template(action)
      if (result.message) notify(result.message)
      return result
    } catch (e) {
      report(errorMessage(e))
      return {} as TemplateResult
    } finally {
      wait(false)
    }
  }
  const update = (next: Recipe) => {
    setItem(next)
    proof(undefined)
    approve(false)
    notify('')
    report('')
    confirm(false)
    if (panel === 'Preview') setPanel('Source')
  }
  const edition = origin?.edition
  const versions = editions.filter((x) => x.id === edition?.id)
  const duplicate = origin?.imported
    ? editions.find((e) => e.recipe.name === item?.name)
    : undefined
  const r = item!
  const valid = !invalidProjectName(name)
  const add = (type: Parameters<typeof insertItem>[1]) => {
    try {
      const result = insertItem(r, type, path)
      update(result.recipe)
      focus(result.file)
      setPanel('Source')
      if (type === 'folder') notify('Created ' + path + '/')
    } catch (e) {
      report(errorMessage(e))
    }
  }
  const remove = (key: string) => {
    try {
      const next = omitItem(r, key)
      update(next)
      focus(next.root)
      setPanel('Source')
      notify('Removed ' + key + '. Check dependent references in the preview.')
    } catch (e) {
      report(errorMessage(e))
    }
  }
  const save = async (id?: string) => {
    const result = await run({ type: 'save', id, recipe: r, token: preview?.token })
    if (result.editions && result.edition) {
      load(result.editions)
      setOrigin({ recipe: r, edition: result.edition })
      // Trust to compile incoming source is separate from permission to share it.
      approve(false)
      notify(
        'Saved ' +
          (result.edition.ready ? 'ready template' : 'draft') +
          ' · v' +
          result.edition.version,
      )
      keep([])
      if (panel === 'Capture') setPanel('Source')
    }
  }
  const test = async () => {
    proof(undefined)
    const result = await run({ type: 'preview', recipe: r, name })
    if (result.token) {
      proof(result)
      setPanel('Preview')
    }
  }
  const create = async () => {
    if (!preview?.token || !valid) return
    wait(true)
    try {
      await w.changeProject(name, { token: preview.token })
    } catch (e) {
      report(errorMessage(e))
    } finally {
      wait(false)
    }
  }
  const mark = () => {
    if (!code.current) return
    const { selectionStart: start, selectionEnd: end } = code.current
    if (start === end) {
      report('Select the words to replace with the first keystroke.')
      return
    }
    const next = { ...r, opening: { file, start, text: r.files[file].slice(start, end) } }
    try {
      validateRecipe(next)
      update(next)
    } catch (e) {
      report(errorMessage(e))
    }
  }
  const share = edition?.ready && !changed
  const checks = !!origin?.imported && !reviewed
  return (
    <fieldset className="recipe-frame" disabled={busy}>
      <div className="recipe-top recipe-flex">
        <button autoFocus={!item} onClick={leave}>
          <ArrowLeft />
          {item ? 'Mine' : 'New project'}
        </button>
        <strong>
          {origin?.imported
            ? 'Inspect template'
            : origin?.capture
              ? 'Save project as template'
              : item
                ? 'Template editor'
                : 'My templates'}
        </strong>
        {edition && (
          <select
            aria-label="Select version"
            disabled={changed}
            value={edition.version}
            onChange={(e) => {
              const v = versions.find((x) => x.version === Number(e.target.value))!
              open({ edition: v, recipe: v.recipe })
            }}
          >
            {versions.map((v) => (
              <option key={v.version} value={v.version}>
                v{v.version} · {v.ready ? 'Ready' : 'Draft'}
              </option>
            ))}
          </select>
        )}
        <span className="grow" />
        {item && (
          <>
            <span>Project name</span>
            <input
              aria-label="New folder name"
              maxLength={120}
              value={name}
              onChange={(e) => {
                rename(e.target.value)
                proof(undefined)
                setPanel('Source')
                report('')
              }}
            />
          </>
        )}
      </div>
      {leaving && (
        <div className="recipe-danger recipe-flex">
          <span>Discard unsaved template changes?</span>
          <button className="btn" autoFocus onClick={() => confirm(false)}>
            Keep editing
          </button>
          <button className="btn" onClick={() => open()}>
            Discard changes
          </button>
        </div>
      )}
      {!item ? (
        <Library editions={editions} open={open} load={load} run={run} w={w} />
      ) : (
        <>
          <div className="recipe-grid">
            <div className="recipe-left">
              <label>
                Template name
                <input
                  autoFocus
                  value={r.name}
                  maxLength={160}
                  onChange={(e) => update({ ...r, name: e.target.value })}
                />
              </label>
              <label>
                Title
                <input
                  placeholder="Use project name"
                  maxLength={160}
                  value={r.title}
                  onChange={(e) => update({ ...r, title: e.target.value })}
                />
              </label>
              <details className="recipe-disclosure">
                <summary>
                  <ChevronRight />
                  Document details
                </summary>
                <div className="recipe-flex">
                  <label>
                    Author
                    <input
                      placeholder="Optional"
                      maxLength={160}
                      value={r.author}
                      onChange={(e) => update({ ...r, author: e.target.value })}
                    />
                  </label>
                  <label>
                    Date
                    <input
                      placeholder="Optional"
                      maxLength={160}
                      value={r.date}
                      onChange={(e) => update({ ...r, date: e.target.value })}
                    />
                  </label>
                </div>
                <label>
                  Root file
                  <select value={r.root} onChange={(e) => update({ ...r, root: e.target.value })}>
                    {Object.keys(r.files)
                      .filter((f) => f.endsWith('.tex') && !f.includes('/'))
                      .map((f) => (
                        <option key={f}>{f}</option>
                      ))}
                  </select>
                </label>
              </details>
              <div className="recipe-tree">
                {Object.keys(r.files).map((key) => (
                  <div className="recipe-flex" key={key}>
                    <button
                      title={key}
                      aria-pressed={key === file && panel === 'Source'}
                      onClick={() => {
                        focus(key)
                        setPanel('Source')
                      }}
                    >
                      <FileText />
                      <span>{key}</span>
                    </button>
                    {key !== r.root && (
                      <button aria-label={'Remove ' + key} onClick={() => remove(key)}>
                        ×
                      </button>
                    )}
                  </div>
                ))}
                {r.chart && (
                  <div className="recipe-flex">
                    <FileImage />
                    {chartPath}
                  </div>
                )}
                {r.folders.map((key) => (
                  <div key={key} className="recipe-flex">
                    <Folder />
                    <span>{key}/</span>
                    <button aria-label={'Remove ' + key} onClick={() => remove(key)}>
                      ×
                    </button>
                  </div>
                ))}
              </div>
              <details className="recipe-disclosure">
                <summary>
                  <ChevronRight />
                  Add to template
                </summary>
                <div className="recipe-add recipe-flex">
                  <select
                    aria-label="New item"
                    value={kind}
                    onChange={(e) => {
                      const k = e.target.value as typeof kind
                      selectKind(k)
                      editPath(
                        { folder: 'appendices', section: 'sections/method.tex', file: 'notes.tex' }[
                          k
                        ],
                      )
                    }}
                  >
                    <option value="section">Section</option>
                    <option value="folder">Folder</option>
                    <option value="file">File</option>
                  </select>
                  <input
                    aria-label="Relative path"
                    value={path}
                    onChange={(e) => editPath(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        add(kind)
                      }
                    }}
                  />
                  <button
                    className="btn"
                    title="Add item"
                    aria-label="Add item"
                    onClick={() => add(kind)}
                  >
                    <Plus />
                  </button>
                </div>
                <div className="recipe-flex">
                  {!r.chart && (
                    <button className="btn" onClick={() => add('chart')}>
                      Add sample chart
                    </button>
                  )}
                  {!r.files['references.bib'] && (
                    <button className="btn" onClick={() => add('bibliography')}>
                      Add references
                    </button>
                  )}
                </div>
              </details>
            </div>

            <div className="recipe-right">
              <div className="recipe-flex recipe-switches">
                {(
                  [
                    'Source',
                    'Preview',
                    ...(origin?.capture ? ['Capture'] : []),
                    'Review',
                  ] as Panel[]
                ).map((tab) => (
                  <button
                    key={tab}
                    aria-pressed={tab === panel}
                    disabled={tab === 'Preview' && !preview?.pdf}
                    onClick={() => setPanel(tab)}
                  >
                    {tab}
                  </button>
                ))}
                <span className="grow" />
                <small>
                  {preview?.token
                    ? 'Ready'
                    : !changed && edition?.ready
                      ? 'Preview to create'
                      : 'Draft'}
                </small>
              </div>
              {panel === 'Source' && (
                <>
                  <div className="recipe-flex recipe-toolbar">
                    <strong>{file}</strong>
                    <span className="grow" />
                    <button onClick={mark}>Set opening selection</button>
                  </div>
                  <textarea
                    ref={code}
                    aria-label="Template source"
                    value={r.files[file]}
                    spellCheck={false}
                    onChange={(e) => update(setSource(r, file, e.target.value))}
                  />
                  <p>
                    Fields &nbsp; <code>&lt;&lt;title&gt;&gt;</code> ·{' '}
                    <code>&lt;&lt;author&gt;&gt;</code> · <code>&lt;&lt;date&gt;&gt;</code>
                  </p>
                  {r.opening ? (
                    <div className="recipe-flex recipe-opening">
                      <Check />
                      <span title={r.opening.text}>
                        First edit in {r.opening.file} · {r.opening.text}
                      </span>
                      <button onClick={() => update({ ...r, opening: null })}>Clear</button>
                    </div>
                  ) : (
                    <p>Opens at the top of the root file.</p>
                  )}
                </>
              )}
              {panel === 'Preview' && preview?.pdf && <TemplatePreview pdf={preview.pdf} />}
              {panel === 'Capture' && (
                <CaptureReview
                  w={w}
                  recipe={r}
                  file={file}
                  accept={(next, note) => {
                    keep([...retained, note])
                    update(next)
                    setPanel('Source')
                    notify('Included ' + note)
                  }}
                />
              )}
              {panel === 'Review' && (
                <div className="recipe-review">
                  <strong>
                    {origin?.imported
                      ? 'Inspect before trusting'
                      : share
                        ? 'Share this version'
                        : 'Review inputs'}
                  </strong>
                  {origin?.imported && (
                    <p>
                      TeX can read local files. Inspect every source before previewing. The package
                      has not run.
                    </p>
                  )}
                  {duplicate && (
                    <p>
                      Compared with {duplicate.recipe.name} v{duplicate.version} ·{' '}
                      {changes(duplicate.recipe, r).join(', ') || 'Identical'}
                    </p>
                  )}
                  {origin?.capture && (
                    <p>
                      Included · {retained.length} passages. Replaced ·{' '}
                      {Object.keys(r.files).length} neutral inputs. Left out · all original files
                      and metadata.
                    </p>
                  )}
                  {retained.map((note, i) => (
                    <p key={i}>{note}</p>
                  ))}
                  <p>Folders · {r.folders.join(', ') || 'None'}</p>
                  <p>
                    Title · {r.title || 'Follows project name'}
                    <br />
                    Author · {r.author || 'Empty'}
                    <br />
                    Date · {r.date || 'Empty'}
                  </p>
                  {Object.entries(r.files).map(([f, text]) => (
                    <details key={f}>
                      <summary>
                        {f} · {text.length} characters
                      </summary>
                      <pre>{text}</pre>
                    </details>
                  ))}
                  {r.chart && (
                    <details>
                      <summary>{chartPath} · bundled sample</summary>
                      <img src="flow.png" alt="Illustrative streamflow chart" />
                    </details>
                  )}
                  {(share || origin?.imported) && (
                    <label className="recipe-check">
                      <input
                        type="checkbox"
                        checked={reviewed}
                        onChange={(e) => {
                          approve(e.target.checked)
                          if (origin?.imported && !e.target.checked) proof(undefined)
                        }}
                      />
                      {origin?.imported
                        ? 'I reviewed these files and trust their source.'
                        : 'I reviewed the name, text, files, opening selection and rights to share.'}
                    </label>
                  )}
                  {share && (
                    <button
                      className="btn"
                      disabled={!reviewed}
                      onClick={() =>
                        void run({ type: 'export', id: edition.id, version: edition.version })
                      }
                    >
                      Export v{edition.version} to file
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
          <div className="recipe-actions recipe-flex">
            <button
              className="btn"
              disabled={
                checks || (!!edition && !changed && versions[0] === edition && edition.ready)
              }
              onClick={() => void save(edition?.id)}
            >
              {edition
                ? preview?.token
                  ? 'Save new version'
                  : 'Save draft version'
                : preview?.token
                  ? 'Save as mine'
                  : 'Save draft'}
            </button>
            {edition && (
              <button className="btn" onClick={() => void save()}>
                Save a copy
              </button>
            )}
            {duplicate && (
              <button className="btn" disabled={checks} onClick={() => void save(duplicate.id)}>
                Update as new version
              </button>
            )}
            {share && (
              <button className="btn" onClick={() => setPanel('Review')}>
                Share a copy
              </button>
            )}
            <span className="grow" />
            <button
              className={preview ? 'btn' : 'btn primary'}
              disabled={!valid || checks}
              onClick={test}
            >
              {preview ? 'Test again' : 'Preview PDF'}
            </button>
            <button
              className={preview?.token ? 'btn primary' : 'btn'}
              disabled={!preview?.token || !valid}
              onClick={create}
            >
              Create project
            </button>
          </div>
        </>
      )}
      <p role={problem ? 'alert' : 'status'} className="recipe-status">
        {busy
          ? 'Working locally…'
          : problem ||
            message ||
            (item && (invalidProjectName(name) || w.creating + '\\' + name)) ||
            'Encrypted on this device. Existing projects stay independent.'}
      </p>
    </fieldset>
  )
}
