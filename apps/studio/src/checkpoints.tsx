import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  Pin,
  Trash2,
  X,
  ArrowLeft,
  ArrowRight,
  RotateCcw,
  ShieldCheck,
  GitCompare,
} from 'lucide-react'
import { getDocument, PDFWorker } from 'pdfjs-dist'
import type { Workspace } from './workspace'
import type { Frozen, JournalStatus, Point, RecoveryInput } from './snapshot-types'
import { differences, passages, recoverPiece } from './recovery-review'
import './checkpoints.css'
type Host = { w: Workspace; close: () => void }
const api = window.studio
const err = (e: unknown) =>
  String(e).replace(/^Error: Error invoking remote method .*?: Error: /, '')
const size = (bytes: number) =>
  bytes < 1048576
    ? Math.max(1, Math.ceil(bytes / 1024)) + ' KiB'
    : (bytes / 1048576).toFixed(1) + ' MiB'
function checkFigures(w: Workspace) {
  if (Object.keys(w.project?.figureEdits ?? {}).length)
    throw Error('Save or undo the figure changes before using project checkpoints.')
}
function freeze(w: Workspace) {
  checkFigures(w)
  return api.freeze(w.project!.id, {
    kind: 'draft',
    main: w.project!.main,
    files: w.project!.files,
  })
}
function confirmRevision(w: Workspace, rev: number) {
  if (w.queue.revision !== rev || w.switching || w.review?.pending || w.trialBusy)
    throw Error('Draft changed. Compare again.')
}
async function transfer(w: Workspace, close: () => void, input: RecoveryInput) {
  checkFigures(w)
  const result = await api.recover(w.project!.id, input)
  if (result.project && result.buffers) {
    w.recovered(result.project, result.buffers)
    close()
    w.flash(
      input.kind === 'undo'
        ? 'Previous version restored.'
        : input.kind === 'rollback'
          ? 'Restore rolled back.'
          : 'Saved restored files. Undo is available in History → Project checkpoints.',
    )
    return true
  }
  return false
}

export function Sheet({
  title,
  onClose,
  busy,
  children,
}: {
  title: string
  onClose: () => void
  busy: boolean
  children: React.ReactNode
}) {
  const el = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const d = el.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      className="points-sheet"
      aria-label={title}
      ref={el}
      onMouseDown={(e) => {
        if (e.button === 0 && (e.target as Element).closest('button')) e.preventDefault()
      }}
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (!busy) onClose()
      }}
    >
      <div className="points-row points-header">
        <Archive />
        <strong>{title}</strong>
        <span className="grow" />
        <button aria-label={'Close ' + title} disabled={busy} className="icon" onClick={onClose}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}

export function ProjectCheckpoints({
  w,
  close,
  onCompare,
}: Host & { onCompare: (key: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className="btn" onClick={() => setOpen(true)}>
        <Archive />
        Project checkpoints
      </button>
      {open && (
        <Library
          w={w}
          close={close}
          cancel={() => setOpen(false)}
          onCompare={(key) => {
            setOpen(false)
            onCompare(key)
          }}
        />
      )}
    </>
  )
}
function Library({
  w,
  close,
  cancel,
  onCompare,
}: Host & { cancel: () => void; onCompare: (key: string) => void }) {
  const p = w.project!
  const [points, list] = useState<Point[]>([])
  const [journal, status] = useState<JournalStatus>()
  const [include, setInclude] = useState(false)
  const [name, setName] = useState('')
  const [pending, setPending] = useState('')
  const [locked, lock] = useState(false)
  const [remove, setRemove] = useState('')
  const [restore, setRestore] = useState<Frozen>()
  const [error, issue] = useState('')
  const busy = !!pending
  const [inventory, show] = useState(false)
  const [snapshot, setDraft] = useState<Frozen>()
  const refresh = async () => {
    status((await api.recover(p.id, { kind: 'inspect' })).status)
    list(await api.checkpoints(p.id))
  }
  const run = async (message: string, fn: () => Promise<void>, mutating = true) => {
    issue('')
    setPending(message)
    lock(mutating)
    try {
      await fn()
    } catch (e) {
      issue(err(e))
    } finally {
      setPending('')
      lock(false)
    }
  }
  useEffect(() => {
    void run(
      'Reading project inputs…',
      async () => {
        await refresh()
        setDraft(await freeze(w))
      },
      false,
    )
  }, [])
  const interrupted = journal && journal.state !== 'applied'
  const retain = () =>
    run(include ? 'Rebuilding the PDF…' : 'Saving locally…', async () => {
      if (!snapshot) return
      const fresh = await freeze(w)
      if (fresh.hash !== snapshot.hash) {
        setDraft(fresh)
        throw Error('Inputs changed. Review the updated file list before saving.')
      }
      if (include) {
        const built = await api.renderFrozen(p.id, fresh.token)
        if (!built) return
        if (!built.ok || !built.pdf)
          throw Error(
            built.diagnostics[0]?.message ||
              'Cannot rebuild. Uncheck the PDF option to save inputs alone.',
          )
      }
      list(
        await api.checkpoints(p.id, {
          kind: 'save',
          token: fresh.token,
          label: name.trim(),
          includePdf: include,
        }),
      )
      setName('')
      setInclude(false)
    })
  const recover = (kind: 'undo' | 'resume' | 'rollback') =>
    run('Checking files…', async () => {
      await transfer(w, close, { kind, files: p.files })
    })
  return (
    <Sheet title="Project checkpoints" busy={locked} onClose={cancel}>
      <div className="points-body">
        {journal && (
          <div className="points-row points-journal">
            <span>
              {interrupted
                ? 'Interrupted restore · ' +
                  journal.done.length +
                  ' of ' +
                  journal.paths.length +
                  ' paths complete'
                : (journal.proposed ? 'Last proposal · ' : 'Last restore · ') +
                  journal.paths.length +
                  (journal.paths.length === 1 ? ' file' : ' files')}
              <details>
                <summary>Review paths</summary>
                {journal.paths.map((path) => (
                  <div key={path}>
                    {path} · {journal.done.includes(path) ? 'Complete' : 'Pending'}
                  </div>
                ))}
              </details>
            </span>
            <span className="grow" />
            {interrupted ? (
              <>
                {journal.state === 'pending' && (
                  <button className="btn" disabled={busy} onClick={() => recover('resume')}>
                    Resume restore
                  </button>
                )}
                <button className="btn" disabled={busy} onClick={() => recover('rollback')}>
                  Roll back
                </button>
              </>
            ) : (
              <button className="btn" disabled={busy} onClick={() => recover('undo')}>
                <RotateCcw />
                {journal.proposed ? 'Undo proposal' : 'Undo restore'}
              </button>
            )}
          </div>
        )}
        {!interrupted && (
          <form
            className="points-form"
            onSubmit={(e) => {
              e.preventDefault()
              void retain()
            }}
          >
            <div className="points-row">
              <input
                aria-label="Checkpoint name"
                placeholder="Checkpoint name"
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button
                className="btn primary"
                disabled={busy || !name.trim() || !snapshot}
                type="submit"
              >
                Save locally
              </button>
            </div>
            <div className="points-row points-hint">
              <label>
                <input
                  type="checkbox"
                  checked={include}
                  onChange={(e) => setInclude(e.target.checked)}
                />{' '}
                Rebuild and retain PDF
              </label>
              <span className="grow" />
              {snapshot && (
                <button type="button" aria-expanded={inventory} onClick={() => show(!inventory)}>
                  Inputs ·{' '}
                  {Object.keys(snapshot.files).length + Object.keys(snapshot.assets).length}
                  {w.unsaved.length > 0 && ' · ' + w.unsaved.length + ' unsaved'}
                  {inventory ? ' · Hide details' : ' · Details'}
                </button>
              )}
            </div>
            {snapshot && inventory && (
              <div className="points-inventory">
                <strong>Root · {snapshot.main}</strong>
                {[...Object.keys(snapshot.files), ...Object.keys(snapshot.assets)]
                  .sort()
                  .map((n) => (
                    <div key={n}>{n}</div>
                  ))}
                <p>
                  Includes supported source files and compiler inputs. Skips hidden items, links,
                  build directories and the output PDF.
                </p>
              </div>
            )}
          </form>
        )}
        <div className="points-row points-heading">
          <strong>Saved versions</strong>
          <span className="grow" />
          <small>{size(points.reduce((n, p) => n + p.bytes, 0))} of 500 MiB</small>
        </div>
        {!points.length && !busy && (
          <p>A checkpoint saves your draft, figures and bibliography together.</p>
        )}
        {points.map((point) => (
          <div key={point.key} className="points-entry">
            <div className="points-row">
              <div className="points-title">
                <strong>{point.label}</strong>
                <small>
                  {new Date(point.at).toLocaleString()} · {size(point.bytes)}
                  {point.pdf ? ' · Recorded PDF' : ''}
                </small>
              </div>
              <span className="grow" />
              {point.unavailable ? (
                <small>Protected · Cannot verify this copy</small>
              ) : (
                <>
                  <button className="btn" disabled={busy} onClick={() => onCompare(point.key)}>
                    <GitCompare />
                    Compare
                  </button>
                  <button
                    className="btn"
                    disabled={busy || !!interrupted}
                    onClick={() =>
                      run(
                        'Opening…',
                        async () =>
                          setRestore(
                            await api.freeze(p.id, { kind: 'checkpoint', key: point.key }),
                          ),
                        false,
                      )
                    }
                  >
                    Restore…
                  </button>
                  <button
                    className="icon"
                    disabled={busy}
                    title={point.pinned ? 'Unpin' : 'Pin to protect'}
                    aria-label={(point.pinned ? 'Unpin ' : 'Pin ') + point.label}
                    aria-pressed={point.pinned}
                    onClick={() =>
                      run('Updating…', async () => {
                        setRemove('')
                        list(
                          await api.checkpoints(p.id, {
                            kind: 'pin',
                            key: point.key,
                            pinned: !point.pinned,
                          }),
                        )
                      })
                    }
                  >
                    <Pin />
                  </button>
                  <button
                    className="icon"
                    disabled={busy || point.pinned}
                    title={point.pinned ? 'Unpin before deleting' : 'Delete'}
                    aria-label={'Delete ' + point.label}
                    onClick={() => setRemove(point.key)}
                  >
                    <Trash2 />
                  </button>
                </>
              )}
            </div>
            {remove === point.key && (
              <div className="points-row">
                Delete this local version{point.pdf ? ' and its PDF' : ''}?
                <button className="btn" onClick={() => setRemove('')}>
                  Keep
                </button>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    run('Deleting…', async () => {
                      list(await api.checkpoints(p.id, { kind: 'delete', key: point.key }))
                      setRemove('')
                    })
                  }
                >
                  Delete checkpoint
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
      {pending && (
        <p className="points-alert" role="status">
          {pending}
        </p>
      )}
      {error && (
        <p className="points-alert" role="alert">
          {error}
        </p>
      )}
      <div className="points-row points-foot">
        <ShieldCheck />
        Encrypted for this Windows account. File checkpoints are separate.
      </div>
      {restore && (
        <Restore
          w={w}
          close={close}
          from={restore}
          cancel={() => {
            setRestore(undefined)
            // Reading metadata must not consume the next Escape. Keep only
            // controls that can change the saved versions disabled.
            void run('Refreshing…', refresh, false)
          }}
        />
      )}
    </Sheet>
  )
}

export function RestoreButton({ w, close, snapshot }: Host & { snapshot: Frozen }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}>Restore…</button>
      {open && <Restore w={w} close={close} from={snapshot} cancel={() => setOpen(false)} />}
    </>
  )
}

export function FirstPage({
  pdf,
  page = 1,
  label = 'Restored page',
  count,
}: {
  pdf: Uint8Array
  page?: number
  label?: string
  count?: (total: number) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [status, display] = useState<'loading' | 'ready' | 'error'>('loading')
  useEffect(() => {
    display('loading')
    const local = (name: string) => new URL(name, document.baseURI).href
    const port = new Worker(local('pdf.worker.mjs'), { type: 'module' })
    const worker = PDFWorker.fromPort({ port })
    const loader = getDocument({
      worker,
      data: new Uint8Array(pdf),
      isEvalSupported: false,
      maxImageSize: 24_000_000,
      cMapUrl: local('cmaps/'),
      cMapPacked: true,
      standardFontDataUrl: local('standard_fonts/'),
    })
    let gone = false
    loader.promise
      .then((doc) => {
        if (!gone) count?.(doc.numPages)
        return doc.getPage(page)
      })
      .then(async (page) => {
        if (gone) return
        const { width, height } = page.getViewport({ scale: 1 })
        const v = page.getViewport({ scale: Math.min(2, 2048 / Math.max(width, height)) })
        const c = canvas.current!
        c.width = v.width
        c.height = v.height
        await page.render({ canvasContext: c.getContext('2d')!, viewport: v }).promise
        if (!gone) display('ready')
      })
      .catch(() => {
        if (!gone) display('error')
      })
    return () => {
      gone = true
      void loader.destroy().catch(() => {})
      worker.destroy()
      port.terminate()
    }
  }, [pdf, page])
  return status === 'error' ? (
    <span>Page unavailable in this version.</span>
  ) : (
    <>
      {status === 'loading' && <small>Rendering page…</small>}
      <canvas key={page} ref={canvas} aria-label={label} aria-busy={status === 'loading'} />
    </>
  )
}
function Restore({ w, from, cancel, close }: Host & { from: Frozen; cancel: () => void }) {
  const p = w.project!
  const [baseline, setBase] = useState<Frozen>()
  const [revision] = useState(w.queue.revision)
  const [chosen, setChosen] = useState<string[]>([])
  const [file, select] = useState(w.active)
  const [error, issue] = useState('')
  const [busy, setBusy] = useState('')
  const [proof, setProof] = useState<Uint8Array>()
  const [piece, choose] = useState(0)
  const run = async (message: string, fn: () => Promise<void>) => {
    setBusy(message)
    issue('')
    try {
      confirmRevision(w, revision)
      await fn()
    } catch (e) {
      issue(err(e))
    } finally {
      setBusy('')
    }
  }
  useEffect(() => {
    void run('Reading the current draft…', async () => setBase(await freeze(w)))
  }, [])
  const changes = useMemo(() => (baseline ? differences(baseline, from) : []), [baseline, from])
  const active = changes.find((c) => c.name === file) ?? changes[0]
  const name = active?.name
  const current = baseline?.files[name]
  const previous = from.files[name]
  const both = typeof current === 'string' && typeof previous === 'string'
  const candidates = useMemo(() => (both ? passages(current, previous) : []), [current, previous])
  const selected = candidates[piece]
  const fileRestore = (partial: boolean) =>
    run('Saving a safety checkpoint…', async () => {
      if (!baseline || !both) return
      const text = partial ? recoverPiece(current, selected) : previous
      const live = await freeze(w)
      if (live.hash !== baseline.hash) throw Error('Draft changed. Compare again.')
      await api.checkpoints(p.id, {
        kind: 'save',
        token: live.token,
        label: 'Before restoring ' + name.slice(-65),
      })
      confirmRevision(w, revision)
      close()
      w.reviewVersion({
        file: name,
        text,
        time: Date.now(),
        label: from.label,
        projectRestore: true,
      })
    })
  const preview = () =>
    run('Rebuilding selected files…', async () => {
      if (!baseline) return
      setProof(undefined)
      const staged = await api.freeze(p.id, {
        kind: 'preview',
        draft: baseline.token,
        target: from.token,
        paths: chosen,
      })
      const result = await api.renderFrozen(p.id, staged.token)
      if (!result) return
      if (!result.ok || !result.pdf)
        throw Error(
          result.diagnostics[0]?.message ||
            'Selected files did not build. Check the required inputs.',
        )
      setProof(result.pdf)
    })
  const diskRestore = () =>
    run('Checking and saving the reviewed paths…', async () => {
      if (!baseline || !proof) return
      await transfer(w, close, {
        kind: 'apply',
        draft: baseline.token,
        target: from.token,
        paths: chosen,
        files: p.files,
      })
    })
  return (
    <Sheet title="Review restore" busy={!!busy && !!baseline} onClose={cancel}>
      <div className="points-body">
        <div className="points-row points-info">
          {from.label}
          <span>→</span>Current draft
          <span className="grow" />
          {w.unsaved.length > 0 && (
            <span>
              {w.unsaved.length} unsaved {w.unsaved.length === 1 ? 'file' : 'files'}
            </span>
          )}
        </div>
        {baseline && !changes.length && <p>All project inputs already match.</p>}
        {active && (
          <div className="restore-grid">
            <div>
              <strong>Files to save</strong>
              {changes.map((c) => (
                <div key={c.name} className="restore-pick">
                  <input
                    type="checkbox"
                    aria-label={'Include ' + c.name}
                    disabled={!!busy || !!c.blocked}
                    checked={chosen.includes(c.name)}
                    onChange={(e) => {
                      setProof(undefined)
                      setChosen(
                        e.target.checked ? [...chosen, c.name] : chosen.filter((n) => n !== c.name),
                      )
                    }}
                  />
                  <button
                    aria-current={c.name === name}
                    onClick={() => {
                      select(c.name)
                      choose(0)
                      setProof(undefined)
                    }}
                  >
                    {c.name}
                    <small>
                      {c.blocked || c.action}
                      {w.unsaved.some(([path]) => path === c.name) ? ' · Unsaved' : ''}
                      {c.replaced ? ' · New file identity' : ''}
                    </small>
                  </button>
                </div>
              ))}
            </div>
            <div className="restore-details">
              {proof ? (
                <>
                  <strong>Rebuilt preview · Page 1</strong>
                  <FirstPage pdf={proof} />
                </>
              ) : (
                <>
                  <strong>{name}</strong>
                  {active.replaced && (
                    <p role="alert">
                      The file at this path was replaced on disk. Check its contents before
                      restoring.
                    </p>
                  )}
                  {typeof current === 'string' || typeof previous === 'string' ? (
                    <>
                      <small>Current draft</small>
                      <pre className="restore-old">
                        {selected ? selected.lead : ''}
                        {selected ? (
                          <mark>{selected.before || '∅'}</mark>
                        ) : (
                          (current ?? 'Not present')
                        )}
                        {selected?.tail}
                      </pre>
                      <small>From {from.label}</small>
                      <pre className="restore-new">
                        {selected ? selected.lead : ''}
                        {selected ? (
                          <mark>{selected.after || '∅'}</mark>
                        ) : (
                          (previous ?? 'Not present')
                        )}
                        {selected?.tail}
                      </pre>
                    </>
                  ) : (
                    <p>
                      Asset ·{' '}
                      {baseline?.assets[name] ? size(baseline.assets[name].length) : 'Absent'} →{' '}
                      {from.assets[name] ? size(from.assets[name].length) : 'Absent'}
                    </p>
                  )}
                  {both && !active.blocked && (
                    <>
                      {selected && candidates.length > 1 && (
                        <div className="points-row">
                          <button
                            className="icon"
                            aria-label="Previous passage"
                            disabled={!piece}
                            onClick={() => choose(piece - 1)}
                          >
                            <ArrowLeft />
                          </button>
                          Passage {piece + 1} of {candidates.length}
                          <button
                            className="icon"
                            aria-label="Next passage"
                            disabled={piece === candidates.length - 1}
                            onClick={() => choose(piece + 1)}
                          >
                            <ArrowRight />
                          </button>
                        </div>
                      )}
                      {selected && !selected.unique && (
                        <p>Repeated context. Review the entire file instead.</p>
                      )}
                      <div className="points-row">
                        {selected && (
                          <button
                            className="btn"
                            disabled={!!busy || !selected.unique}
                            onClick={() => fileRestore(true)}
                          >
                            Review passage
                          </button>
                        )}
                        <button
                          className="btn"
                          disabled={!!busy}
                          onClick={() => fileRestore(false)}
                        >
                          Review file
                        </button>
                      </div>
                      <small>
                        Review in the editor before accepting. A local safety checkpoint preserves
                        your unsaved text.
                      </small>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>
      {error && (
        <p className="points-alert" role="alert">
          {error}
        </p>
      )}
      {busy && (
        <p className="points-alert" role="status">
          {busy}
        </p>
      )}
      <div className="points-row points-foot">
        <span>{chosen.length} selected · Checked paths will change on disk.</span>
        <span className="grow" />
        <button className="btn" disabled={!!busy} onClick={cancel}>
          Cancel
        </button>
        {proof ? (
          <button className="btn primary" disabled={!!busy} onClick={diskRestore}>
            Save restored files…
          </button>
        ) : (
          <button className="btn primary" disabled={!chosen.length || !!busy} onClick={preview}>
            Preview selected
          </button>
        )}
      </div>
    </Sheet>
  )
}
