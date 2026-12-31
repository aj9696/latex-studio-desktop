// Main-process only. Branch and repository endpoints are constructed from
// the confirmed destination. Reject redirects (including sign-in redirects),
// use no cookies, and bound both transfer time and inflated JSON size.
export async function readHost(url: string, request: typeof fetch = fetch): Promise<unknown> {
  const parsed = new URL(url)
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    parsed.href !== url
  )
    throw Error('Invalid host endpoint.')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const result = await request(url, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': 'LaTeX-Studio-Review' },
    })
    const limit = 2048 * 1024
    if (
      !result.ok ||
      result.redirected ||
      !result.body ||
      Number(result.headers.get('content-length')) > limit ||
      !/^application\/(?:[\w.+-]+\+)?json(?:[;\s]|$)/i.test(
        result.headers.get('content-type') || '',
      )
    )
      throw Error('Unsupported review API.')
    const reader = result.body.getReader()
    const data: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) throw Error('Response too large.')
      data.push(value)
    }
    return JSON.parse(Buffer.concat(data).toString('utf8'))
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}
