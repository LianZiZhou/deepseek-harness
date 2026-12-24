/**
 * Host fixture for update tests with the production agent loop, Session controller, JSONL persistence and JSON storage.
 * Only the model is scripted. A restart is modelled by disposing one Host context and booting another over the same
 * directories.
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentCancelCause } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import TerminalController from '@deepseek-ai/dsh-api-terminal-controller'
import LocalBashExecutor from '@deepseek-ai/dsh-bash-local'
import { brandString } from '@deepseek-ai/dsh-brand'
import GoalService from '@deepseek-ai/dsh-goal'
import * as GoalRoundDriver from '@deepseek-ai/dsh-goal-round-driver'
import type { JobStatus } from '@deepseek-ai/dsh-jobs'
import { LocalJobRegistry } from '@deepseek-ai/dsh-jobs-local'
import { createUserMessage, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { SessionId, TurnEndCancelCause, UserMessage } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as ShellEnv from '@deepseek-ai/dsh-shell-env'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import * as SubagentControl from '@deepseek-ai/dsh-tool-subagent-control'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { expect, onTestFinished, vi } from 'vitest'
import { createSessionTestController } from '../../../packages/api/session-controller/tests/test-remote.ts'
import { MockAdapter, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../../packages/subagent/subagent/tests/working-directory-fixture.ts'
import { AdoptedWork } from '../src/kept-work/adopted-work.ts'
import type { KeeperLinks } from '../src/kept-work/keeper-links.ts'
import { parkedSessionsDomain } from '../src/parked-sessions.ts'
import type { DesktopHostActivity } from '../src/types.ts'
import { installDesktopUpdateTaskControl, type DesktopUpdateTaskControlOptions } from '../src/update-tasks.ts'

export const SESSION = brandString<SessionId>('carried-session')
const MODEL = { provider: 'mock', model: 'mock' }
export const NOTHING: DesktopHostActivity = { agents: 0, held: 0, tasks: 0, terminals: false, ending: { tasks: 0, terminals: false } }
export const PARKED: AgentCancelCause = { kind: 'hook', reason: 'desktop-update/parked' }
export const HELD: DesktopHostActivity = { ...NOTHING, agents: 1, held: 1 }

export type Script = ConstructorParameters<typeof MockAdapter>[0]

/** Directory shared by the consecutive Hosts of one test. */
export async function installation(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-update-safe-point-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'workspace'))
  return root
}

/**
 * One Host run. `work` is a tool whose calls wait until the test lets them finish. `processes` replaces the scripted
 * job list with the production job registry, bash tool and terminal controller, and `links` connects the Host to
 * earlier ones.
 */
export async function boot(root: string, script: Script, options: DesktopUpdateTaskControlOptions & {
  goals?: boolean
  subagents?: boolean
  processes?: boolean
  links?: KeeperLinks
} = {}) {
  const ctx = new Context()
  const stop = async (): Promise<void> => { await ctx.fiber.dispose() }
  onTestFinished(stop)
  const cwd = join(root, 'workspace')
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(JsonlPersistence, { root: join(root, 'sessions'), compression: 'none' })
  if (options.goals === true) {
    await ctx.plugin(GoalService)
    await ctx.plugin(GoalRoundDriver)
  }
  await mountAgentLoopTestHarness(ctx)
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  await createSessionTestController(ctx, { cwd, defaultModelSelection: () => MODEL })
  if (options.subagents === true) {
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
    await ctx.plugin(SubagentControl)
  }
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(root, 'storage') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  const jobs: { id: string; status: JobStatus }[] = []
  if (options.processes === true) {
    if (options.subagents !== true) await mountWorkingDirectoryFixture(ctx)
    ctx.provide('sandboxPolicy', { defaultMode: 'danger-full-access', resolve: () => ({ mode: 'danger-full-access', workspaceRoot: cwd }) } as never)
    await ctx.plugin(LocalJobRegistry)
    await ctx.plugin(ToolJobs)
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(ShellEnv)
    await ctx.plugin(LocalBashExecutor, { graceMs: 200 })
    await ctx.plugin(ToolBash)
    await ctx.plugin(TerminalController, {
      shell: { path: '/bin/bash', name: 'bash', args: ['--noprofile', '--norc', '-i'] }, shellCandidates: [], maxTerminals: 8,
      maxAgentTerminals: 4, maxCols: 500, maxRows: 200, scrollback: 1_000, maxBufferedBytes: 2_097_152, maxInputBytes: 65_536,
      disposeGraceMs: 200, unattendedTimeoutMs: 0, activityPollIntervalMs: 30_000, cleanupRetryMs: 60_000,
    })
  } else {
    ctx.provide('jobs', { list: () => jobs, hasForegroundWaiter: () => false, canHandOver: () => false } as never)
  }
  const calls: PromiseWithResolvers<undefined>[] = []
  ctx.tools.register(defineTool({
    name: 'work', description: 'Do one piece of work.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => {
      const call = Promise.withResolvers<undefined>()
      calls.push(call)
      await call.promise
      return `work ${calls.length} finished`
    },
  }))
  const adopted = options.links === undefined ? undefined : new AdoptedWork(ctx, options.links)
  await adopted?.connect()
  const control = installDesktopUpdateTaskControl(ctx, { ...options, ...adopted === undefined ? {} : { adopted } })
  const create = async (sessionId = SESSION, origin?: 'subagent'): Promise<Agent> => (await ctx.agents.create({
    sessionId, agentOptions: MODEL,
    meta: { cwd, ...origin === undefined ? {} : { origin, parentSession: SESSION, delegationDepth: 1 } },
  })).agent
  /** Start a local subagent whose result is reported to `parent`, as the delegation tool does. */
  const delegate = async (parent: Agent, prompt: string): Promise<Agent> => {
    const { childId } = await ctx.subagents.startActivation({
      provider: 'spawn', delivery: 'parent', label: prompt, prompt: [{ type: 'text', text: prompt }], parent, signal: new AbortController().signal,
    })
    return ctx.agents.get(childId)!
  }
  const waitForCall = async (index: number): Promise<PromiseWithResolvers<undefined>> => {
    await vi.waitFor(() => { expect(calls.length).toBeGreaterThan(index) })
    return calls[index]!
  }
  const waitForActivity = async (expected: DesktopHostActivity): Promise<void> => {
    await vi.waitFor(async () => { expect(await control('inspect')).toEqual(expected) })
  }
  return { ctx, adapter, adopted, jobs, calls, control, create, delegate, stop, waitForCall, waitForActivity }
}

export type Host = Awaited<ReturnType<typeof boot>>

export const say = (text: string): UserMessage => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

/** The conversation a request carries, without identities and timestamps that differ between runs. */
export function conversation(request: GenerateOptions | undefined): unknown[] {
  return (request?.messages ?? []).map(message => ({ role: message.role, content: message.content }))
}

/** Reasons of every ended turn, with the cause of each cancellation. */
export function turnEnds(agent: Agent): (string | TurnEndCancelCause)[] {
  return agent.session.snapshotEvents().filter(event => event.type === 'turn/end')
    .map(({ data: { reason } }) => reason.kind === 'aborted' ? reason.reason : reason.kind)
}

export function turnCount(agent: Agent): number {
  return agent.session.snapshotEvents().filter(event => event.type === 'turn/start').length
}

/** Start a turn whose first step calls `work`, and let that step end while the gate is closed. */
export async function holdAfterTool(host: Host, agent: Agent): Promise<void> {
  agent.followup(say('Prepare the release'))
  const call = await host.waitForCall(0)
  // The step in progress runs to its end first.
  expect(await host.control('hold')).toEqual({ ...NOTHING, agents: 1 })
  call.resolve(undefined)
  await host.waitForActivity(HELD)
}

/** Lock, park and stop one Host. */
export async function parkAndStop(host: Host): Promise<void> {
  await host.control('lock')
  await host.control('park')
  await host.stop()
}

/** The records a stopped Host left in storage. */
export async function storedRecords(root: string): Promise<string> {
  const file = join(root, 'storage', `${parkedSessionsDomain.name}.json`)
  return existsSync(file) ? readFile(file, 'utf8') : ''
}

/** The Agent that serves a Session after `resume`, once it has no work left. */
export async function settledAgent(host: Host, sessionId = SESSION): Promise<Agent> {
  const agent = await vi.waitFor(() => {
    const live = host.ctx.agents.get(sessionId)
    expect(live).toBeDefined()
    return live!
  })
  await agent.whenIdle()
  return agent
}

export const toolStep = (): Script[number] => toolCallResponse('call-1', 'work', {})
