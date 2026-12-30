/** Automatic tool search: the inline budget, ranking, the catalog cap, argument repair, and per-window declarations. */

import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { createScope } from '@deepseek-ai/dsh-scope'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { McpClientHost } from '@deepseek-ai/dsh-mcp-client'
import { McpToolSearchSchema, type McpToolSearchConfigInput } from '../src/config.ts'
import { McpStatusCell } from '../src/status.ts'
import { McpToolSearch, TOOL_SEARCH_CATALOG_SECTION, TOOL_SEARCH_CHANGES_SECTION } from '../src/tool-search.ts'
import { syncTools, type ToolDisposers } from '../src/tools.ts'
import { startHttpMcpFixture } from './http-fixture.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

async function host(): Promise<Context> {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  return ctx
}

interface MockTool {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}

const object = { type: 'object' }

/** A fake Agent whose Session surface generation the test advances to end a context window. */
async function createAgent(ctx: Context): Promise<{ agent: Agent; compact: () => void }> {
  const surface = { contentGeneration: 0 }
  const agent = { session: { surface } } as Agent
  await ctx.plugin({ inject: ['tools'], apply(inner: Context) { createScope(inner, agent) } })
  await ctx.serial('agent/created', { agent, source: 'fresh' } as never)
  return { agent, compact: () => { surface.contentGeneration++ } }
}

/** A tool search in its own plugin context plus one publishing server per name. */
async function searching(ctx: Context, input: McpToolSearchConfigInput) {
  let owner!: Context
  const fiber = ctx.plugin({ inject: ['tools'], apply(inner: Context) { owner = inner } })
  await fiber
  const search = new McpToolSearch(owner, McpToolSearchSchema(input))
  const calls = vi.fn(async (params: { name: string; arguments?: unknown }) => ({ content: [{ type: 'text', text: `called ${params.name}` }] }))
  const servers = new Map<string, ToolDisposers>()
  return {
    fiber,
    search,
    calls,
    async sync(server: string, tools: MockTool[]): Promise<void> {
      const client = { listTools: async () => ({ tools }), callTool: calls, getServerCapabilities: (): object => ({ tools: {} }) }
      const status = new McpStatusCell(() => {})
      servers.set(server, await syncTools(client as never, owner, {
        signal: new AbortController().signal, serverName: server, toolCallTimeoutMs: 60_000,
        publisher: search.server(owner, server, 60), registrar: status,
      }, servers.get(server) ?? new Map()))
    },
  }
}

const names = (ctx: Context, agent: Agent | undefined) => ctx.tools.getAll(agent).map(tool => tool.name).sort()

async function section(ctx: Context, agent: Agent, name: string): Promise<string | undefined> {
  return (await ctx.systemPrompt.assemble({ scope: agent })).sections.find(entry => entry.name === name)?.text
}

function call(ctx: Context, agent: Agent, name: string, args: Record<string, unknown>) {
  return executeToolFixture(ctx, { name, arguments: args, callId: ToolCallId(`call-${name}`), signal: new AbortController().signal, agent })
}

it('declares automatic tools inline within the budget and only tool_search above it', async () => {
  const ctx = await host()
  const tools = [{ name: 'a', inputSchema: object }, { name: 'b', inputSchema: object }, { name: 'c', inputSchema: object }]
  const inline = await searching(ctx, { maxInlineTools: 3 })
  await inline.sync('srv', tools)
  const first = await createAgent(ctx)
  expect(names(ctx, first.agent)).toEqual(['mcp__srv__a', 'mcp__srv__b', 'mcp__srv__c'])
  expect(await section(ctx, first.agent, TOOL_SEARCH_CATALOG_SECTION)).toBe('')
  await inline.fiber.dispose()

  const counted = await searching(ctx, { maxInlineTools: 2 })
  await counted.sync('srv', tools)
  const second = await createAgent(ctx)
  expect(names(ctx, second.agent)).toEqual(['tool_search'])
  expect(await section(ctx, second.agent, TOOL_SEARCH_CATALOG_SECTION)).toContain('### MCP server srv\n\n- a\n- b\n- c')
  await counted.fiber.dispose()

  const priced = await searching(ctx, { maxInlineToolTokens: 20 })
  await priced.sync('srv', tools)
  const third = await createAgent(ctx)
  expect(names(ctx, third.agent)).toEqual(['tool_search'])
})

it('ranks matches with BM25, adds the best ones, and loads exact names and server pages', async () => {
  const ctx = await host()
  const search = await searching(ctx, { maxInlineTools: 0, loadLimit: 1, pageSize: 2 })
  await search.sync('github', [
    { name: 'create_issue', description: 'Create a new issue in a repository.', inputSchema: { type: 'object', properties: { title: { type: 'string' } } } },
    { name: 'list_issues', description: 'List issues of a repository.', inputSchema: object },
    { name: 'search_code', description: 'Search code across repositories.', inputSchema: object },
  ])
  await search.sync('mail', [{ name: 'send', description: 'Send an email message.', inputSchema: { type: 'object', properties: { subject: { type: 'string', description: 'Issue title' } } } }])
  const { agent } = await createAgent(ctx)

  const ranked = await call(ctx, agent, 'tool_search', { query: 'create issue' })
  expect(ranked.content).toEqual([{ type: 'text', text: [
    'Added to your tool list: mcp__github__create_issue.',
    'Matches 1-2 of 2. Add a match to your tool list by calling tool_search with its exact name.',
    '- mcp__github__create_issue (in your tool list): Create a new issue in a repository.',
    '- mcp__mail__send: Send an email message.',
  ].join('\n') }])
  expect(names(ctx, agent)).toEqual(['mcp__github__create_issue', 'tool_search'])

  const exact = await call(ctx, agent, 'tool_search', { query: 'search_code mcp__mail__send create_issue' })
  expect(exact.content).toEqual([{ type: 'text', text: 'Added to your tool list: mcp__github__search_code, mcp__mail__send.\nAlready in your tool list: mcp__github__create_issue.' }])

  const listed = await call(ctx, agent, 'tool_search', { query: '', server: 'github', page: 2 })
  expect(listed.content).toEqual([{ type: 'text', text: 'Matches 3-3 of 3 (page 2 of 2). Add a match to your tool list by calling tool_search with its exact name.\n- mcp__github__search_code (in your tool list): Search code across repositories.' }])

  expect((await call(ctx, agent, 'tool_search', { query: 'calendar' })).content).toEqual([{ type: 'text', text: 'No deferred MCP tool matches "calendar".' }])
  const unknown = await call(ctx, agent, 'tool_search', { query: 'x', server: 'jira' })
  expect(unknown.isError).toBe(true)
  expect(JSON.stringify(unknown.content)).toContain('no MCP server named \\"jira\\" has deferred tools; servers: github, mail')
})

it('leaves the tools an Agent\'s restrictions hide out of its budget, catalog, search, and loads', async () => {
  const ctx = await host()
  const search = await searching(ctx, { maxInlineTools: 1 })
  await search.sync('github', [{ name: 'create_issue', description: 'Create a new issue.', inputSchema: object }])
  await search.sync('mail', [{ name: 'send', description: 'Send an email message.', inputSchema: object }])
  const open = await createAgent(ctx)
  expect(names(ctx, open.agent)).toEqual(['tool_search'])
  expect(await section(ctx, open.agent, TOOL_SEARCH_CATALOG_SECTION)).toContain('### MCP server mail')

  const surface = { contentGeneration: 0 }
  const agent = { session: { surface } } as Agent
  await ctx.plugin({ inject: ['tools'], apply(inner: Context) { createScope(inner, agent).ctx.tools.restrict({ denyPrefixes: ['mcp__mail__'] }) } })
  await ctx.serial('agent/created', { agent, source: 'fresh' } as never)
  expect(names(ctx, agent)).toEqual(['mcp__github__create_issue'])

  await search.sync('github', [
    { name: 'create_issue', description: 'Create a new issue.', inputSchema: object },
    { name: 'close_issue', description: 'Close an issue.', inputSchema: object },
  ])
  surface.contentGeneration++
  expect(names(ctx, agent)).toEqual(['tool_search'])
  const catalog = await section(ctx, agent, TOOL_SEARCH_CATALOG_SECTION)
  expect(catalog).toContain('### MCP server github')
  expect(catalog).not.toContain('mail')
  expect((await call(ctx, agent, 'tool_search', { query: 'send email message' })).content)
    .toEqual([{ type: 'text', text: 'No deferred MCP tool matches "send email message".' }])
  expect((await call(ctx, agent, 'tool_search', { query: 'mcp__mail__send' })).content)
    .toEqual([{ type: 'text', text: 'No deferred MCP tool matches "mcp__mail__send".' }])
  const hidden = await call(ctx, agent, 'tool_search', { query: '', server: 'mail' })
  expect(JSON.stringify(hidden.content)).toContain('no MCP server named \\"mail\\" has deferred tools; servers: github')
  expect(names(ctx, agent)).toEqual(['tool_search'])
})

it('lists servers in full while the catalog budget allows and counts the rest', async () => {
  const ctx = await host()
  const search = await searching(ctx, { maxInlineTools: 0, catalogMaxTokens: 120 })
  await search.sync('small', [{ name: 'ping', description: 'Reply pong.', inputSchema: object }])
  await search.sync('large', Array.from({ length: 30 }, (_, index) => ({ name: `tool_${index}`, description: 'A tool with a long description.', inputSchema: object })))
  const { agent } = await createAgent(ctx)
  ctx.tools.getAll(agent)
  const catalog = await section(ctx, agent, TOOL_SEARCH_CATALOG_SECTION)
  expect(catalog).toBe([
    '## Deferred MCP tools',
    'These MCP tools are not in your tool list. Call tool_search to add the ones you need: pass words that describe the task, or exact tool names. To list one server\'s tools, pass an empty query and the server\'s name.',
    '### MCP server small\n\n- ping: Reply pong.',
    '### Other MCP servers\n\n- large: 30 tools',
  ].join('\n\n'))
  expect(catalog!.length / 4).toBeLessThanOrEqual(120)
})

it('repairs lossless argument mismatches through the pre-execute rewrite', async () => {
  const ctx = await host()
  const search = await searching(ctx, {})
  await search.sync('srv', [{ name: 'run', inputSchema: {
    type: 'object',
    properties: { count: { type: 'integer' }, tags: { type: 'array', items: { type: 'string' } }, dry: { type: 'boolean' } },
  } }])
  const { agent } = await createAgent(ctx)
  ctx.tools.getAll(agent)
  await call(ctx, agent, 'mcp__srv__run', { count: '3', tags: { items: ['a'] }, dry: 'false' })
  expect(search.calls.mock.calls[0]?.[0].arguments).toEqual({ count: 3, tags: ['a'], dry: false })
  await call(ctx, agent, 'mcp__srv__run', { count: '007' })
  expect(search.calls.mock.calls[1]?.[0].arguments).toEqual({ count: '007' })
})

it('keeps declarations fixed within a window, reports changes, and fails calls to removed tools', async () => {
  const ctx = await host()
  const search = await searching(ctx, { maxInlineTools: 3 })
  await search.sync('srv', [{ name: 'a', description: 'First.', inputSchema: object }, { name: 'b', inputSchema: object }])
  const { agent, compact } = await createAgent(ctx)
  const declared = ctx.tools.getAll(agent)
  expect(await section(ctx, agent, TOOL_SEARCH_CHANGES_SECTION)).toBe('')

  await search.sync('srv', [{ name: 'a', description: 'Changed.', inputSchema: object }, { name: 'c', inputSchema: object }])
  const next = ctx.tools.getAll(agent)
  expect(next.slice(0, 2)).toEqual(declared)
  expect(next.map(tool => tool.name)).toEqual(['mcp__srv__a', 'mcp__srv__b', 'mcp__srv__c'])
  expect(await section(ctx, agent, TOOL_SEARCH_CHANGES_SECTION)).toBe([
    '## MCP tool changes',
    '',
    'These MCP tool changes take full effect when the context is next compacted:',
    '',
    '- mcp__srv__a changed; its definition in your tool list is out of date.',
    '- mcp__srv__b was removed; calls to it fail.',
  ].join('\n'))
  const removed = await call(ctx, agent, 'mcp__srv__b', {})
  expect(removed.isError).toBe(true)
  expect(JSON.stringify(removed.content)).toContain('Tool mcp__srv__b is no longer offered by MCP server srv')
  expect(search.calls).not.toHaveBeenCalled()

  await search.sync('srv', [{ name: 'a', inputSchema: object }, { name: 'c', inputSchema: object }, { name: 'd', inputSchema: object }, { name: 'e', inputSchema: object }])
  expect(names(ctx, agent)).toEqual(['mcp__srv__a', 'mcp__srv__b', 'mcp__srv__c', 'tool_search'])

  compact()
  expect(names(ctx, agent)).toEqual(['tool_search'])
  expect(await section(ctx, agent, TOOL_SEARCH_CHANGES_SECTION)).toBe('')
})

it('carries tools that tool_search added into the next window while their server offers them', async () => {
  const ctx = await host()
  const search = await searching(ctx, { maxInlineTools: 0 })
  await search.sync('srv', [{ name: 'a', inputSchema: object }, { name: 'b', inputSchema: object }])
  const { agent, compact } = await createAgent(ctx)
  await call(ctx, agent, 'tool_search', { query: 'a b' })
  await search.sync('srv', [{ name: 'a', inputSchema: object }])
  compact()
  expect(names(ctx, agent)).toEqual(['mcp__srv__a', 'tool_search'])
})

it('withdraws its entries and sections with its owner', async () => {
  const ctx = await host()
  const search = await searching(ctx, { maxInlineTools: 0 })
  await search.sync('srv', [{ name: 'a', inputSchema: object }])
  const { agent } = await createAgent(ctx)
  expect(names(ctx, agent)).toEqual(['tool_search'])
  await search.fiber.dispose()
  expect(names(ctx, agent)).toEqual([])
  const sections = (await ctx.systemPrompt.assemble({ scope: agent })).sections.map(entry => entry.name)
  expect(sections).not.toContain(TOOL_SEARCH_CATALOG_SECTION)
})

it('defers the automatic servers a host mounts and leaves eager ones registered', async () => {
  const ctx = await host()
  const fixture = await startHttpMcpFixture()
  onTestFinished(fixture.close)
  await ctx.plugin(McpClientHost, { toolSearch: McpToolSearchSchema({ maxInlineTools: 0 }) })
  const mcpHost = ctx.get('mcpClientHost')!
  const deferred = mcpHost.mount(mcpHost.validate({ transport: 'streamable-http', serverName: 'deferred', url: fixture.url }, ['deferred']))
  const eager = mcpHost.mount(mcpHost.validate({ transport: 'streamable-http', serverName: 'eager', url: fixture.url, toolLoading: 'eager' }, ['eager']))
  expect((await deferred.ready).current()).toMatchObject({ state: 'connected', toolCount: 1 })
  await eager.ready
  const { agent } = await createAgent(ctx)
  expect(names(ctx, agent)).toEqual(['mcp__eager__ping', 'tool_search'])
  await call(ctx, agent, 'tool_search', { query: 'mcp__deferred__ping' })
  expect(names(ctx, agent)).toEqual(['mcp__deferred__ping', 'mcp__eager__ping', 'tool_search'])
  expect((await call(ctx, agent, 'mcp__deferred__ping', {})).content).toEqual([{ type: 'text', text: 'pong' }])
  await deferred.dispose()
  await eager.dispose()
})
