// Shared by the two opt-in live runs. Studio, T3 and the project stay in the
// test profile. Only the installed Codex client uses its normal sign-in.
const fs = require('node:fs')
const path = require('node:path')

function connect(test, settings) {
  const env = test.env
  env.CODEX_HOME = process.env.CODEX_HOME || path.join(process.env.USERPROFILE, '.codex')
  for (const name of [
    'PATH',
    'PATHEXT',
    'ProgramFiles',
    'ProgramData',
    'WINDIR',
    'USERNAME',
    'USERDOMAIN',
  ]) {
    if (process.env[name]) env[name] = process.env[name]
  }
  settings.providerInstances.codex.config = { homePath: env.CODEX_HOME }
}

// A fresh Auto-accept edits project may still ask about the first MCP write.
// Permit one Studio edit in the disposable sample only. Never approve a
// command, persistent permission, or a different tool. Keep this time in
// Send-to-visible and measure it separately as well.
async function checkEditPrompt({ db, t3, test, report, sent, intact }) {
  if (process.env.STUDIO_LIVE_CODEX !== 'send' || report.approvalAttemptMs != null) return
  const pending = db.prepare(`
    SELECT ordinal, type, json_extract(payload_json, '$.requestKind') AS kind,
      json_extract(payload_json, '$.toolName') AS tool
    FROM orchestration_v2_projection_turn_items
    WHERE (type = 'approval_request' AND status = 'waiting')
       OR (type = 'dynamic_tool' AND json_extract(payload_json, '$.completedAt') IS NULL
           AND status NOT IN ('completed','failed','canceled'))
    ORDER BY ordinal`)
  const rows = pending.all()
  const prompts = rows.filter((row) => row.type === 'approval_request')
  if (!prompts.length) return
  report.approvalSeenMs ??= Date.now() - sent
  if (
    prompts.length !== 1 ||
    rows.length !== 2 ||
    prompts[0].kind !== 'mcp-elicitation' ||
    !rows.some(
      (row) =>
        row.type === 'dynamic_tool' &&
        ['t3-code.latex_edit', 't3-code-direct.latex_edit'].includes(row.tool),
    )
  )
    return
  const button = (name) => t3.getByRole('button', { name, exact: true })
  const approve = button('Approve')
  if (
    (await approve.count()) !== 1 ||
    !(await approve.isVisible()) ||
    !(await button('Decline').isVisible())
  )
    return
  const text = await t3.locator('body').innerText()
  if (!/\bLatex edit\b/i.test(text) || /Full access/i.test(text)) return
  const settings = JSON.parse(fs.readFileSync(test.settingsPath, 'utf8'))
  if (
    settings.defaultRuntimeMode !== 'auto-accept-edits' ||
    !intact() ||
    !fs.existsSync(path.join(test.work, 'test-studio-profile')) ||
    !test.paper.startsWith(test.profile + path.sep) ||
    JSON.stringify(pending.all()) !== JSON.stringify(rows)
  )
    return
  report.approvalAttemptMs = Date.now() - sent
  await approve.click({ timeout: 2000 })
  report.approvedMs = Date.now() - sent
  console.log('Approved one Studio latex_edit after', report.approvedMs, 'ms')
}

module.exports = { connect, checkEditPrompt }
