import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SubagentService from '@deepseek-ai/dsh-subagent'
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import TeamService, { TeamError } from '../src/index.ts'
import { TEAM_STOP_HOOK_BLOCK_CAP } from '../src/types.ts'
import { TestSessionQuery } from './test-session-query.ts'

const SIGNAL = new AbortController().signal
const contexts: Context[] = []
const dirs: string[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function setup(script: ConstructorParameters<typeof MockAdapter>[0]) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await mountWorkingDirectoryFixture(ctx)
  const storageRoot = mkdtempSync(join(tmpdir(), 'dsh-team-gates-'))
  dirs.push(storageRoot)
  await ctx.plugin(JsonlSessionPersistence, { root: storageRoot })
  await ctx.plugin(TestSessionQuery)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(SubagentService)
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  await ctx.plugin(TeamService)
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const lead = await createTestAgent(ctx, brandString<SessionId>('team-gates-lead'), {
    provider: 'mock',
    model: 'mock',
  })
  await ctx.agentTeams.setEnabled(lead, true)
  return { ctx, lead, adapter }
}

describe('Phase 4 (#13): blocking TaskCompleted, TeammateIdle, and subagent/before-settle gates', () => {
  it('blocks task completion in agent-team/task-completing until listener allows', async () => {
    const { ctx, lead } = await setup([])
    let allowComplete = false
    const seenTasks: string[] = []
    ctx.on('agent-team/task-completing', async (payload, next) => {
      seenTasks.push(payload.task.subject)
      if (!allowComplete) {
        return { kind: 'block', reason: 'Tests have not passed yet' }
      }
      return next()
    })

    const created = await ctx.agentTeams.createTask(lead, {
      subject: 'Ship feature X',
      description: 'Implement and verify X',
    })
    const claimed = await ctx.agentTeams.updateTask(lead, {
      taskId: created.id,
      expectedRevision: created.revision,
      action: 'claim',
    })

    // First attempt is blocked -> throws TEAM_TASK_COMPLETION_BLOCKED and task remains in_progress
    await expect(ctx.agentTeams.updateTask(lead, {
      taskId: claimed.id,
      expectedRevision: claimed.revision,
      action: 'complete',
    })).rejects.toMatchObject({ code: 'TEAM_TASK_COMPLETION_BLOCKED', message: 'Tests have not passed yet' })
    expect(ctx.agentTeams.getTask(lead, claimed.id).status).toBe('in_progress')

    // Second attempt succeeds once gate allows
    allowComplete = true
    const completed = await ctx.agentTeams.updateTask(lead, {
      taskId: claimed.id,
      expectedRevision: claimed.revision,
      action: 'complete',
    })
    expect(completed.status).toBe('completed')
    expect(seenTasks).toEqual(['Ship feature X', 'Ship feature X'])
  })

  it('bounces an agent with in_progress tasks via agent-team/task-completed and honors TEAM_STOP_HOOK_BLOCK_CAP', async () => {
    // Provide enough responses for TEAM_STOP_HOOK_BLOCK_CAP bounces + final stop
    const responses = Array.from({ length: TEAM_STOP_HOOK_BLOCK_CAP + 2 }, (_, i) => textResponse(`attempt ${i + 1}`))
    const { ctx, lead, adapter } = await setup(responses)

    let blocks = 0
    ctx.on('agent-team/task-completed', async (payload, _next) => {
      blocks += 1
      return { kind: 'block', reason: `Finish task ${payload.tasks[0]?.subject} first (bounce ${payload.bounceCount + 1})` }
    })

    const task = await ctx.agentTeams.createTask(lead, { subject: 'Pending work', description: 'Do it' })
    await ctx.agentTeams.updateTask(lead, { taskId: task.id, expectedRevision: task.revision, action: 'claim' })

    lead.followup(createUserMessage({ content: [{ type: 'text', text: 'start working' }], source: { kind: 'user' } }))
    await lead.whenIdle()

    // Bounced exactly TEAM_STOP_HOOK_BLOCK_CAP times, then stopped cleanly on the next step
    expect(blocks).toBe(TEAM_STOP_HOOK_BLOCK_CAP)
    expect(adapter.requests).toHaveLength(TEAM_STOP_HOOK_BLOCK_CAP + 1)
  })

  it('bounces a teammate via agent-team/teammate-idle and subagent/before-settle before settling', async () => {
    const { ctx, lead } = await setup([
      textResponse('teammate pass 1'),
      textResponse('teammate pass 2 after idle gate'),
      textResponse('teammate pass 3 after settle gate'),
      textResponse('lead final'),
    ])

    const idleEvents: string[] = []
    const settleEvents: number[] = []
    ctx.on('agent-team/teammate-idle', async (payload, next) => {
      idleEvents.push(payload.teammate.id)
      if (idleEvents.length === 1) {
        return { kind: 'block', reason: 'Double check edge cases before going idle' }
      }
      return next()
    })
    ctx.on('subagent/before-settle', async (payload, next) => {
      settleEvents.push(payload.bounceCount)
      if (payload.bounceCount === 0) {
        return { kind: 'block', feedback: 'Add one final verification summary before settling' }
      }
      return next()
    })

    const activation = await ctx.subagents.startActivation({
      provider: 'spawn',
      label: 'worker',
      prompt: [{ type: 'text', text: 'do task' }],
      parent: lead,
      signal: SIGNAL,
      delivery: 'caller',
    })
    const result = await activation.result
    expect(result.stopReason).toBe('completed')
    const finalText = result.output.find(b => b.type === 'text')?.text
    expect(finalText).toBe('teammate pass 3 after settle gate')
    // Teammate hit teammate-idle on turn 1 (blocked -> pass 2), allowed on pass 2,
    // then hit before-settle (bounced -> pass 3), then allowed!
    expect(idleEvents.length).toBeGreaterThanOrEqual(2)
    expect(settleEvents).toEqual([0, 1])
    // Ensure TeamError class is exported properly
    expect(new TeamError('x', 'TEAM_TASK_COMPLETION_BLOCKED').code).toBe('TEAM_TASK_COMPLETION_BLOCKED')
  })
})
