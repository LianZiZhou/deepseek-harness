/**
 * Transport factory: creates the appropriate MCP transport based on the
 * plugin's resolved config. Stdio spawns a child process (with credential
 * scrubbing); Streamable HTTP connects to a URL.
 *
 * @module
 */

import type { AuthProvider, FetchLike, Transport } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import type { Config } from './index.ts'

/**
 * The subprocess seam's scrubbed parent env (credential-shaped and stale
 * `DSH_*` names dropped), plus the spec's explicit env. The MCP SDK owns the
 * actual spawn, so this transport shares the scrub definition rather than the
 * spawn path.
 */
function buildChildEnv(extra: Record<string, string>): Record<string, string> {
  return { ...scrubbedParentEnv(), ...extra }
}

/**
 * Send `SIGTERM` to a server that outlives the end of its input by `delayMs`; the SDK waits two seconds before its own
 * request and two more before it kills the process. The method is replaced on the instance, because the SDK negotiates
 * the protocol version on a disposable process only for direct `StdioClientTransport` instances.
 */
function terminateAfterInputEnds(transport: StdioClientTransport, delayMs: number): StdioClientTransport {
  const close = transport.close.bind(transport)
  transport.close = async () => {
    const { pid } = transport
    // `kill` ends a Windows process without letting it clean up.
    const timer = pid === null || process.platform === 'win32' ? undefined : setTimeout(() => {
      try {
        process.kill(pid, 'SIGTERM')
      } catch (_error) {
        // ESRCH: the server exited while another process still holds its output open.
      }
    }, delayMs)
    try {
      await close()
    } finally {
      clearTimeout(timer)
    }
  }
  return transport
}

/**
 * Create an MCP transport from the resolved plugin config.
 *
 * @param config - Resolved plugin config discriminated on `transport`.
 * @param fetch - optional OAuth request wrapper that binds each request to the active grant.
 * @param authProvider - optional passive OAuth token and refresh callbacks.
 * @returns an unstarted MCP transport (stdio or Streamable HTTP).
 */
export function createTransport(config: Config, fetch?: FetchLike, authProvider?: AuthProvider): Transport {
  switch (config.transport) {
    case 'stdio':
      return terminateAfterInputEnds(new StdioClientTransport({
        command: config.command,
        args: config.args,
        env: buildChildEnv(config.env),
        cwd: config.cwd,
      }), config.terminateAfterMs)
    case 'streamable-http':
      return new StreamableHTTPClientTransport(
        new URL(config.url),
        { requestInit: { headers: config.headers }, ...fetch === undefined ? {} : { fetch },
          ...authProvider === undefined ? {} : { authProvider, onInsufficientScope: 'throw' },
        },
      )
  }
}
