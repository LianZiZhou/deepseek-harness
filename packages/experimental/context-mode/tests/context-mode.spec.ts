/** Stored results, per-directory search, short CJK terms, resume, sandbox approval, and the Remote, through the real Worker. */
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { defineContentToolFixture, executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import ContextModeService from '../src/index.ts'

const roots: Context[] = []
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => root.fiber.dispose()))
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

/** A registry double whose Workspaces each use an environment with one directory. */
function registryOf(list: () => readonly { readonly id: string; readonly path: string }[]) {
  return {
    list: () => list().map(item => ({ ...item, defaultEnvironmentId: item.path })),
    environments: { mainDirectory: (path: string) => path },
  }
}

async function tempDir(prefix: string, git = false): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(dir)
  if (git) execFileSync('git', ['init', '-q', dir])
  return dir
}

/** A long log whose line 150 holds a Chinese error in one run of characters. */
const LOG = Array.from({ length: 300 }, (_, index) => index === 150 ? '错误：数据库迁移失败，用户表缺少字段' : `line ${index} ordinary output value=${index * 7}`).join('\n')

interface Fixture {
  readonly ctx: Context
  readonly unload: () => Promise<void>
  readonly agent: (id: string, directory: string) => Promise<Agent>
  readonly call: (agent: Agent, name: string, args: Record<string, unknown>) => Promise<ToolExecutionResult>
}

interface FixtureOptions {
  sandbox?: 'workspace-write' | 'danger-full-access'
  executionTools?: boolean
  enabledByDefault?: boolean
  projectOverrides?: { directory: string; enabled: boolean }[]
}

async function fixture(options: FixtureOptions = {}): Promise<Fixture> {
  const ctx = new Context(); roots.push(ctx)
  const storageDir = await tempDir('dsh-context-mode-store-')
  const directories = new Map<string, string>()
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(LocalSubprocessRuntime)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  ctx.provide('typert', {})
  ctx.provide('workingDirectory', {
    get: (session: Session) => directories.get(session.id),
    host: () => undefined,
    ensure: async (agent: Agent) => directories.get(agent.session.id),
  })
  if (options.sandbox !== undefined) ctx.provide('sandboxPolicy', { resolve: () => ({ mode: options.sandbox }) })
  ctx.effect(() => ctx.tools.register(defineContentToolFixture({
    name: 'bash',
    description: 'Return a fixed log instead of running the command.',
    parameters: { command: { type: 'string', required: true } },
    async execute(args) { return [{ type: 'text', text: args.command === 'small' ? 'ok' : LOG }] },
  })))
  const plugin = ctx.use(ContextModeService, {
    enabledByDefault: options.enabledByDefault ?? true, projectOverrides: options.projectOverrides ?? [],
    executionMaxBytes: 1024 * 1024, executionGraceMs: 500, executionTimeoutMs: 15_000,
    storageDir, tools: ['bash', 'pwsh', 'read', 'grep', 'web_fetch'], gate: true, executionTools: options.executionTools ?? true,
    instructions: true, replaceTriggerBytes: 4096, timeoutMs: 10_000,
  })
  await plugin
  let calls = 0
  return {
    ctx,
    unload: async () => { await plugin.dispose() },
    agent: async (id, directory) => {
      const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>(id) })
      directories.set(session.id, directory)
      const agent: Agent = { ctx, session } as never
      return agent
    },
    call: (agent, name, args) => executeModelToolFixture(ctx, {
      callId: brandString<ToolCallId>(`call-${++calls}`), agent, signal: new AbortController().signal, name, arguments: args,
    }),
  }
}

function text(result: ToolExecutionResult): string {
  return result.content.map(block => block.type === 'text' ? block.text : '').join('\n')
}

describe('context-mode', () => {
  it.each([true, false])('keeps project overrides separate from the default (%s)', async (enabledByDefault) => {
    const specific = await tempDir('dsh-context-mode-override-', true)
    const inherited = await tempDir('dsh-context-mode-inherit-', true)
    const { agent, call, ctx } = await fixture({
      enabledByDefault, projectOverrides: [{ directory: specific, enabled: !enabledByDefault }],
    })
    const off = await agent('off', enabledByDefault ? specific : inherited)
    const on = await agent('on', enabledByDefault ? inherited : specific)
    const prompt = await ctx.systemPrompt.assemble({ agent: off, session: off.session })
    expect(prompt.sections.some(section => section.name === 'context-mode')).toBe(false)
    expect(text(await call(off, 'bash', { command: 'cat data' }))).toEqual(LOG)
    expect((await call(off, 'ctx_index', { content: 'should not be stored' })).isError).toBe(true)
    expect(text(await call(on, 'bash', { command: 'cat data' }))).toContain('ctx_search')
    const stored = (await ctx.contextMode.status(new AbortController().signal)).workspaces
    expect(stored.filter(row => row.replaced > 0).map(row => row.directory)).toEqual([enabledByDefault ? inherited : specific])
  })

  it('replaces a large result with a search pointer and leaves a small one as it is', async () => {
    const { agent, call } = await fixture()
    const session = await agent('s-pointer', await tempDir('dsh-context-mode-ws-', true))
    const large = await call(session, 'bash', { command: 'cat migrate.log' })
    expect(large.isError).toBe(false)
    expect(text(large)).toMatch(/^[\s\S]*Cut, \d+ B\. Call ctx_search\(\{queries:\[/u)
    expect(text(large).length).toBeLessThan(LOG.length / 10)
    expect(text(await call(session, 'bash', { command: 'small' }))).toBe('ok')
  })

  it('finds a two-character CJK word inside a run of CJK text', async () => {
    const { agent, call } = await fixture()
    const session = await agent('s-cjk', await tempDir('dsh-context-mode-ws-', true))
    await call(session, 'bash', { command: 'cat migrate.log' })
    const found = text(await call(session, 'ctx_search', { queries: ['字段'] }))
    expect(found).toContain('Query "字段"')
    expect(found).toContain('用户表缺少字段')
  })

  it('keeps each working directory in its own index', async () => {
    const { agent, call } = await fixture()
    const first = await agent('s-first', await tempDir('dsh-context-mode-ws-', true))
    const second = await agent('s-second', await tempDir('dsh-context-mode-ws-', true))
    await call(first, 'bash', { command: 'cat migrate.log' })
    expect(text(await call(first, 'ctx_search', { queries: ['ordinary output'] }))).toContain('ordinary output')
    expect(text(await call(second, 'ctx_search', { queries: ['ordinary output'] }))).toMatch(/^No hits/u)
  })

  it('resumes the DSH Session that produced the results', async () => {
    const { agent, call } = await fixture()
    const session = await agent('s-resume', await tempDir('dsh-context-mode-ws-', true))
    await call(session, 'bash', { command: 'cat migrate.log' })
    const resume = text(await call(session, 'ctx_resume', {}))
    expect(resume).toContain('<context_mode_state session="s-resume"')
    expect(resume).toContain('cat migrate.log')
  })

  it('withholds ctx_upgrade and, when configured, the execution tools', async () => {
    const { ctx } = await fixture({ executionTools: false })
    expect(ctx.tools.get('ctx_search')).toBeDefined()
    expect(ctx.tools.get('ctx_upgrade')).toBeUndefined()
    expect(ctx.tools.get('ctx_execute')).toBeUndefined()
    expect(ctx.tools.get('ctx_batch')).toBeUndefined()
  })

  it('tells the model the configured ctx_execute time limit, not the longer upstream one', async () => {
    const { ctx } = await fixture()
    expect(ctx.tools.get('ctx_execute')?.parameters).toMatchObject({ properties: { timeoutMs: { maximum: 15_000 } } })
  })

  it('requires a one-time grant for another project and never merges its index with the caller', async () => {
    const { ctx, agent, call } = await fixture({ sandbox: 'danger-full-access' })
    const a = await realpath(await tempDir('dsh-cm-a-', true))
    const b = await realpath(await tempDir('dsh-cm-b-', true))
    const source = await agent('cm-source', a)
    const target = await agent('cm-target', b)
    const first = { id: 'first', path: a, sessionIds: [source.session.id] }
    const second = { id: 'second', path: b, sessionIds: [target.session.id] }
    const workspaces = [first, second]
    ctx.provide('workspaceRegistry', registryOf(() => workspaces))
    const query = { queries: ['apricotprojecttoken'] }
    await call(target, 'ctx_index', { content: 'apricotprojecttoken in project B', source: 'example' })
    expect(text(await call(source, 'ctx_search', query))).not.toContain('in project B')
    const request = { ...query, workspace: 'second' }
    expect((await call(source, 'ctx_search', request)).isError).toBe(true)
    let grants = 0
    ctx.provide('approval', { request: async () => ++grants === 1 ? 'allowed-once' : 'denied' })
    expect(text(await call(source, 'ctx_search', request))).toContain('in project B')
    expect((await call(source, 'ctx_search', request)).isError).toBe(true)
    expect(grants).toBe(2)
  })

  it('resolves linked files and checks current membership independently of delegation', async () => {
    const { ctx, agent, call } = await fixture({ sandbox: 'workspace-write' })
    const a = await realpath(await tempDir('dsh-cm-origin-', true))
    const b = await realpath(await tempDir('dsh-cm-peer-', true))
    const source = await agent('cm-origin', a)
    const first = { kind: 'workspace', id: 'first', path: a, sessionIds: [source.session.id] }
    const second = { kind: 'workspace', id: 'second', path: b, sessionIds: [] }
    ctx.provide('workspaceRegistry', registryOf(() => [first, second]))
    await writeFile(join(b, 'data.md'), 'plumprojecttoken in another file')
    await symlink(join(b, 'data.md'), join(a, 'link.md'))
    const args = { path: 'link.md' }
    expect((await call(source, 'ctx_index', args)).isError).toBe(true)
    let grouped = true
    ctx.provide('workspaceGroups', { forSession: async () => grouped
      ? { groupId: 'group', source: first, collaboration: false, workspaces: [first, second] } : undefined })
    expect((await call(source, 'ctx_index', args)).isError).toBe(false)
    const query = { workspace: b, queries: ['plumprojecttoken'] }
    expect(text(await call(source, 'ctx_search', query))).toContain('in another file')
    grouped = false
    expect((await call(source, 'ctx_search', query)).isError).toBe(true)
  })

  it('rejects a project changed while its grant was pending', async () => {
    const { ctx, agent, call } = await fixture()
    const a = await realpath(await tempDir('dsh-cm-source-', true))
    const b = await realpath(await tempDir('dsh-cm-destination-', true))
    const source = await agent('cm-source', a)
    const workspaces = [{ id: 'destination', path: b, sessionIds: [] }]
    ctx.provide('workspaceRegistry', registryOf(() => workspaces))
    ctx.provide('approval', { request: async () => { workspaces.length = 0; return 'allowed-once' } })
    expect((await call(source, 'ctx_index', { workspace: 'destination', content: 'not delivered' })).isError).toBe(true)
    expect(workspaces).toHaveLength(0)
    expect((await ctx.contextMode.status(new AbortController().signal)).workspaces).toEqual([])
  })

  it.skipIf(process.platform !== 'darwin')('indexes batch output without granting reads of another directory', async () => {
    const { agent, call } = await fixture({ sandbox: 'workspace-write' })
    const a = await realpath(await tempDir('dsh-cm-own-', true))
    const b = await realpath(await tempDir('dsh-cm-other-', true))
    await writeFile(join(b, 'outside'), 'bluepear secret')
    const source = await agent('cm-batch', a)
    const result = await call(source, 'ctx_batch', {
      commands: ['echo bluepear local', `cat '${join(b, 'outside')}'`], queries: ['bluepear'],
    })
    expect(result.isError).toBe(false)
    expect(text(result)).toContain('bluepear local')
    expect(text(result)).not.toContain('bluepear secret')
  })

  it.skipIf(process.platform !== 'darwin')('rejects stale indexes before launching a replacement project', async () => {
    const { ctx, agent, call } = await fixture()
    const base = await realpath(await tempDir('dsh-cm-replaced-'))
    const directory = join(base, 'project')
    await mkdir(directory)
    const source = await agent('cm-bound', directory)
    const spawn = vi.spyOn(ctx.subprocess, 'spawn')
    const input = { language: 'shell', code: 'echo first' }
    expect((await call(source, 'ctx_execute', input)).isError).toBe(false)
    expect(spawn).toHaveBeenCalledTimes(1)
    await rename(directory, join(base, 'old'))
    await mkdir(directory)
    expect((await call(source, 'ctx_execute', input)).isError).toBe(true)
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it.skipIf(process.platform !== 'darwin')('names the target project in cross-project retrieval instructions', async () => {
    const { ctx, agent, call } = await fixture()
    const a = await realpath(await tempDir('dsh-cm-first-', true))
    const b = await realpath(await tempDir('dsh-cm-second-', true))
    const source = await agent('cm-query', a)
    const first = { id: 'initial', path: a, sessionIds: [source.session.id] }
    const second = { id: 'selected', path: b, sessionIds: [] }
    ctx.provide('workspaceRegistry', registryOf(() => [first, second]))
    const grant = vi.fn(async () => 'allowed-once')
    ctx.provide('approval', { request: grant })
    await writeFile(join(b, 'input'), LOG)
    const result = await call(source, 'ctx_execute', { language: 'shell', file: join(b, 'input'), code: 'cat "$CTX_FILE"' })
    expect(result.isError).toBe(false)
    expect(text(result)).toContain('workspace:"selected"')
    const search = await call(source, 'ctx_search', { workspace: second.id, queries: ['ordinary output'] })
    expect(text(search)).toContain('ordinary output')
    expect(grant).toHaveBeenCalledTimes(2)
  })

  it.skipIf(process.platform !== 'darwin')('counts one analysis, not its internal index and search calls', async () => {
    const { ctx, agent, call } = await fixture()
    const directory = await realpath(await tempDir('dsh-cm-count-', true))
    const source = await agent('cm-count', directory)
    await writeFile(join(directory, 'log'), LOG)
    const result = await call(source, 'ctx_execute', { language: 'shell', code: 'cat log', intent: 'ordinary output' })
    expect(result.isError).toBe(false)
    const { workspaces } = await ctx.contextMode.status(new AbortController().signal)
    expect(workspaces).toMatchObject([{ calls: 1, replaced: 1, originalBytes: Buffer.byteLength(LOG),
      pointerBytes: Buffer.byteLength(text(result)), days: [{ calls: 1, replaced: 1 }] }])
  })

  it.skipIf(process.platform !== 'darwin')('runs commands from the active subdirectory, not the workspace root', async () => {
    const { ctx, agent, call } = await fixture()
    const root = await realpath(await tempDir('dsh-cm-nested-', true))
    const sub = join(root, 'frontend')
    await mkdir(sub)
    await writeFile(join(root, 'name'), 'root project')
    await writeFile(join(sub, 'name'), 'active subdirectory')
    const source = await agent('cm-child', sub)
    ctx.provide('workspaceRegistry', registryOf(() => [{ id: 'root', path: root, sessionIds: [source.session.id] }]))
    const result = await call(source, 'ctx_execute', { language: 'shell', code: 'cat name' })
    expect(text(result)).toContain('active subdirectory')
    expect(text(result)).not.toContain('root project')
  })

  it.skipIf(process.platform !== 'darwin')('runs a local read-only analysis without requesting approval', async () => {
    const { agent, call } = await fixture({ sandbox: 'workspace-write' })
    const session = await agent('s-confined', await tempDir('dsh-context-mode-ws-', true))
    const result = await call(session, 'ctx_execute', { language: 'shell', code: 'echo context-mode-ran' })
    expect(result.isError).toBe(false)
    expect(text(result)).toContain('context-mode-ran')
  })

  it.skipIf(process.platform !== 'darwin')('keeps ctx_execute confined even when the session allows full access', async () => {
    const { agent, call } = await fixture({ sandbox: 'danger-full-access' })
    const session = await agent('s-full', await tempDir('dsh-context-mode-ws-', true))
    const result = await call(session, 'ctx_execute', { language: 'shell', code: 'echo context-mode-ran' })
    expect(result.isError).toBe(false)
    expect(text(result)).toContain('context-mode-ran')
  })

  it('adds upstream instructions to the system prompt of a Session', async () => {
    const { ctx, agent } = await fixture()
    const session = await agent('s-prompt', await tempDir('dsh-context-mode-ws-', true))
    const assembly = await ctx.systemPrompt.assemble({ agent: session, session: session.session })
    const section = assembly.sections.find(entry => entry.name === 'context-mode')
    expect(section?.text).toContain('ctx_search')
  })

  it('reports a rejected index without losing the tool output and shows recovery on the next successful result', async () => {
    const { agent, call, ctx } = await fixture()
    const directory = await tempDir('dsh-context-mode-recover-', true)
    const session = await agent('s-recover', directory)
    const signal = new AbortController().signal
    await call(session, 'bash', { command: 'small' })
    const [before] = (await ctx.contextMode.status(signal)).workspaces
    const marker = join(directory, '.git')
    const original = join(directory, 'original')
    await rename(marker, original)
    await mkdir(marker)
    expect(text(await call(session, 'bash', { command: 'cat log' }))).toBe(LOG)
    const [failed] = (await ctx.contextMode.status(signal)).workspaces
    expect(failed).toMatchObject({
      directory, calls: 1, purgeBlocked: true,
      health: { failures: 2, reason: 'index', lastSuccessAt: before?.updatedAt },
    })
    expect(failed?.health?.lastFailureAt).toBeTypeOf('number')
    expect((await call(session, 'ctx_stats', {})).isError).toBe(true)
    await rename(marker, join(directory, 'replacement'))
    await rename(original, marker)
    expect(text(await call(session, 'bash', { command: 'small' }))).toBe('ok')
    const [recovered] = (await ctx.contextMode.status(signal)).workspaces
    expect(recovered).toMatchObject({
      directory, calls: 2, purgeBlocked: false, health: { failures: 3, lastSuccessAt: recovered?.updatedAt },
    })
    await ctx.contextMode.purge({ directory }, signal)
    expect((await ctx.contextMode.status(signal)).workspaces).toEqual([])
  })

  it('shows failure before the first recorded call without granting report or cleanup access', async () => {
    const { agent, call, ctx } = await fixture()
    const directory = await tempDir('dsh-context-mode-missing-')
    const session = await agent('s-missing', join(directory, 'missing'))
    const signal = new AbortController().signal
    expect(text(await call(session, 'bash', { command: 'small' }))).toBe('ok')
    expect((await ctx.contextMode.status(signal)).workspaces).toMatchObject([{
      updatedAt: 0, calls: 0, purgeBlocked: true, health: { reason: 'processing', failures: 2 },
    }])
    const request = { directory: join(directory, 'missing') }
    await expect(ctx.contextMode.purge(request, signal)).rejects.toThrow('stored nothing')
    await expect(ctx.contextMode.report({ ...request, kind: 'doctor' }, signal)).rejects.toThrow('stored nothing')
  })

  it('reports and purges what one directory stored through the Remote', async () => {
    const { ctx, agent, call } = await fixture()
    const directory = await tempDir('dsh-context-mode-ws-', true)
    await call(await agent('s-remote', directory), 'bash', { command: 'cat migrate.log' })
    const signal = new AbortController().signal
    const status = await ctx.contextMode.status(signal)
    expect(status.version).toMatch(/^\d+\.\d+\.\d+/u)
    expect(status.workspaces).toEqual([expect.objectContaining({ directory, replaced: 1, originalBytes: Buffer.byteLength(LOG) })])
    expect(await ctx.contextMode.report({ directory, kind: 'doctor' }, signal)).toContain('context-mode')
    await ctx.contextMode.purge({ directory }, signal)
    expect((await ctx.contextMode.status(signal)).workspaces).toEqual([])
    await expect(ctx.contextMode.report({ directory, kind: 'stats' }, signal)).rejects.toMatchObject({ code: 'contextMode/unknown-workspace' })
  })

  it('removes its tools and listeners when unloaded', async () => {
    const { ctx, unload, agent, call } = await fixture()
    const session = await agent('s-unload', await tempDir('dsh-context-mode-ws-', true))
    await unload()
    expect(ctx.tools.get('ctx_search')).toBeUndefined()
    expect(text(await call(session, 'bash', { command: 'cat migrate.log' }))).toBe(LOG)
  })
})
