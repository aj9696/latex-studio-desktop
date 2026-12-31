import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowLeftRight, RefreshCcw } from 'lucide-react'
import type { Workspace } from './workspace'
import type { HistoryCommit } from './history-types'
import type { Frozen, Point } from './snapshot-types'
import { RestoreButton } from './checkpoints'
import { compareInputs } from './compare'
import { PairContent } from './compare-content'
import './compare.css'

export type Pair = {
  a: string
  b: string
  path: string
  options: HistoryCommit[]
  labels: Record<string, string>
}
const git = (value: string) => value !== 'draft' && !value.startsWith('point:')
const api = window.studio
const errorText = (error: Error) =>
  error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
type Loaded = { a: Frozen; b: Frozen; key: string; base?: string; revision: number }

export function PairViewer({
  w,
  initial,
  close,
  back,
}: {
  w: Workspace
  initial: Pair
  close: () => void
  back: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const p = w.project!
  const [points, setPoints] = useState<Point[]>([])
  const [options, setOptions] = useState(initial)
  const [since, setSince] = useState(false)
  const [all, listAll] = useState(false)
  const [path, select] = useState(initial.path)
  const [issue, setIssue] = useState('')
  const [pair, setPair] = useState<Loaded>()
  const [version, advance] = useState(0)
  const [pending, update] = useState(0)
  const cache = useRef(new Map<string, { snapshot: Frozen; revision: number }>())
  const { a, b } = options
  const splitAllowed = git(a) && git(b) && a !== b
  const key = [a, b, since, version].join('/')
  const loaded = pair?.key === key ? pair : undefined
  const labels = new Map([
    ['draft', 'Working draft'],
    ...initial.options.map(
      (c) => [c.id, c.id.slice(0, 8) + ' · ' + (initial.labels[c.id] || c.subject)] as const,
    ),
  ])
  for (const item of points)
    if (!item.unavailable) labels.set('point:' + item.key, 'Checkpoint · ' + item.label)
  for (const pinned of [initial.a, initial.b])
    if (!labels.has(pinned)) labels.set(pinned, pinned.slice(0, 8))
  useLayoutEffect(() => {
    const box = dialog.current!
    box.showModal()
    return () => box.close()
  }, [])
  useEffect(() => {
    void api.checkpoints(p.id).then(setPoints, () => {})
  }, [p.id])
  useEffect(() => {
    let closed = false
    setIssue('')
    async function freeze(ref: string) {
      if (ref === 'draft' && Object.keys(p.figureEdits ?? {}).length)
        throw Error('Save or undo the figure changes before comparing the draft.')
      const old = cache.current.get(ref)
      if (old) return old
      const revision = w.queue.revision
      const snapshot = await api.freeze(
        p.id,
        ref === 'draft'
          ? { kind: 'draft', main: p.main, files: p.files }
          : git(ref)
            ? { kind: 'git', commit: ref, main: p.main }
            : { kind: 'checkpoint', key: ref.slice(6) },
      )
      const value = { snapshot, revision }
      if (!closed) cache.current.set(ref, value)
      return value
    }
    async function load() {
      const base = since ? await api.commonRevision(p.id, a, b) : undefined
      if (closed) return
      const left = base || a
      for (const ref of cache.current.keys())
        if (ref !== left && ref !== b && ref !== 'draft') cache.current.delete(ref)
      const l = await freeze(left)
      if (closed) return
      const r = await freeze(b)
      if (!closed)
        setPair({
          a: l.snapshot,
          b: r.snapshot,
          base,
          key,
          revision: a === 'draft' ? l.revision : r.revision,
        })
    }
    load().catch((e) => {
      if (!closed) setIssue(errorText(e))
    })
    return () => {
      closed = true
    }
  }, [key])
  const changes = useMemo(() => (loaded ? compareInputs(loaded.a, loaded.b) : []), [loaded])
  const modified = changes.filter((c) => c.status !== 'Same')
  const rows = all || !modified.length ? changes : modified
  const selected = rows.find((c) => c.a === path || c.b === path) || rows[0]
  const swap = () => {
    setOptions({ ...options, a: b, b: a })
  }
  const refresh = () => {
    cache.current.clear()
    advance(version + 1)
  }
  const stale = !!loaded && (a === 'draft' || b === 'draft') && loaded.revision !== w.queue.revision
  const endpoint = (side: 'a' | 'b') => (
    <label>
      <b>{side.toUpperCase()}</b>
      <select
        disabled={!!pending}
        aria-label={'Version ' + side.toUpperCase()}
        value={options[side]}
        onChange={(e) => {
          setSince(false)
          setOptions({ ...options, [side]: e.target.value })
        }}
      >
        {[...labels].map(([key, val]) => (
          <option key={key} value={key}>
            {val}
          </option>
        ))}
      </select>
    </label>
  )
  return (
    <dialog
      ref={dialog}
      className="rev-window pair-window"
      aria-label="Compare versions"
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        back()
      }}
    >
      <div className="rev-top">
        <button className="btn" onClick={back}>
          <ArrowLeft />
          History
        </button>
        <strong>Compare</strong>
        {endpoint('a')}
        <button className="icon" aria-label="Swap versions" disabled={!!pending} onClick={swap}>
          <ArrowLeftRight />
        </button>
        {endpoint('b')}
        {splitAllowed && (
          <select
            className="compare-mode"
            disabled={!!pending}
            aria-label="Comparison mode"
            value={since ? 'split' : 'direct'}
            onChange={(e) => setSince(e.target.value === 'split')}
          >
            <option value="direct">Direct A → B</option>
            <option value="split">Changes since split</option>
          </select>
        )}
        <button
          className="icon"
          disabled={!!pending}
          onClick={refresh}
          aria-label="Refresh comparison"
          title="Refresh snapshots"
        >
          <RefreshCcw />
        </button>
      </div>
      {stale && (
        <p role="alert" className="rev-tip">
          Newer edits available. Refresh to compare your latest draft.
        </p>
      )}
      {loaded?.base && (
        <div role="status" className="rev-tip">
          Common ancestor {loaded.base.slice(0, 8)} → {b.slice(0, 8)}. Swap to see the other branch.
        </div>
      )}
      {!loaded ? (
        <p role="status" className="rev-note">
          {issue || 'Reading these snapshots…'}
        </p>
      ) : (
        <div className="pair-layout">
          <div className="rev-files">
            <div className="rev-label">
              {modified.length} changed <span className="grow" />
              <button aria-pressed={all} disabled={!modified.length} onClick={() => listAll(!all)}>
                {all ? 'Changes only' : 'All files'}
              </button>
            </div>
            <div className="pair-files">
              {rows.map((c) => (
                <button
                  key={(c.a || '') + '|' + c.b}
                  aria-current={selected === c}
                  title={c.status === 'Renamed' ? 'Inferred from identical content' : c.status}
                  onClick={() => select(c.b || c.a!)}
                >
                  <span>{c.b || c.a}</span>
                  <small>
                    {c.status === 'Renamed'
                      ? 'Moved from ' + c.a
                      : c.status + (c.media ? ' · Figure' : '')}
                  </small>
                </button>
              ))}
            </div>
            <div className="pair-recover">
              <small>Restore to your draft</small>
              {([loaded.a, loaded.b] as const).map((snapshot, i) => (
                <div key={i}>
                  <b>{i ? 'B' : 'A'}</b>
                  <RestoreButton w={w} close={close} snapshot={snapshot} />
                </div>
              ))}
            </div>
          </div>
          {selected ? (
            <PairContent
              key={key}
              a={loaded.a}
              b={loaded.b}
              project={p.id}
              selected={selected}
              changes={changes}
              select={(name) => {
                listAll(true)
                select(name)
              }}
              busy={(delta) => update((n) => n + delta)}
            />
          ) : (
            <p className="rev-note">No comparable inputs.</p>
          )}
        </div>
      )}
    </dialog>
  )
}
