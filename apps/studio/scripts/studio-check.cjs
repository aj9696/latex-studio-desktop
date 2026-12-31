// Read-only status for this working copy, with a bounded project-relative TeX diagnostic.
const { createConnection } = require('node:net')
const link = /^([a-f0-9-]{36}):([a-f0-9-]{36})$/.exec(process.env.STUDIO_PREVIEW_LINK || '')
const states = {
  rendered:
    'Studio confirmed the current working copy reached a rendered PDF preview. The preview may be provisional. This does not verify appearance or saving.',
  blocked: 'Studio could not import all changes. Review pending files or conflicts.',
  failed: 'Studio reported a TeX build error. The last good preview may still be visible.',
  pending: 'Studio has not confirmed this edit in the rendered preview. Check the Studio preview.',
  unavailable: 'Studio preview status unavailable.',
}
function finish(status) {
  if (process.exitCode !== undefined) return
  process.exitCode = status === 'rendered' ? 0 : 1
  if (status.startsWith('failed ')) {
    console.log(
      states.failed,
      status.slice(7),
      'Repair the source in the working copy and check again.',
    )
  } else console.log(Object.hasOwn(states, status) ? states[status] : states.unavailable)
}
if (!link) finish('unavailable')
else {
  const socket = createConnection('\\\\.\\pipe\\latex-studio-' + link[1])
  socket.setTimeout(4300, () => socket.destroy())
  socket.on('connect', () => socket.write(JSON.stringify({ check: link[2] }) + '\n'))
  let answer = ''
  socket.on('data', (chunk) => {
    answer += chunk
    if (answer.length > 1800) socket.destroy()
  })
  socket.on('error', () => finish('unavailable'))
  socket.on('close', () => finish(answer.trim()))
}
