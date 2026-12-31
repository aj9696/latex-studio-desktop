import { useEffect, useState } from 'react'
import { Download, X } from 'lucide-react'
import { percentile, type DiagnosticAction, type DiagnosticView } from './diagnostic-schema'
import './diagnostics.css'

export function DiagnosticPanel({ close }: { close: () => void }) {
  const [view, setView] = useState<DiagnosticView>()
  const [notice, say] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirm, ask] = useState<'clear' | 'disable'>()
  const run = async (action: DiagnosticAction) => {
    ask(undefined)
    setBusy(true)
    say('')
    try {
      const next = await window.studio.diagnostics(action)
      setView(next)
      if (!next.writable) say('Could not save preferences. Sharing is off for this session.')
      else if (next.exported) say('Saved on this computer.')
      else if (action === 'clear') say('Local counts cleared.')
    } catch {
      say(action === 'export' ? 'Choose a new .json filename in a writable folder.' : 'Could not load diagnostics.')
    } finally { setBusy(false) }
  }
  useEffect(() => { void run('view') }, [])
  const totals = view?.report
  const available = view && (view.configured.crashes || view.configured.analytics)
  const sending = view && (view.sharing.analytics || view.sharing.crashes)
  return <div className="studio-diag">
    <div className="reviewhead">
      <strong>Privacy &amp; diagnostics</strong><span className="grow" />
      <button className="icon" aria-label="Close diagnostics" onClick={close}><X /></button>
    </div>
    <p>Studio records counts and timing ranges. Reports exclude your papers, file names,
      chats, keys, error text and memory dumps.</p>
    {view && totals && <fieldset disabled={busy}>
      <label>
        <input type="checkbox" checked={view.local}
          onChange={() => view.local ? ask('disable') : void run({ option: 'local', value: true })} />
        Keep diagnostics on this computer
      </label>
      {view.local && <>
        <div className="diag-summary">
          <div><small>PDF update · median</small><b>{percentile(totals.timings.editToPage, .5)}</b></div>
          <div><small>95th percentile</small><b>{percentile(totals.timings.editToPage, .95)}</b></div>
          <div><small>Incidents</small><b>{Object.values(totals.incidents).reduce((a,b) => a + b, 0)}</b></div>
        </div>
        <details className="more-help">
          <summary>View report · {totals.version}</summary>
          <pre>{JSON.stringify(totals, null, 2)}</pre>
        </details>
        {available && !view.doNotTrack && <>
          {view.configured.analytics && <label><input type="checkbox" checked={view.sharing.analytics}
            onChange={e => void run({ option: 'analytics', value: e.target.checked })} />
            Share future usage totals with PostHog</label>}
          {view.configured.crashes && <label><input type="checkbox" checked={view.sharing.crashes}
            onChange={e => void run({ option: 'crashes', value: e.target.checked })} />
            Share future error categories with Sentry</label>}
          <p>Optional reports include Studio’s version. Services receive your IP address
            when you connect. Turn sharing off to stop future reports.</p>
          {view.failed.crashes && <p role="status">The last error report could not reach Sentry.</p>}
          {view.failed.analytics && <p role="status">The last usage summary could not reach PostHog.</p>}
        </>}
        <p>{sending ? 'Sharing is on for the selected reports.' :
          view.doNotTrack ? 'Diagnostic sharing is blocked by Do Not Track.' :
          'No diagnostics leave this computer automatically.'} Agent requests and TeX downloads
          use separate connections.</p>
      </>}
      {confirm ? <>
        <p role="alert">{confirm === 'disable' ? 'Turn off diagnostics and clear all local counts?' :
          'Clear all local counts and pending reports?'}</p>
        <div className="diag-actions">
          <button className="btn" onClick={() => ask(undefined)}>Cancel</button>
          <button className="btn" onClick={() => run(confirm === 'disable' ? { option: 'local', value: false } : 'clear')}>
            {confirm === 'disable' ? 'Turn off and clear' : 'Clear now'}
          </button>
        </div>
      </> : view.local && <div className="diag-actions">
        <button className="btn" onClick={() => run('export')}><Download />Export report</button>
        <button className="btn" onClick={() => ask('clear')}>Clear data</button>
      </div>}
    </fieldset>}
    {notice && <p role="status">{notice}</p>}
  </div>
}
