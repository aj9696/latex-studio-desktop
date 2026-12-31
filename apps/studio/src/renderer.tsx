import { AssetViewer } from './asset-viewer'
import { paneKey } from './pane-memory'
import { ProjectHistory } from './history'
import { GitPanel } from './git-panel'
import { DiagnosticPanel } from './diagnostic-panel'
import type { Sharing } from './diagnostic-schema'
import React, { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  PanelLeft,
  Package,
  Copy,
  GitBranch,
  FolderOpen,
  Folder,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  FileText,
  BookOpen,
  Download,
  MessageSquareText,
  ScanLine,
  X,
  Save,
  Image as ImageIcon,
  Moon,
  Sun,
  Undo2,
  CircleCheck,
  Maximize2,
  Minimize2,
  FolderInput,
  FolderPlus,
  Check,
  FileSearch,
  CircleAlert,
  ShieldCheck,
  HelpCircle,
  History,
} from 'lucide-react'
import { Workspace, base } from './workspace'
import { NewProject } from './new-project'
import { SaveChanges } from './save-changes'
import { invalidProjectName } from './file-actions'
import './style.css'

const root = createRoot(document.getElementById('root')!)
function Icon({
  title,
  children,
  onClick,
}: {
  title: string
  children: React.ReactNode
  onClick: () => void
}) {
  return (
    <button className="icon" title={title} aria-label={title} onClick={onClick}>
      {children}
    </button>
  )
}
function Group({
  name,
  actions,
  children,
}: {
  name: string
  actions?: (expand: () => void) => React.ReactNode
  children: React.ReactNode
}) {
  const [show, set] = useState(true)
  return (
    <div className="group">
      <div className="gbar">
        <button aria-expanded={show} onClick={() => set(!show)}>
          {show ? <ChevronDown /> : <ChevronRight />}
          {name}
        </button>
        {actions?.(() => set(true))}
      </div>
      {show && children}
    </div>
  )
}
function TabIcon({ name }: { name: string }) {
  if (name.endsWith('.bib')) return <BookOpen className="book" />
  if (name.endsWith('.tex'))
    return (
      <span className="texicon">
        T<span>E</span>X
      </span>
    )
  return <FileText />
}
function TreeCreator({
  w,
  kind,
  parent,
  level,
  close,
}: {
  w: Workspace
  kind: 'file' | 'folder'
  parent: string
  level: number
  close: () => void
}) {
  const field = useRef<HTMLInputElement>(null)
  const [name, rename] = useState('')
  const [error, fail] = useState('')
  const [busy, run] = useState(false)
  const project = w.project!
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true })
    field.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  const finish = () => {
    const restore = field.current?.closest('dialog')?.contains(document.activeElement)
    close()
    if (restore) w.editor.focus()
  }
  const create = async () => {
    if (busy) return
    const warning = invalidProjectName(name, kind)
    if (warning) {
      fail(warning)
      field.current?.focus()
      return
    }
    run(true)
    try {
      if (kind === 'file') await w.create(parent, name)
      else {
        const path = await window.studio.createFolder(project.id, parent, name)
        if (project === w.project) {
          project.folders.push(path)
          w.notify()
        }
      }
      if (field.current) finish()
    } catch (e) {
      const issue = (e as Error).message.replace(/^.*Error: /, '')
      fail(issue.includes('EEXIST') ? 'That name is already in use.' : issue)
      run(false)
      field.current?.focus()
      field.current?.select()
    }
  }
  // A nonmodal dialog in the tree keeps project shortcuts out of the
  // input while allowing a click elsewhere to dismiss it without creating.
  return (
    <dialog
      open
      className="inline-folder"
      style={{ paddingLeft: Math.min(level * 14 + 28, 58) }}
      aria-label={'New ' + kind}
      onBlur={(e) => {
        if (!busy && !e.currentTarget.contains(e.relatedTarget)) close()
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
        e.preventDefault()
        e.stopPropagation()
        if (!busy) finish()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void create()
        }}
      >
        {kind === 'folder' ? <Folder aria-hidden="true" /> : <FileText aria-hidden="true" />}
        <div className="folder-input">
          <input
            ref={field}
            aria-label={kind === 'folder' ? 'Folder name' : 'File name'}
            placeholder={kind === 'folder' ? 'Folder name' : 'section.tex'}
            title={'New ' + kind + ' in ' + (parent || project.name)}
            aria-invalid={!!error}
            aria-describedby={error ? 'folder-error' : undefined}
            spellCheck={false}
            autoComplete="off"
            value={name}
            readOnly={busy}
            onChange={(e) => {
              rename(e.target.value)
              fail('')
            }}
            maxLength={120}
          />
          <button
            aria-label={'Create ' + kind}
            title={'Create ' + kind + ' (Enter)'}
            type="submit"
            disabled={busy || !name.trim()}
          >
            <Check />
          </button>
        </div>
      </form>
      {error && (
        <small id="folder-error" role="alert">
          {error}
        </small>
      )}
    </dialog>
  )
}
function Files({ w, openAsset }: { w: Workspace; openAsset: (file: string) => void }) {
  const [closed, fold] = useState<string[]>([])
  const [draft, edit] = useState<{ prefix: string; kind: 'file' | 'folder' }>()
  const add = (prefix: string, kind: 'file' | 'folder') => {
    fold((previous) => previous.filter((c) => c !== prefix))
    edit({ prefix, kind })
  }
  const p = w.project!
  const names = [...Object.keys(p.files), ...p.assets, ...p.folders.map((f) => f + '/')]
  function tree(prefix: string, level = 0): React.ReactNode {
    const files = names.filter((n) => n.startsWith(prefix)).map((n) => n.slice(prefix.length))
    const groups = [
      ...new Set(files.filter((n) => n.includes('/')).map((n) => n.split('/')[0])),
    ].sort()
    const leaves = files.filter((n) => n && !n.includes('/')).sort()
    if (!groups.length && !leaves.length && prefix && prefix !== draft?.prefix) {
      const folder = prefix.slice(0, -1)
      return (
        <button
          className="row"
          aria-label={'New file in ' + folder}
          style={{ paddingLeft: level * 14 + 28 }}
          onClick={() => add(prefix, 'file')}
        >
          <FilePlus2 />
          <span>Add file</span>
        </button>
      )
    }
    return (
      <>
        {prefix === draft?.prefix && (
          <TreeCreator
            key={draft.kind}
            kind={draft.kind}
            w={w}
            parent={prefix.slice(0, -1)}
            level={level}
            close={() => edit(undefined)}
          />
        )}
        {groups.map((g) => {
          const key = prefix + g + '/',
            hide = closed.includes(key)
          return (
            <React.Fragment key={g}>
              <div className="folder-row">
                <button
                  className="row folder"
                  style={{ paddingLeft: level * 14 + 8 }}
                  title={key.slice(0, -1)}
                  aria-expanded={!hide}
                  onClick={() => fold(hide ? closed.filter((c) => c !== key) : [...closed, key])}
                >
                  {hide ? <ChevronRight /> : <ChevronDown />}
                  {hide ? <Folder /> : <FolderOpen />}
                  <span>{g}</span>
                </button>
                <Icon title={'Add source to ' + key.slice(0, -1)} onClick={() => add(key, 'file')}>
                  <FilePlus2 />
                </Icon>
                <Icon
                  title={'New folder in ' + key.slice(0, -1)}
                  onClick={() => add(key, 'folder')}
                >
                  <FolderPlus />
                </Icon>
              </div>
              {!hide && tree(key, level + 1)}
            </React.Fragment>
          )
        })}
        {leaves.map((n) => {
          const f = prefix + n,
            asset = p.assets.includes(f)
          return (
            <button
              key={f}
              className={'row ' + (w.active === f ? 'chosen' : '')}
              style={{ paddingLeft: level * 14 + 28 }}
              title={asset ? 'Project asset · ' + f : f}
              disabled={asset && !/\.(pdf|png|jpe?g)$/i.test(f)}
              onClick={() => (asset ? openAsset(f) : w.go(f))}
            >
              {asset ? <ImageIcon /> : <TabIcon name={n} />}
              <span>{n}</span>
              {f === p.main && <span className="rootlabel">Root</span>}
              {w.error?.file === f ? (
                <CircleAlert className="red" />
              ) : (
                w.disk[f] !== p.files[f] && <i className="dot" />
              )}
            </button>
          )
        })}
      </>
    )
  }
  return (
    <Group
      name="Files"
      actions={(expand) => (
        <>
          <Icon
            title="New folder"
            onClick={() => {
              expand()
              add('', 'folder')
            }}
          >
            <FolderPlus />
          </Icon>
          <Icon
            title="New file"
            onClick={() => {
              expand()
              add('', 'file')
            }}
          >
            <FilePlus2 />
          </Icon>
        </>
      )}
    >
      {tree('')}
    </Group>
  )
}
function Outline({ w }: { w: Workspace }) {
  const p = w.project!,
    seen = new Set<string>()
  const rows: React.ReactNode[] = []
  let section = 0,
    sub = 0
  function walk(file: string) {
    if (seen.has(file) || !p.files[file]) return
    seen.add(file)
    const src = p.files[file].split('\n')
    src.forEach((line, i) => {
      const m =
        /^\s*\\(input|include|section|subsection|chapter|begin|bibliography)\*?\{([^}]+)\}/.exec(
          line,
        )
      if (!m) return
      const [, tag, title] = m
      if (tag === 'input' || tag === 'include') {
        const path = title.endsWith('.tex') ? title : title + '.tex'
        walk(p.files[path] ? path : p.main.slice(0, p.main.lastIndexOf('/') + 1) + path)
        return
      }
      if (tag === 'begin' && !['abstract', 'figure'].includes(title)) return
      const label =
        tag === 'bibliography'
          ? 'References'
          : tag === 'begin'
            ? title === 'abstract'
              ? 'Abstract'
              : 'Figure'
            : title
      const number =
        tag === 'subsection' ? (
          section + '.' + ++sub
        ) : tag === 'begin' ? (
          title === 'figure' ? (
            <ImageIcon />
          ) : (
            '¶'
          )
        ) : tag === 'bibliography' ? (
          <BookOpen />
        ) : (
          ((sub = 0), ++section)
        )
      rows.push(
        <button
          key={file + i}
          className={
            'row outline ' + (['subsection'].includes(tag) || title === 'figure' ? 'sub' : '')
          }
          onClick={() => {
            w.go(file, i + 1)
            w.sync()
          }}
          title={label}
        >
          <span className="number">{number}</span>
          <span>{label}</span>
        </button>,
      )
    })
  }
  walk(p.main)
  return rows.length ? <>{rows}</> : <p className="note">Sections will appear here.</p>
}
import { PaperDock, PaperRibbon } from './paper-dock'
import './night.css'
import './inline-folder.css'
import { Picker } from './picker'
import './quiet.css'
import './paper-dock.css'
function PanelDialog({
  label,
  close,
  children,
}: {
  label: string
  close: () => void
  children: React.ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => {
      dialog.close()
      // A narrow resize can unmount the Files sidebar and its launcher. Wait
      // until React has detached the dialog before checking restored focus.
      queueMicrotask(() => {
        if (document.activeElement === document.body)
          document.getElementById('toggle-files')?.focus({ preventScroll: true })
      })
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className="help"
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect()
        if (
          event.clientX < left ||
          event.clientX >= right ||
          event.clientY < top ||
          event.clientY >= bottom
        )
          close()
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return
        const controls = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            'button:enabled, input:enabled, textarea:enabled, select:enabled, a[href], [tabindex="0"]',
          ),
        ).filter(
          (el) =>
            el.tabIndex >= 0 &&
            el.getClientRects().length &&
            !el.matches('input[type="radio"][name]:not(:checked)'),
        )
        const first = controls[0]
        const last = controls.at(-1)
        if (
          document.activeElement === (event.shiftKey ? first : last) ||
          document.activeElement === event.currentTarget
        ) {
          event.preventDefault()
          ;(event.shiftKey ? last : first)?.focus()
        }
      }}
    >
      {children}
    </dialog>
  )
}

function FirstRunPrivacy({ w }: { w: Workspace }) {
  const [available, setAvailable] = useState<Sharing>()
  const [analytics, setAnalytics] = useState(false)
  const [crashes, setCrashes] = useState(false)
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  useEffect(() => {
    // A failed preferences read must never block writing or imply consent.
    void window.studio.diagnostics('view').then(view => {
      if (view.showFirstRunChoice) setAvailable(view.configured)
    }).catch(() => {})
  }, [])
  useLayoutEffect(() => {
    // Only return focus after React has removed the modal and cleared inertness.
    if (saving.current && !available && !document.querySelector('dialog[open]')) w.editor.focus()
  }, [available, w])
  if (!available) return null

  async function finish(share: boolean) {
    if (saving.current) return
    saving.current = true
    setBusy(true)
    try {
      const next = await window.studio.diagnostics({
        option: 'firstRun', analytics: share && analytics, crashes: share && crashes,
      })
      if (!next.writable) w.flash('Could not save your choice. Sharing is off for this session.')
    } catch {
      w.flash('Could not confirm your choice. Check Privacy & diagnostics in Shortcuts & help.')
    } finally {
      setAvailable(undefined)
    }
  }
  const decline = () => void finish(false)
  return (
    <PanelDialog label="Share diagnostics?" close={decline}>
      <div className="first-privacy">
        <h2><ShieldCheck aria-hidden="true" />Share diagnostics?</h2>
        <p>Studio keeps diagnostics on this computer. Choose what to share to help improve the app.</p>
        <fieldset disabled={busy} aria-label="Optional reports">
          {available.analytics && (
            <label>
              <input type="checkbox" checked={analytics} onChange={e => setAnalytics(e.target.checked)} />
              <span>Usage and performance<small>Send feature counts and PDF timing ranges to PostHog.</small></span>
            </label>
          )}
          {available.crashes && (
            <label>
              <input type="checkbox" checked={crashes} onChange={e => setCrashes(e.target.checked)} />
              <span>Errors and crashes<small>Send error categories to Sentry, without error text.</small></span>
            </label>
          )}
        </fieldset>
        <p className="privacy-note">Reports exclude papers, filenames and chats. Selected services receive your IP address and Studio version.</p>
        <p className="privacy-note">Change this anytime in <b>Shortcuts &amp; help</b> → <b>Privacy &amp; diagnostics</b>.</p>
        <div className="privacy-actions">
          <button disabled={busy} onClick={decline}>Keep private</button>
          <button disabled={busy || !(analytics || crashes)} onClick={() => void finish(true)}>Share selected</button>
        </div>
      </div>
    </PanelDialog>
  )
}

function RegionCopy({ w }: { w: Workspace }) {
  const crop = w.region!
  const [state, status] = useState<'ready' | 'copying' | 'copied' | 'failed'>('ready')
  const dismiss = () => {
    if (w.region !== crop) return
    w.region = undefined
    w.notify()
  }
  useEffect(() => {
    status('ready')
  }, [crop])
  useEffect(() => {
    if (state !== 'copied') return
    const id = window.setTimeout(dismiss, 1450)
    return () => clearTimeout(id)
  }, [state, crop])
  const copy = async () => {
    if (crop !== w.region || !w.canCapture || crop.rev !== w.queue.revision) {
      dismiss()
      w.flash('The PDF changed. Select a new region.')
      return
    }
    status('copying')
    try {
      // Use only the local PDF.js capture, never automatic clipboard writes.
      const bytes = Uint8Array.from(atob(crop.dataUrl.split(',')[1]), (c) => c.charCodeAt(0))
      const blob = new Blob([bytes], { type: 'image/png' })
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      if (w.region === crop) status('copied')
    } catch {
      if (w.region === crop) status('failed')
    }
  }
  return (
    <div className="status region-copy" role="group" aria-label="Selected PDF region">
      <img src={crop.dataUrl} alt={'Selection on page ' + crop.page} />
      <span role="status">
        {state === 'failed' ? 'Copy failed' : state === 'copied' ? 'Copied' : 'Page ' + crop.page}
      </span>
      <div className="grow" />
      <button
        className="btn"
        disabled={state === 'copying' || state === 'copied'}
        title="Copy this image to paste into a conversation"
        onClick={copy}
      >
        {state === 'copied' ? <Check /> : <Copy />} Copy image
      </button>
      <Icon title="Dismiss selection (Esc)" onClick={dismiss}>
        <X />
      </Icon>
    </div>
  )
}

function App() {
  const [historyOpen, setHistoryOpen] = useState(false)
  const [reading, setReading] = useState(false)
  const automaticReading = useRef(false)
  const expandPaper = (next: boolean) => {
    automaticReading.current = false
    setReading(next)
  }
  const [gitOpen, setGitOpen] = useState(false)
  const [privacy, setPrivacy] = useState(false)
  useEffect(() => {
    if (gitOpen) window.studio.signal('gitOpened')
  }, [gitOpen])
  useEffect(() => {
    const error = () => window.studio.signal('rendererError')
    const rejected = () => window.studio.signal('rendererRejection')
    window.addEventListener('error', error)
    window.addEventListener('unhandledrejection', rejected)
    return () => {
      window.removeEventListener('error', error)
      window.removeEventListener('unhandledrejection', rejected)
    }
  }, [])
  const [asset, setAsset] = useState('')
  const [night, setNight] = useState(() => localStorage.getItem('theme') === 'night')
  const [packages, setPackages] = useState<import('./bridge').PackageState>()
  useEffect(() => {
    const stop = window.studio.onPackages(setPackages)
    void window.studio.texPackages().then(setPackages)
    return stop
  }, [])
  useLayoutEffect(() => {
    const theme = night ? 'night' : 'day'
    document.documentElement.dataset.theme = theme
    window.studio.theme(night)
    localStorage.setItem('theme', theme)
  }, [night])
  const [, redraw] = useReducer((n) => n + 1, 0)
  const [w, set] = useState<Workspace>()
  useEffect(() => {
    const onCrop = () => redraw()
    window.addEventListener('studio-pin', onCrop)
    return () => window.removeEventListener('studio-pin', onCrop)
  }, [])
  // Auto-folding preserves the writer's file preference. Only an explicit toggle
  // changes it, and the split can be widened again without losing that choice.
  const [filesVisible, sidebar] = useState(true)
  const [manualFiles, setManualFiles] = useState(false)
  const [compact, setCompact] = useState(innerWidth <= 1100)
  const [help, setHelp] = useState(false)
  const show = filesVisible && !w?.agentExpanded && (!compact || manualFiles)
  const source = useRef<HTMLDivElement>(null),
    viewer = useRef<HTMLDivElement>(null),
    sheet = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    set(new Workspace(source.current!, viewer.current!, redraw))
    // A pointer selection on a dialog button can reach CodeMirror after
    // fast dismissal, replacing the author's caret with the start of file.
    // Keyboard focus and native edits inside the dialog are unaffected.
    const keepCaret = (e: MouseEvent) => {
      if (e.button === 0 && e.target instanceof Element && e.target.closest('dialog[open] button'))
        e.preventDefault()
    }
    document.addEventListener('mousedown', keepCaret, true)
    return () => {
      document.removeEventListener('mousedown', keepCaret, true)
    }
  }, [])
  useEffect(() => {
    function hotkey(e: KeyboardEvent) {
      if (document.querySelector('dialog[open],.quiet-pop,.paper-options')) return
      if (w?.creating) return
      if (e.key === 'Escape' && w?.region) {
        e.preventDefault()
        e.stopPropagation()
        w.region = undefined
        w.notify()
        return
      }
      if (e.key === 'Escape' && reading) {
        expandPaper(false)
        w?.editor.focus()
        return
      }
      if (!e.ctrlKey || !w?.project) return
      if (
        w.accepted?.before &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === 'z' &&
        w.editor.hasFocus
      ) {
        e.preventDefault()
        e.stopPropagation()
        w.undo()
        return
      }
      if (e.shiftKey && e.key.toLowerCase() === 'g') {
        e.preventDefault()
        e.stopPropagation()
        if (!w.switching && !w.review?.pending && !w.trialBusy) setGitOpen(true)
        return
      }
      if (e.shiftKey && e.key.toLowerCase() === 'h') {
        e.preventDefault()
        e.stopPropagation()
        if (!w.switching && !w.review?.pending && !w.trialBusy) setHistoryOpen(true)
        return
      }
      const action: Record<string, () => void> = {
        s: () => w!.save(),
        n: () => w!.open(true),
        o: () => w!.open(),
        b: () => toggleFiles(),
        k: () => w!.toggleAgent(),
        enter: () => w!.sync(),
        p: () => w!.export(),
      }
      const run = action[e.key.toLowerCase()]
      if (run) {
        e.preventDefault()
        e.stopPropagation()
        run()
      }
    }
    window.addEventListener('keydown', hotkey, true)
    return () => window.removeEventListener('keydown', hotkey, true)
  }, [w, show, w?.project?.id, reading])
  const p = w?.project
  useLayoutEffect(() => {
    const screen = matchMedia(w?.agentOpen ? '(max-width: 1670px)' : '(max-width: 1100px)')
    const resize = () => {
      setCompact(screen.matches)
      setManualFiles(false)
    }
    resize()
    screen.addEventListener('change', resize)
    return () => screen.removeEventListener('change', resize)
  }, [w?.agentOpen, p?.id])
  // A 3-column view leaves <40% zoom on a narrow laptop. Give the page
  // room while chatting, and restore the writer's layout when space returns.
  useLayoutEffect(() => {
    const screen = matchMedia('(max-width: 1180px)')
    const resize = () => {
      if (w?.agentOpen && screen.matches) {
        if (!reading) {
          automaticReading.current = true
          setReading(true)
        }
      } else if (automaticReading.current) {
        automaticReading.current = false
        setReading(false)
      }
    }
    resize()
    screen.addEventListener('change', resize)
    return () => screen.removeEventListener('change', resize)
  }, [w?.agentOpen, p?.id])
  useLayoutEffect(() => {
    if (reading && document.activeElement?.closest('#source')) {
      sheet.current
        ?.querySelector<HTMLButtonElement>('.paper-toggle')
        ?.focus({ preventScroll: true })
    }
  }, [reading])
  const toggleFiles = () => {
    if (p) localStorage.setItem(paneKey(p, 'files'), String(!show))
    if (w?.agentExpanded) w.agentExpanded = false
    setManualFiles(!show)
    sidebar(!show)
    w?.notify()
    if (show) w?.editor.focus()
  }
  useLayoutEffect(() => {
    if (!p) return
    expandPaper(false)
    const ratio = Number(localStorage.getItem(paneKey(p, 'split')))
    const element = sheet.current!
    if (ratio > 0 && ratio < 100) element.style.setProperty('--split', ratio + '%')
    else element.style.removeProperty('--split')
    sidebar(localStorage.getItem(paneKey(p, 'files')) !== 'false')
  }, [p?.id])
  const creating = !!w?.creating
  useLayoutEffect(() => {
    // The outgoing dialog may have restored focus to its original launcher.
    if (w && p && !creating) w.editor.focus()
  }, [w, p?.id, creating])
  useLayoutEffect(() => {
    if (w?.editor.hasFocus && p) w.revealCaret()
  }, [w?.agentOpen, w?.agentExpanded, w?.accepted, w?.review, show])
  const drag = useRef('')
  const proof = w?.agentDraft?.verification
  const verification =
    proof && proof.revision === w?.accepted?.rev && w.queue.revision === proof.revision
      ? proof
      : undefined
  const feedback = (
    <>
      {' '}
      {w?.accepted && (
        <div
          className="accepted"
          role="status"
          data-verification={verification?.status}
          title={verification?.detail}
        >
          {w.paintedRev === w.accepted.rev && w.last?.ok ? (
            <>
              {verification?.status === 'review' ? <CircleAlert /> : <CircleCheck />}
              {w.accepted.figures
                ? Object.keys(w.accepted.figures).every((n) => w.last?.usedFigures?.includes(n))
                  ? 'Figure updated in preview'
                  : 'Figure edit applied'
                : (verification?.label ?? 'Change applied')}
            </>
          ) : w.error ? (
            <>
              <CircleAlert />
              Preview failed
            </>
          ) : (
            'Updating preview…'
          )}
          <button className="btn" onClick={() => w.undo(!reading)}>
            <Undo2 />
            Undo
          </button>
        </div>
      )}
      {w?.message && (
        <div role="status" className="message">
          {w.message}
          <Icon
            title="Dismiss"
            onClick={() => {
              w.message = ''
              w.notify()
            }}
          >
            <X />
          </Icon>
        </div>
      )}
    </>
  )
  const tabs = w?.tabs
  const changed = w?.unsaved.length ?? 0
  const historyUnavailable = !p || w?.switching || w?.review?.pending || w?.trialBusy
  const resizeSplit = (value?: number) => {
    const el = sheet.current!
    if (value === undefined) {
      el.style.removeProperty('--split')
      if (p) localStorage.removeItem(paneKey(p, 'split'))
    } else {
      const ratio = Math.min(80, Math.max(20, value))
      el.style.setProperty('--split', ratio + '%')
      if (p) localStorage.setItem(paneKey(p, 'split'), String(ratio))
    }
  }
  useLayoutEffect(() => {
    document.querySelector('.tab.current')?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [w?.active, tabs?.length])
  return (
    <>
      <header>
        <div className="brand">
          <img className="studio-book" width="26" height="24" src="studio-book.svg" alt="" />
          LaTeX Studio
        </div>
        <button
          id="toggle-files"
          className="icon"
          title="Toggle files (Ctrl+B)"
          aria-label="Toggle files (Ctrl+B)"
          aria-expanded={show}
          onClick={toggleFiles}
        >
          <PanelLeft />
        </button>
        <Picker
          label="Project menu"
          title={p ? p.root : 'Project menu'}
          className="project"
          trigger={<><h1>{p?.name || 'Project'}</h1><ChevronDown /></>}
        >
          {(done) => (
            <>
              <button disabled={!w || w.switching} onClick={() => { done(); w?.open(true) }}>
                <FilePlus2 /> New project <kbd>Ctrl N</kbd>
              </button>
              <button disabled={!w || w.switching} onClick={() => { done(); w?.open() }}>
                <FolderInput /> Open folder <kbd>Ctrl O</kbd>
              </button>
              <hr />
              <button disabled={historyUnavailable} onClick={() => { done(); setGitOpen(true) }}>
                <GitBranch /> Git changes <kbd>Ctrl Shift G</kbd>
              </button>
              <button disabled={historyUnavailable} onClick={() => { done(); setHistoryOpen(true) }}>
                <History /> Project history <kbd>Ctrl Shift H</kbd>
              </button>
              <button disabled={historyUnavailable} onClick={() => {
                done()
                if (!w) return
                w.endReview()
                w.log = false
                w.listVersions = !w.listVersions
                w.notify()
              }}>
                <FileText /> File checkpoints
              </button>
              <hr />
              <button onClick={() => { done(); setNight(!night) }} aria-label="Night mode">
                {night ? <Sun /> : <Moon />} {night ? 'Use light mode' : 'Use night mode'}
              </button>
              <button
                aria-label="Automatic packages"
                aria-pressed={!!packages?.enabled}
                disabled={!packages}
                title={'Download verified TeX packages as needed for all projects. ' +
                  (packages?.installed || 0) + ' added locally. Cached packages work offline.'}
                onClick={async () => {
                  done()
                  try {
                    const next = await window.studio.texPackages(!packages?.enabled)
                    setPackages(next)
                    w?.flash(next.enabled
                      ? 'Studio will download missing TeX packages as needed.'
                      : 'Downloads off. Installed packages are still available.')
                    if (next.enabled) w?.retryPackages()
                  } catch { w?.flash('Could not save the package preference.') }
                }}
              >
                <Package /> Automatic packages <kbd>{packages?.enabled ? 'On' : 'Off'}</kbd>
              </button>
              <button onClick={() => { done(); setHelp(true) }}>
                <HelpCircle /> Shortcuts &amp; help
              </button>
            </>
          )}
        </Picker>
        <div className="grow" />
        {p && w && (
          <>
            {changed > 0 && (
              <button className="btn save-draft" title="Save all (Ctrl+S)" aria-label="Save all (Ctrl+S)"
                disabled={w.switching} onClick={() => w.save()}>
                <Save /> Save
              </button>
            )}
            <button
              className="btn"
              title={w.exportIssue || w.exportLabel + ' (Ctrl+P)'}
              onClick={() => w.export()}
              disabled={w.isExporting || !!w.exportIssue}
            >
              <Download />
              {w.isExporting ? 'Exporting…' : w.exportLabel}
            </button>
            <button
              className="btn primary agent-toggle"
              aria-label="Agent"
              aria-expanded={w.agentOpen}
              title={(w.agentOpen ? 'Hide agent' : 'Open agent') + ' (Ctrl+K)'}
              disabled={w.switching}
              onClick={() => w.toggleAgent()}
            >
              <MessageSquareText /> Agent
            </button>
          </>
        )}
      </header>
      {w && p && <PaperRibbon key={p.id} w={w} />}
      <div
        className={
          'body' + (w?.agentOpen ? ' agent-open' : '') + (w?.agentExpanded ? ' agent-full' : '')
        }
        onPointerDown={(e) => {
          if (
            show &&
            innerWidth <= 1340 &&
            w?.agentOpen &&
            !(e.target as HTMLElement).closest('aside, .quiet-pop')
          )
            setManualFiles(false)
        }}
      >
        {show && (
          <aside>
            <div className="trees">
              {w && p && (
                <>
                  <Files key={p.id} w={w} openAsset={setAsset} />
                  <Group name="Outline">
                    <Outline w={w} />
                  </Group>
                </>
              )}
            </div>
            <div className="tools">
              <button className="row" onClick={() => w?.open(true)}>
                <FilePlus2 />
                New project<kbd>Ctrl N</kbd>
              </button>
              <button
                className="row"
                disabled={historyUnavailable}
                onClick={() => setHistoryOpen(true)}
                title="Local Git history (Ctrl+Shift+H)"
              >
                <GitBranch />
                Project history
              </button>
            </div>
          </aside>
        )}
        <main ref={sheet} className={reading ? 'wide-paper' : undefined}>
          <section
            id="source"
            onFocusCapture={() => {
              if (reading) expandPaper(false)
            }}
          >
            <div className="bar">
              <div className="tabs">
                {w &&
                  p &&
                  tabs?.map((f) => (
                    <div
                      key={f}
                      draggable
                      className={'tab ' + (w.active === f ? 'current' : '')}
                      onDragStart={(e) => {
                        drag.current = f
                        e.dataTransfer.setData('text/plain', f)
                      }}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault()
                        const from = tabs.indexOf(drag.current),
                          to = tabs.indexOf(f)
                        if (from >= 0) {
                          tabs.splice(from, 1)
                          tabs.splice(to, 0, drag.current)
                          w.rememberPosition()
                          w.notify()
                        }
                      }}
                      onDragEnd={() => {
                        drag.current = ''
                      }}
                    >
                      <button title={f} aria-current={w.active === f ? 'page' : undefined} onClick={() => w.go(f)}>
                        <TabIcon name={f} />
                        <span className="tab-title">{base(f)}</span>
                        {w.disk[f] !== p.files[f] && <i className="dot" />}
                      </button>
                      <Icon title={'Close ' + f} onClick={() => w.close(f)}>
                        <X />
                      </Icon>
                    </div>
                  ))}
              </div>
              <div className="grow" />
              <Icon title="Show in PDF (Ctrl+Enter)" onClick={() => w?.sync()}>
                <ScanLine />
              </Icon>
            </div>
            <div className="sourcearea" ref={source} />

            {w?.listVersions && (
              <div className="review file-checkpoints">
                <div className="reviewhead">
                  <History />
                  <strong>File checkpoints</strong>
                  <span className="grow" />
                  <button className="btn" onClick={() => void w.checkpoint()}>
                    Save checkpoint
                  </button>
                  <Icon
                    title="Close checkpoints"
                    onClick={() => {
                      w.listVersions = false
                      w.notify()
                    }}
                  >
                    <X />
                  </Icon>
                </div>
                <p className="minor">
                  File only · Rebuilds with today's other inputs. Encrypted on this device.
                </p>
                {!w.versions.length && <p>No checkpoints yet. Save one for {base(w.active)}.</p>}
                {w.versions
                  .slice()
                  .reverse()
                  .map((v, i) => (
                    <div key={i} className="snapshot">
                      <div>
                        <strong>{v.file}</strong>
                        <div className="minor">
                          {v.label} · {new Date(v.time).toLocaleString()}
                        </div>
                      </div>
                      <span className="grow" />
                      <button
                        className="btn"
                        disabled={
                          !Object.hasOwn(w.project!.files, v.file) ||
                          w.project!.files[v.file] === v.text
                        }
                        onClick={() => w.reviewVersion(v)}
                      >
                        Preview restore
                      </button>
                    </div>
                  ))}
                {!!w.versions.length && (
                  <details>
                    <summary>Manage storage</summary>
                    <button
                      className="btn"
                      disabled={w.clearingCheckpoints}
                      onClick={() => void w.clearFileCheckpoints()}
                    >
                      Delete file-only checkpoints
                    </button>
                  </details>
                )}
              </div>
            )}
            {w?.log && !w.listVersions && (
              <div className="review build-log">
                <div className="reviewhead">
                  <strong>Build log</strong>
                  <span className="grow" />
                  <Icon
                    title="Close log"
                    onClick={() => {
                      w.log = false
                      w.notify()
                    }}
                  >
                    <X />
                  </Icon>
                </div>
                <div className="build-log-body">
                  {w.last?.diagnostics.map((d, i) => (
                    <button className="logline" key={i} onClick={() => w.go(d.file, d.line)}>
                      {base(d.file)} · {d.line} &nbsp;{d.message}
                    </button>
                  ))}
                  <pre>{w.last?.log || 'Typesetting…'}</pre>
                </div>
              </div>
            )}
            {!reading && feedback}
            <div className="status">
              {w && p && (
                <>
                  <span>
                    {changed ? (
                      <>
                        <i className="dot" />
                        Unsaved changes
                      </>
                    ) : (
                      <>
                        <CircleCheck />
                        Saved
                      </>
                    )}
                  </span>
                  <div className="grow" />
                  <span>
                    Ln {w.line}, Col {w.column}
                  </span>
                  <button
                    className="loglink"
                    aria-label="Build log"
                    aria-expanded={w.log}
                    title="Build log"
                    onClick={() => {
                      w.listVersions = false
                      w.log = !w.log
                      if (w.log) {
                        // Keep a visible caret above the new panel, but respect a user
                        // who has scrolled away from the insertion point to read.
                        const caret = w.editor.coordsAtPos(w.editor.state.selection.main.head)
                        const area = w.editor.scrollDOM.getBoundingClientRect()
                        if (caret && caret.bottom > area.top && caret.top < area.bottom)
                          w.revealCaret()
                      }
                      w.notify()
                    }}
                  >
                    {w.error ? <CircleAlert className="red" /> : <FileSearch />}
                    <span>Build log</span>
                  </button>
                </>
              )}
            </div>
          </section>
          <div
            className="handle"
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            title="Drag to resize · double-click to reset"
            aria-label="Resize source and PDF"
            onDoubleClick={() => resizeSplit()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') resizeSplit()
              else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                const parent = sheet.current!.getBoundingClientRect()
                const left = e.currentTarget.getBoundingClientRect().left
                resizeSplit(100 * (left - parent.left) / parent.width + (e.key === 'ArrowLeft' ? -3 : 3))
              } else return
              e.preventDefault()
            }}
            onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
              const bounds = sheet.current!.getBoundingClientRect()
              resizeSplit(100 * (e.clientX - bounds.left) / bounds.width)
            }}
          />
          <section id="preview">
            <div className="viewer" ref={viewer} />
            {reading && feedback}
            {w?.region && w.canCapture && w.region.rev === w.queue.revision ? (
              <RegionCopy w={w} />
            ) : (
              <div className="status">
                <button
                  className="paper-toggle"
                  aria-pressed={reading}
                  onClick={() => {
                    expandPaper(!reading)
                    if (reading) w?.editor.focus()
                  }}
                >
                  {reading ? <Minimize2 /> : <Maximize2 />}
                  {reading ? 'Show source' : 'Expand PDF'}
                </button>
                <div className="grow" />
                {packages?.installing ? (
                  <span role="status" title="Studio checks packages before using them.">
                    <Download /> Preparing {packages.installing}…
                  </span>
                ) : <span className="pdf-help" title={w?.last?.ok ? (w.last.mode === 'full' ? 'latexmk' : 'pdfLaTeX') + ' · ' + w.last.durationMs + ' ms' : ''}>
                  {w?.last?.ok && 'Click text to find its source'}
                </span>}
              </div>
            )}
          </section>
        </main>
        {w && p && <PaperDock key={p.id} w={w} />}
      </div>
      {w?.creating && <NewProject w={w} />}
      {w?.leavePrompt && <SaveChanges prompt={w.leavePrompt} />}
      {historyOpen && p && w && (
        <ProjectHistory
          w={w}
          close={() => setHistoryOpen(false)}
          openGit={() => {
            setHistoryOpen(false)
            setGitOpen(true)
          }}
        />
      )}
      {gitOpen && p && w && (
        <GitPanel
          w={w}
          close={(history) => {
            setGitOpen(false)
            setHistoryOpen(!!history)
          }}
        />
      )}
      {asset && p && <AssetViewer project={p} name={asset} close={() => setAsset('')} />}
      {w && <FirstRunPrivacy w={w} />}
      {privacy && (
        <PanelDialog label="Privacy & diagnostics" close={() => setPrivacy(false)}>
          <DiagnosticPanel close={() => setPrivacy(false)} />
        </PanelDialog>
      )}
      {help && (
        <PanelDialog label="Shortcuts & help" close={() => setHelp(false)}>
          <div className="reviewhead">
            <strong>Writing in LaTeX Studio</strong>
            <span className="grow" />
            <Icon title="Close help" onClick={() => setHelp(false)}>
              <X />
            </Icon>
          </div>
          <p>
            Type in the source to update the PDF. Click the PDF to highlight its source. Shift-drag
            a region, then choose <b>Copy image</b> to paste it into a conversation.
          </p>
          {[
            ['Open a project folder', 'Ctrl O'],
            ['New project', 'Ctrl N'],
            ['Save all edits', 'Ctrl S'],
            ['Export PDF', 'Ctrl P'],
            ['Find in file', 'Ctrl F'],
            ['Show in PDF', 'Ctrl Enter'],
            ['Open or hide agent', 'Ctrl K'],
          ].map(([a, b]) => (
            <div className="shortcut" key={b}>
              {a}
              <kbd>{b}</kbd>
            </div>
          ))}
          <details className="more-help">
            <summary>More shortcuts</summary>
            {[
              ['Toggle sidebar', 'Ctrl B'],
              ['Complete or indent', 'Tab'],
              ['Project history', 'Ctrl Shift H'],
              ['Git changes', 'Ctrl Shift G'],
            ].map(([a, b]) => (
              <div className="shortcut" key={b}>
                {a}
                <kbd>{b}</kbd>
              </div>
            ))}
          </details>
          <details className="more-help">
            <summary>Automatic packages</summary>
            <p>
              Studio uses your project files first. When a build needs a supported TeX package,
              Studio downloads it from a TeX mirror, verifies it and keeps it for offline use.
              The mirror receives a package request. Your source and PDF stay on this computer
              during package downloads.
            </p>
            <p>
              Turn off Automatic packages in the project menu to prevent downloads for all papers.
              Installed packages stay available.
            </p>
          </details>
          <details className="more-help">
            <summary>Working with an agent</summary>
            <p>
              Open Agent to work in a separate copy of this paper. Find previous chats in the
              sidebar at the top left of the agent pane. To choose permissions for new chats, open
              agent settings and choose Threads → Permissions.
            </p>
            <p>
              When you send a message, supported agents receive a short paper outline, preamble,
              current source excerpt, selection and build status. Use Agent options for project
              memory, sharing PDF images and preparing Codex when a project opens.
            </p>
            <p>
              Studio previews agent edits automatically and applies them to your unsaved files when
              the PDF compiles. Use Undo to revert the change or Ctrl+S to save. If both you and the
              agent edit a file, resolve the conflict manually.
            </p>
          </details>
          <button className="btn diagnostic-link" onClick={() => { setHelp(false); setPrivacy(true) }}>
            Privacy &amp; diagnostics
          </button>
        </PanelDialog>
      )}
    </>
  )
}
root.render(<App />)
