import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Link2, Unlink } from 'lucide-react'
import type { Frozen } from './snapshot-types'
import type { Result } from './bridge'
import type { SyncPoint } from './compiler'
import {
  matchPosition,
  pagePoint,
  parallelRows,
  sourcePoint,
  type Change,
  type Position,
} from './compare'
import { FigurePair } from './compare-figure'
import { PdfPreview } from './preview'
import { unpack } from './sync-wire'

type Props = {
  a: Frozen
  b: Frozen
  project: string
  selected: Change
  changes: Change[]
  select: (path: string) => void
  busy: (delta: number) => void
  proposal?: Result
}
type Paper = { pdf?: Uint8Array; sync: SyncPoint[]; label: string; issue?: string; busy?: boolean }
type Endpoint = { index: number; pos: Position }
type Listener = (
  side: number,
  position: Position | undefined,
  action: 'source' | 'pdf' | 'scroll',
) => void
const documentSide = (snap: Frozen): Paper => ({
  pdf: snap.pdf,
  sync: [],
  label: snap.pdf ? 'Recorded PDF' : 'Source only',
})

function PdfSide({
  index,
  doc,
  refs,
  activate,
  driver,
  focus,
}: {
  index: number
  doc: Paper
  refs: React.RefObject<(PdfPreview | undefined)[]>
  activate: Listener
  driver: React.RefObject<number>
  focus?: Position
}) {
  const holder = useRef<HTMLDivElement>(null)
  const state = useRef({ activate, focus })
  state.current = { activate, focus }
  useLayoutEffect(() => {
    if (!doc.pdf) return
    const mount = holder.current!
    const preview = new PdfPreview(mount, {
      jumpToDiagnostic: () => {},
      jumpToSource: (page, x, y) =>
        state.current.activate(index, pagePoint(doc.sync, page, y, x), 'pdf'),
      painted() {
        const at = state.current.focus
        const point = at && sourcePoint(doc.sync, at)
        if (point) preview.reveal(point.page, point.x, point.y)
      },
    })
    refs.current[index] = preview
    let frame = 0
    const moved = () => {
      if (driver.current !== index) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (driver.current !== index) return
        const at = preview.comparisonAnchor()
        if (at) state.current.activate(index, pagePoint(doc.sync, at.page, at.y), 'scroll')
      })
    }
    for (const name of ['scroll', 'click', 'input', 'keyup'])
      mount.addEventListener(name, moved, true)
    preview.update(doc.pdf, { kind: 'document', label: doc.label })
    return () => {
      cancelAnimationFrame(frame)
      for (const name of ['scroll', 'click', 'input', 'keyup'])
        mount.removeEventListener(name, moved, true)
      refs.current[index] = undefined
      preview.dispose()
    }
  }, [doc.pdf, index])
  const lead = () => {
    driver.current = index
  }
  return (
    <div
      ref={holder}
      className="pair-paper"
      onPointerDownCapture={lead}
      onWheelCapture={lead}
      onKeyDownCapture={lead}
    >
      {!doc.pdf && (
        <div className="rev-note" role="status">
          {doc.busy
            ? 'Building the isolated revision…'
            : doc.issue ||
              'Build this revision to inspect its PDF. It will use the local TeX installation and only this version’s files.'}
        </div>
      )}
    </div>
  )
}

function status(result: Result | null): Paper {
  if (!result)
    return { label: 'Source only', sync: [], issue: 'Build canceled. Source is still available.' }
  if (!result.ok || !result.pdf || result.mode !== 'full' || result.chapter || result.opening) {
    const d = result.diagnostics[0]
    return {
      label: 'PDF unavailable',
      sync: [],
      issue: d
        ? d.file + ' · ' + d.line + ' · ' + d.message
        : result.log.slice(-500) || 'No complete PDF returned.',
    }
  }
  return {
    label: 'Rebuilt · latexmk',
    pdf: result.pdf,
    sync: result.packed ? unpack(result.packed) : result.sync,
  }
}

export function PairContent({ a, b, selected, changes, project, select, busy, proposal }: Props) {
  const [mode, view] = useState<'Source' | 'PDF' | 'Both'>('Source')
  const [linked, link] = useState(true)
  const [alignment, report] = useState('')
  const [docs, update] = useState<Paper[]>(() => [
    documentSide(a),
    proposal ? status(proposal) : documentSide(b),
  ])
  const [target, setTarget] = useState<Endpoint>()
  const [side, flip] = useState(0)
  const [narrow, setNarrow] = useState(innerWidth < 1160)
  useEffect(() => {
    const resize = () => setNarrow(innerWidth < 1160)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  const refs = useRef<(PdfPreview | undefined)[]>([])
  const driver = useRef(-1)
  const scroll = useRef<HTMLDivElement>(null)
  const ready = docs.every((d) => !!d.pdf)
  const source = mode !== 'PDF',
    pdf = mode !== 'Source'
  const content = [a, b]
  const files = [selected.a, selected.b]
  const rows = useMemo(() => {
    if (selected.media) return
    return parallelRows(
      selected.a ? a.files[selected.a] : '',
      selected.b ? b.files[selected.b] : '',
    )
  }, [selected, a, b])
  const starts = useMemo(() => rows?.flatMap((row, i) => (row.start ? [i] : [])) ?? [], [rows])
  const [cursor, set] = useState(0)
  const jump = (to: number) => {
    set(to)
    scroll.current?.children[starts[to]]?.scrollIntoView({ block: 'center' })
  }
  const other = (index: number, pos: Position) =>
    matchPosition(
      content[index],
      content[1 - index],
      index ? changes.map((c) => ({ ...c, a: c.b, b: c.a })) : changes,
      pos,
    )
  const activate: Listener = (index, pos, action) => {
    if (action === 'scroll' && (!linked || !ready)) return
    if (!pos) {
      if (ready) report('No matching source here · Navigate independently')
      return
    }
    const hit = sourcePoint(docs[index].sync, pos)
    const match = linked && other(index, pos)
    const pair = match && sourcePoint(docs[1 - index].sync, match)
    if (action !== 'scroll') {
      driver.current = -1
      setTarget({ index, pos })
      if (action === 'pdf') {
        if (files[index] !== pos.file) select(pos.file)
        if (!source) view('Both')
      } else {
        if (!pdf) view('Both')
        if (narrow) flip(index)
        if (hit) refs.current[index]?.reveal(hit.page, hit.x, hit.y)
      }
    }
    if (!linked) return
    if (!match || !pair || !hit) {
      report(
        !ready
          ? 'Build both PDFs to follow the passage'
          : !docs.some((d) => d.sync.length === 0)
            ? 'No counterpart · Use page controls'
            : 'No source map · Align pages manually',
      )
      return
    }
    if (action === 'scroll') {
      const at = refs.current[index]?.comparisonAnchor()
      refs.current[1 - index]?.followComparison(
        pair.page,
        pair.y + (at ? at.y - hit.y : 0),
        at?.zoom,
      )
    } else refs.current[1 - index]?.reveal(pair.page, pair.x, pair.y)
    report(
      (match.exact && pair.line === match.line && hit.line === pos.line
        ? 'Matched'
        : 'Approximate') +
        ' · A p.' +
        (index ? pair : hit).page +
        ' ↔ B p.' +
        (index ? hit : pair).page,
    )
  }
  const focus = useMemo(() => {
    const positions: (Position | undefined)[] = []
    if (target) {
      positions[target.index] = target.pos
      if (linked) positions[1 - target.index] = other(target.index, target.pos)
    }
    return positions
  }, [target, linked])
  useLayoutEffect(() => {
    if (!source || !rows) return
    if (target && target.pos.file === files[target.index]) {
      const line = rows.findIndex(
        (r) => (target.index ? r.right?.right : r.left?.left) === target.pos.line,
      )
      if (line >= 0) {
        scroll.current?.children[line]?.scrollIntoView({ block: 'center' })
        return
      }
    }
    if (starts.length) jump(0)
    else set(0)
  }, [rows, target, source])
  const render = async (i: number) => {
    const write = (value: Paper) => update((ds) => ds.map((d, n) => (n === i ? value : d)))
    busy(1)
    write({ label: 'Building…', busy: true, sync: [] })
    try {
      write(status(await window.studio.renderFrozen(project, content[i].token)))
    } catch (e) {
      write({
        label: 'PDF unavailable',
        sync: [],
        issue: (e as Error).message.replace(
          /^Error invoking remote method '[^']+': (Error: )?/,
          '',
        ),
      })
    } finally {
      busy(-1)
    }
  }
  return (
    <div className="pair-detail">
      <div className="pair-tabs">
        {(['Source', 'PDF', 'Both'] as const).map((label) => (
          <button key={label} aria-pressed={mode === label} onClick={() => view(label)}>
            {label === 'Source' && selected.media ? 'Figure' : label}
          </button>
        ))}
        <span className="grow" />
        {source && starts.length === 1 && <button onClick={() => jump(0)}>Show change</button>}
        {source && starts.length > 1 && (
          <>
            <button
              className="icon"
              aria-label="Previous difference"
              onClick={() => jump((cursor + starts.length - 1) % starts.length)}
            >
              <ChevronUp />
            </button>
            {cursor + 1} of {starts.length}
            <button
              className="icon"
              aria-label="Next difference"
              onClick={() => jump((cursor + 1) % starts.length)}
            >
              <ChevronDown />
            </button>
          </>
        )}
        {pdf && (
          <button
            aria-pressed={linked}
            onClick={() => {
              link(!linked)
              report('')
            }}
          >
            {linked ? <Link2 /> : <Unlink />}
            {linked ? 'Linked' : 'Unlinked'}
          </button>
        )}
        {pdf && narrow && <button onClick={() => flip(1 - side)}>Show {side ? 'A' : 'B'}</button>}
      </div>
      <div className="pair-heads">
        {content.map((s, i) => (
          <div key={i} className="pair-head">
            <b>{i ? 'B' : 'A'}</b>
            <span title={s.label + ' · ' + s.main + ' · ' + s.hash}>
              {s.label} · {s.main}
            </span>
            {docs[i].pdf ? (
              (!pdf || narrow) && <small>{docs[i].label}</small>
            ) : (
              <button
                className="btn"
                disabled={docs.some((d) => d.busy)}
                onClick={() => {
                  if (!pdf) view('Both')
                  if (narrow) flip(i)
                  void render(i)
                }}
              >
                {docs[i].busy
                  ? 'Building…'
                  : (docs[i].issue ? 'Retry' : 'Build') + ' PDF ' + (i ? 'B' : 'A')}
              </button>
            )}
          </div>
        ))}
      </div>
      {source &&
        (selected.media ? (
          <FigurePair
            key={selected.a + '|' + selected.b}
            a={a}
            b={b}
            selected={selected}
            maps={docs.map((d) => d.sync)}
            locate={(index, pos) => activate(index, pos, 'source')}
          />
        ) : (
          <div
            ref={scroll}
            key={files.join('|')}
            className="pair-source"
            aria-label="Compared source"
            tabIndex={0}
          >
            {!rows ? (
              <p className="rev-note">Comparison exceeds the display limit.</p>
            ) : !rows.length ? (
              <p className="rev-note">Both files are empty.</p>
            ) : (
              rows.map((row, i) => (
                <div key={i} className="pair-row">
                  {[row.left, row.right].map((line, n) => {
                    const at = n ? line?.right : line?.left
                    if (!line || !at) return <div key={n} className="pair-gap" />
                    const pos = { file: files[n]!, line: at }
                    const current = focus[n]?.line === at && focus[n]?.file === pos.file
                    return (
                      <div
                        key={n}
                        data-active={current}
                        className={'pair-cell ' + (line.change || '')}
                      >
                        <button
                          aria-label={'Show ' + (n ? 'B' : 'A') + ' line ' + at + ' in PDF'}
                          onClick={() => activate(n, pos, 'source')}
                        >
                          {at}
                        </button>
                        <code>
                          {line.content.replace(/\n$/, '')}
                          {line.change && !line.content.endsWith('\n') && (
                            <small> · No newline</small>
                          )}
                        </code>
                      </div>
                    )
                  })}
                </div>
              ))
            )}
          </div>
        ))}
      {pdf && (
        <>
          <div className="pair-paper-status" role="status">
            {linked
              ? alignment || 'Click a line number or a PDF passage to follow its source.'
              : 'Independent page positions'}
          </div>
          <div className="pair-papers">
            {docs.map((doc, index) => (
              <div
                key={index}
                className="pair-paper-host"
                data-side={index ? 'B' : 'A'}
                data-hidden={narrow && side !== index}
              >
                <PdfSide
                  index={index}
                  refs={refs}
                  doc={doc}
                  driver={driver}
                  focus={focus[index]}
                  activate={activate}
                />
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
