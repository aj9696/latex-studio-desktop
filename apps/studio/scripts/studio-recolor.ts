// Optional one-command fallback for agent interpretation of free-form requests.
// No network, project source, database or Studio write token is needed.
import path from 'node:path'
import { prepareGraph } from '../paper/graph-tool.ts'
import { editWorkingFigure } from '../paper/staging.ts'

async function run() {
  const [name, color, ...other] = process.argv.slice(2)
  const expected = process.env.STUDIO_FIGURE_ROOT
  if (
    !expected ||
    !name ||
    !color ||
    other.length ||
    !process.env.STUDIO_PREVIEW_LINK ||
    path.resolve(expected).toLowerCase() !== process.cwd().toLowerCase()
  ) {
    throw Error()
  }
  const result = await editWorkingFigure(process.cwd(), name, (buffer) =>
    prepareGraph(buffer, color.toLowerCase()),
  )
  if (result === 'changed') {
    console.log('Updated the working figure. Waiting for Studio preview confirmation.')
    // Start the read-only check from this process as soon as the write closes.
    require('./studio-check.cjs')
    return
  }
  if (result === 'unchanged') {
    console.log('This plot already matches the requested color. No edit was made.')
    require('./studio-check.cjs')
    return
  }
  console.log('Unsupported vector PDF or color. No change.')
  process.exitCode = 1
}
run().catch(() => {
  console.log(
    'No change confirmed. Use an existing working-copy PDF at its project-relative path. Check pending edits before retrying.',
  )
  process.exitCode = 1
})
