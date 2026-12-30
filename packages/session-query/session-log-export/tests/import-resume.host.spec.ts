/** An exported conversation resumes after import through the production agent loop with its history as model context. */
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { importSessionLogArchive } from '../src/importer.ts'
import { archive, turn, userMessage } from './import-fixture.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const waitForIdle = (ctx: Context, agent: Agent): Promise<void> => new Promise((resolve) => {
  const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
    if (subject === agent && status === 'idle') { dispose(); resolve() }
  })
})

it('continues an imported conversation with its history and without running input the exporter left queued', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-log-import-resume-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const ctx = new Context()
  cleanups.push(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(JsonlPersistence, { root: join(root, 'sessions'), compression: 'none' })
  await mountAgentLoopTestHarness(ctx)
  const adapter = new MockAdapter([textResponse('You are welcome.')])
  ctx.llm.registerAdapter(['mock'], adapter)
  const path = join(root, 'workspace')
  await mkdir(path)

  const { sessionId } = await importSessionLogArchive({
    sessionData: ctx.sessionData, sessions: ctx.sessions, persistence: ctx.sessionPersistence, attachments: {} as never,
    projectionCache: undefined, permission: { sandbox: 'workspace-write', approval: 'ask' }, agentPresets: undefined,
    createId: () => randomUUID() as SessionId, warn: (message) => { throw new Error(message) },
  }, archive([
    ...turn(1, 'Find a bus route'),
    { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [userMessage('claimed input', 'q1'), userMessage('queued input', 'q2')] } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
  ]), 1_000_000, { path, environmentId: 'environment', attachSession: () => Promise.resolve() }, new AbortController().signal)

  const handle = await ctx.agents.resume({ resumeSessionId: sessionId as SessionId, agentOptions: { provider: 'mock', model: 'mock' } })
  cleanups.push(async () => { await handle.dispose() })
  handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Thanks' }], source: { kind: 'user' } }))
  await waitForIdle(ctx, handle.agent)

  expect(adapter.requests).toHaveLength(1)
  const said = adapter.requests[0]!.messages
    .filter(message => message.role === 'assistant' || (message.role === 'user' && message.source?.kind === 'user'))
    .map(message => message.content.map(block => block.type === 'text' ? block.text : block.type).join())
  expect(said).toEqual(['Find a bus route', 'answer to Find a bus route', 'Thanks'])
  expect(JSON.stringify(adapter.requests[0]!.messages)).toContain(path)
})
