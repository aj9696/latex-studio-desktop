import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ChevronUp,
  ChevronDown,
  FileText,
  Folder,
  GitBranch,
  GitCompare,
  GitCommitHorizontal,
  GitMerge,
  History,
  LockKeyhole,
} from 'lucide-react'
import type {
  HistoryCommit,
  HistoryState,
  HistoryFile,
  HistoryContents,
  HistoryText,
} from './history-types'
import type { Workspace } from './workspace'
import { comparison, layoutHistory } from './history-view'
import './history.css'
import { RevisionFilters, RevisionLabel } from './history-filter'
import { ProjectCheckpoints } from './checkpoints'
import { PairViewer, type Pair } from './compare-panel'

const api = window.studio
const short = (s: string) => s.slice(0, 8)
const date = (s: string) =>
  new Date(s).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
const clip = (s: string) => s.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
type Layer = 'revision' | 'draft' | 'saved' | 'index'
const labels = { revision: 'Revision', draft: 'Draft', saved: 'Saved', index: 'Staged' }

// Each keyed panel owns one immutable request. Drop replies from a selection
// we've already left. A short delay coalesces keyboard navigation through a list.
function useRead<T>(read: () => Promise<T>, delay = 0) {
  const [result, set] = useState<{ data?: T; error?: string }>({})
  useEffect(() => {
    let closed = false
    const timer = setTimeout(() => {
      read().then(
        (data) => {
          if (!closed) set({ data })
        },
        (e) => {
          if (!closed) set({ error: clip(e.message) })
        },
      )
    }, delay)
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [])
  return result
}

function Revisions({
  state,
  labels,
  selected,
  choose,
}: {
  state: HistoryState
  labels: Record<string, string>
  selected: HistoryCommit
  choose: (c: HistoryCommit) => void
}) {
  const { commits } = state
  const selectedVisible = commits.some((c) => c.id === selected.id)
  const graph = useMemo(() => layoutHistory(commits), [commits])
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = list.current?.querySelector<HTMLButtonElement>('[aria-current="true"]')
    el?.focus({ preventScroll: true })
    el?.scrollIntoView({ block: 'nearest' })
  }, [selected.id])
  return (
    <div className="rev-list" ref={list} role="group" aria-label="Revisions">
      {commits.map((c, i) => {
        const row = graph.rows[i]
        const current = c.id === selected.id
        const refs = [labels[c.id], ...(state.head === c.id ? ['HEAD'] : []), ...c.branches].filter(
          Boolean,
        )
        const x = (n: number) => 10 + n * 14
        // Reserve a separate, unconnected marker when there are too many
        // simultaneous lanes. Never draw a node on another branch's line.
        const wide = graph.width > 5 ? 4 : graph.width
        const col = x(Math.min(row.lane, wide))
        const author = c.author + ' · ' + date(c.date)
        return (
          <button
            key={c.id}
            className="rev-item"
            aria-current={current}
            tabIndex={current || (!selectedVisible && i === 0) ? 0 : -1}
            aria-label={[
              c.subject,
              author,
              short(c.id),
              ...refs,
              ...c.parents.map((p) => 'Parent ' + short(p)),
            ].join(', ')}
            onClick={() => choose(c)}
            onKeyDown={(e) => {
              const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: commits.length - 1 }[
                e.key
              ]
              if (to !== undefined) {
                e.preventDefault()
                if (commits[to]) choose(commits[to])
              }
            }}
          >
            <svg
              aria-hidden="true"
              width={x(Math.min(graph.width, 5)) + 1}
              height="72"
              fill="none"
              strokeWidth="1.6"
            >
              {row.through
                .filter((e) => e.from < wide && e.to < wide)
                .map((e) => (
                  <path
                    key={e.from}
                    d={
                      'M' +
                      x(e.from) +
                      ' 0 V26 Q' +
                      x(e.from) +
                      ' 36 ' +
                      (x(e.from) + x(e.to)) / 2 +
                      ' 40 T' +
                      x(e.to) +
                      ' 54 V72'
                    }
                  />
                ))}
              {row.incoming && row.lane < wide && <path d={'M' + col + ' 0 V32'} />}
              {row.lane < wide &&
                row.parents
                  .filter((n) => n < wide)
                  .map((n) => (
                    <path
                      key={n}
                      d={'M' + col + ' 32 C' + col + ' 53 ' + x(n) + ' 43 ' + x(n) + ' 65 V72'}
                    />
                  ))}
              {current ? (
                <rect
                  x={col - 5}
                  y={27}
                  width="10"
                  height="10"
                  transform={'rotate(45 ' + col + ' 32)'}
                />
              ) : (
                <circle cx={col} cy="32" r={c.parents.length > 1 ? 5 : 4} />
              )}
            </svg>
            <span className="rev-caption">
              <strong title={c.subject}>{c.subject || 'Untitled commit'}</strong>
              <span>
                <code>{short(c.id)}</code>{' '}
                {refs.length > 0 && <b title={refs.join(' · ')}>{refs.join(' · ')}</b>}
              </span>
              <small title={author}>{author}</small>
            </span>
          </button>
        )
      })}
      {(state.truncated || graph.width > 5) && (
        <p className="rev-note">
          {state.truncated && 'Showing the latest ' + commits.length + ' revisions. '}
          {graph.width > 5 &&
            'Some branch lines are hidden. Use the parent links for exact ancestry.'}
        </p>
      )}
    </div>
  )
}

function fileTree(files: HistoryFile[]) {
  const folders = new Set<string>()
  const rows: { path: string; label: string; level: number; folder: boolean }[] = []
  for (const f of files) {
    const parts = f.path.split('/')
    let path = ''
    for (let i = 0; i < parts.length; i++) {
      const label = parts[i]
      path += (i ? '/' : '') + label
      const folder = i < parts.length - 1
      if (folder && folders.has(path)) continue
      if (folder) folders.add(path)
      rows.push({ path, label, level: i, folder })
    }
  }
  return rows
}

function RevisionFiles({
  w,
  commit,
  path,
  select,
  layer,
  setLayer,
}: {
  w: Workspace
  commit: string
  path: string
  select: (path: string) => void
  layer: Layer
  setLayer: (l: Layer) => void
}) {
  const p = w.project!
  const { data, error } = useRead(() => api.revisionTree(p.id, commit), 65)
  const entries = useMemo(() => fileTree(data ?? []), [data])
  const file =
    data?.find((f) => f.path === path) ?? data?.find((f) => f.path === p.main) ?? data?.[0]
  const tree = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    tree.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [file?.path])
  if (!data || !file)
    return (
      <p className="rev-note" role="status">
        {error || (data ? 'This revision has no project files.' : 'Reading the file tree…')}
      </p>
    )
  return (
    <div className="rev-inspect">
      <div className="rev-files">
        <div className="rev-label">Files at {short(commit)}</div>
        <div ref={tree} className="rev-tree">
          {entries.map((row) =>
            row.folder ? (
              <div key={row.path} style={{ paddingLeft: 12 + 13 * row.level }}>
                <Folder />
                {row.label}
              </div>
            ) : (
              <button
                key={row.path}
                style={{ paddingLeft: 12 + 13 * row.level }}
                title={row.path}
                aria-current={file.path === row.path}
                onClick={() => select(row.path)}
              >
                <FileText />
                <span>{row.label}</span>
              </button>
            ),
          )}
        </div>
      </div>
      <div className="rev-document">
        {path !== file.path && (
          <div className="rev-path-miss" role="status">
            {path} is absent at this revision. Showing {file.path}.
          </div>
        )}
        <div className="rev-toolbar">
          <span title={file.path}>{file.path}</span>
          <div role="group" aria-label="Compare revision to">
            {(Object.keys(labels) as Layer[]).map((l) => (
              <button
                key={l}
                aria-pressed={layer === l}
                title={
                  l === 'revision'
                    ? 'Read this revision'
                    : 'Compare this revision to ' + labels[l].toLowerCase() + ' text'
                }
                onClick={() => setLayer(l)}
              >
                {labels[l]}
              </button>
            ))}
          </div>
        </div>
        {file.kind === 'file' ? (
          <RevisionText
            key={file.path}
            project={p.id}
            commit={commit}
            file={file.path}
            layer={layer}
            draft={Object.hasOwn(p.files, file.path) ? p.files[file.path] : undefined}
            dirty={w.unsaved.some(([key]) => key === file.path)}
          />
        ) : (
          <p className="rev-note">
            This {file.kind} is shown by name only. Studio does not open linked files.
          </p>
        )}
      </div>
    </div>
  )
}

function unavailable(value: HistoryText, label: string) {
  if (value.kind === 'text') return ''
  return (
    label +
    ' · ' +
    {
      missing: 'No file at this path.',
      binary: 'Binary or unsupported text encoding. Preview unavailable.',
      large: 'Too large to preview.',
      link: 'Linked files stay closed.',
      conflict: 'Unresolved merge. There is no single staged version.',
    }[value.kind]
  )
}

function RevisionText({
  project,
  commit,
  file,
  layer,
  draft,
  dirty,
}: {
  project: string
  commit: string
  file: string
  layer: Layer
  draft?: string
  dirty: boolean
}) {
  const { data, error } = useRead<HistoryContents>(
    () => api.revisionFile(project, commit, file),
    40,
  )
  const left = data?.revision
  const right =
    layer === 'draft'
      ? draft === undefined
        ? undefined
        : { kind: 'text' as const, text: draft }
      : layer === 'revision'
        ? undefined
        : data?.[layer]
  const diff = useMemo(
    () =>
      left?.kind === 'text' && (!right || right.kind === 'text')
        ? comparison(left.text, right?.text)
        : undefined,
    [left?.text, right?.text],
  )
  const title = labels[layer] + (layer === 'draft' && dirty ? ' · Unsaved' : '')
  const source = useRef<HTMLDivElement>(null)
  const changes = useMemo(
    () =>
      diff?.rows.flatMap((line, i, rows) => (line.change && !rows[i - 1]?.change ? [i] : [])) ?? [],
    [diff],
  )
  const [current, setCurrent] = useState(0)
  const jump = (n: number) => {
    setCurrent(n)
    const row = source.current?.children[changes[n]]
    if (row) row.scrollIntoView({ block: 'center' })
  }
  useLayoutEffect(() => {
    if (changes.length) jump(0)
  }, [changes, layer])
  if (!data || !left)
    return (
      <p className="rev-note" role="status">
        {error || 'Opening the selected file…'}
      </p>
    )
  const note =
    unavailable(left, 'Revision') ||
    (right
      ? unavailable(right, title)
      : layer === 'draft'
        ? 'No editor draft at this path. The file may have moved or been deleted.'
        : '')
  if (note || !diff)
    return (
      <p role="status" className="rev-note">
        {note ||
          (layer === 'revision'
            ? 'This file is too large to preview.'
            : 'This comparison is too large to preview. Try reading the revision alone.')}
      </p>
    )
  const different = !!(diff.added || diff.removed)
  return (
    <>
      <div className="rev-byline" role="status">
        <code>{short(commit)}</code>
        {right ? (
          <>
            <ArrowRight />
            {title}
            <span className="grow" />
            {different ? (
              <>
                <b className="rev-add">+{diff.added}</b>
                <b className="rev-remove">−{diff.removed}</b>
                {changes.length > 1 && (
                  <>
                    <button
                      aria-label="Previous change"
                      onClick={() => jump((current + changes.length - 1) % changes.length)}
                    >
                      <ChevronUp />
                    </button>
                    {current + 1} of {changes.length}
                    <button
                      aria-label="Next change"
                      onClick={() => jump((current + 1) % changes.length)}
                    >
                      <ChevronDown />
                    </button>
                  </>
                )}
              </>
            ) : (
              'Same text'
            )}
          </>
        ) : (
          '· Read only'
        )}
      </div>
      <div
        className="rev-source"
        ref={source}
        key={layer}
        tabIndex={0}
        aria-label="Source at revision"
      >
        {!diff.rows.length && <p className="rev-note">Empty file</p>}
        {diff.rows.map((r, i) => (
          <div key={i} className={'rev-line ' + (r.change ?? '')}>
            <span aria-hidden="true">{r.left}</span>
            {different && <span aria-hidden="true">{r.right}</span>}
            <span aria-hidden="true">
              {r.change === 'added' ? '+' : r.change === 'removed' ? '−' : ''}
            </span>
            <code>
              {r.content.endsWith('\n') ? r.content.slice(0, -1) : r.content}
              {!r.content.endsWith('\n') && r.change && <em> No final newline</em>}
            </code>
          </div>
        ))}
      </div>
    </>
  )
}

function Browser({
  w,
  state,
  compare,
}: {
  w: Workspace
  state: HistoryState
  compare: (pair: Pair) => void
}) {
  const [selected, choose] = useState(
    () => state.commits.find((c) => c.id === state.head) ?? state.commits[0],
  )
  const [path, select] = useState(w.active)
  const [layer, setLayer] = useState<Layer>('revision')
  const [page, setPage] = useState(state)
  const [labels, setLabels] = useState<Record<string, string>>({})
  const [pins, pin] = useState<[string, string]>(['', ''])
  const [choosing, choosePair] = useState(false)
  const id = w.project!.id
  useEffect(() => {
    void api.revisionLabels(id).then(setLabels, () => {})
  }, [id])
  return (
    <div className="rev-browser">
      <div className="rev-rail">
        <div className="rev-label">
          <GitBranch />
          {state.branch || 'Detached HEAD'}
          <span className="grow" />
          {state.commits.length}
          {state.truncated ? '+' : ''} revisions
        </div>
        <RevisionFilters
          id={id}
          initial={state}
          selected={selected}
          onPage={setPage}
          labels={labels}
        >
          {(results) => (
            <Revisions state={results} labels={labels} selected={selected} choose={choose} />
          )}
        </RevisionFilters>
      </div>
      <div className="rev-main">
        <div className="rev-meta">
          <div className="rev-heading">
            {selected.parents.length > 1 ? <GitMerge /> : <GitCommitHorizontal />}
            <strong title={selected.subject}>{selected.subject || 'Untitled commit'}</strong>
            <code title={selected.id}>{short(selected.id)}</code>
          </div>
          <div className="rev-author">
            {selected.author} · {new Date(selected.date).toLocaleString()}
          </div>
          {selected.parents.length > 0 && (
            <div className="rev-parents">
              {selected.parents.map((id, i) => {
                const parent = page.commits.find((c) => c.id === id)
                return (
                  <button
                    key={id}
                    disabled={!parent}
                    title={parent?.subject ?? 'Outside loaded history'}
                    onClick={() => parent && choose(parent)}
                  >
                    <ArrowLeft />
                    {selected.parents.length === 1
                      ? 'Parent'
                      : i === 0
                        ? 'First parent'
                        : i === 1
                          ? 'Other parent'
                          : 'Parent ' + (i + 1)}
                    <code>{short(id)}</code>
                    <span>{parent?.subject ?? 'Outside loaded history'}</span>
                  </button>
                )
              })}
            </div>
          )}
          <div className="rev-pinbar">
            <RevisionLabel
              key={selected.id}
              project={id}
              id={selected.id}
              value={labels[selected.id]}
              set={setLabels}
            />
            <span className="grow" />
            <button
              aria-expanded={choosing}
              aria-label="Choose revisions"
              title="Choose two revisions to compare"
              onClick={() => choosePair(!choosing)}
            >
              {pins.some(Boolean)
                ? (pins[0] ? short(pins[0]) : 'Selected') +
                  ' → ' +
                  (pins[1] ? short(pins[1]) : 'Draft')
                : 'Choose revisions'}
              {choosing ? <ChevronUp /> : <ChevronDown />}
            </button>
            <button
              className="btn primary"
              title="Compare the selected versions, starting with this revision and your draft"
              onClick={() =>
                compare({
                  a: pins[0] || selected.id,
                  b: pins[1] || 'draft',
                  path,
                  options: page.commits,
                  labels,
                })
              }
            >
              <GitCompare />
              Compare versions
            </button>
          </div>
          {choosing && (
            <div className="rev-pinbar rev-choose">
              Select a revision, then set A or B.
              <button
                className="btn"
                aria-label="Set A"
                title="Use selected revision as A"
                aria-pressed={!!pins[0]}
                onClick={() => pin([selected.id, pins[1]])}
              >
                A · {pins[0] ? short(pins[0]) : 'Selected'}
              </button>
              <button
                className="btn"
                aria-label="Set B"
                title="Use selected revision as B"
                aria-pressed={!!pins[1]}
                onClick={() => pin([pins[0], selected.id])}
              >
                B · {pins[1] ? short(pins[1]) : 'Draft'}
              </button>
              {(pins[0] || pins[1]) && <button onClick={() => pin(['', ''])}>Reset</button>}
            </div>
          )}
        </div>
        <RevisionFiles
          key={selected.id}
          w={w}
          commit={selected.id}
          path={path}
          select={select}
          layer={layer}
          setLayer={setLayer}
        />
      </div>
    </div>
  )
}

export function ProjectHistory({
  w,
  close,
  openGit,
}: {
  w: Workspace
  close: () => void
  openGit?: () => void
}) {
  const [pair, compare] = useState<Pair>()
  const dialog = useRef<HTMLDialogElement>(null)
  const p = w.project!
  const { data, error } = useRead(() => api.revisions(p.id))
  useLayoutEffect(() => {
    const box = dialog.current!
    box.showModal()
    return () => {
      box.close()
      w.editor.focus()
    }
  }, [w])
  const title = data
    ? {
        ready: '',
        empty: 'No commits yet',
        'no-repo': 'This folder has no Git history',
        'missing-git': 'Git is unavailable',
        error: 'Could not open history',
      }[data.status]
    : error
      ? 'Could not open history'
      : 'Reading local history…'
  const unsaved = w.unsaved.length
  return (
    <dialog
      className="rev-window"
      ref={dialog}
      aria-label="Project history"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="rev-top">
        <button className="btn" onClick={close}>
          <ArrowLeft />
          Back to draft <kbd>Esc</kbd>
        </button>
        <strong>History</strong>
        <span className="rev-project" title={data?.root || p.root}>
          {p.name}
        </span>
        {data?.linked && <span>Linked worktree</span>}
        {data?.prefix && (
          <span className="rev-project" title={data.root}>
            Repository · {data.root} / {data.prefix}
          </span>
        )}
        <span className="grow" />
        {!!unsaved && (
          <span>
            {unsaved} unsaved {unsaved === 1 ? 'file' : 'files'}
          </span>
        )}
        {openGit && (
          <button className="btn" onClick={openGit}>
            Git
          </button>
        )}
        <ProjectCheckpoints
          w={w}
          close={close}
          onCompare={(key) =>
            compare({
              a: 'point:' + key,
              b: 'draft',
              path: w.active,
              options: data?.commits || [],
              labels: {},
            })
          }
        />
        <span className="rev-local">
          <LockKeyhole />
          Local · Read only
        </span>
      </div>
      {data?.status === 'ready' && data.commits.length ? (
        <Browser w={w} state={data} compare={compare} />
      ) : (
        <div className="rev-empty" role="status">
          <GitBranch />
          <strong>{title}</strong>
          <p>
            {error ||
              data?.message ||
              (data &&
                {
                  ready: '',
                  error: '',
                  'missing-git':
                    'Git for Windows was not found. You can still save and compare project checkpoints.',
                  'no-repo':
                    'Save project checkpoints here, or open Git to start a local revision history.',
                  empty: 'Open Git to commit the first revision.',
                }[data.status])}
          </p>
          {data && (
            <button
              className="btn"
              onClick={() => {
                w.listVersions = true
                w.log = false
                close()
                w.notify()
              }}
            >
              <History />
              View file checkpoints
            </button>
          )}
        </div>
      )}
      {pair && <PairViewer w={w} initial={pair} close={close} back={() => compare(undefined)} />}
    </dialog>
  )
}
