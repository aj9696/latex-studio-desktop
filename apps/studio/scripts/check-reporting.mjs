// Maintainer-only probe. Never open a writer's profile or send prior reports.
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Diagnostics, routes } from '../src/diagnostics.ts'

const flags = process.argv.slice(2)
if (flags.length > 1 || flags.some(flag => flag !== '--send'))
  throw Error('Run with no flags for a dry run, or --send for one live test per configured project.')
const live = flags.includes('--send')
const { STUDIO_PUBLIC_SENTRY_DSN: sentry, STUDIO_PUBLIC_POSTHOG_KEY: posthog,
  STUDIO_POSTHOG_REGION: region, DO_NOT_TRACK: dnt } = process.env
const configured = { sentry, posthog, region }
const targets = routes(configured)
if (sentry && !targets.crashes || posthog && (!targets.analytics || !['eu', 'us'].includes(region)))
  throw Error('Invalid project settings. Use the public DSN or the public project token and region.')
if (live && (!sentry && !posthog || dnt && dnt !== '0'))
  throw Error('Sending disabled. Check project settings and Do Not Track.')

const folder = mkdtempSync(join(tmpdir(), 'studio-report-check-'))
const transport = async (url, init) => {
  const service = url === targets.crashes?.url ? 'Sentry' : 'PostHog'
  if (!live) {
    console.log(service + ' prepared. Dry run only.')
    return { ok: true }
  }
  const response = await fetch(url, init)
  console.log(service + ' returned HTTP ' + response.status)
  return response
}
try {
  if (!sentry && !posthog) console.log('No reporting projects configured. Nothing sent.')
  else if (!live && dnt && dnt !== '0') console.log('Do Not Track is enabled. Nothing sent.')
  else {
    // Reserve version 0.0.0 for synthetic dashboard verification.
    const d = new Diagnostics(folder, '0.0.0', configured, transport)
    try {
      if (sentry) {
        d.set('crashes', true)
        await d.incident('rendererError')
        if (d.view().failed.crashes || !d.view().sharing.crashes) throw Error('Sentry did not accept the probe.')
      }
      if (posthog) {
        d.set('analytics', true)
        d.count('previewOk')
        d.measure('editToPage', 320)
        d.measure('firstPage', 970)
        await d.flush()
        if (d.view().failed.analytics || !d.view().sharing.analytics) throw Error('PostHog did not accept the probe.')
      }
      if (live) console.log('Check the dashboards for version 0.0.0. HTTP acceptance alone does not confirm ingestion.')
    } finally { d.close() }
  }
} finally {
  rmSync(folder, { recursive: true, force: true })
}
