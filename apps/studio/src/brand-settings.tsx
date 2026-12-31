import { useEffect, useRef, useState } from 'react'
import { isolateHistory } from '@codemirror/commands'
import { X, FileText } from 'lucide-react'
import type { Workspace } from './workspace'
import { brandFonts, logoPath, stylePatch, type Brand } from './brand'
import { TemplatePreview } from './template-preview'
import './brand-settings.css'

export function BrandSettings({ w, close }: { w: Workspace; close: () => void }) {
  const element = useRef<HTMLDialogElement>(null)
  const [profile, set] = useState(w.brand)
  const [busy, wait] = useState(false)
  const [ok, agree] = useState(false)
  const [error, report] = useState('')
  const [proof, show] = useState<{ pdf: Uint8Array; rev: number; source: string; text: string }>()
  const [inspect, code] = useState(false)
  const p = w.project!,
    file = p.main,
    source = p.files[file],
    rev = w.queue.revision
  useEffect(() => {
    const dialog = element.current!
    dialog.showModal()
    return () => {
      dialog.close()
      w.editor.focus()
    }
  }, [w])
  let patch: ReturnType<typeof stylePatch> | undefined,
    issue = ''
  try {
    patch = stylePatch(profile, source, p.assets)
  } catch (e) {
    issue = String(e).replace(/^Error: /, '')
  }
  const changed = !!patch && patch.text !== source
  const valid = proof?.rev === rev && proof.source === source && proof.text === patch?.text
  const conflicts = patch?.conflicts ?? []
  function update(change: Partial<Brand>) {
    set({ ...profile, ...change })
    report('')
    if (!('voice' in change || 'guidance' in change || 'name' in change)) {
      agree(false)
      show(undefined)
      code(false)
    }
  }
  function current() {
    if (
      w.project !== p ||
      p.main !== file ||
      source !== p.files[file] ||
      rev !== w.queue.revision ||
      w.switching ||
      w.review?.proposal ||
      w.trialBusy ||
      w.review?.pending
    )
      throw Error('The project changed. Preview again before applying.')
  }
  async function run(action: 'test' | 'save' | 'apply') {
    if (busy) return
    wait(true)
    report('')
    try {
      current()
      if (action === 'test') {
        if (!patch || !changed) return
        const result = await window.studio.build({
          id: p.id,
          main: file,
          files: { ...p.files, [file]: patch.text },
          mode: 'full',
          trial: true,
        })
        current()
        if (!result.ok || !result.pdf)
          throw Error(
            result.diagnostics[0]?.message || 'This style did not compile. No changes made.',
          )
        code(false)
        show({ pdf: result.pdf, rev, source, text: patch.text })
        return
      }
      if (action === 'apply') {
        if (!valid || !changed || !patch || (conflicts.length && !ok)) return
        if (
          !(await w.snapshots({
            file,
            time: Date.now(),
            text: source,
            label: 'Before appearance change',
          }))
        )
          throw Error('Unable to save a recovery checkpoint. Nothing changed.')
        current()
      }
      const saved = await window.studio.brand(p.id, profile)
      if (w.project?.id === p.id) {
        w.brand = saved
        w.notify()
      }
      current()
      if (action === 'apply' && patch) {
        if (w.active !== file) w.go(file)
        w.editor.dispatch({
          changes: { from: patch.from, to: patch.to, insert: patch.insert },
          annotations: isolateHistory.of('full'),
        })
        w.revealCaret()
        w.flash('Appearance changed in ' + file + '. Use Ctrl+Z to undo.')
      } else w.flash('Local profile saved. Source unchanged.')
      close()
    } catch (e) {
      report(String(e).replace(/^Error: /, ''))
    } finally {
      wait(false)
    }
  }
  const assets = p.assets.filter(logoPath)
  const removal = !profile.appearance && changed
  const hasPreview = profile.appearance || changed || (!!issue && w.brand.appearance)
  const profileHint = changed
    ? 'Saving only the profile leaves source unchanged.'
    : 'Local to this project.'
  const problem = !profile.name.trim() ? 'Enter a profile name.' : !hasPreview && issue
  return (
    <dialog
      aria-label="Brand profile"
      ref={element}
      className={hasPreview ? 'brand-settings with-preview' : 'brand-settings'}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <fieldset disabled={busy}>
        <div className="brand-title">
          <strong>Brand profile</strong>
          <span title={p.name}>{p.name}</span>
          <button onClick={close} aria-label="Cancel">
            <X size={17} />
          </button>
        </div>
        <div className="brand-columns">
          <div className="brand-fields">
            <label>
              Profile name
              <input
                value={profile.name}
                maxLength={72}
                onChange={(e) => update({ name: e.target.value })}
              />
            </label>
            <label className="brand-check">
              <input
                type="checkbox"
                checked={profile.appearance}
                onChange={(e) => update({ appearance: e.target.checked })}
              />
              Appearance
            </label>
            {profile.appearance ? (
              <>
                <div className="brand-pair">
                  <label>
                    Section color
                    <input
                      type="color"
                      value={profile.color}
                      onChange={(e) => update({ color: e.target.value })}
                    />
                  </label>
                  <label>
                    Margins (mm)
                    <input
                      type="number"
                      min={10}
                      max={45}
                      value={profile.margin || ''}
                      onChange={(e) => update({ margin: Number(e.target.value) })}
                    />
                  </label>
                </div>
                <label>
                  Typeface
                  <input
                    list="brand-fonts"
                    value={profile.font}
                    maxLength={80}
                    onChange={(e) => update({ font: e.target.value })}
                  />
                  <datalist id="brand-fonts">
                    {brandFonts.map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                </label>
                <label>
                  Project logo
                  <select value={profile.logo} onChange={(e) => update({ logo: e.target.value })}>
                    <option value="">None</option>
                    {profile.logo && !assets.includes(profile.logo) && (
                      <option value={profile.logo}>{profile.logo} (missing)</option>
                    )}
                    {assets.map((path) => (
                      <option key={path} value={path}>
                        {path}
                      </option>
                    ))}
                  </select>
                </label>
                {patch?.warnings.map((note) => <small key={note}>{note}</small>)}
                {!!conflicts.length && (
                  <div className="brand-conflict">
                    <small>Existing style commands may conflict.</small>
                    <pre>{conflicts.join('\n')}</pre>
                    <label className="brand-check">
                      <input
                        type="checkbox"
                        checked={ok}
                        onChange={(e) => agree(e.target.checked)}
                      />
                      Use the previewed overrides
                    </label>
                  </div>
                )}
              </>
            ) : (
              <small>
                {removal
                  ? 'Preview removal before applying. Saving only the profile keeps your style.'
                  : 'Set fonts, margins, heading color and a logo.'}
              </small>
            )}
          </div>
          {hasPreview && (
            <div className="brand-view">
              <div className="brand-file">
                <FileText size={15} />
                <strong>{file}</strong>
                {changed && (
                  <button className="btn" onClick={() => code(!inspect)}>
                    {inspect ? 'Show page' : 'Review source'}
                  </button>
                )}
              </div>
              {changed && inspect && patch ? (
                <div className="brand-code">
                  {patch.removed && (
                    <>
                      <strong>Remove</strong>
                      <pre>{patch.removed}</pre>
                    </>
                  )}
                  {patch.insert && (
                    <>
                      <strong>Insert before the document</strong>
                      <pre>{patch.insert}</pre>
                    </>
                  )}
                </div>
              ) : valid && proof ? (
                <TemplatePreview pdf={proof.pdf} />
              ) : (
                <div className="brand-empty">
                  <FileText size={30} />
                  <strong>
                    {issue ||
                      (changed
                        ? removal
                          ? 'Restore the original style'
                          : 'Preview the result'
                        : 'No appearance changes')}
                  </strong>
                  {!issue && (
                    <small>
                      {changed
                        ? 'Preview a separate PDF. Applying the style edits only this file.'
                        : 'Change a setting to preview it here.'}
                    </small>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="brand-actions">
          <span role="status">{busy ? 'Working…' : error || problem || profileHint}</span>
          <button
            className={changed ? 'btn' : 'btn primary'}
            disabled={!profile.name.trim()}
            onClick={() => run('save')}
          >
            Save profile
          </button>
          {changed &&
            (!valid ? (
              <button className="btn primary" onClick={() => run('test')}>
                Preview PDF
              </button>
            ) : (
              <button
                className="btn primary"
                disabled={!profile.name.trim() || (!!conflicts.length && !ok)}
                onClick={() => run('apply')}
              >
                {removal ? 'Remove style and save profile' : 'Apply style and save profile'}
              </button>
            ))}
        </div>
      </fieldset>
    </dialog>
  )
}
