/**
 * Reads, saves, and removes the servers of the MCP manager's `servers` dictionary through the settings service, with
 * the server form's draft rules and the secret values the form stores in the credentials service.
 * @module @deepseek-ai/dsh-capability-library/src/configured-mcp
 */

import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { credentialKey, type CredentialKey, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import { entryFromDraft, entryRefs, ownedRefs, validateDraft } from '@deepseek-ai/dsh-mcp-manager/server-form'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {
  ConfiguredMcpList, ConfiguredMcpRemoveRequest, ConfiguredMcpSaveRequest, ConfiguredMcpServerView,
} from './types.ts'
import type {} from '@deepseek-ai/dsh-mcp-manager'
import type {} from '@deepseek-ai/dsh-settings'

type Entry = Readonly<Record<string, JsonValue>>

/** The services and the configured entries one save or removal works with, read at the revision the caller named. */
interface Change {
  readonly ns: string
  readonly settings: NonNullable<Context['settings']>
  readonly servers: readonly ConfiguredMcpServerView[]
}

function record(value: JsonValue | undefined): Entry {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function refused(name: string, message: string, cause?: unknown): RemoteError {
  return new RemoteError('capability-library/mcp-refused', `capability-library: MCP server "${name}": ${message}`, { name }, { cause })
}

/** Run one step of a change; its failure stops the change and is reported as refused. */
async function step<T>(name: string, run: () => T | Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof RemoteError) throw error
    throw refused(name, messageOf(error), error)
  }
}

/**
 * Read the configured servers from the manager's Settings namespace.
 * @param ctx - the library's context, through which the settings service and the MCP manager are read.
 * @returns the servers in the dictionary's order with the revision a write names, or unavailable without a settings
 *   service, a manager, or a manager entry id.
 */
export function listConfiguredMcp(ctx: Context): ConfiguredMcpList {
  const settings = ctx.get('settings')
  const ns = ctx.get('mcpManager')?.settingsNamespace()
  if (settings === undefined || ns === undefined) return { available: false }
  const descriptor = settings.describe({ redactSecrets: true }).find(row => row.ns === ns)
  if (descriptor === undefined) return { available: false }
  const value = record(record(descriptor.value as JsonValue).servers)
  const base = record(record(descriptor.base as JsonValue | undefined).servers)
  const servers = Object.entries(value).map(([name, raw]): ConfiguredMcpServerView => {
    const entry = record(raw)
    const inherited = Object.hasOwn(base, name)
    return { name, entry, enabled: entry.enabled !== false, inherited, removable: !inherited }
  })
  return { available: true, revision: descriptor.revision, servers }
}

/** The services and entries of a change, refusing a revision that is no longer current before any step runs. */
function begin(ctx: Context, name: string, revision: number): Change {
  const settings = ctx.get('settings')
  const ns = ctx.get('mcpManager')?.settingsNamespace()
  const listed = listConfiguredMcp(ctx)
  if (settings === undefined || ns === undefined || !listed.available) {
    throw new RemoteError('capability-library/mcp-settings-unavailable',
      'capability-library: configured MCP servers are edited through Settings, which this Host does not provide', { names: [name] })
  }
  if (listed.revision !== revision) {
    throw new RemoteError('capability-library/mcp-conflict', 'capability-library: the configured MCP servers changed; read them again', { name })
  }
  return { ns, settings, servers: listed.servers }
}

/** The credential references the other entries use: a save never takes one over, and a removal never deletes one. */
function foreignRefs(others: readonly ConfiguredMcpServerView[]): Set<string> {
  return new Set(others.flatMap(other => entryRefs(other.entry)))
}

/** The OAuth grant record an entry names, or undefined when it names none the credentials service could hold. */
function grantKey(entry: Entry | undefined): CredentialKey | undefined {
  const key = record(entry?.oauth).credentialKey
  if (typeof key !== 'string') return undefined
  const slash = key.indexOf('/')
  if (slash < 0) return undefined
  try {
    return credentialKey(key.slice(0, slash), key.slice(slash + 1))
  } catch (_malformed) {
    // The manager refuses a malformed key at validation, so no grant is stored under it.
    return undefined
  }
}

/**
 * Remove the OAuth grant of an entry that stops using it: the manager signs a running server out, which closes its
 * connections first; for a server that is off, the record its entry names is deleted unless another entry names it.
 */
async function dropGrant(ctx: Context, change: Change, server: ConfiguredMcpServerView): Promise<void> {
  const manager = ctx.get('mcpManager')
  const listed = manager?.list().find(view => view.name === server.name)
  if (manager !== undefined && listed !== undefined && listed.status.state !== 'disabled') {
    await step(server.name, () => manager.signOut(server.name))
    return
  }
  const key = grantKey(server.entry)
  const credentials = ctx.get('credentials')
  if (key === undefined || credentials === undefined) return
  if (change.servers.some(other => other !== server && grantKey(other.entry) === key)) return
  await step(server.name, () => credentials.deleteRecord(key))
}

/** Delete the secrets no entry references any more; the first refusal stops. */
async function release(ctx: Context, name: string, refs: readonly string[]): Promise<void> {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) return
  for (const ref of refs) await step(name, () => credentials.unset(brandString<CredentialRef>(ref)))
}

/**
 * Save one server from the server form: write its entry under `servers.<name>` through Settings, store the secret
 * values the form carries, then delete the secrets the entry stopped using; an edit that drops OAuth removes the grant
 * first. The first refused step stops the save, and a refused Settings write stores no secret.
 * @param ctx - the library's context.
 * @param request - the draft, the revision it was made on, and whether it adds or edits a server.
 * @throws RemoteError `capability-library/mcp-conflict`, `capability-library/invalid-mcp-server`,
 *   `capability-library/mcp-settings-unavailable`, or `capability-library/mcp-refused`.
 */
export async function saveConfiguredMcp(ctx: Context, request: ConfiguredMcpSaveRequest): Promise<void> {
  const { draft } = request
  const { name } = draft
  const change = begin(ctx, name, request.revision)
  const previous = request.mode === 'edit' ? change.servers.find(server => server.name === name) : undefined
  if (request.mode === 'edit' && previous === undefined) throw refused(name, 'no configured server has this name')
  const others = change.servers.filter(server => server !== previous)
  const taken = [
    ...others.map(server => server.name),
    ...(ctx.get('mcpManager')?.list() ?? []).filter(server => !server.configured).map(server => server.name),
  ]
  const problems = validateDraft(draft, taken, previous?.entry)
  if (problems.length > 0) {
    throw new RemoteError('capability-library/invalid-mcp-server',
      `capability-library: MCP server "${name}" cannot be saved: ${problems.join(', ')}`, { name, problems })
  }
  // A draft keeps a stored secret only by a reference its entry already uses, so it cannot reach another secret.
  const used = new Set(previous === undefined ? [] : entryRefs(previous.entry))
  const named = [...draft.headers, ...draft.env].map(row => row.ref).concat(draft.tokenRef)
  if (named.some(ref => ref !== undefined && !used.has(ref))) throw refused(name, 'the draft names a credential reference its entry does not use')
  const written = entryFromDraft(draft, previous?.entry)
  const { serverName: _serverName, ...fields } = written.entry
  const entry: Record<string, JsonValue> = { ...fields, enabled: previous?.enabled ?? true }
  const foreign = foreignRefs(others)
  const shared = ownedRefs(name, entry).find(ref => foreign.has(ref))
  if (shared !== undefined) throw refused(name, `the server would share the credential reference ${shared} with another server`)
  const credentials = ctx.get('credentials')
  if (written.secrets.length > 0 && credentials === undefined) throw refused(name, 'secret values need the credentials service')
  if (previous !== undefined && previous.entry.oauth !== undefined && entry.oauth === undefined) await dropGrant(ctx, change, previous)
  await step(name, () => change.settings.mutate(change.ns, [{ op: 'set', path: ['servers', name], value: entry }], request.revision))
  for (const secret of written.secrets) await step(name, () => credentials?.set(brandString<CredentialRef>(secret.ref), secret.value))
  const kept = new Set(ownedRefs(name, entry))
  const dropped = previous === undefined ? [] : ownedRefs(name, previous.entry).filter(ref => !kept.has(ref) && !foreign.has(ref))
  await release(ctx, name, dropped)
}

/**
 * Remove one server that the user's Settings add: remove an OAuth server's grant, delete the entry through Settings,
 * then delete the secrets it owned that no other entry uses. The first refused step stops the removal.
 * @param ctx - the library's context.
 * @param request - the server and the revision the removal was made on.
 * @throws RemoteError `capability-library/mcp-conflict`, `capability-library/mcp-settings-unavailable`, or
 *   `capability-library/mcp-refused` for a server that is inherited or absent, or the first refused step.
 */
export async function removeConfiguredMcp(ctx: Context, request: ConfiguredMcpRemoveRequest): Promise<void> {
  const { name } = request
  const change = begin(ctx, name, request.revision)
  const server = change.servers.find(other => other.name === name)
  if (server === undefined) throw refused(name, 'no configured server has this name')
  if (!server.removable) throw refused(name, 'a lower configuration layer defines this server; switch it off instead of removing it')
  if (server.entry.oauth !== undefined) await dropGrant(ctx, change, server)
  await step(name, () => change.settings.mutate(change.ns, [{ op: 'unset', path: ['servers', name] }], request.revision))
  const foreign = foreignRefs(change.servers.filter(other => other !== server))
  await release(ctx, name, ownedRefs(name, server.entry).filter(ref => !foreign.has(ref)))
}
