/** The `subagent/before-message` delivery gate over initial tasks, follow-ups, and settlement notices. */

import { expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import * as Control from '@deepseek-ai/dsh-tool-subagent-control'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import SubagentRuntime, { SubagentError } from '../src/index.ts'
import type { SubagentBeforeMessagePayload, SubagentMessageDecision } from '../src/index.ts'
import { mountLocalActivations } from './local-activation.ts'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'

type Gate = (payload: SubagentBeforeMessagePayload) => SubagentMessageDecision | undefined

/** Mount a spawn tree whose `subagent/before-message` listener answers with `gate`, or delegates on undefined. */
async function mountTree(responses: ConstructorParameters<typeof MockAdapter>[0], gate: Gate, control = false) {
  const ctx = new Context()
  await mountLocalActivations(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(Spawn, { providerName: 'spawn' })
  if (control) await ctx.plugin(Control)
  const seen: SubagentBeforeMessagePayload[] = []
  ctx.on('subagent/before-message', (payload, next) => {
    seen.push(payload)
    const decision = gate(payload)
    return decision === undefined ? next() : Promise.resolve(decision)
  })
  const adapter = new MockAdapter(responses)
  ctx.llm.registerAdapter(['mock'], adapter)
  const parent = await createTestAgent(ctx, brandString<SessionId>('parent'), { provider: 'mock', model: 'mock' })
  return { ctx, adapter, parent, seen }
}

function start(ctx: Context, parent: Agent) {
  return ctx.subagents.startActivation({
    provider: 'spawn', label: 'Compute the answer', delivery: 'parent', signal: new AbortController().signal,
    parent, prompt: [{ type: 'text', text: 'ORIGINAL_TASK' }],
  })
}

it('delivers the edited initial task and reports its endpoints', async () => {
  const { ctx, adapter, parent, seen } = await mountTree(
    [textResponse('CHILD_DONE'), textResponse('Parent saw it.')],
    payload => payload.initial ? { kind: 'send', content: [{ type: 'text', text: 'EDITED_TASK' }] } : undefined,
  )
  const activation = await start(ctx, parent)
  try {
    await ctx.subagents.waitForTreeWork(parent)
    await parent.whenIdle()
    const task = JSON.stringify(adapter.requests[0]!.messages)
    expect(task).toContain('EDITED_TASK')
    expect(task).not.toContain('ORIGINAL_TASK')
    expect(seen[0]).toMatchObject({
      kind: 'request', direction: 'main-to-sub', initial: true,
      senderSessionId: parent.id, senderName: 'lead', targetName: 'Compute the answer',
      content: [{ type: 'text', text: 'ORIGINAL_TASK' }],
      subagent: {
        name: 'Compute the answer', label: 'Compute the answer',
        placement: { provider: 'spawn', local: true, creatorName: 'lead', depth: 1 },
      },
    })
    expect(seen[0]!.targetSessionId).toBeUndefined()
    expect(seen[0]!.subagent.id).toBeUndefined()
  } finally {
    await activation.dispose()
  }
})

it('fails the start when the initial task is interrupted', async () => {
  const { ctx, adapter, parent } = await mountTree([], () => ({ kind: 'interrupt' }))
  const failure = await start(ctx, parent).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(SubagentError)
  expect(failure).toMatchObject({ code: 'MESSAGE_INTERRUPTED' })
  expect(adapter.requests).toHaveLength(0)
  expect(ctx.subagents.capacityOf(parent).running).toBe(0)
})

it('delivers an edited settlement notice to the creator', async () => {
  const { ctx, adapter, parent, seen } = await mountTree(
    [textResponse('CHILD_RESULT'), textResponse('Parent saw it.')],
    payload => payload.kind === 'response' ? { kind: 'send', content: [{ type: 'text', text: 'EDITED_NOTICE' }] } : undefined,
  )
  const activation = await start(ctx, parent)
  try {
    await activation.result
    await vi.waitFor(() => { expect(adapter.requests).toHaveLength(2) })
    await parent.whenIdle()
    const notices = JSON.stringify(adapter.requests[1]!.messages.filter(message => message.role === 'user'))
    expect(notices).toContain('EDITED_NOTICE')
    expect(notices).not.toContain('CHILD_RESULT')
    const response = seen.find(payload => payload.kind === 'response')
    expect(response).toMatchObject({
      direction: 'sub-to-main', initial: false, senderSessionId: activation.childId,
      targetSessionId: parent.id, targetName: 'lead',
      subagent: {
        id: activation.childId, label: 'Compute the answer', stopReason: 'completed',
        placement: { provider: 'spawn', local: true, creatorName: 'lead', depth: 1 },
      },
    })
    expect(JSON.stringify(response!.content)).toContain('CHILD_RESULT')
  } finally {
    await activation.dispose()
  }
})

it('drops an interrupted settlement notice', async () => {
  let gated!: () => void
  const responseGated = new Promise<void>((resolve) => { gated = resolve })
  const { ctx, adapter, parent } = await mountTree(
    [textResponse('CHILD_RESULT')],
    (payload) => {
      if (payload.kind !== 'response') return undefined
      gated()
      return { kind: 'interrupt' }
    },
  )
  const activation = await start(ctx, parent)
  try {
    await activation.result
    await responseGated
    await parent.whenIdle()
    expect(adapter.requests).toHaveLength(1)
  } finally {
    await activation.dispose()
  }
})

it('classifies a child message to its creator as sub-to-main and fails an interrupted one', async () => {
  const { ctx, adapter, parent, seen } = await mountTree(
    [
      toolCallResponse('call-1', 'send_message', { agent: 'lead', message: 'PROGRESS' }),
      textResponse('CHILD_DONE'),
      textResponse('Parent saw it.'),
    ],
    payload => payload.kind === 'request' && !payload.initial ? { kind: 'interrupt' } : undefined,
    true,
  )
  const activation = await start(ctx, parent)
  try {
    await activation.result
    const request = seen.find(payload => payload.kind === 'request' && !payload.initial)
    expect(request).toMatchObject({
      direction: 'sub-to-main', senderSessionId: activation.childId, targetSessionId: parent.id, targetName: 'lead',
      content: [{ type: 'text', text: 'PROGRESS' }],
      subagent: { id: activation.childId, label: 'Compute the answer', placement: { creatorName: 'lead', depth: 1 } },
    })
    expect(request!.subagent.stopReason).toBeUndefined()
    const toolResult = JSON.stringify(adapter.requests[1]!.messages.at(-1))
    expect(toolResult).toContain('interrupted before delivery')
  } finally {
    await activation.dispose()
  }
})
