import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { DESKTOP_RUNTIME_FILE, readDesktopRuntime } from '../src/runtime-tree.ts'
import { deliversDesktopRuntime, DesktopRuntimeUpdates, parseDesktopRuntimeOffer, type DesktopRuntimeOffer } from '../src/runtime-update.ts'
import { runtimeFixture } from './runtime-fixture.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function temporary(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-runtime-update-'))
  roots.push(root)
  return root
}

const sha512 = (body: Uint8Array): string => createHash('sha512').update(body).digest('base64')
const target = { platform: process.platform, arch: process.arch }

/** Runtime pack in the release format: one gzip member per distinct body, indexed by SHA-256. */
function pack(root: string, version: string): { index: Buffer; pack: Buffer } {
  const descriptor = readFileSync(join(root, DESKTOP_RUNTIME_FILE))
  const bodies = [...readDesktopRuntime(root).files.map(file => readFileSync(join(root, file.path))), descriptor]
  const members: Buffer[] = []
  const blobs: Record<string, [number, number]> = {}
  let offset = 0
  for (const body of bodies) {
    const digest = createHash('sha256').update(body).digest('hex')
    if (digest in blobs) continue
    const member = gzipSync(body)
    blobs[digest] = [offset, member.byteLength]
    members.push(member)
    offset += member.byteLength
  }
  const packBody = Buffer.concat(members)
  const index = Buffer.from(JSON.stringify({
    schemaVersion: 1, version, target, shellKey: 'shell',
    descriptor: createHash('sha256').update(descriptor).digest('hex'),
    pack: { name: 'dsh-runtime.pack', bytes: packBody.byteLength, sha512: sha512(packBody) }, blobs,
  }))
  return { index, pack: packBody }
}

function server(files: { index: Buffer; pack: Buffer }) {
  const ranges: string[] = []
  const fetch = async (url: string, init: { headers?: Record<string, string> }): Promise<Response> => {
    const { pathname } = new URL(url)
    if (pathname === '/feed/dsh-runtime.json') return new Response(new Uint8Array(files.index))
    if (pathname !== '/feed/dsh-runtime.pack') return new Response(null, { status: 404 })
    const match = /^bytes=(\d+)-(\d+)$/u.exec(init.headers?.range ?? '')
    if (match === null) return new Response(null, { status: 501 })
    ranges.push(match[0])
    return new Response(new Uint8Array(files.pack.subarray(Number(match[1]), Number(match[2]) + 1)), { status: 206 })
  }
  return { fetch, ranges }
}

function offer(files: { index: Buffer }, version = '1.0.1'): DesktopRuntimeOffer {
  return { version, index: { url: 'https://updates.example.com/feed/dsh-runtime.json', bytes: files.index.byteLength, sha512: sha512(files.index) } }
}

function runtimes() {
  const current = join(temporary(), 'current')
  runtimeFixture(current, '1.0.0')
  const next = join(temporary(), 'next')
  mkdirSync(join(next, 'node_modules/@deepseek-ai/dsh-base/lib'), { recursive: true })
  writeFileSync(join(next, 'node_modules/@deepseek-ai/dsh-base/lib/changed.js'), 'export const changed = true\n'.repeat(4096))
  writeFileSync(join(next, 'node_modules/@deepseek-ai/dsh-base/lib/tool.sh'), '#!/bin/sh\n')
  chmodSync(join(next, 'node_modules/@deepseek-ai/dsh-base/lib/tool.sh'), 0o755)
  runtimeFixture(next, '1.0.0')
  return { current, next }
}

describe('runtime update offers', () => {
  const info = { version: '1.0.1', runtime: { url: 'dsh-runtime.json', size: 10, sha512: 'A'.repeat(86) + '==', compatibleFrom: ['1.0.0'] } }

  it('offers a runtime update only to versions the release lists', () => {
    expect(parseDesktopRuntimeOffer(info, '1.0.0', 'https://updates.example.com/feed/nightly.yml')).toEqual({
      version: '1.0.1', index: { url: 'https://updates.example.com/feed/dsh-runtime.json', bytes: 10, sha512: info.runtime.sha512 },
    })
    expect(parseDesktopRuntimeOffer(info, '0.9.0', 'https://updates.example.com/feed/nightly.yml')).toBeUndefined()
    expect(parseDesktopRuntimeOffer({ version: '1.0.1' }, '1.0.0')).toBeUndefined()
  })

  it('uses the shell version for successive patches without advertising a newer installer', () => {
    const runtimePatch = { ...info.runtime, version: '1.0.3', url: 'https://updates.example.com/3.json' }
    const feed = { version: '1.0.0', runtimePatch }
    expect(parseDesktopRuntimeOffer(feed, '1.0.0')?.version).toBe('1.0.3')
    expect(parseDesktopRuntimeOffer(feed, '0.9.0')).toBeUndefined()
    expect(parseDesktopRuntimeOffer({ ...feed, version: '1.0.4' }, '1.0.0')).toBeUndefined()
    expect(() => parseDesktopRuntimeOffer({ ...feed, runtimePatch: { ...runtimePatch, size: -1 } }, '1.0.0')).toThrow(/invalid runtime offer/u)
  })

  it('needs no installer only when the release itself lists the installed application', () => {
    expect(deliversDesktopRuntime(info, '1.0.0')).toBe(true)
    expect(deliversDesktopRuntime(info, '0.9.0')).toBe(false)
    const runtimePatch = { ...info.runtime, version: '1.0.3' }
    expect(deliversDesktopRuntime({ version: '1.0.0', runtimePatch }, '1.0.0')).toBe(false)
    for (const feed of [undefined, null, {}, { version: '1.0.1' }, { version: '1.0.1', runtime: { compatibleFrom: '1.0.0' } }]) {
      expect(deliversDesktopRuntime(feed, '1.0.0')).toBe(false)
    }
  })

  it('rejects malformed runtime offers', () => {
    expect(() => parseDesktopRuntimeOffer({ ...info, runtime: { ...info.runtime, size: -1 } }, '1.0.0')).toThrow(/invalid runtime offer/u)
    expect(() => parseDesktopRuntimeOffer({ ...info, runtime: { ...info.runtime, url: 'file:///etc/passwd' } }, '1.0.0'))
      .toThrow(/unsupported index URL/u)
  })
})

describe('runtime update staging', () => {
  it('downloads only bodies the current runtime lacks and stages a verified tree', async () => {
    const { current, next } = runtimes()
    const files = pack(next, '1.0.1')
    const network = server(files)
    const state = temporary()
    const updates = new DesktopRuntimeUpdates(state, '1.0.0', network.fetch, target)
    const progress: number[] = []
    const staged = await updates.prepare(offer(files), current, percent => progress.push(percent), new AbortController().signal)

    expect(staged).toEqual({ version: '1.0.1', root: join(state, '1.0.1') })
    expect(readFileSync(join(staged.root, DESKTOP_RUNTIME_FILE))).toEqual(readFileSync(join(next, DESKTOP_RUNTIME_FILE)))
    for (const file of readDesktopRuntime(next).files) {
      expect(readFileSync(join(staged.root, file.path))).toEqual(readFileSync(join(next, file.path)))
    }
    if (process.platform !== 'win32') expect(statSync(join(staged.root, 'node_modules/@deepseek-ai/dsh-base/lib/tool.sh')).mode & 0o111).not.toBe(0)
    const downloaded = network.ranges.reduce((sum, range) => {
      const [start, end] = range.slice(6).split('-').map(Number) as [number, number]
      return sum + end - start + 1
    }, 0)
    expect(downloaded).toBeLessThan(files.pack.byteLength)
    expect(progress.at(-1)).toBe(100)
    expect(readdirSync(state)).toEqual(['1.0.1'])
  })

  it('rejects an index that differs from the feed and a corrupt pack member without leaving a partial tree', async () => {
    const { current, next } = runtimes()
    const files = pack(next, '1.0.1')
    const state = temporary()
    const signal = new AbortController().signal
    const tampered = { index: files.index, pack: Buffer.from(files.pack).fill(0) }
    await expect(new DesktopRuntimeUpdates(state, '1.0.0', server(files).fetch, target)
      .prepare({ ...offer(files), index: { ...offer(files).index, sha512: sha512(Buffer.from('other')) } }, current, () => {}, signal))
      .rejects.toThrow(/does not match the update feed/u)
    await expect(new DesktopRuntimeUpdates(state, '1.0.0', server(tampered).fetch, target).prepare(offer(files), current, () => {}, signal))
      .rejects.toThrow()
    expect(readdirSync(state).filter(name => name.endsWith('.partial'))).toEqual([])
  })
})

describe('active runtime selection', () => {
  it('keeps a runtime only after activation was committed and only for the shell that staged it', async () => {
    const { current, next } = runtimes()
    const files = pack(next, '1.0.1')
    const state = temporary()
    const updates = new DesktopRuntimeUpdates(state, '1.0.0', server(files).fetch, target)
    const staged = await updates.prepare(offer(files), current, () => {}, new AbortController().signal)

    await updates.activate(staged)
    expect(await new DesktopRuntimeUpdates(state, '1.0.0', server(files).fetch, target).resolveActive()).toBeUndefined()
    expect(existsSync(staged.root)).toBe(false)

    const again = await updates.prepare(offer(files), current, () => {}, new AbortController().signal)
    await updates.activate(again)
    await expect(updates.confirm('1.0.2')).rejects.toThrow('active candidate changed')
    await updates.confirm(again.version)
    expect(await updates.resolveActive()).toEqual({ version: '1.0.1', root: again.root })
    expect(await new DesktopRuntimeUpdates(state, '1.0.2', server(files).fetch, target).resolveActive()).toBeUndefined()
    expect(existsSync(again.root)).toBe(false)
  })

  it('restores the previous active record when activation is undone', async () => {
    const { current, next } = runtimes()
    const files = pack(next, '1.0.1')
    const state = temporary()
    const updates = new DesktopRuntimeUpdates(state, '1.0.0', server(files).fetch, target)
    const staged = await updates.prepare(offer(files), current, () => {}, new AbortController().signal)
    const restore = await updates.activate(staged)
    await restore()
    expect(existsSync(join(state, 'active.json'))).toBe(false)
  })
})
