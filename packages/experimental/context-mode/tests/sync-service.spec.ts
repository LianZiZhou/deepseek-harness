/** 服务如何决定何时同步、提示和允许删除，以及模型如何处理冲突。共享数据库由真实引擎建立。 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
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
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { ContextModeEngine } from '../src/engine.ts'
import ContextModeService from '../src/index.ts'
import { projectRoot } from '../src/protocol.ts'

vi.setConfig({ testTimeout: 30_000 })
const closers: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close() })
const signal = new AbortController().signal
const text = (result: ToolExecutionResult) => result.content.map(block => block.type === 'text' ? block.text : '').join('\n')

type SyncOptions = Partial<{ [K in 'syncByDefault' | 'syncOverrides' | 'syncConflicts' | 'enabledByDefault']: unknown }>

async function fixture(options: (project: string) => SyncOptions = () => ({ syncByDefault: true })) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'dsh-cm-service-')))
  closers.push(() => rm(base, { recursive: true, force: true }))
  const project = join(base, 'project')
  const otherDir = join(base, 'other')
  const sharedDir = projectRoot(otherDir, project)
  await mkdir(join(project, '.git'), { recursive: true })
  await mkdir(otherDir)
  const other = new ContextModeEngine({ storageDir: otherDir, replaceTriggerBytes: 4096, timeoutMs: 10_000 })
  closers.push(() => other.close())
  const ctx = new Context()
  closers.push(() => ctx.fiber.dispose())
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(LocalSubprocessRuntime)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  ctx.provide('typert', {})
  ctx.provide('workingDirectory', { get: () => project, host: () => undefined, ensure: async () => project })
  const config = {
    storageDir: join(base, 'dsh'), sharedDir, enabledByDefault: true, projectOverrides: [], tools: ['bash'], gate: true, executionTools: true,
    executionMaxBytes: 1024 * 1024, executionGraceMs: 500, executionTimeoutMs: 15_000, instructions: false, replaceTriggerBytes: 4096,
    timeoutMs: 10_000, syncByDefault: false, syncOverrides: [], syncConflicts: 'ask', syncWaitMs: 20_000, ...options(project),
  }
  await ctx.use(ContextModeService, config as never)
  let calls = 0
  const start = async (id: string): Promise<Agent> => {
    const session: Session = await createUnpublishedSession(ctx, { id: brandString<SessionId>(id) })
    const agent: Agent = { ctx, session } as never
    await ctx.serial('agent/created', { agent, source: 'startup' })
    return agent
  }
  return {
    ctx, project, sharedDir, start,
    call: (agent: Agent, name: string, args: Record<string, unknown>) => executeModelToolFixture(ctx, {
      callId: brandString<ToolCallId>(`call-${++calls}`), agent, signal, name, arguments: args,
    }),
    index: async (content: string, source: string, document = false) => {
      await other.call('tool', { directory: project, session: 's-other', name: 'ctx_index', args: { content, source }, callId: 'c', document })
    },
  }
}

describe('sync before a Session', () => {
  it('gives a new Session what another program stored, and sends this Session to it next time', async () => {
    const { index, start, call, ctx, project } = await fixture()
    await index('axolotl notes from another harness', 'theirs')
    const agent = await start('s-1')
    expect(text(await call(agent, 'ctx_search', { queries: ['axolotl'] }))).toContain('axolotl notes')
    await call(agent, 'ctx_index', { content: 'quokka', source: 'mine' })
    await start('s-2')
    const { databases, directories } = await ctx.contextMode.syncOverview(signal)
    expect(databases).toMatchObject([{ deleteBlocked: 'syncing', contents: { sources: 2, worktrees: [{ path: project, sources: 2 }] } }])
    expect(directories).toMatchObject([{ directory: project, enabled: true, conflicts: 0, databaseKey: databases[0]?.key }])
  })

  it.each<[string, (project: string) => SyncOptions]>([
    ['sync is off by default', () => ({})],
    ['the project is switched off', project => ({ syncByDefault: true, syncOverrides: [{ directory: project, enabled: false }] })],
    ['context-mode is off', () => ({ syncByDefault: true, enabledByDefault: false })],
  ])('copies nothing when %s', async (_name, options) => {
    const { index, start, ctx, project } = await fixture(options)
    await index('axolotl', 'theirs')
    await start('s-1')
    const { databases } = await ctx.contextMode.syncOverview(signal)
    expect(databases).toMatchObject([{ contents: { sources: 1 } }])
    await expect(ctx.contextMode.syncNow({ directory: project }, signal)).rejects.toBeDefined()
  })

  it('starts the Session when the shared store cannot be read, and reports why', async () => {
    const { index, start, ctx, sharedDir } = await fixture()
    await index('axolotl', 'theirs')
    const key = (await ctx.contextMode.syncOverview(signal)).databases[0]?.key ?? ''
    expect(key).not.toBe('')
    await rm(join(sharedDir, 'projects', key), { recursive: true })
    await mkdir(join(sharedDir, 'projects', key))
    await writeFile(join(sharedDir, 'projects', key, 'context.db'), 'not a database '.repeat(100))
    await start('s-1')
    const { databases, directories } = await ctx.contextMode.syncOverview(signal)
    expect(databases[0]?.error).toBeTypeOf('string')
    expect(directories).toMatchObject([{ failure: { reason: 'unreadable' } }])
  })
})

/** 首次同步后两侧各自重新索引同一文件。 */
async function conflicting(syncConflicts: 'ask' | 'agent') {
  const setup = await fixture(() => ({ syncByDefault: true, syncConflicts }))
  await setup.index('the axolotl edition', 'notes.md', true)
  const first = await setup.start('s-1')
  const file = join(setup.project, 'notes.md')
  await writeFile(file, 'the quokka edition')
  expect((await setup.call(first, 'ctx_index', { path: file })).isError).toBe(false)
  await setup.index('the wombat edition', 'notes.md', true)
  return { ...setup, agent: await setup.start('s-2') }
}

// 按路径索引需要 macOS，或带 /proc 的 Linux。
describe.skipIf(process.platform === 'win32')('conflicts', () => {
  it('waits for the user by default and tells the model nothing', async () => {
    const { ctx, project, agent } = await conflicting('ask')
    expect(ctx.tools.get('ctx_conflicts')).toBeUndefined()
    const prompt = await ctx.systemPrompt.assemble({ agent, session: agent.session })
    expect(prompt.sections.map(section => section.name)).not.toContain('context-mode-conflicts')
    const [conflict] = await ctx.contextMode.syncConflicts({ directory: project }, signal)
    expect(conflict).toMatchObject({ label: 'notes.md', dsh: { text: 'the quokka edition' }, shared: { text: 'the wombat edition' } })
    const state = await ctx.contextMode.resolveConflicts({ directory: project, resolutions: [{ id: conflict?.id as string, keep: 'shared' }] }, signal)
    expect(state).toMatchObject({ conflicts: 0 })
    expect(await ctx.contextMode.syncConflicts({ directory: project }, signal)).toEqual([])
  })

  it('lets the model list and settle them when the user delegated the choice', async () => {
    const { ctx, project, agent, call } = await conflicting('agent')
    const prompt = await ctx.systemPrompt.assemble({ agent, session: agent.session })
    expect(prompt.sections.find(section => section.name === 'context-mode-conflicts')?.text).toMatchInlineSnapshot('"1 indexed document(s) of this project differ between DSH\'s index and the context-mode index shared with other agents. Settle them with ctx_conflicts before you rely on ctx_search results for those documents. The user has delegated this choice to you."')
    const listed = text(await call(agent, 'ctx_conflicts', {}))
    const id = /^id: (\S+)$/mu.exec(listed)?.[1]
    expect(listed.replace(id as string, '<id>').replaceAll(/indexed="[^"]+"/gu, 'indexed="<time>"')).toMatchInlineSnapshot(`
      "1 conflict(s). Each side starts at the first difference.

      id: <id>
      file: notes.md
      <dsh program="opencode" indexed="<time>" bytes="18">
      the quokka edition
      </dsh>
      <shared program="opencode" indexed="<time>" bytes="18">
      the wombat edition
      </shared>"
    `)
    expect((await call(agent, 'ctx_conflicts', { resolutions: [{ id, keep: 'both' }] })).isError).toBe(true)
    expect(text(await call(agent, 'ctx_conflicts', { resolutions: [{ id, keep: 'dsh' }] }))).toBe('No conflicts.')
    expect(await ctx.contextMode.syncConflicts({ directory: project }, signal)).toEqual([])
  })
})

describe('offer and deletion', () => {
  it('offers synchronization only while context-mode is on, sync is off, and the project has shared records', async () => {
    const { ctx, project, index } = await fixture(() => ({}))
    const offer = () => ctx.contextMode.syncOffer({ directory: project }, signal)
    expect(await offer()).toEqual({ show: false })
    await index('axolotl', 'theirs')
    expect(await offer()).toMatchObject({ show: true })
    await ctx.contextMode.answerSyncOffer({ directory: project }, signal)
    expect(await offer()).toEqual({ show: false })
    const off = await fixture(() => ({ enabledByDefault: false }))
    await off.index('axolotl', 'theirs')
    expect(await off.ctx.contextMode.syncOffer({ directory: off.project }, signal)).toEqual({ show: false })
    const on = await fixture()
    await on.index('axolotl', 'theirs')
    expect(await on.ctx.contextMode.syncOffer({ directory: on.project }, signal)).toMatchObject({ show: false })
  })

  it('deletes a shared database only while no project synchronizes with it', async () => {
    const on = await fixture()
    await on.start('s-1')
    const [active] = (await on.ctx.contextMode.syncOverview(signal)).databases
    await expect(on.ctx.contextMode.deleteSharedDatabase({ key: active?.key as string }, signal))
      .rejects.toMatchObject({ code: 'contextMode/shared-in-use' })
    const off = await fixture(() => ({}))
    await off.index('axolotl', 'theirs')
    const [idle] = (await off.ctx.contextMode.syncOverview(signal)).databases
    expect(idle?.deleteBlocked).toBeUndefined()
    await off.ctx.contextMode.deleteSharedDatabase({ key: idle?.key as string }, signal)
    expect((await off.ctx.contextMode.syncOverview(signal)).databases).toEqual([])
  })

  it('rejects a shared directory that overlaps the DSH store', async () => {
    await expect(fixture(project => ({ sharedDir: join(project, '..') }) as SyncOptions)).rejects.toThrow('sharedDir')
  })
})
