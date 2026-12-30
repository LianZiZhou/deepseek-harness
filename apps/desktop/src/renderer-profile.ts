/** Main's endpoint for the Host's renderer CPU profile requests. */

import { z } from 'zod'
import type { RendererProfileReply, RendererProfileRequest } from '@deepseek-ai/dsh-desktop-host/types'
import type { DesktopHostChannel } from './host-process.ts'

const PROFILE_MESSAGE = 'renderer-profile' satisfies RendererProfileRequest['type']

/** The parts of Electron's `Debugger` used to record a profile. */
export interface RendererDebugger {
  isAttached(): boolean
  attach(protocolVersion?: string): void
  detach(): void
  sendCommand(method: string): Promise<unknown>
}

const stopResult = z.object({ profile: z.looseObject({ nodes: z.array(z.unknown()) }) })

/**
 * Record a CPU profile of one renderer's main thread through the Chrome DevTools Protocol.
 * @param target - The renderer's debugger; it is attached for the recording only.
 * @param durationMs - Recording length in milliseconds.
 * @returns The V8 `Profiler.Profile` object.
 * @throws when another recording is attached, or the renderer exits or detaches while recording.
 */
export async function profileRenderer(target: RendererDebugger, durationMs: number): Promise<unknown> {
  if (target.isAttached()) throw new Error('the renderer is already being profiled')
  target.attach('1.3')
  try {
    await target.sendCommand('Profiler.enable')
    await target.sendCommand('Profiler.start')
    await new Promise((resolve) => { setTimeout(resolve, durationMs) })
    return stopResult.parse(await target.sendCommand('Profiler.stop')).profile
  } finally {
    if (target.isAttached()) target.detach()
  }
}

const hostRequest = z.object({
  type: z.literal(PROFILE_MESSAGE),
  requestId: z.int().positive(),
  durationMs: z.int().min(1).max(60_000),
})

/**
 * Answer `renderer-profile` messages from each Host process.
 * @param profile - Records the main window's renderer for the requested milliseconds.
 * @returns A Host channel that claims `renderer-profile` messages. A malformed message fails and terminates the Host;
 * a failed recording gets an error reply.
 */
export function createRendererProfileChannel(profile: (durationMs: number) => Promise<unknown>): DesktopHostChannel {
  return {
    attach(child, host) {
      return (message) => {
        if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== PROFILE_MESSAGE) return false
        const request = hostRequest.safeParse(message)
        if (!request.success) {
          host.fail(new Error('dsh desktop host sent an invalid renderer profile request'))
          child.kill('SIGTERM')
          return true
        }
        const { requestId, durationMs } = request.data
        const answer = (reply: RendererProfileReply): void => {
          if (child.connected && !host.stopping()) child.send(reply, (error) => { if (error !== null) host.fail(error) })
        }
        void profile(durationMs).then(
          (result) => { answer({ type: PROFILE_MESSAGE, requestId, profile: result }) },
          (error: unknown) => {
            answer({ type: PROFILE_MESSAGE, requestId, error: error instanceof Error ? error.message : String(error) })
          },
        )
        return true
      }
    },
  }
}
