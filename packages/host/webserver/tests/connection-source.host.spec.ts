/** WebServer behavior while another process owns the listening socket and passes connections over real IPC. */

import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { Agent, request as httpRequest, type IncomingMessage, type RequestOptions } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { connect, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished, vi } from 'vitest'
import WebServer, { type Config, type WebConnectionSource } from '../src/index.ts'
import { materializeTlsFixture } from './tls-fixture.ts'

/** Start the listening process; `source` serves one WebServer after another, like consecutive Host processes. */
async function socketOwner() {
  const child = fork(fileURLToPath(new URL('./socket-owner.ts', import.meta.url)))
  onTestFinished(async () => {
    if (child.exitCode !== null) return
    const exited = once(child, 'exit')
    child.disconnect()
    await exited
  })
  let accept: ((socket: Socket) => void) | undefined
  const closed = vi.fn()
  const bound = Promise.withResolvers<number>()
  child.on('message', (message: { type: string; port?: number }, handle) => {
    if (message.type === 'bound') bound.resolve(message.port!)
    else if (handle instanceof Socket) {
      if (accept === undefined) handle.destroy()
      else accept(handle)
    }
  })
  const port = await bound.promise
  const listen = vi.fn<WebConnectionSource['listen']>(async (_address, deliver) => {
    accept = deliver
    return { port, close: () => { accept = undefined; closed() } }
  })
  return { port, listen, closed }
}

async function serve(source: WebConnectionSource, config: Partial<Config> = {}): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('webConnectionSource', source)
  await ctx.use(WebServer, { host: '127.0.0.1', port: 0, ...config })
  return ctx
}

async function exchange(port: number, options: RequestOptions = {}, body?: string): Promise<{ status: number | undefined; body: string }> {
  const request = httpRequest({ host: '127.0.0.1', port, ...options })
  request.end(body)
  const [response] = await once(request, 'response') as [IncomingMessage]
  return { status: response.statusCode, body: await text(response) }
}

/** Send raw bytes and collect everything until the server closes the connection. */
async function rawClient(port: number, bytes: string): Promise<{ socket: Socket; received: () => string; closed: Promise<unknown> }> {
  const socket = connect(port, '127.0.0.1')
  onTestFinished(() => { socket.destroy() })
  let received = ''
  socket.setEncoding('utf8').on('data', (chunk: string) => { received += chunk })
  // A destroyed peer may reset the connection; only the close matters here.
  socket.on('error', () => {})
  const closed = once(socket, 'close')
  await once(socket, 'connect')
  socket.write(bytes)
  return { socket, received: () => received, closed }
}

const UPGRADE = 'GET /events HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: dsh-test\r\n\r\n'

it('serves passed connections through its own routes on the public port', async () => {
  const owner = await socketOwner()
  const { webServer } = await serve(owner, { port: owner.port })
  webServer.register({ auth: 'anonymous', kind: 'exact', path: '/echo', handler: async (req, res) => {
    res.end(`${req.headers.host} ${await text(req)}`)
  } })
  expect(owner.listen).toHaveBeenCalledWith({ host: '127.0.0.1', port: owner.port }, expect.any(Function))
  expect(webServer.port).toBe(owner.port)
  expect(webServer.getOrigin()).toBe(`http://127.0.0.1:${String(owner.port)}`)

  const agent = new Agent({ keepAlive: true, maxSockets: 1 })
  onTestFinished(() => { agent.destroy() })
  const large = 'x'.repeat(300_000)
  const host = `127.0.0.1:${String(owner.port)}`
  expect(await exchange(owner.port, { path: '/echo', method: 'POST', agent }, large)).toEqual({ status: 200, body: `${host} ${large}` })
  expect(await exchange(owner.port, { path: '/echo', method: 'POST', agent }, 'again')).toEqual({ status: 200, body: `${host} again` })
  expect((await exchange(owner.port, { path: '/missing' })).status).toBe(404)
})

it('answers a client that half-closes its connection after the request', async () => {
  const owner = await socketOwner()
  const { webServer } = await serve(owner)
  webServer.register({ auth: 'anonymous', kind: 'exact', path: '/late', handler: async (_req, res) => {
    await new Promise((resolve) => { setImmediate(resolve) })
    res.end('answered')
  } })
  const socket = connect({ port: owner.port, host: '127.0.0.1', allowHalfOpen: true })
  onTestFinished(() => { socket.destroy() })
  socket.end('GET /late HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n')
  expect(await text(socket)).toContain('answered')
})

it('terminates TLS for passed connections', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-webserver-source-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const { ca, certFile, keyFile } = await materializeTlsFixture(root)
  const owner = await socketOwner()
  const ctx = await serve(owner, { tls: { certFile, keyFile } })
  ctx.webServer.register({ auth: 'anonymous', kind: 'exact', path: '/secure', handler: (_req, res) => { res.end('secret') } })
  expect(ctx.webServer.protocol).toBe('https:')
  const request = httpsRequest({ host: '127.0.0.1', port: owner.port, path: '/secure', ca, agent: false })
  request.end()
  const [response] = await once(request, 'response') as [IncomingMessage]
  expect(await text(response)).toBe('secret')

  const handshaking = await rawClient(owner.port, '')
  await ctx.fiber.dispose()
  await handshaking.closed
})

it('closes its connections on disposal and leaves the port to the next server', async () => {
  const owner = await socketOwner()
  const first = await serve(owner)
  const reached = Promise.withResolvers<undefined>()
  first.webServer.register({ auth: 'anonymous', kind: 'exact', path: '/open', handler: (_req, res) => { res.write('first'); reached.resolve(undefined) } })
  const open = await rawClient(owner.port, 'GET /open HTTP/1.1\r\nHost: localhost\r\n\r\n')
  await reached.promise
  await first.fiber.dispose()
  await open.closed
  expect(owner.closed).toHaveBeenCalledTimes(1)

  const second = await serve(owner, { port: owner.port })
  second.webServer.register({ auth: 'anonymous', kind: 'exact', path: '/open', handler: (_req, res) => { res.end('second') } })
  expect(await exchange(owner.port, { path: '/open' })).toEqual({ status: 200, body: 'second' })
})

it('fails activation when the address cannot be served', async () => {
  await expect(serve({ listen: () => Promise.reject(new Error('address unavailable')) })).rejects.toThrow('address unavailable')
})

it('closes and refuses upgrades while held, and keeps answering HTTP requests', async () => {
  const owner = await socketOwner()
  const { webServer } = await serve(owner)
  webServer.registerUpgrade({ auth: 'anonymous', path: '/events', handler: (_req, socket) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: dsh-test\r\n\r\n')
  } })
  const connected = await rawClient(owner.port, UPGRADE)
  await vi.waitFor(() => { expect(connected.received()).toContain('101') })

  const release = await webServer.holdUpgrades()
  const releaseOther = await webServer.holdUpgrades()
  await connected.closed
  const refused = await rawClient(owner.port, UPGRADE)
  await refused.closed
  expect(refused.received()).toMatch(/^HTTP\/1\.1 503 /u)
  expect((await exchange(owner.port, { path: '/missing' })).status).toBe(404)

  release()
  release()
  const stillRefused = await rawClient(owner.port, UPGRADE)
  await stillRefused.closed
  expect(stillRefused.received()).toMatch(/^HTTP\/1\.1 503 /u)
  releaseOther()
  const again = await rawClient(owner.port, UPGRADE)
  await vi.waitFor(() => { expect(again.received()).toContain('101') })
})
