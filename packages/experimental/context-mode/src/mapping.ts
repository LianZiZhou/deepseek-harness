/** DSH tool calls in the names and argument fields context-mode's OpenCode adapter reads. */
import type { InterceptedTool } from './types.ts'
import type { UpstreamCall } from './upstream.ts'

/** Every DSH tool context-mode may store results of, in configuration order. */
export const INTERCEPTED_TOOLS: readonly InterceptedTool[] = ['bash', 'pwsh', 'read', 'grep', 'web_fetch']

/** Host tools whose calls upstream may refuse before they run: commands, and whole-file reads. */
export const GATED_TOOLS: ReadonlySet<InterceptedTool> = new Set(['bash', 'pwsh', 'read'])

/** Upstream tools that start processes or reach the network outside the DSH sandbox. */
export const EXECUTION_TOOLS: ReadonlySet<string> = new Set(['ctx_execute', 'ctx_batch'])

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value } : {}
}

function defined(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
}

/**
 * Recognize an intercepted DSH tool.
 * @param name - a DSH tool name.
 * @returns whether context-mode may store that tool's results.
 */
export function isIntercepted(name: string): name is InterceptedTool {
  return (INTERCEPTED_TOOLS as readonly string[]).includes(name)
}

/**
 * Translate one DSH tool call.
 * @param name - the DSH tool.
 * @param args - the call's arguments, with a `read` path already absolute.
 * @param callId - the DSH call id, which upstream labels the stored source with.
 * @returns the call as upstream's OpenCode adapter names it: PowerShell commands are shell commands there too.
 */
export function upstreamCall(name: InterceptedTool, args: unknown, callId: string): UpstreamCall {
  const input = record(args)
  switch (name) {
    case 'bash':
    case 'pwsh': return { tool: 'bash', input: defined({ command: input.command }), callId }
    case 'read': return { tool: 'read', input: defined({ filePath: input.file_path, offset: input.offset, limit: input.limit }), callId }
    case 'grep': return { tool: 'grep', input: defined({ pattern: input.pattern, path: input.path }), callId }
    case 'web_fetch': return { tool: 'webfetch', input: defined({ url: input.url }), callId }
  }
}

/**
 * Name the source of a stored result.
 * @param name - the DSH tool.
 * @param args - the call's arguments.
 * @param callId - the DSH call id.
 * @returns the label stored beside a result's CJK lines, such as `bash: npm test#call_1`.
 */
export function sourceLabel(name: InterceptedTool, args: unknown, callId: string): string {
  const input = record(args)
  const subject = [input.command, input.file_path, input.pattern, input.url].find(value => typeof value === 'string')
  const head = typeof subject === 'string' ? `: ${subject.slice(0, 80)}` : ''
  return `${name}${head}#${callId}`
}
