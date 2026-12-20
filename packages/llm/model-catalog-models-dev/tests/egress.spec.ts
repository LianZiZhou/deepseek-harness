import { once } from 'node:events'
import { createServer } from 'node:http'
import { installProxyFromEnvironment } from '@deepseek-ai/dsh-http-proxy'
import { expect, it } from 'vitest'
import { downloadDocument } from '../src/download.ts'

it('downloads the models.dev document through the configured HTTP proxy', async () => {
  const endpoint = 'http://models-dev-probe.invalid/api.json'
  const routes: string[] = []
  const proxy = createServer((request, response) => {
    routes.push(request.url ?? '')
    response.setHeader('etag', '"probe"')
    response.end('{"probe":{"models":{}}}')
  })
  proxy.listen(0, '127.0.0.1')
  try {
    await once(proxy, 'listening')
    const address = proxy.address()
    if (!address || typeof address === 'string') throw new Error('Expected TCP proxy address')
    const dispose = await installProxyFromEnvironment({
      get: name => name === 'HTTP_PROXY' ? { value: `http://127.0.0.1:${address.port}` } : undefined,
    }, () => undefined)
    try {
      const result = await downloadDocument({
        url: endpoint, timeoutMs: 5000, maxBytes: 1024, signal: new AbortController().signal, fetch: (input, init) => fetch(input, init),
      })
      expect(result).toEqual({ status: 'downloaded', body: { probe: { models: {} } }, etag: '"probe"' })
      expect(routes).toEqual([endpoint])
    } finally {
      await dispose()
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      proxy.close((error) => { if (error) reject(error); else resolve() })
    })
  }
})
