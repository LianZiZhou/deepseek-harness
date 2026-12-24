/** Desktop Host half of renderer profiling: asks Electron Main for a CPU profile of the main window's renderer. */

import type { Context } from '@deepseek-ai/cordis'
import type { RendererProfileReply, RendererProfileRequest } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * Records a CPU profile of the main window's renderer for the given number of milliseconds and resolves to a V8
     * `Profiler.Profile`. `@deepseek-ai/dsh-perf-snapshot` consumes it and repeats this declaration.
     */
    desktopRendererProfiler: (durationMs: number) => Promise<unknown>
  }
}

/** Time beyond the recording for a renderer whose main thread is busy to start, stop, and return the profile. */
const REPLY_GRACE_MS = 30_000

interface Pending {
  resolve(profile: unknown): void
  reject(error: Error): void
}

function isReply(message: unknown): message is RendererProfileReply {
  return typeof message === 'object' && message !== null && 'type' in message && message.type === 'renderer-profile'
    && 'requestId' in message && typeof message.requestId === 'number'
    && ('profile' in message || ('error' in message && typeof message.error === 'string'))
}

/** Loader identity of the renderer-profiling service. */
export const name = 'desktop-renderer-profile'

/**
 * Provide `desktopRendererProfiler` over this Host's IPC channel. A request rejects when Main reports a failure,
 * misses the deadline, or disconnects, and when this scope is disposed.
 * @param ctx - Desktop Host scope.
 */
export function apply(ctx: Context): void {
  const pending = new Map<number, Pending>()
  let nextRequestId = 1
  const receive = (message: unknown): void => {
    if (!isReply(message)) return
    const request = pending.get(message.requestId)
    if (message.error === undefined) request?.resolve(message.profile)
    else request?.reject(new Error(message.error))
  }
  const rejectAll = (): void => {
    for (const request of pending.values()) request.reject(new Error('Desktop renderer profiling disconnected'))
  }
  ctx.effect(() => {
    process.on('message', receive)
    process.on('disconnect', rejectAll)
    return () => {
      process.off('message', receive)
      process.off('disconnect', rejectAll)
      rejectAll()
    }
  }, 'desktop-host: renderer profile replies')
  ctx.provide('desktopRendererProfiler', async (durationMs: number) => {
    const requestId = nextRequestId++
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise<unknown>((resolve, reject) => {
        if (!process.connected || process.send === undefined) throw new Error('Desktop renderer profiling is unavailable')
        pending.set(requestId, { resolve, reject })
        timeout = setTimeout(() => { reject(new Error('Desktop renderer profile timed out')) }, durationMs + REPLY_GRACE_MS)
        timeout.unref()
        const message: RendererProfileRequest = { type: 'renderer-profile', requestId, durationMs }
        process.send(message, (error) => { if (error !== null) reject(error) })
      })
    } finally {
      clearTimeout(timeout)
      pending.delete(requestId)
    }
  })
}
