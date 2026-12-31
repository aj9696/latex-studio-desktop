import { useState, useRef } from 'react'
import { Filter, Tag } from 'lucide-react'
import type { HistoryState, HistoryCommit, HistoryQuery } from './history-types'

type Labels = Record<string, string>
export function RevisionFilters({
  id,
  initial,
  selected,
  onPage,
  labels,
  children,
}: {
  id: string
  initial: HistoryState
  selected: HistoryCommit
  onPage: (s: HistoryState) => void
  labels: Labels
  children: (state: HistoryState) => React.ReactNode
}) {
  const [expanded, setExpanded] = useState(false)
  const [form, update] = useState({
    branch: '',
    path: '',
    author: '',
    date: '',
    query: '',
    label: '',
  })
  const [page, setPage] = useState(initial)
  const [result, setResult] = useState(initial)
  const [active, setActive] = useState(false)
  const [skip, offset] = useState(0)
  const [busy, wait] = useState(false)
  const [issue, note] = useState('')
  const [used, remember] = useState(form)
  const sequence = useRef(0)
  const search = async (skip: number, f = form) => {
    const key = ++sequence.current
    wait(true)
    note('')
    const q: HistoryQuery = { skip, branch: f.branch, path: f.path.trim() }
    try {
      const raw = !skip && !q.branch && !q.path ? initial : await window.studio.revisions(id, q)
      if (sequence.current !== key) return
      if (raw.status !== 'ready' && raw.status !== 'empty')
        throw Error(raw.message || 'Unable to load revisions.')
      const query = f.query.trim().toLowerCase()
      const commits = raw.commits.filter(
        (c) =>
          (!f.author || c.author.toLowerCase().includes(f.author.toLowerCase())) &&
          (!f.date || c.date.slice(0, 10) === f.date) &&
          (!f.label || labels[c.id] === f.label) &&
          (!query ||
            [c.subject, c.id, labels[c.id] || ''].some((t) => t.toLowerCase().includes(query))),
      )
      onPage(raw)
      setPage(raw)
      offset(skip)
      setActive(Object.values(f).some(Boolean))
      remember(f)
      setResult({ ...raw, commits })
    } catch {
      if (sequence.current === key) note('Could not load revisions. Check the branch or file path.')
    } finally {
      if (sequence.current === key) wait(false)
    }
  }
  const clear = () => {
    const f = { branch: '', path: '', author: '', date: '', query: '', label: '' }
    update(f)
    void search(0, f)
  }
  const hidden = !result.commits.some((c) => c.id === selected.id)
  return (
    <>
      <div className="rev-filter-head">
        <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Filter /> {active ? 'Edit filters' : 'Find revisions'}
        </button>
        {active && <button onClick={clear}>Clear filters</button>}
      </div>
      {expanded && (
        <form
          className="rev-filters"
          onSubmit={(e) => {
            e.preventDefault()
            void search(0)
          }}
        >
          <input
            aria-label="Message or commit ID"
            placeholder="Message or commit ID"
            value={form.query}
            onChange={(e) => update({ ...form, query: e.target.value })}
          />
          <select
            aria-label="Branch"
            value={form.branch}
            onChange={(e) => update({ ...form, branch: e.target.value })}
          >
            <option value="">All branches</option>
            {initial.branches?.map((b) => <option key={b}>{b}</option>)}
          </select>
          <select
            aria-label="Revision label"
            value={form.label}
            onChange={(e) => update({ ...form, label: e.target.value })}
          >
            <option value="">All labels</option>
            {[...new Set(Object.values(labels))].map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
          <input
            aria-label="Revision author"
            placeholder="Author"
            value={form.author}
            onChange={(e) => update({ ...form, author: e.target.value })}
          />
          <input
            aria-label="Commit date"
            type="date"
            value={form.date}
            onChange={(e) => update({ ...form, date: e.target.value })}
          />
          <input
            aria-label="Project file path"
            placeholder="File path in this project"
            value={form.path}
            onChange={(e) => update({ ...form, path: e.target.value })}
          />
          <button className="btn" disabled={busy}>
            Apply filters
          </button>
        </form>
      )}
      {issue && (
        <p className="rev-tip" role="alert">
          {issue}
        </p>
      )}
      {(active || skip > 0 || page.truncated || page.shallow) && (
        <p className="rev-tip">
          {hidden && 'Selected revision is outside this list. '}
          {page.shallow ? 'Shallow history. ' : ''}
          {result.commits.length} shown{active ? ' · Some ancestors may be hidden.' : ''}
        </p>
      )}
      {result.commits.length ? (
        children(result)
      ) : (
        <p className="rev-note">No matching revisions in this page.</p>
      )}
      {(skip > 0 || page.truncated) && (
        <div className="rev-paging">
          <button disabled={!skip || busy} onClick={() => search(Math.max(0, skip - 250), used)}>
            Newer
          </button>
          <span>
            {skip + 1}–{skip + page.commits.length}
          </span>
          <button disabled={!page.truncated || busy} onClick={() => search(skip + 250, used)}>
            Older
          </button>
        </div>
      )}
    </>
  )
}

export function RevisionLabel({
  project,
  id,
  value,
  set,
}: {
  project: string
  id: string
  value?: string
  set: (l: Labels) => void
}) {
  const [editing, toggle] = useState(false)
  const [text, update] = useState(value || '')
  const [failure, error] = useState(false)
  const save = async () => {
    try {
      set(await window.studio.revisionLabels(project, id, text))
      toggle(false)
    } catch {
      error(true)
    }
  }
  if (!editing)
    return (
      <button
        title="Private revision label"
        className="btn"
        onClick={() => {
          toggle(true)
          update(value || '')
        }}
      >
        <Tag />
        {value || 'Label'}
      </button>
    )
  return (
    <form
      className="rev-label-edit"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <input
        autoFocus
        aria-label="Private label"
        maxLength={80}
        placeholder="Submitted"
        value={text}
        onChange={(e) => update(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            toggle(false)
          }
        }}
      />
      <button className="btn" disabled={!text.trim() && !value}>
        {text.trim() ? 'Save label' : 'Remove'}
      </button>
      <button type="button" onClick={() => toggle(false)}>
        Cancel
      </button>
      {failure && <span role="alert">Could not store label.</span>}
    </form>
  )
}
