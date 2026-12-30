import { once } from 'node:events'
import { createServer } from 'node:http'
import { installProxyFromEnvironment } from '@deepseek-ai/dsh-http-proxy'
import { expect, it } from 'vitest'
import { readWeb } from '../src/web-source.ts'

it('reads catalogs through the configured HTTP proxy with a bounded body', async () => {
  const routes: string[] = []
  const proxy = createServer((request, response) => {
    routes.push(request.url ?? '')
    response.end('0123456789')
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
      const options = { timeoutMs: 5_000, maxBytes: 10, signal: new AbortController().signal }
      await expect(readWeb('http://catalog-probe.invalid/list', 'text/html', options)).resolves.toBe('0123456789')
      expect(routes).toEqual(['http://catalog-probe.invalid/list'])
      await expect(readWeb('http://catalog-probe.invalid/list', 'text/html', { ...options, maxBytes: 9 })).rejects.toThrow('more than 9 bytes')
    } finally {
      await dispose()
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      proxy.close((error) => { if (error) reject(error); else resolve() })
    })
  }
})
