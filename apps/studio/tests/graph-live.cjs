// Only the explicit 'send' mode may spend account usage. One turn on disposable sample data.
const mode = process.env.STUDIO_LIVE_CODEX
if (mode !== 'send' && mode !== 'check') {
  console.error('Use STUDIO_LIVE_CODEX=check to verify setup, or send for ONE live turn.')
  process.exitCode = 1
} else require('./graph-harness.cjs')(mode)
