import { createServer, type Server } from 'node:http'
import { connect, createServer as createTcpServer, type AddressInfo, type Server as TcpServer } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { installProxyFromEnvironment, proxyAddressIssue, proxyChoiceUrl, ProxyTransports, runWithFetch } from '../src/index.ts'

let target: Server
let httpProxy: Server
let socksProxy: TcpServer
let seen: string[] = []
const ports = { target: 0, http: 0, socks: 0 }

/** Listen on a free loopback port. */
async function listen(server: TcpServer): Promise<number> {
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return (server.address() as AddressInfo).port
}

/** A SOCKS5 server that accepts one user name and password and connects every name to the loopback target. */
function createSocksServer(): TcpServer {
  return createTcpServer((socket) => {
    socket.on('error', () => { socket.destroy() })
    let step: 'greeting' | 'login' | 'request' | 'open' = 'greeting'
    socket.on('data', (data) => {
      if (step === 'greeting') {
        const methods = [...data.subarray(2, 2 + (data[1] ?? 0))]
        step = methods.includes(2) ? 'login' : 'request'
        socket.write(Buffer.from([5, methods.includes(2) ? 2 : 0]))
        return
      }
      if (step === 'login') {
        const user = data.subarray(2, 2 + (data[1] ?? 0)).toString()
        const password = data.subarray(3 + user.length).toString()
        seen.push(`LOGIN ${user}:${password}`)
        step = 'request'
        socket.write(Buffer.from([1, 0]))
        return
      }
      if (step !== 'request') return
      step = 'open'
      const length = data[4] ?? 0
      seen.push(`SOCKS ${data[3] === 3 ? data.subarray(5, 5 + length).toString() : 'address'}`)
      const upstream = connect(ports.target, '127.0.0.1', () => {
        socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]))
        socket.pipe(upstream).pipe(socket)
      })
      upstream.on('error', () => { socket.destroy() })
    })
  })
}

beforeAll(async () => {
  target = createServer((request, response) => {
    seen.push(`TARGET ${request.headers.host ?? ''}`)
    response.end('answer')
  })
  httpProxy = createServer()
  httpProxy.on('connect', (request, socket) => {
    seen.push(`CONNECT ${request.url ?? ''} ${request.headers['proxy-authorization'] ?? '-'}`)
    const upstream = connect(ports.target, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 OK\r\n\r\n')
      socket.pipe(upstream).pipe(socket)
    })
    socket.on('error', () => { upstream.destroy() })
    upstream.on('error', () => { socket.destroy() })
  })
  socksProxy = createSocksServer()
  ports.target = await listen(target)
  ports.http = await listen(httpProxy)
  ports.socks = await listen(socksProxy)
})
afterAll(async () => {
  target.closeAllConnections()
  await Promise.all([target, httpProxy, socksProxy].map(server => new Promise<void>((resolve) => { server.close(() => { resolve() }) })))
})
beforeEach(() => { seen = [] })

describe('proxyAddressIssue', () => {
  it.each([
    'direct', '127.0.0.1:7890', 'http://127.0.0.1:7890', 'https://user@proxy.example:8443', 'socks5://127.0.0.1:1080', 'socks5h://proxy.example:1080/',
  ])('accepts %s', (address) => { expect(proxyAddressIssue(address)).toBeUndefined() })

  it.each([
    ['', 'invalid'], ['not a proxy', 'invalid'], ['http://proxy.example/path', 'invalid'], ['ftp://proxy.example', 'scheme'],
    ['socks4://proxy.example:1080', 'scheme'], ['http://user:secret@proxy.example', 'password'],
  ])('refuses %j as %s', (address, issue) => { expect(proxyAddressIssue(address)).toBe(issue) })
})

describe('proxyChoiceUrl', () => {
  it('fills the password into the address and names the scheme undici reads', () => {
    expect(proxyChoiceUrl({ address: 'socks5h://me@proxy.example:1080', password: 'p@ss' })).toBe('socks5://me:p%40ss@proxy.example:1080')
    expect(proxyChoiceUrl({ address: '127.0.0.1:7890' })).toBe('http://127.0.0.1:7890/')
    expect(proxyChoiceUrl({ address: 'direct' })).toBeUndefined()
  })

  it('throws for an address that settings validation refuses', () => {
    expect(() => proxyChoiceUrl({ address: 'ftp://proxy.example' })).toThrow('not usable (scheme)')
  })
})

describe('ProxyTransports', () => {
  it('sends a request through the HTTP proxy it names, with its login', async () => {
    const transports = new ProxyTransports()
    const send = transports.fetchFor({ address: `http://me@127.0.0.1:${String(ports.http)}`, password: 'secret' })
    expect(await (await send('http://provider.invalid/v1')).text()).toBe('answer')
    await transports.close()
    expect(seen).toEqual([`CONNECT provider.invalid:80 Basic ${Buffer.from('me:secret').toString('base64')}`, 'TARGET provider.invalid'])
  })

  it('sends a request through a SOCKS5 proxy, which resolves the host name', async () => {
    const transports = new ProxyTransports()
    const send = transports.fetchFor({ address: `socks5://me@127.0.0.1:${String(ports.socks)}`, password: 'secret' })
    expect(await (await send('http://provider.invalid/v1')).text()).toBe('answer')
    await transports.close()
    expect(seen).toEqual(['LOGIN me:secret', 'SOCKS provider.invalid', 'TARGET provider.invalid'])
  })

  it('takes precedence over the process-wide proxy, and `direct` uses none', async () => {
    const dispose = await installProxyFromEnvironment({ get: name => name === 'HTTP_PROXY' ? { value: 'http://127.0.0.1:9' } : undefined }, () => undefined)
    const transports = new ProxyTransports()
    try {
      await (await transports.fetchFor({ address: `127.0.0.1:${String(ports.http)}` })('http://provider.invalid/')).text()
      await (await transports.fetchFor({ address: 'direct' })(`http://127.0.0.1:${String(ports.target)}/`)).text()
    } finally {
      await transports.close()
      await dispose()
    }
    expect(seen).toEqual(['CONNECT provider.invalid:80 -', 'TARGET provider.invalid', `TARGET 127.0.0.1:${String(ports.target)}`])
  })

  it('refuses requests once its owner closed it', async () => {
    const transports = new ProxyTransports()
    const send = transports.fetchFor({ address: 'direct' })
    await transports.close()
    await expect(send(`http://127.0.0.1:${String(ports.target)}/`)).rejects.toThrow('closed')
  })
})

describe('runWithFetch', () => {
  it('routes only the requests that its callback starts, and restores the global fetch', async () => {
    const original = globalThis.fetch
    const transports = new ProxyTransports()
    const direct = `http://127.0.0.1:${String(ports.target)}/`
    const scoped = runWithFetch(transports.fetchFor({ address: `127.0.0.1:${String(ports.http)}` }), async () => {
      await Promise.resolve()
      return await (await fetch('http://provider.invalid/token')).text()
    })
    await (await fetch(direct)).text()
    expect(await scoped).toBe('answer')
    await transports.close()
    expect(globalThis.fetch).toBe(original)
    expect([...seen].sort()).toEqual([`TARGET 127.0.0.1:${String(ports.target)}`, 'CONNECT provider.invalid:80 -', 'TARGET provider.invalid'].sort())
  })

  it('restores the global fetch when the callback fails', async () => {
    const original = globalThis.fetch
    await expect(runWithFetch(original, () => Promise.reject(new Error('refused')))).rejects.toThrow('refused')
    expect(globalThis.fetch).toBe(original)
  })
})
