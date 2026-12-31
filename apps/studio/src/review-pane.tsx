import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { EditorView } from '@codemirror/view'
import { X, Pin as PinIcon, CircleCheck, ArrowUpRight } from 'lucide-react'
import type { Workspace } from './workspace'
import { checkRows, type Finding } from './checks'
import { anchorInput, locate, pinPoint, type Anchor, type Pin, type PinAction } from './pins'
import type { Point } from './snapshot-types'
import { sourceBlock } from './source-block'
import './review-pane.css'

type Props = { w: Workspace; close: () => void }
const api = window.studio
const message = (e: unknown) =>
  String(e)
    .replace(/^Error: Error invoking remote method '[^']+': (Error: )?/, '')
    .replace(/^Error: /, '')
const digest = async (bytes: Uint8Array) => {
  const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('')
}
const sourceVersion = (s: string) => digest(new TextEncoder().encode(s))
const assetVersion = async (id: string, asset: string) => digest((await api.asset(id, asset)).bytes)
function Checks({ w, close }: Props) {
  const p = w.project!
  const [points, setPoints] = useState<Point[]>([])
  const [key, setKey] = useState('')
  const [path, setPath] = useState(p.assets[0] || '')
  const [comparison, record] = useState<Finding>()
  const [waiting, setWaiting] = useState(false)
  const [requested, setRequested] = useState(false)
  const [message, show] = useState('')
  const evidence = w.checks
  useEffect(() => {
    void api.checkpoints(p.id).then(
      (v) => {
        setPoints(v)
        setKey(v[0]?.key || '')
      },
      () => show('Project checkpoints unavailable.'),
    )
  }, [])
  useEffect(() => setRequested(false), [evidence])
  async function compare() {
    setWaiting(true)
    const title = 'Figure comparison'
    try {
      const point = points.find((v) => v.key === key)!
      const snapshot = await api.freeze(p.id, { kind: 'checkpoint', key })
      const asset = snapshot.assets[path]
      if (!asset)
        return record({
          title,
          state: 'Skipped',
          detail: path + ' is missing from ' + point.label + '.',
        })
      const same = (await digest(asset)) === (await assetVersion(p.id, path))
      record({
        title,
        state: same ? 'Passed' : 'Issue',
        detail:
          path +
          ' · ' +
          (same ? 'Identical file bytes' : 'Different file bytes') +
          ' against ' +
          point.label +
          ' · ' +
          new Date().toLocaleTimeString(),
      })
    } catch {
      record({
        title,
        state: 'Skipped',
        detail: 'The selected checkpoint or current image is unavailable.',
      })
    } finally {
      setWaiting(false)
    }
  }
  const items = checkRows(evidence, w.queue.revision, comparison)
  return (
    <section className="audit-body">
      <div className="audit-head">
        <div>
          <strong>{p.main}</strong>
          <small>
            {evidence
              ? 'Checked revision ' +
                evidence.revision +
                ' · ' +
                new Date(evidence.at).toLocaleTimeString()
              : 'No completed checks yet'}
          </small>
        </div>
        <button
          className="btn"
          disabled={requested || !!w.error || w.trialBusy || w.showingTrial}
          onClick={() => {
            setRequested(true)
            w.queue.full()
          }}
        >
          {requested ? 'Checking…' : 'Run again'}
        </button>
      </div>
      {w.showingTrial && (
        <p>Checks cover the writing draft. Return from proposal preview before running again.</p>
      )}
      <div className="audit-rows" aria-live="polite">
        {items.map((item, i) => (
          <div className="audit-result" key={i}>
            <strong data-outcome={item.state}>{item.state}</strong>
            <div>
              <b>{item.title}</b>
              <div>{item.detail}</div>
            </div>
            {item.file && Object.hasOwn(p.files, item.file) && item.state !== 'Stale' && (
              <button
                className="btn"
                onClick={() => {
                  close()
                  w.go(item.file!, item.line || 1)
                }}
              >
                {item.file} · {item.line || 1}
                <ArrowUpRight />
              </button>
            )}
          </div>
        ))}
      </div>
      {points.length && p.assets.length ? (
        <div className="audit-actions">
          <select
            aria-label="Comparison checkpoint"
            value={key}
            onChange={(e) => {
              setKey(e.target.value)
              record(undefined)
            }}
          >
            {points.map((v) => (
              <option key={v.key} value={v.key}>
                {v.label}
              </option>
            ))}
          </select>
          <select
            aria-label="Comparison figure"
            value={path}
            onChange={(e) => {
              setPath(e.target.value)
              record(undefined)
            }}
          >
            {p.assets.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
          <button className="btn" disabled={waiting} onClick={compare}>
            Compare bytes
          </button>
        </div>
      ) : (
        <small>
          {message ||
            (!p.assets.length
              ? 'No project figures to compare.'
              : 'Compare figures after saving a project checkpoint.')}
        </small>
      )}
    </section>
  )
}
function selection(w: Workspace) {
  const target = w.target(),
    doc = w.editor.state.doc
  const block = sourceBlock(doc, target.line)
  const whole = doc.sliceString(block.from, block.to)
  const figure =
    /\\begin\{(?:wrap)?figure\*?\}/.test(whole) &&
    block.to >= target.start + target.selection.length
  const quote = figure || !target.selection ? whole : target.selection
  const start = figure || !target.selection ? block.from : target.start
  const input = anchorInput(target.file, target.text, start, quote, w.project!.assets)
  const point = w.canCapture ? pinPoint(input, input, w.last!.sync) : undefined
  const crop = w.region
  const same =
    crop &&
    crop.rev === target.rev &&
    crop.file === target.file &&
    crop.start === target.start &&
    crop.selection === target.selection
  return {
    ...input,
    page: same ? crop.page : point?.page,
    rect: same ? crop.rect : undefined,
    image: same ? crop.dataUrl : undefined,
  }
}
function Pins({ w, close, visible }: { visible: boolean } & Props) {
  const p = w.project!
  const [list, setList] = useState<Pin[]>([])
  const [signatures, saveHashes] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [note, write] = useState('')
  const [alert, warn] = useState('')
  const [filter, choose] = useState('All')
  const [remove, confirm] = useState('')
  const [relink, prepare] = useState('')
  let input: ReturnType<typeof selection> | undefined,
    why = ''
  try {
    input = selection(w)
  } catch (e) {
    why = message(e)
  }
  const make = async (): Promise<Anchor> => {
    if (!input) throw Error(why)
    const { image, ...anchor } = input
    return {
      ...anchor,
      version: await sourceVersion(p.files[input.file]),
      signature: input.asset ? await assetVersion(p.id, input.asset) : undefined,
    }
  }
  const act = async (produce?: () => Promise<PinAction>) => {
    if (busy) return
    setBusy(true)
    warn('')
    try {
      const action = await produce?.()
      const notes = await api.pins(p.id, action)
      const hashes: Record<string, string> = {}
      for (const pin of notes) {
        const name = (pin.linked || pin.original).asset
        if (name && !Object.hasOwn(hashes, name))
          hashes[name] = await assetVersion(p.id, name).catch(() => '')
      }
      saveHashes(hashes)
      setList(notes)
      if (action?.kind === 'save') {
        write('')
        choose('All')
      }
      if (action?.kind === 'link' || action?.kind === 'reopen') choose('All')
      confirm('')
      prepare('')
    } catch (e) {
      warn(message(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (visible) void act()
  }, [visible])
  const rows = list
    .map((pin) => {
      const anchor = pin.linked || pin.original
      const match = locate(anchor, p.files, signatures)
      const state = pin.resolved ? 'Resolved' : match.found ? 'Open' : 'Unplaced'
      const point =
        match.found && w.canCapture ? pinPoint(anchor, match.found, w.last!.sync) : undefined
      return { pin, anchor, match, state, point }
    })
    .filter((r) => filter === 'All' || filter === r.state)
  return (
    <section className="audit-body">
      <div className="audit-note">
        <div>
          <b>{input ? 'Pin selection · ' + input.file + ' · ' + input.line : 'Pin selection'}</b>
          {input?.page && <> · p. {input.page}</>}
        </div>
        {input?.image && (
          <div className="region-copy">
            <img src={input.image} alt="Selected PDF region" />
            <button
              className="btn"
              onClick={async () => {
                try {
                  const bytes = Uint8Array.from(atob(input.image!.split(',')[1]), (char) =>
                    char.charCodeAt(0),
                  )
                  await navigator.clipboard.write([
                    new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) }),
                  ])
                  close()
                  w.flash('PDF region copied. Paste it wherever you need it.')
                } catch {
                  warn('Could not copy the selected image.')
                }
              }}
            >
              Copy image
            </button>
          </div>
        )}
        {input ? <pre>{input.quote}</pre> : <small>{why}</small>}
        <textarea
          aria-label="Review note"
          value={note}
          placeholder="Leave a private note for this passage…"
          rows={2}
          maxLength={2000}
          onChange={(e) => write(e.target.value)}
        />
        <div className="audit-actions">
          <small>Encrypted on this PC · Outside Git</small>
          <span className="grow" />
          <button
            className="btn primary"
            disabled={!input || busy || !note.trim()}
            onClick={() => act(async () => ({ kind: 'save', note, anchor: await make() }))}
          >
            Save pin
          </button>
        </div>
      </div>
      <div className="audit-actions">
        {['All', 'Open', 'Unplaced', 'Resolved'].map((k) => (
          <button key={k} aria-pressed={k === filter} onClick={() => choose(k)}>
            {k}
          </button>
        ))}
        <span className="grow" />
        <small role="status">{busy ? 'Checking locations…' : rows.length + ' shown'}</small>
      </div>
      {alert && <p role="alert">{alert}</p>}
      {!rows.length && !busy && !alert && (
        <p>
          {list.length
            ? 'No pins match this filter.'
            : 'Click a PDF passage or select source, then leave a note.'}
        </p>
      )}
      {rows.map(({ pin, anchor, match: { found, reason, candidates }, state, point }) => (
        <article key={pin.id} className="audit-pin">
          <div className="audit-actions">
            <b data-outcome={found ? state : 'Issue'}>
              {found ? state : 'Needs location · ' + reason}
            </b>
            {anchor.label && <span>{anchor.label}</span>}
            <span className="grow" />
            <small>{new Date(pin.at).toLocaleString()}</small>
          </div>
          <p>{pin.note}</p>
          {found && (
            <div className="audit-actions">
              <button
                className="btn"
                onClick={() => {
                  close()
                  w.go(found.file, found.line)
                  w.editor.dispatch({
                    selection: { anchor: found.start, head: found.start + anchor.quote.length },
                    effects: EditorView.scrollIntoView(found.start, { y: 'center' }),
                  })
                  if (point) w.preview.reveal(point.page, point.x, point.y)
                }}
              >
                Show in draft · {found.file} {found.line}
                {point ? ' · p. ' + point.page : ''}
              </button>
            </div>
          )}
          {candidates?.map((c) => (
            <div key={c.file + c.start}>
              <button
                className="btn"
                onClick={() => {
                  close()
                  w.go(c.file, c.line)
                }}
              >
                Inspect candidate · {c.file} {c.line}
              </button>
              <pre>{c.excerpt}</pre>
            </div>
          ))}
          <details>
            <summary>
              Original · {pin.original.file} {pin.original.line}
              {pin.original.page ? ' · p. ' + pin.original.page : ''}
            </summary>
            <pre>{pin.original.quote}</pre>
            <small>
              Source {pin.original.version.slice(0, 10)}
              {pin.original.rect ? ' · PDF region selected' : ''}
            </small>
            {pin.original.asset && (
              <small>
                {pin.original.asset} · {pin.original.signature?.slice(0, 10)}
              </small>
            )}
            {pin.resolved && (
              <small>
                Resolved {new Date(pin.resolved.at).toLocaleString()} ·{' '}
                {pin.resolved.version.slice(0, 10)}
              </small>
            )}
          </details>
          {relink === pin.id && input && (
            <div>
              <b>Use the current selection instead?</b>
              <pre>{input.quote}</pre>
            </div>
          )}
          <div className="audit-actions">
            {pin.resolved ? (
              <button
                disabled={busy}
                onClick={() => act(async () => ({ kind: 'reopen', id: pin.id }))}
              >
                Reopen
              </button>
            ) : (
              found && (
                <button
                  disabled={busy}
                  onClick={() =>
                    act(async () => ({
                      kind: 'resolve',
                      id: pin.id,
                      version: await sourceVersion(p.files[found.file]),
                    }))
                  }
                >
                  Resolve
                </button>
              )
            )}
            {relink === pin.id ? (
              <>
                <button
                  disabled={busy || !input}
                  className="btn"
                  onClick={() =>
                    act(async () => ({ kind: 'link', id: pin.id, anchor: await make() }))
                  }
                >
                  Confirm location
                </button>
                <button onClick={() => prepare('')}>Cancel</button>
              </>
            ) : (
              <button
                disabled={busy || !input}
                onClick={() => {
                  prepare(pin.id)
                  confirm('')
                }}
              >
                Relink selection
              </button>
            )}
            <span className="grow" />
            {remove === pin.id ? (
              <>
                <button
                  disabled={busy}
                  onClick={() => act(async () => ({ kind: 'remove', id: pin.id }))}
                >
                  Delete pin permanently
                </button>
                <button onClick={() => confirm('')}>Cancel</button>
              </>
            ) : (
              <button
                disabled={busy}
                onClick={() => {
                  confirm(pin.id)
                  prepare('')
                }}
              >
                Delete
              </button>
            )}
          </div>
        </article>
      ))}
    </section>
  )
}
export function ReviewPane({ w, initial, close }: Props & { initial: 'checks' | 'pins' }) {
  const [side, change] = useState(initial)
  const frame = useRef<HTMLDialogElement>(null)
  const [origin] = useState(() => ({
    selection: w.editor.state.selection,
    file: w.active,
    version: w.queue.revision,
    top: w.editor.scrollDOM.scrollTop,
    left: w.editor.scrollDOM.scrollLeft,
  }))
  const dismiss = () => {
    // Chromium's native dialog return focus can move a contenteditable
    // selection. Put the original range back after the focus handoff.
    frame.current?.close()
    w.region = undefined
    w.editor.focus()
    if (w.active === origin.file && w.queue.revision === origin.version) {
      w.editor.dispatch({ selection: origin.selection })
      w.editor.scrollDOM.scrollTop = origin.top
      w.editor.scrollDOM.scrollLeft = origin.left
    }
    close()
  }
  useLayoutEffect(() => {
    const el = frame.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      className="audit"
      ref={frame}
      aria-label="Checks and pins"
      onMouseDown={(e) => {
        // A fast click → Escape can remove a selected button before the
        // editor has seen Chromium's asynchronous selectionchange event.
        if (e.button === 0 && (e.target as Element).closest('button')) e.preventDefault()
      }}
      onCancel={(e) => {
        e.preventDefault()
        dismiss()
      }}
    >
      <div className="audit-tabs">
        <button aria-pressed={side === 'checks'} onClick={() => change('checks')}>
          <CircleCheck />
          Checks
        </button>
        <button aria-pressed={side === 'pins'} onClick={() => change('pins')}>
          <PinIcon />
          Review pins
        </button>
        <span className="grow" />
        <button className="icon" aria-label="Close checks and pins" onClick={dismiss}>
          <X />
        </button>
      </div>
      <div hidden={side !== 'checks'}>
        <Checks w={w} close={close} />
      </div>
      <div hidden={side !== 'pins'}>
        <Pins visible={side === 'pins'} w={w} close={close} />
      </div>
    </dialog>
  )
}
