/**
 * Import route: one authenticated POST carries one exported ZIP and names its target Workspace.
 * @module
 */

import { SessionLogImportError } from './import-archive.ts'
import type { SessionLogImportWorkspace } from './importer.ts'
import type { SessionLogImportFailureReason, SessionLogImportResponse, SessionLogImportResult } from './import-types.ts'

/** Operations and limit behind the route. */
export interface SessionLogImportHandler {
  readonly maxArchiveBytes: number
  /**
   * Resolve the target Workspace.
   * @param workspaceId - id from the request.
   * @returns the Workspace, or undefined when it is not registered.
   */
  workspace(workspaceId: string): SessionLogImportWorkspace | undefined
  /**
   * Import one archive.
   * @param bytes - complete archive.
   * @param workspace - resolved target.
   * @param signal - ends with the request or the plugin.
   * @returns what was stored.
   */
  import(bytes: Uint8Array, workspace: SessionLogImportWorkspace, signal: AbortSignal): Promise<SessionLogImportResult>
}

/** The route and its teardown. */
export interface SessionLogImportRoute {
  readonly fetch: (request: Request) => Promise<Response>
  /** Cancel the running import and wait until it stops writing. */
  dispose(): Promise<void>
}

/**
 * Create the route. It runs one import at a time, because each holds a complete archive in memory.
 * @param handler - operations and limit.
 * @returns the Fetch handler and its disposer.
 */
export function createSessionLogImportRoute(handler: SessionLogImportHandler): SessionLogImportRoute {
  const lifetime = new AbortController()
  let running: Promise<Response> | undefined
  const run = async (request: Request, workspaceId: string): Promise<Response> => {
    const signal = AbortSignal.any([request.signal, lifetime.signal])
    try {
      const workspace = handler.workspace(workspaceId)
      if (workspace === undefined) throw new SessionLogImportError('workspace-not-found', `workspace ${workspaceId} does not exist`)
      const bytes = await readBody(request, handler.maxArchiveBytes, signal)
      return answer({ ok: true, value: await handler.import(bytes, workspace, signal) })
    } catch (error) {
      if (!(error instanceof SessionLogImportError)) throw error
      return failure(error.reason, error.message)
    } finally {
      await discard(request)
    }
  }
  return {
    fetch: async (request) => {
      // A form post cannot send this type, so a page of another origin cannot submit an archive without a preflight.
      if (request.headers.get('content-type') !== 'application/zip') return new Response('content type must be application/zip', { status: 415 })
      const workspaceId = new URL(request.url).searchParams.get('workspaceId')
      if (workspaceId === null || workspaceId === '') return new Response('workspaceId is required', { status: 400 })
      if (running !== undefined || lifetime.signal.aborted) {
        await discard(request)
        return failure('busy', 'another import is running')
      }
      const current = run(request, workspaceId)
      running = current
      try {
        return await current
      } finally {
        running = undefined
      }
    },
    dispose: async () => {
      lifetime.abort()
      await Promise.allSettled([running])
    },
  }
}

/** Release an unread or partly read body; a fully read or absent body needs nothing. */
async function discard(request: Request): Promise<void> {
  if (request.body !== null && !request.bodyUsed) await request.body.cancel()
}

async function readBody(request: Request, limit: number, signal: AbortSignal): Promise<Uint8Array> {
  const tooLarge = (): never => { throw new SessionLogImportError('too-large', `the archive exceeds ${limit} bytes`) }
  if (Number(request.headers.get('content-length')) > limit) tooLarge()
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of request.body ?? []) {
    signal.throwIfAborted()
    total += chunk.byteLength
    if (total > limit) tooLarge()
    chunks.push(chunk)
  }
  signal.throwIfAborted()
  return Buffer.concat(chunks, total)
}

function answer(body: SessionLogImportResponse): Response {
  return Response.json(body, { headers: { 'cache-control': 'no-store' } })
}

function failure(reason: SessionLogImportFailureReason, message: string): Response {
  return answer({ ok: false, error: { reason, message } })
}
