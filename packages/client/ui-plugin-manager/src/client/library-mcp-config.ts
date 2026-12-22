/** MCP server configuration as text: what pasted text looks like, and the text that copies configured servers. */
import type { ConfiguredMcpServerView } from '@deepseek-ai/dsh-api-remotes/client'
import { draftFromEntry, type DraftRow } from '@deepseek-ai/dsh-mcp-manager/server-form'

const SERVER_MAP = /\b(?:mcpServers|mcp_servers|context_servers)\b/
const SERVER_FIELD = /["']?\b(?:command|url|httpUrl|serverUrl)["']?\s*[:=]/
const CREDENTIAL = /\$\{credential:([A-Za-z_][A-Za-z0-9_]*)\}/g

/**
 * Tell whether pasted text is likely to define MCP servers, so a paste outside any field can offer to add them.
 * @param text - the text.
 * @returns whether it names a map of servers, or holds an object with a server's command or address.
 */
export function looksLikeServerConfig(text: string): boolean {
  return SERVER_MAP.test(text) || (/[{[]/.test(text) && SERVER_FIELD.test(text))
}

function variable(name: string): string {
  return `\${${name.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}}`
}

/** A value with the names of stored secrets as plain variables. */
function unsealed(value: string): string {
  return value.replace(CREDENTIAL, (_match, ref: string) => `\${${ref}}`)
}

function values(rows: readonly DraftRow[]): Record<string, string> {
  return Object.fromEntries(rows.map(row => [row.key, row.secret ? variable(row.key) : unsealed(row.value)]))
}

function configOf({ name, entry }: Pick<ConfiguredMcpServerView, 'name' | 'entry'>): Record<string, unknown> {
  const draft = draftFromEntry(name, entry)
  if (draft.transport === 'stdio') {
    const env = values(draft.env)
    return {
      command: unsealed(draft.command), args: draft.args.map(unsealed),
      ...Object.keys(env).length === 0 ? {} : { env }, ...draft.cwd === '' ? {} : { cwd: unsealed(draft.cwd) },
    }
  }
  const headers = { ...values(draft.headers), ...draft.auth === 'token' ? { Authorization: `Bearer ${variable(`${name}_token`)}` } : {} }
  return { type: 'http', url: unsealed(draft.url), ...Object.keys(headers).length === 0 ? {} : { headers } }
}

/**
 * Write configured servers the way a project's `.mcp.json` holds them, which most agents read or accept.
 * @param servers - the configured servers.
 * @returns JSON in which each stored secret is a `${NAME}` variable instead of its value.
 */
export function serverConfigText(servers: readonly Pick<ConfiguredMcpServerView, 'name' | 'entry'>[]): string {
  return `${JSON.stringify({ mcpServers: Object.fromEntries(servers.map(server => [server.name, configOf(server)])) }, null, 2)}\n`
}
