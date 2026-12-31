// By default a read-only protocol fixture. In the explicit fallback test only,
// exercise Studio's working-copy CLI from a provider process. Inspect the additional context
// directly on the wire. Persist booleans only, never the paper or model inputs.
const fs = require('node:fs')
const path = require('node:path')
const color = process.argv[3]
if (color !== 'green' && color !== 'red') process.exit(1)
require('./style-fixture.cjs')
require('node:readline')
  .createInterface({ input: process.stdin })
  .on('line', (line) => {
    const { method, params } = JSON.parse(line)
    if (method !== 'turn/start') return
    const context = params.additionalContext || {}
    const receipt = context.studio_format_result
    const data = receipt ? JSON.parse(receipt.value) : {}
    const fallback = process.argv[4] === 'fallback'
    const checks = fallback
      ? {
          paper: Boolean(context.studio_paper_1),
          directEditAbsent: !receipt && !context.studio_format_pending,
        }
      : {
          paper: Boolean(context.studio_paper_1),
          untrusted: receipt?.kind === 'untrusted',
          tool: data.tool === 'Studio figure editing',
          asset: /figures\/packet\.pdf/i.test(data.summary),
          color: (color === 'red' ? /\bred\b/i : /\bgreen\b/i).test(data.summary),
          changed: data.workingCopyChanged === true,
          rendered: data.build === 'preview rendered',
          definitive: !context.studio_format_pending,
        }
    const status = require('node:child_process').spawnSync(
      fallback ? 'studio-recolor.cmd' : 'studio-check.cmd',
      fallback ? ['figures/packet.pdf', 'red'] : [],
      {
        ...(fallback ? { cwd: process.env.STUDIO_FIGURE_ROOT } : {}),
        encoding: 'utf8',
        windowsHide: true,
        shell: true,
        timeout: 6000,
      },
    )
    if (fallback) checks.workingCopyWritten = /Updated the working figure/.test(status.stdout)
    if (status.status !== 0)
      fs.writeFileSync(
        path.join(process.argv[2], 'check-failure.json'),
        JSON.stringify({
          hasLink: !!process.env.STUDIO_PREVIEW_LINK,
          exit: status.status,
          out: status.stdout?.slice(0, 112),
          err: status.stderr?.slice(0, 129),
        }),
      )
    checks.previewCommand =
      status.status === 0 && /confirmed.*rendered PDF preview/.test(status.stdout)
    fs.appendFileSync(
      path.join(process.argv[2], 'graph-checks.jsonl'),
      JSON.stringify(checks) + '\n',
    )
  })
