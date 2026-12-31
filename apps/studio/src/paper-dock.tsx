import { useEffect, useLayoutEffect, useRef, useState, useMemo } from 'react'
import {
  X,
  FileDiff,
  ArrowRight,
  Check,
  AlertCircle,
  BookMarked,
  ChevronRight,
  Ellipsis,
  LoaderCircle,
  Maximize2,
  Minimize2,
  MessageSquareText,
  Archive,
  Eye,
  Zap,
} from 'lucide-react'
import { diffLines } from 'diff'
import type { Files, PaperRect, PaperState } from './bridge'
import { paneKey } from './pane-memory'
import { MemoryDialog } from './project-memory-dialog'
import { hasMemory } from './project-memory'
import type { Workspace } from './workspace'

const api = window.studio
const errorMessage = (e: unknown) =>
  e instanceof Error
    ? e.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    : 'Could not refresh the working copy.'
const count = (n: number) => n + (n === 1 ? ' file' : ' files')

// Keep the author buffers live even when the dock is collapsed. Never send a
// buffer revision over a later one or publish a view for the previous paper.
function useWorkingCopy(w: Workspace) {
  const project = w.project!
  const enabled = w.agentStarted
  const revision = w.queue.revision
  useEffect(() => {
    if (!enabled) return
    return api.onInspectPdf(async (id, rev, page, image) => {
      const valid = () =>
        w.project === project && project.id === id && w.queue.revision === rev && w.canCapture
      if (!valid()) throw Error('Page unavailable.')
      const granted = image && w.sharePdfImages
      const result = await w.preview.inspectPage(page, granted)
      if (!valid() || (granted && !w.sharePdfImages)) throw Error('Page unavailable.')
      if (image && !granted)
        result.imageUnavailable =
          'Page images are off. The author can enable PDF images in Agent options.'
      return result
    })
  }, [enabled, project, w])
  useEffect(() => {
    if (!enabled) return
    let busy = false,
      closed = false,
      queued = false,
      published = false,
      timer = 0
    const schedule = (delay: number) => {
      clearTimeout(timer)
      if (!closed) timer = window.setTimeout(sync, published ? 0 : delay)
    }
    const current = () => !closed && project === w.project && w.agentStarted
    const sync = async () => {
      if (!current()) return
      if (busy) {
        queued = true
        return
      }
      published = false
      if (w.review?.pending || w.agentPending || w.switching) {
        schedule(300)
        return
      }
      busy = true
      queued = false
      const rev = w.queue.revision
      try {
        let result: PaperState
        try {
          const part = w.editor.state.selection.main
          const last = w.last
          const painted = w.paintedRev === rev && !w.showingTrial
          const failed = w.error
          result = await api.paperSync(
            project.id,
            project.files,
            project.main,
            {
              revision: rev,
              active: w.active,
              line: w.line,
              selection: part.empty
                ? undefined
                : w.editor.state.sliceDoc(part.from, Math.min(part.to, part.from + 360)),
              page: painted ? w.preview.currentPage : undefined,
              pages: painted ? w.preview.pageCount : undefined,
              issues:
                painted && last?.ok && last.mode === 'full'
                  ? {
                      references: last.diagnostics.filter((d) =>
                        /(?:undefined|multiply defined|missing (?:entry|citation)|please .*biber)/i.test(
                          d.message,
                        ),
                      ).length,
                      overflows: last.overflows ?? 0,
                    }
                  : undefined,
              warnings: last?.diagnostics
                .filter((d) => d.severity === 'warning')
                .slice(0, 5)
                .map((d) => ({ file: d.file, line: d.line, message: d.message.slice(0, 240) })),
              trialError:
                w.review?.automatic && w.review.failed && w.review.stageToken && w.review.issue
                  ? { token: w.review.stageToken, ...w.review.issue }
                  : undefined,
              completePreview:
                painted && !!last?.ok && !last.chapter && !last.opening && !last.restored,
              renderedFigures: painted ? last?.usedFigures : undefined,
              ready:
                (!w.review || !!(w.review.automatic && w.review.failed && w.review.issue)) &&
                !w.trialBusy &&
                !w.creating &&
                !w.switching &&
                !document.querySelector('dialog[open],[aria-modal=true]'),
              build: failed
                ? 'failed'
                : !painted || !last?.ok
                  ? 'updating'
                  : last.mode === 'full' && !last.chapter && !last.opening
                    ? 'resolved'
                    : 'quick',
              error: failed
                ? { file: failed.file, line: failed.line, message: failed.message.slice(0, 180) }
                : undefined,
            },
            project.figureEdits,
          )
        } catch (e) {
          result = {
            status: 'error',
            message: errorMessage(e),
            conflicts: [],
            unsupported: [],
            token: '',
            changes: {},
          }
        }
        if (!current() || rev !== w.queue.revision || w.review?.pending || w.agentPending) return
        if (w.review?.stageToken && result.token !== w.review.stageToken) {
          const manual = !w.review.automatic
          w.endReview()
          if (manual) w.flash('Working copy updated. Check the latest changes before accepting.')
        }
        const old = w.agentDraft
        if (
          !old ||
          result.status !== old.status ||
          result.token !== old.token ||
          old.message !== result.message ||
          old.verification?.status !== result.verification?.status ||
          old.verification?.detail !== result.verification?.detail ||
          old.recovery !== result.recovery ||
          old.hasBackups !== result.hasBackups ||
          w.agentRevision !== rev
        ) {
          w.agentDraft = result
          w.agentRevision = rev
          w.notify()
        }
        if (
          result.status === 'ready' &&
          result.token &&
          !w.review &&
          !w.switching &&
          !w.creating &&
          !w.agentPending &&
          !w.trialBusy &&
          !result.conflicts.length &&
          !result.unsupported.length &&
          (Object.keys(result.changes).length || result.figures) &&
          !document.querySelector('dialog[open],[aria-modal=true]')
        ) {
          w.previewAgentEdits(result, true)
        }
      } finally {
        busy = false
        if (current())
          schedule(
            queued || w.queue.revision !== rev
              ? 200
              : w.agentDraft?.status === 'starting'
                ? 450
                : 1500,
          )
      }
    }
    const off = api.onPaperChanged((id, complete) => {
      if (id !== project.id || !current()) return
      // Only the publisher knows that a write is complete. A filesystem
      // notification could arrive mid-write and still needs coalescing.
      published ||= complete
      if (busy) queued = true
      else schedule(95)
    })
    let acknowledged = -1
    w.agentRefresh = (immediate = false) => {
      if (immediate) published = true
      // A rendered, accepted edit can unblock the agent immediately. Cursor
      // changes within this revision still use the normal debounce.
      if (w.accepted && w.accepted.rev === w.paintedRev && acknowledged !== w.paintedRev) {
        acknowledged = w.paintedRev
        published = true
      }
      schedule(135)
    }
    const onBlur = () => schedule(0)
    window.addEventListener('blur', onBlur)
    void sync()
    return () => {
      closed = true
      window.removeEventListener('blur', onBlur)
      off()
      w.agentRefresh = undefined
      clearTimeout(timer)
    }
  }, [project, enabled, w])
  useEffect(() => {
    if (enabled) w.agentRefresh?.()
  }, [
    revision,
    enabled,
    w,
    w.active,
    w.line,
    w.column,
    w.paintedRev,
    w.last,
    w.review,
    w.trialBusy,
  ])
}

// Hide the native view under floating surfaces. The inline Agent options
// menu changes the host bounds instead, keeping the conversation visible.
function useNativeView(w: Workspace, ready: boolean, dragging: boolean) {
  const host = useRef<HTMLDivElement>(null)
  const project = w.project!
  const visible = ready && w.agentOpen && !w.switching && !dragging
  const layout = useRef<() => void>(() => {})
  useLayoutEffect(() => {
    const node = host.current
    if (!visible || !node) {
      api.paperBounds(project.id, null)
      layout.current = () => {}
      return
    }
    let last = ''
    const measure = () => {
      const r = node.getBoundingClientRect()
      const covered = [...document.querySelectorAll('.quiet-pop')].some((popup) => {
        const box = popup.getBoundingClientRect()
        return box.left < r.right && box.right > r.left && box.top < r.bottom && box.bottom > r.top
      })
      const rect: PaperRect | null =
        document.querySelector('dialog[open],[aria-modal=true]') ||
        covered ||
        r.width < 32 ||
        r.height < 32
          ? null
          : {
              x: Math.ceil(r.left),
              y: Math.ceil(r.top),
              width: Math.floor(r.right) - Math.ceil(r.left),
              height: Math.floor(r.bottom) - Math.ceil(r.top),
            }
      const key = JSON.stringify(rect)
      if (key === last) return
      // Publish modal availability before a writer can send a waiting draft.
      if (last && (last === 'null') !== (rect === null)) w.agentRefresh?.(true)
      const focus =
        last === '' &&
        rect !== null &&
        document.activeElement?.closest('.agent-toggle,.paper-welcome') != null
      last = key
      api.paperBounds(project.id, rect, focus)
    }
    let frame = 0
    const onDialogs = () => {
      if (document.querySelector('dialog[open],.quiet-pop,[aria-modal=true]')) measure()
      else if (last === 'null' && !frame)
        frame = requestAnimationFrame(() => {
          frame = 0
          measure()
        })
    }
    const resize = new ResizeObserver(measure)
    resize.observe(node)
    const dialogs = new MutationObserver(onDialogs)
    dialogs.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open', 'aria-modal'],
    })
    window.addEventListener('resize', measure)
    layout.current = measure
    measure()
    return () => {
      dialogs.disconnect()
      resize.disconnect()
      window.removeEventListener('resize', measure)
      cancelAnimationFrame(frame)
      api.paperBounds(project.id, null)
    }
  }, [visible, project])
  useLayoutEffect(() => layout.current())
  return host
}

function revealBackup(w: Workspace) {
  if (w.project) void api.revealPaperBackup(w.project.id).catch((e) => w.flash(errorMessage(e)))
}

function AgentHeader({
  w,
  prepare,
  saving,
  choosePreparation,
}: {
  w: Workspace
  prepare: boolean
  saving: boolean
  choosePreparation: (value: boolean) => void
}) {
  const p = w.project!
  const [options, setOptions] = useState(false)
  const [memory, setMemory] = useState(false)
  const [active, setActive] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const openFromEnd = useRef(false)
  const expand = w.agentExpanded ? 'Restore split' : 'Expand agent'
  const close = () => {
    setOptions(false)
    trigger.current?.focus({ preventScroll: true })
  }
  const share = (value: boolean) => {
    close()
    w.sharePdfImages = value
    w.notify()
  }
  useEffect(() => {
    let current = true
    void api.projectMemory(p.id).then(
      (value) => {
        if (current) setActive(hasMemory(value))
      },
      () => {},
    )
    return () => { current = false }
  }, [p.id])
  useLayoutEffect(() => {
    if (!options) return
    const element = menu.current!
    const dismiss = () => setOptions(false)
    const outside = (e: Event) => {
      if (e.target instanceof Node && !element.contains(e.target) && !trigger.current?.contains(e.target))
        dismiss()
    }
    const items = element.querySelectorAll<HTMLButtonElement>('button:enabled')
    items[openFromEnd.current ? items.length - 1 : 0]?.focus({ preventScroll: true })
    openFromEnd.current = false
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    // Clicking the native chat blurs the entire Studio renderer.
    window.addEventListener('blur', dismiss)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      window.removeEventListener('blur', dismiss)
    }
  }, [options])

  return (
    <>
      <div className="paper-dock-head">
        <MessageSquareText />
        <strong>Agent</strong>
        <div className="grow" />
        {w.sharePdfImages && (
          <button
            className="paper-sharing"
            aria-label="Stop sharing PDF images"
            title="Stop sharing PDF images"
            onClick={() => share(false)}
          >
            <Eye /> PDF images on <X />
          </button>
        )}
        <button
          ref={trigger}
          className="icon"
          title="Agent options"
          aria-label="Agent options"
          aria-expanded={options}
          aria-haspopup="menu"
          aria-controls={options ? 'paper-options' : undefined}
          onClick={() => setOptions(!options)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
            e.preventDefault()
            openFromEnd.current = e.key === 'ArrowUp'
            setOptions(true)
          }}
        >
          <Ellipsis />
        </button>
        <button
          className="icon"
          aria-label={expand}
          title={expand}
          onClick={() => {
            w.agentExpanded = !w.agentExpanded
            w.notify()
          }}
        >
          {w.agentExpanded ? <Minimize2 /> : <Maximize2 />}
        </button>
        <button
          className="icon"
          aria-label="Close agent"
          title="Close agent"
          onClick={() => w.toggleAgent(false)}
        >
          <X />
        </button>
      </div>
      {options && (
        <div
          id="paper-options"
          ref={menu}
          className="paper-options"
          role="menu"
          aria-label="Agent options"
          onKeyDown={(e) => {
            if (e.key === 'Tab' || e.key === 'Escape') {
              if (e.key === 'Escape') e.preventDefault()
              e.stopPropagation()
              close()
              return
            }
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
            e.preventDefault()
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
            const current = items.indexOf(document.activeElement as HTMLButtonElement)
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
              : (current + items.length + (e.key === 'ArrowUp' ? -1 : 1)) % items.length
            items[next]?.focus()
          }}
        >
          <button
            role="menuitem"
            tabIndex={-1}
            aria-label="Project memory"
            aria-haspopup="dialog"
            data-active={active}
            onClick={() => {
              close()
              setMemory(true)
            }}
          >
            <BookMarked />
            <span>Project memory</span>
            {active && <small>Active</small>}
            <ChevronRight />
          </button>
          {w.agentDraft?.hasBackups && (
            <button
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                close()
                revealBackup(w)
              }}
            >
              <Archive />
              <span>Show agent backups</span>
              <ChevronRight />
            </button>
          )}
          <button
            role="menuitemcheckbox"
            tabIndex={-1}
            aria-checked={prepare}
            aria-label="Prepare Codex on open"
            aria-describedby="paper-prepare-help"
            disabled={saving}
            onClick={() => {
              close()
              choosePreparation(!prepare)
            }}
          >
            <Zap />
            <span>
              Prepare Codex on open
              <small id="paper-prepare-help">Reconnect and load tools without sending a draft.</small>
            </span>
            <i aria-hidden="true" />
          </button>
          {(w.agentDraft?.status === 'ready' || w.sharePdfImages) && (
            <button
              role="menuitemcheckbox"
              tabIndex={-1}
              aria-checked={w.sharePdfImages}
              aria-label="Allow PDF images for this session"
              aria-describedby="paper-image-help"
              onClick={() => share(!w.sharePdfImages)}
            >
              <Eye />
              <span>
                Allow PDF images for this session
                <small id="paper-image-help">Access ends when you switch projects or quit.</small>
              </span>
              <i aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {memory && (
        <MemoryDialog
          project={p}
          changed={setActive}
          close={() => setMemory(false)}
          saved={(message) => {
            if (w.project === p) {
              w.agentRefresh?.()
              w.flash(message)
            }
          }}
        />
      )}
    </>
  )
}

export function PaperDock({ w }: { w: Workspace }) {
  const p = w.project!
  const key = paneKey(p, 'agentWidth')
  // Remember only that the user has seen the copy disclosure for this paper.
  // Agent permissions and approval policy are always controlled by T3.
  const intro = paneKey(p, 'agentIntroV2')
  const [prepare, setPrepare] = useState(false)
  const [initialPrepare, setInitialPrepare] = useState(true)
  const [savingPrepare, setSavingPrepare] = useState(false)
  const attempted = useRef(false)
  const rendered = w.paintedRev >= 0 && w.paintedRev === w.queue.revision
  useEffect(() => {
    if (!rendered || attempted.current || w.agentOpen || w.agentStarted) return
    attempted.current = true
    void api.paperPrepare(p.id).catch(() => {})
  }, [w, p.id, rendered, w.agentOpen, w.agentStarted])
  useEffect(() => {
    if (!w.agentOpen || !w.agentStarted) return
    let current = true
    void api.paperPreparePreference(p.id).then(
      (value) => { if (current) setPrepare(value) },
      () => {},
    )
    return () => { current = false }
  }, [w, p.id, w.agentOpen, w.agentStarted])
  const choosePreparation = async (value: boolean) => {
    setSavingPrepare(true)
    try {
      const saved = await api.paperPreparePreference(p.id, value)
      if (saved !== value) throw Error()
      setPrepare(saved)
    } catch {
      if (w.project === p) w.flash('Could not save the Codex startup preference.')
    } finally {
      setSavingPrepare(false)
    }
  }
  useLayoutEffect(() => {
    if (w.agentOpen && !w.agentStarted && localStorage.getItem(intro) === 'seen') {
      w.agentStarted = true
      w.notify()
    }
  }, [w, intro, w.agentOpen, w.agentStarted])
  const [width, setWidth] = useState(() => Number(localStorage.getItem(key)) || 0)
  const [dragging, setDragging] = useState(false)
  const [retrying, setRetrying] = useState(false)
  useWorkingCopy(w)
  const state = w.agentDraft
  const ready = state?.status === 'ready'
  const host = useNativeView(w, ready, dragging)
  const resize = (pixels: number) => {
    const n = Math.round(Math.max(380, Math.min(0.64 * innerWidth, pixels)))
    setWidth(n)
    localStorage.setItem(key, String(n))
  }
  const retry = async () => {
    setRetrying(true)
    try {
      await api.paperRetry(p.id)
      if (w.project === p) {
        w.agentDraft = undefined
        w.agentRefresh?.()
        w.notify()
      }
    } catch (e) {
      w.flash(errorMessage(e))
    } finally {
      setRetrying(false)
    }
  }
  if (!w.agentOpen) return null
  return (
    <div className="paper-dock" style={width ? { width } : undefined}>
      {!w.agentExpanded && (
        <div
          className="paper-splitter"
          role="separator"
          tabIndex={0}
          aria-label="Resize agent"
          aria-orientation="vertical"
          onDoubleClick={() => {
            setWidth(0)
            localStorage.removeItem(key)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault()
              resize(
                e.currentTarget.parentElement!.clientWidth + (e.key === 'ArrowLeft' ? 28 : -28),
              )
            }
          }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            setDragging(true)
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(innerWidth - e.clientX - 12)
          }}
          onLostPointerCapture={() => setDragging(false)}
        />
      )}
      <AgentHeader
        w={w}
        prepare={w.agentStarted ? prepare : initialPrepare}
        saving={savingPrepare}
        choosePreparation={w.agentStarted ? choosePreparation : setInitialPrepare}
      />
      <div ref={host} className="paper-native">
        {!w.agentStarted ? (
          <div className="paper-welcome">
            <img className="studio-book" src="studio-book.svg" width={36} height={34} alt="" />
            <h2>Chat about this paper</h2>
            <p>
              Edit a copy of your draft, preview changes in the PDF and undo the latest edit.
            </p>
            <p className="paper-privacy">
              When you send a message, your provider can read project files, unsaved edits and PDF
              text. Page images are off. Charges may apply.
            </p>
            <p className="paper-privacy" role="status">
              {initialPrepare
                ? 'If you use Codex, it can reconnect on open. Manage this in Agent options.'
                : 'Automatic Codex connection is off.'}
            </p>
            <button
              className="btn primary"
              disabled={savingPrepare}
              onClick={async () => {
                await choosePreparation(initialPrepare)
                if (w.project !== p || !w.agentOpen) return
                localStorage.setItem(intro, 'seen')
                w.agentStarted = true
                w.notify()
              }}
            >
              Open agent
              <ArrowRight />
            </button>
          </div>
        ) : state?.status === 'error' ? (
          <div className="paper-welcome" role="alert">
            <AlertCircle />
            <h2>Agent unavailable</h2>
            <p>{state.message || 'Check the working copy and try again.'}</p>
            <button className="btn" disabled={retrying} onClick={() => void retry()}>
              {retrying ? 'Restarting…' : 'Try again'}
            </button>
          </div>
        ) : !ready ? (
          <div className="paper-wait" role="status">
            <LoaderCircle />
            Opening agent…
          </div>
        ) : null}
      </div>
    </div>
  )
}

function SourceDiff({ before, after }: { before: string; after: string }) {
  const blocks = useMemo(
    () =>
      diffLines(before, after, { timeout: 90 }) ?? [
        { value: before, removed: true, added: false },
        { value: after, added: true, removed: false },
      ],
    [before, after],
  )
  return (
    <pre>
      {blocks.map((block, i) => {
        const lines = block.value.replace(/\n$/, '').split('\n')
        const compact = !block.added && !block.removed && lines.length > 8
        const prefix = block.added ? '+ ' : block.removed ? '− ' : '  '
        const shown = compact
          ? [
              ...(i ? lines.slice(0, 3) : []),
              '…',
              ...(i !== blocks.length - 1 ? lines.slice(-3) : []),
            ]
          : lines
        return (
          <span key={i} className={block.added ? 'insert' : block.removed ? 'remove' : ''}>
            {prefix + shown.join('\n' + prefix) + '\n'}
          </span>
        )
      })}
    </pre>
  )
}

type Details = {
  figures: string[]
  files: Files
  conflicts: string[]
  unsupported: string[]
  label: string
  canKeep: boolean
}
function Changes({
  w,
  details,
  close,
  discard,
  keep,
}: {
  w: Workspace
  details: Details
  close: () => void
  discard?: () => void
  keep?: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  return (
    <dialog
      className="paper-diff"
      ref={dialog}
      aria-label="Review source changes"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="paper-diff-head">
        <FileDiff />
        <strong>{discard ? 'Discard working copy changes?' : details.label}</strong>
        <span className="grow" />
        <button className="icon" aria-label="Close changes" onClick={close}>
          <X />
        </button>
      </div>
      {discard && (
        <p>
          The files below in the working copy will revert to your current paper. This cannot be
          undone. Your paper stays unchanged.
        </p>
      )}
      <div className="paper-diff-body">
        {details.conflicts.length > 0 && (
          <div>
            <b>Edited in both places</b>
            <p>
              {details.canKeep
                ? 'The comparison shows your draft in red and the agent copy in green. Keeping your draft backs up all listed agent changes.'
                : 'These files changed in both copies. Your draft is protected.'}
            </p>
            <ul>
              {details.conflicts.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </div>
        )}
        {details.figures.length > 0 && (
          <div>
            <b>Edited figures</b>
            <ul>
              {details.figures.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </div>
        )}
        {details.unsupported.length > 0 && (
          <div>
            <b>Outside the source review</b>
            <p>
              Check for new or missing files, damaged figures or unsupported formats. Only existing
              source files and PDF, PNG or JPEG figures can be applied.
            </p>
            <ul>
              {details.unsupported.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </div>
        )}
        {Object.entries(details.files).map(([file, after]) => (
          <details open key={file}>
            <summary>{file}</summary>
            <SourceDiff before={w.project!.files[file]} after={after} />
          </details>
        ))}
      </div>
      {!discard && details.canKeep && (
        <div className="paper-diff-actions">
          <button className="btn" onClick={close}>
            Close
          </button>
          <button className="btn primary" disabled={!keep} onClick={keep}>
            Keep my draft
          </button>
        </div>
      )}
      {discard && (
        <div className="paper-diff-actions">
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" onClick={discard}>
            Discard changes
          </button>
        </div>
      )}
    </dialog>
  )
}

export function PaperRibbon({ w }: { w: Workspace }) {
  const p = w.project!
  const q = w.review
  const d = q?.proposal
  const stage = w.agentDraft
  const rev = w.queue.revision
  const [dismissed, dismiss] = useState<string>()
  const [modal, show] = useState<{
    mode: 'diff' | 'discard'
    rev: number
    token?: string
    local?: typeof q
  }>()
  const n = stage
    ? Object.keys(stage.changes).length +
      Object.keys(stage.figures ?? {}).length +
      stage.conflicts.length +
      stage.unsupported.length
    : 0
  const stale = !!stage && w.agentRevision !== rev
  const block = !!stage && (stage.conflicts.length > 0 || stage.unsupported.length > 0)
  const busy = w.switching || !!q?.pending || w.agentPending
  const isStage = !!q?.stageToken || !q
  const current =
    !!modal &&
    rev === modal.rev &&
    (modal.token ? stage?.token === modal.token && isStage : q === modal.local)
  useEffect(() => {
    if (modal && !current) show(undefined)
  }, [current, modal])
  if (!q && !n && stage?.recovery && dismissed !== stage.recovery)
    return (
      <div className="paper-review">
        <Archive />
        <strong>Draft kept</strong>
        <span role="status">
          The previous agent changes are backed up. You can continue writing.
        </span>
        <div className="grow" />
        <button className="btn" onClick={() => revealBackup(w)}>
          Show backup
        </button>
        <button
          className="icon"
          aria-label="Dismiss backup notice"
          onClick={() => dismiss(stage.recovery)}
        >
          <X />
        </button>
      </div>
    )
  if (!q && (!n || !stage)) return null
  if (q?.automatic && !q.failed) return null
  if (!q && isStage && !block && !stale && stage?.status === 'ready') return null
  if (q && !d) return null
  const files: Files =
    d && q
      ? (d.changes ?? { [q.file]: q.text.slice(0, d.from) + d.replacement + q.text.slice(d.to) })
      : { ...stage!.changes, ...stage!.conflictSources }
  const label = isStage
    ? 'Working copy · ' + count(n)
    : q?.restoring
      ? 'Restore checkpoint'
      : 'Local repair'
  const canKeep = !!(
    isStage &&
    stage &&
    !stage.figures &&
    !stage.unsupported.length &&
    (stage.conflicts.length || q?.failed) &&
    stage.conflicts.every((name) => Object.hasOwn(stage.conflictSources ?? {}, name)) &&
    Object.keys(files).length
  )
  const details = {
    canKeep,
    files,
    label,
    figures: Object.keys(stage?.figures ?? {}),
    conflicts: isStage ? stage!.conflicts : [],
    unsupported: isStage ? stage!.unsupported : [],
  }
  const open = (mode: 'diff' | 'discard') =>
    show({ mode, rev, token: isStage ? stage?.token : undefined, local: q })
  const reset = async (backup: boolean) => {
    show(undefined)
    if (!stage || stale || busy || w.trialBusy) return
    w.agentPending = true
    w.notify()
    try {
      if (backup) await api.keepPaperDraft(p.id, p.files, p.main, stage.token, p.figureEdits)
      else await api.paperReject(p.id, p.files, p.main, stage.token, p.figureEdits)
      if (w.project === p) {
        if (w.review === q) w.endReview()
        w.agentDraft = undefined
        w.agentRevision = -1
      }
    } catch (e) {
      if (w.project === p) w.flash(errorMessage(e))
    } finally {
      if (w.project === p) {
        w.agentPending = false
        w.agentRefresh?.()
        w.notify()
      }
    }
  }
  return (
    <div className="paper-review">
      <FileDiff />
      <strong>{label}</strong>
      <span
        className={q?.failed || block ? 'attention' : ''}
        title={q?.info || d?.reason}
        role="status"
      >
        {q?.info ||
          (isStage && stale
            ? 'Checking current draft…'
            : block
              ? stage?.conflicts.length
                ? canKeep
                  ? 'Edited in both places. Keep your draft to back up the agent edits.'
                  : 'Edited in both places. Your draft is safe.'
                : 'Some files could not be applied.'
              : isStage
                ? 'Your paper is unchanged'
                : d?.reason)}
      </span>
      <div className="grow" />
      <button className="btn" disabled={busy || (isStage && stale)} onClick={() => open('diff')}>
        View changes
      </button>
      <button
        className="btn"
        disabled={busy || w.trialBusy || (isStage && stale)}
        onClick={() => (canKeep ? void reset(true) : isStage ? open('discard') : w.endReview())}
      >
        {canKeep ? 'Keep my draft' : isStage ? 'Discard' : 'Cancel'}
      </button>
      {q?.automatic ? (
        <button
          className="btn"
          disabled={busy || stale || w.trialBusy}
          onClick={() => void w.toggleTrial()}
        >
          Retry build
        </button>
      ) : q ? (
        <>
          <button
            className="btn"
            disabled={busy || w.trialBusy || (isStage && stale)}
            onClick={() => void w.toggleTrial()}
          >
            {w.trialBusy ? 'Typesetting…' : w.showingTrial ? 'Original PDF' : 'Preview PDF'}
          </button>
          <button
            className="btn primary"
            disabled={
              busy || w.trialBusy || q.failed || !w.hasTrial || (isStage && (block || stale))
            }
            onClick={() => void w.accept()}
          >
            <Check />
            Accept {isStage ? 'changes' : 'change'}
          </button>
        </>
      ) : null}
      {current && (
        <Changes
          w={w}
          details={details}
          close={() => show(undefined)}
          discard={modal?.mode === 'discard' ? () => void reset(false) : undefined}
          keep={canKeep && !busy && !w.trialBusy && !stale ? () => void reset(true) : undefined}
        />
      )}
    </div>
  )
}
