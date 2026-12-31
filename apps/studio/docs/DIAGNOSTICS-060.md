# Diagnostics in Studio 0.6.1

### For writers

On first launch, the Windows beta asks whether to share diagnostics. Both boxes start unchecked. **Keep private**, Escape, or a click outside the dialog leaves both off, even if you checked a box. **Share selected** enables only the reports you choose. The app remembers your choice. Upgrading from 0.6.0 keeps your previous preferences and skips this dialog. Do Not Track blocks the prompt and sharing.

Open **Project menu → Shortcuts & help → Privacy & diagnostics**. Studio keeps a small summary on this Windows account by default. In the hosted beta, you can share future usage totals with PostHog or future error categories with Sentry. Both choices start off. You can enable either independently or leave both off. Builds without reporting destinations omit these choices.

Expand **View report** to inspect the local JSON. **Export report** saves a new file that you can review and share yourself. Choose a new filename so you keep earlier exports.

**Clear data** resets the local counts and any pending reports. Turning off local diagnostics also clears them and turns off both sharing options. A confirmation appears before clearing. Exports that you already saved are separate files.

Studio records launches, unexpected exits, build outcomes, package setup, Git panel opens and commits, native agent edit outcomes, undo actions and PDF exports. It counts predefined errors including renderer crashes and out-of-memory exits. An interrupted session might reflect a power failure. Studio counts that separately from a confirmed process crash.

The report excludes paper content, filenames, paths, Git branch names, accounts, prompts, package names, passwords, keys, screenshots, stack traces, memory dumps and device identifiers. Studio's agent, git, recovery, local history and TeX package stores are separate. Disabling diagnostics does not erase their data or disconnect their services. Using an AI provider can share paper context with it. Package downloads contact TeX mirrors. Code hosting operations contact the chosen remote.

### What the numbers mean

The [schema](../src/diagnostic-schema.ts) defines every accepted counter, incident and timing. Reports list the Studio version, Windows platform, schema version and upper time bounds in milliseconds. The final null bound covers times above 30 seconds. Each timing array contains sample counts in that order. The panel shows upper bounds for the median and 95th percentile. A single observation cannot establish typical performance.

- The first page starts at the initial preview request for a project or root document. This excludes application startup.
- An update starts at the latest editor invalidation and ends at the first PDF paint of that revision. It includes unsaved changes and agent imports. Restoring an old page or completing references later does not double count the edit.
- Fast and full builds measure successful compiler work separately. They exclude the idle delay, cached restores and proposal trials. Failed builds have their own counts.
- A native edit result measures the document tool's answer. A failure or missing confirmation can include a stale request. A single user request may use several tools.

Studio stores the summary in `studio-diagnostics.json` in its user data folder. Ordinary updates are coalesced, so an abrupt exit may lose the last few seconds of counts. Changes to the Studio version reset counts. The local setting persists. Sharing preferences also depend on the configured destinations.

### Optional reporting in the Windows beta

Studio switches off the embedded server’s own analytics and OpenTelemetry exporters separately. It removes inherited OpenTelemetry configuration from that process. Providers still have their own data practices.

No vendor account is needed to build or use the local version. [The build script](../scripts/build.mjs) accepts a public Sentry ingestion DSN in `STUDIO_PUBLIC_SENTRY_DSN` and a public PostHog project token in `STUDIO_PUBLIC_POSTHOG_KEY` with `STUDIO_POSTHOG_REGION` set to `us` or `eu`. Set only the service you intend to offer. Never put personal API keys, management tokens or account credentials in these fields. Project files and renderer settings cannot provide destinations.

Configured services appear as separate, optional controls. Sharing starts off. An enabled Do Not Track environment setting blocks it. Changing destinations requires new consent. Only new observations enter the in-memory reporting buffer. Opting out drops pending data and signals active requests to stop. Records already delivered cannot be recalled.

| Service | What Studio sends after consent | Frequency |
|---|---|---|
| PostHog | Counts and timing buckets since opt-in or last send, app version, schema and a fresh random batch ID. No crash categories. | Approximately every five minutes when active and a best-effort flush at close |
| Sentry | Fixed error category, random event ID, version, environment and grouping fields. No raw exception or dump. | At most once per category per launch |

Remote delivery is best effort. An application or machine failure can prevent delivery. Both hosted beta projects use US ingestion endpoints. The services receive the connection IP address. The beta projects have IP storage prevention enabled in Sentry and IP anonymization enabled in PostHog. Studio requests no PostHog person profiles or geolocation enrichment. The batch ID changes with every report, so these events cannot measure distinct people or user retention. No website tracking is required.

Use the PostHog **LaTeX Studio · Beta health** dashboard to compare outcomes by app version. Each report can cover many actions. The PDF speed table counts edits within 500 ms and first pages within one second, using inclusive upper bounds. Empty tables mean there are no matching reports for that period. A failed TeX build alone does not establish a Studio defect. In Sentry, filter the **latex-studio-beta** project to the **beta** environment for real incidents.

### Debugging a private beta without a reporting service

Invite each tester to preview and export their summary after reproducing an issue. They can choose whether to share it. In the Studio source directory, run `node --experimental-transform-types scripts/beta-report.mjs first.json second.json` on exports they voluntarily provided. Use one latest export per test profile and version because counters accumulate. The command combines counts, error categories and timing ranges by app version, omitting unknown fields and filenames. It makes no network requests. It cannot identify individual people, show a stack trace or recover a paper. Ask separately for the steps that triggered an issue.

### Verification

Before packaging, use the public ingestion settings for the beta projects in the build shell. Run `node --experimental-transform-types scripts/check-reporting.mjs` for an offline check. Add `--send` only when ready to send a synthetic event to each configured service. The probe uses a disposable profile, honors Do Not Track and reserves version `0.0.0` for tests. In Sentry, check for **Studio delivery test** in the **synthetic** environment. It groups separately from real errors. In PostHog, check **Delivery check · synthetic only** for `studio_summary` with a single `previewOk`. The synthetic 320 ms edit and 970 ms first page exercise the histogram bins. The other five tables exclude these reports. A successful HTTP response alone cannot verify dashboard delivery.

On a configured build, open the diagnostics panel to check whether the last attempt to reach either service failed. These flags are held in memory for the session. Neither response content nor error text enters the local report. Incidents recorded before consent never consume the first permitted report of that category.

Run `node --experimental-transform-types --test tests/diagnostics.test.mjs` for the controlled transport tests. Set `STUDIO_TEST_EXE` to the packaged executable and `STUDIO_TEST_SHOTS` to an empty evidence folder, then run `node tests/diagnostics-ui.cjs`. This test uses a disposable profile, deliberately crashes its own renderer and confirms recovery of the incident count. It checks export, privacy, focus, clear, local opt-out and restart. Run `node tests/hosted-diagnostics-ui.cjs` on a build configured with both services to check opt-in defaults and Do Not Track without sending reports. For a fresh install of the hosted build, run `node tests/installed.cjs --hosted` with `STUDIO_OUTPUT` pointing to the release folder. Review vendor retention settings, access and privacy disclosures before public distribution.
