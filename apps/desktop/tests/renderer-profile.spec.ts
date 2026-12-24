/** Main records the renderer for the Host over the Host IPC channel. */
import { describe, expect, it, vi } from 'vitest'
import type { DesktopHostChild } from '../src/host-process.ts'
import { createRendererProfileChannel, profileRenderer, type RendererDebugger } from '../src/renderer-profile.ts'



function fakeDebugger(answers: Record<string, unknown> = {}): RendererDebugger & { calls: string[] } {
  let attached = false
  const calls: string[] = []
  return {
    calls,
    isAttached: () => attached,
    attach() { attached = true; calls.push('attach') },
    detach() { attached = false; calls.push('detach') },
    sendCommand(method) {
      calls.push(method)
      const answer = answers[method]
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
    },
  }
}

describe('profileRenderer', () => {
  it('records for the requested time and detaches', async () => {
    const target = fakeDebugger({ 'Profiler.stop': { profile: { nodes: [], startTime: 1 } } })
    await expect(profileRenderer(target, 5)).resolves.toEqual({ nodes: [], startTime: 1 })
    expect(target.calls).toEqual(['attach', 'Profiler.enable', 'Profiler.start', 'Profiler.stop', 'detach'])
  })

  it('detaches after a failure and refuses a second recording', async () => {
    const target = fakeDebugger({ 'Profiler.start': new Error('renderer gone') })
    await expect(profileRenderer(target, 5)).rejects.toThrow('renderer gone')
    expect(target.isAttached()).toBe(false)
    target.attach()
    await expect(profileRenderer(target, 5)).rejects.toThrow('already being profiled')
    expect(target.isAttached()).toBe(true)
  })
})

describe('createRendererProfileChannel', () => {
  function attach(profile: (durationMs: number) => Promise<unknown>) {
    const send = vi.fn(() => true)
    const kill = vi.fn(() => true)
    const fail = vi.fn()
    const child: DesktopHostChild = { pid: 1, connected: true, send, kill }
    return { send, kill, fail, receive: createRendererProfileChannel(profile).attach(child, { fail, stopping: () => false }) }
  }

  it('answers with the profile or the failure', async () => {
    const channel = attach(durationMs => durationMs === 1 ? Promise.reject(new Error('the main window is closed')) : Promise.resolve({ nodes: [] }))
    expect(channel.receive({ type: 'renderer-profile', requestId: 4, durationMs: 50 })).toBe(true)
    expect(channel.receive({ type: 'renderer-profile', requestId: 5, durationMs: 1 })).toBe(true)
    await vi.waitFor(() => { expect(channel.send).toHaveBeenCalledTimes(2) })
    expect(channel.send).toHaveBeenCalledWith({ type: 'renderer-profile', requestId: 4, profile: { nodes: [] } }, expect.any(Function))
    expect(channel.send).toHaveBeenCalledWith({ type: 'renderer-profile', requestId: 5, error: 'the main window is closed' }, expect.any(Function))
  })

  it('leaves other messages alone and fails a Host that sends a malformed request', () => {
    const channel = attach(() => Promise.resolve({}))
    expect(channel.receive({ type: 'shared-texture', requestId: 1 })).toBe(false)
    expect(channel.receive({ type: 'renderer-profile', requestId: 1, durationMs: 600_000 })).toBe(true)
    expect(channel.fail).toHaveBeenCalledOnce()
    expect(channel.kill).toHaveBeenCalledWith('SIGTERM')
  })
})
