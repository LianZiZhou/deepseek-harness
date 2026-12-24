/** Subagents that stop with one Host and continue in the next one, below the parent that waits for their result. */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SubagentRunEndInfo } from '@deepseek-ai/dsh-subagent'
import { expect, it, vi } from 'vitest'
import { textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import {
  boot, HELD, installation, NOTHING, PARKED, parkAndStop, say, SESSION, settledAgent, storedRecords, toolStep, turnCount,
  turnEnds, type Host,
} from './update-host.ts'

const SUBAGENTS = { subagents: true }

/** Texts of the messages a Session received, in order. */
function received(agent: Agent): string[] {
  return agent.session.snapshotEvents().flatMap(event => event.type === 'user/message' && event.data.source.kind !== 'runtime-context'
    ? [event.data.content.map(block => block.type === 'text' ? block.text : block.type).join('\n')]
    : [])
}

/** Start a subagent that calls `work`, and hold it after that call. The root is idle and waits for the result. */
async function holdSubagent(host: Host): Promise<{ root: Agent; child: Agent }> {
  const root = await host.create()
  const child = await host.delegate(root, 'Investigate')
  const call = await host.waitForCall(0)
  expect(await host.control('hold')).toEqual({ ...NOTHING, agents: 1 })
  call.resolve(undefined)
  await host.waitForActivity(HELD)
  return { root, child }
}

it('continues a parked subagent below its root and reports the result to it', async () => {
  const installed = await installation()
  const first = await boot(installed, [toolStep()], SUBAGENTS)
  const ended: SubagentRunEndInfo[] = []
  first.ctx.on('subagent/end', (info) => { ended.push(info) })
  const { root, child } = await holdSubagent(first)
  await parkAndStop(first)
  // The root learns nothing about a stop that is not the end of the work.
  expect(received(root)).toEqual([])
  expect(ended).toEqual([])
  expect(turnEnds(child)).toEqual([PARKED])

  const second = await boot(installed, [textResponse('Found it.'), textResponse('Thanks.')], SUBAGENTS)
  await second.control('resume')
  await vi.waitFor(() => { expect(second.adapter.requests).toHaveLength(2) })
  const parent = await settledAgent(second)
  expect(second.calls).toHaveLength(0)
  expect(received(parent)).toEqual([expect.stringMatching(/finished[\s\S]*Found it\./)])
  expect(turnEnds(parent)).toEqual(['completed'])
  expect(second.ctx.agents.get(child.id)).toBeUndefined()
  expect(await storedRecords(installed)).not.toContain(child.id)
  expect(await second.control('inspect')).toEqual(NOTHING)
})

it('continues a nested tree and its waiting root', async () => {
  const installed = await installation()
  const first = await boot(installed, [
    toolCallResponse('wait-1', 'wait_agent', { timeout_ms: 3_600_000 }),
    toolCallResponse('call-1', 'work', {}), toolCallResponse('call-2', 'work', {}),
  ], SUBAGENTS)
  const root = await first.create()
  root.followup(say('Delegate'))
  await vi.waitFor(() => { expect(first.adapter.requests).toHaveLength(1) })
  const child = await first.delegate(root, 'Outer')
  const outer = await first.waitForCall(0)
  const nested = await first.delegate(child, 'Inner')
  const inner = await first.waitForCall(1)
  // The hold ends the root's wait, which could otherwise last an hour.
  await first.control('hold')
  outer.resolve(undefined)
  inner.resolve(undefined)
  await first.waitForActivity({ ...NOTHING, agents: 3, held: 3 })
  await parkAndStop(first)

  const second = await boot(installed, [
    ...Array.from({ length: 6 }, (_, index) => textResponse(`Answer ${index}.`)),
  ], SUBAGENTS)
  await second.control('resume')
  await vi.waitFor(async () => {
    expect(second.ctx.agents.list().map(agent => agent.id)).toEqual([SESSION])
    expect(await second.control('inspect')).toEqual(NOTHING)
  })
  const parent = second.ctx.agents.get(SESSION)!
  expect(received(parent).filter(text => text.includes('finished'))).toHaveLength(1)
  expect(await storedRecords(installed)).not.toMatch(new RegExp(`${child.id}|${nested.id}`))
})

it('returns the queue of an interrupted subagent without starting it', async () => {
  const installed = await installation()
  const first = await boot(installed, ['hang'], SUBAGENTS)
  const root = await first.create()
  const child = await first.delegate(root, 'Investigate')
  await vi.waitFor(() => { expect(first.adapter.requests).toHaveLength(1) })
  child.followup(say('Later'))
  first.ctx.subagents.interrupt(child.id, { kind: 'user' })
  await child.whenIdle()
  expect(await first.control('hold')).toEqual(HELD)
  await parkAndStop(first)

  const second = await boot(installed, [], SUBAGENTS)
  expect(await second.control('resume')).toEqual({ ...NOTHING, agents: 1 })
  const restored = second.ctx.agents.get(child.id)!
  expect(restored.status).toBe('idle')
  expect(restored.inbox.nextTurn.map(message => message.content)).toEqual([[{ type: 'text', text: 'Later' }]])
  expect(turnCount(restored)).toBe(1)
})

it('tells the parent when a parked subagent cannot be restored', async () => {
  const installed = await installation()
  const first = await boot(installed, [toolStep()], SUBAGENTS)
  const { child } = await holdSubagent(first)
  await parkAndStop(first)

  const second = await boot(installed, [textResponse('I will do it myself.')], SUBAGENTS)
  const open = second.ctx.sessionPersistence.open.bind(second.ctx.sessionPersistence)
  vi.spyOn(second.ctx.sessionPersistence, 'open').mockImplementation(async (id, options) => {
    if (id === child.id) throw new Error('unreadable log')
    return open(id, options)
  })
  await second.control('resume')
  const parent = await settledAgent(second)
  expect(received(parent)).toEqual([expect.stringMatching(/failed before it finished[\s\S]*could not be restored/)])
  expect(turnEnds(parent)).toEqual(['completed'])
  expect(await storedRecords(installed)).not.toContain(child.id)
})

it('continues parked subagents in the same Host when the restart does not happen', async () => {
  const host = await boot(await installation(), [toolStep(), textResponse('Found it.'), textResponse('Thanks.')], SUBAGENTS)
  const { root, child } = await holdSubagent(host)
  await host.control('lock')
  await host.control('park')
  // A parked subagent has no work left in this process, and still belongs to its parent.
  expect(child.status).toBe('idle')
  expect(host.ctx.agents.get(child.id)).toBe(child)
  await host.control('unlock')
  await host.control('resume')
  await vi.waitFor(() => { expect(turnEnds(root)).toEqual(['completed']) })
  expect(turnEnds(child)).toEqual([PARKED, 'completed'])
  expect(received(root)).toEqual([expect.stringMatching(/finished[\s\S]*Found it\./)])
})

it('lets a subagent run on when the code that started it awaits the result', async () => {
  const host = await boot(await installation(), [toolStep(), textResponse('Child result.')], SUBAGENTS)
  const root = await host.create()
  const activation = await host.ctx.subagents.startActivation({
    provider: 'spawn', label: 'Investigate', prompt: [{ type: 'text', text: 'Investigate' }], parent: root,
    signal: new AbortController().signal, delivery: 'caller',
  })
  const call = await host.waitForCall(0)
  expect(await host.control('hold')).toEqual({ ...NOTHING, agents: 1 })
  call.resolve(undefined)
  expect((await activation.result).output).toEqual([{ type: 'text', text: 'Child result.' }])
  expect(await host.control('inspect')).toEqual(NOTHING)
})
