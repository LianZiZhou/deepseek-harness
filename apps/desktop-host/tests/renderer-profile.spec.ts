/** The Desktop Host's renderer profiling service over the child-process IPC channel. */
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as rendererProfile from '../src/renderer-profile.ts'
import type { RendererProfileRequest } from '../src/types.ts'

const originalProcess = process
const send = vi.fn((_message: RendererProfileRequest, callback: (error: Error | null) => void) => {
  callback(null)
  return true
})
let connected = true
let ctx: Context

beforeEach(() => {
  send.mockClear()
  connected = true
  const events = new EventEmitter()
  vi.stubGlobal('process', new Proxy(originalProcess, {
    get(target, property, receiver) {
      if (property === 'on') return events.on.bind(events)
      if (property === 'off') return events.off.bind(events)
      if (property === 'emit') return events.emit.bind(events)
      if (property === 'send') return send
      if (property === 'connected') return connected
      const value: unknown = Reflect.get(target, property, receiver)
      return value
    },
  }))
  ctx = new Context()
})

afterEach(async () => {
  await ctx.fiber.dispose()
  vi.unstubAllGlobals()
})

async function profiler(): Promise<Context['desktopRendererProfiler']> {
  await ctx.plugin(rendererProfile)
  return ctx.get('desktopRendererProfiler')!
}
const reply = (message: object): void => { process.emit('message', { type: 'renderer-profile', ...message }, undefined) }

describe('desktopRendererProfiler', () => {
  it('matches replies to requests', async () => {
    const profile = await profiler()
    const first = profile(10)
    const second = expect(profile(20)).rejects.toThrow('the main window is closed')
    expect(send.mock.calls.map(([message]) => message)).toEqual([
      { type: 'renderer-profile', requestId: 1, durationMs: 10 },
      { type: 'renderer-profile', requestId: 2, durationMs: 20 },
    ])
    reply({ requestId: 2, error: 'the main window is closed' })
    reply({ requestId: 1, profile: { nodes: [] } })
    await expect(first).resolves.toEqual({ nodes: [] })
    await second
  })

  it('rejects without a connection, after a disconnect, and when its scope ends', async () => {
    const profile = await profiler()
    connected = false
    await expect(profile(10)).rejects.toThrow('unavailable')
    connected = true
    const disconnected = expect(profile(10)).rejects.toThrow('disconnected')
    process.emit('disconnect')
    await disconnected
    const disposed = expect(profile(10)).rejects.toThrow('disconnected')
    await ctx.fiber.dispose()
    await disposed
  })
})
