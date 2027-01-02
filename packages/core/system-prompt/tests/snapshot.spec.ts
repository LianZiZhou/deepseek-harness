import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session-store'
import { CompactionId } from '@deepseek-ai/dsh-compaction'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function createTestSession(ctx: Context, id: SessionId, seed?: readonly ReturnType<Session['snapshotEvents']>[number][]): Promise<Session> {
  return createUnpublishedSession(ctx, { id, ...seed === undefined ? {} : { seed } })
}

function admit(session: Session, updates: ReturnType<Awaited<ReturnType<SystemPrompt['assemble']>>['systemUpdates']>): number {
  for (const { message, intent } of updates) {
    session.append('system/message', { turn: 1, step: 1, message }, intent)
  }
  return updates.length
}

describe('system-prompt snapshot freezing (#18)', () => {
  it('freezes the first committed system prompt across later steps when enabled via config', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt, { includeHarnessIdentity: false, snapshot: true })

    let dynamicText = 'initial rule v1'
    ctx.systemPrompt.section({ name: 'dynamic', order: 10, text: () => dynamicText })

    const session = await createTestSession(ctx, SessionId('snap-config'))
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })

    const first = await ctx.systemPrompt.assemble({ session })
    expect(admit(session, first.systemUpdates(false))).toBe(1)

    dynamicText = 'mutated rule v2'
    const second = await ctx.systemPrompt.assemble({ session })
    expect(admit(session, second.systemUpdates(false))).toBe(0)
    expect(session.surface.systemNodes).toHaveLength(1)
  })

  it('allows per-assembly snapshot override and preserves frozen prompt across resume', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt, { includeHarnessIdentity: false, snapshot: false })

    let dynamicText = 'session rule v1'
    ctx.systemPrompt.section({ name: 'dynamic', order: 10, text: () => dynamicText })

    const original = await createTestSession(ctx, SessionId('snap-original'))
    original.append('turn/start', { turn: 1 })
    original.append('step/start', { turn: 1, step: 1 })

    const first = await ctx.systemPrompt.assemble({ session: original, snapshot: true })
    expect(admit(original, first.systemUpdates(false))).toBe(1)

    // Simulate resume in a fresh session seeded with the committed log and mutated section text.
    dynamicText = 'resumed rule v2'
    const resumed = await createTestSession(ctx, SessionId('snap-resumed'), original.snapshotEvents())
    const afterResume = await ctx.systemPrompt.assemble({ session: resumed, snapshot: true })
    expect(afterResume.systemUpdates(false)).toHaveLength(0)

    // Without snapshot enabled, the mutated section is admitted normally.
    const unfrozen = await ctx.systemPrompt.assemble({ session: resumed, snapshot: false })
    expect(unfrozen.systemUpdates(false)).toHaveLength(1)
  })

  it('invalidates the frozen snapshot after compaction/summary and re-freezes the rebuilt prompt', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt, { includeHarnessIdentity: false, snapshot: true })

    let dynamicText = 'pre-compact rule'
    ctx.systemPrompt.section({ name: 'dynamic', order: 10, text: () => dynamicText })

    const session = await createTestSession(ctx, SessionId('snap-compact'))
    session.append('turn/start', { turn: 1 })
    const stepSeq = session.append('step/start', { turn: 1, step: 1 }).seq

    const first = await ctx.systemPrompt.assemble({ session })
    expect(admit(session, first.systemUpdates(false))).toBe(1)

    dynamicText = 'post-compact rule'
    session.append('compaction/summary', {
      compactionId: CompactionId('cmp-1'),
      summary: [{ type: 'text', text: 'summary' }],
      shadowedRange: { start: stepSeq, end: stepSeq },
      shadowedSeqs: [stepSeq],
      shadowedTokenCount: 100,
      provider: 'mock',
      model: 'mock',
    })

    const rebuilt = await ctx.systemPrompt.assemble({ session })
    const rebuiltUpdates = rebuilt.systemUpdates(false)
    expect(rebuiltUpdates).toHaveLength(1)
    expect(admit(session, rebuiltUpdates)).toBe(1)

    // Re-frozen after rebuild: subsequent mutations do not emit another system/message.
    dynamicText = 'post-compact mutated again'
    const frozenAgain = await ctx.systemPrompt.assemble({ session })
    expect(frozenAgain.systemUpdates(false)).toHaveLength(0)
  })

  it('refreshes once on invalidateSnapshot(session) and re-freezes afterward', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt, { includeHarnessIdentity: false, snapshot: true })

    let dynamicText = 'v1'
    ctx.systemPrompt.section({ name: 'dynamic', order: 10, text: () => dynamicText })

    const session = await createTestSession(ctx, SessionId('snap-invalidate'))
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })

    const first = await ctx.systemPrompt.assemble({ session })
    expect(admit(session, first.systemUpdates(false))).toBe(1)

    // Invalidate when unchanged: consumes the render point without emitting writes.
    ctx.systemPrompt.invalidateSnapshot(session)
    const unchanged = await ctx.systemPrompt.assemble({ session })
    expect(unchanged.systemUpdates(false)).toHaveLength(0)

    // Subsequent change remains frozen because the render point was consumed.
    dynamicText = 'v2'
    const stillFrozen = await ctx.systemPrompt.assemble({ session })
    expect(stillFrozen.systemUpdates(false)).toHaveLength(0)

    // Explicit invalidation now admits v2, then freezes v3.
    ctx.systemPrompt.invalidateSnapshot(session)
    const refreshed = await ctx.systemPrompt.assemble({ session })
    expect(admit(session, refreshed.systemUpdates(false))).toBe(1)

    dynamicText = 'v3'
    const refrozen = await ctx.systemPrompt.assemble({ session })
    expect(refrozen.systemUpdates(false)).toHaveLength(0)
  })

  it('appends changes to live sections while the other sections stay frozen', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt, { includeHarnessIdentity: false, snapshot: true })

    let frozen = 'persona v1'
    let declared = 'tool a'
    let policy = ''
    ctx.systemPrompt.section({ name: 'persona', order: 10, text: () => frozen })
    const retire = ctx.systemPrompt.section({ name: 'declared', order: 20, live: true, retirement: 'no tools', text: () => declared })
    ctx.systemPrompt.section({ name: 'policy', order: 30, live: true, text: () => policy })

    const session = await createTestSession(ctx, SessionId('snap-live'))
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    const step = async (): Promise<string[]> => {
      const updates = (await ctx.systemPrompt.assemble({ session })).systemUpdates(false)
      admit(session, updates)
      for (const { intent } of updates) expect(intent).toEqual({ surfaceOp: 'append' })
      return updates.flatMap(({ message }) => message.content.map(block => block.type === 'text' ? block.text : ''))
    }
    expect(await step()).toEqual(['persona v1', 'tool a'])

    frozen = 'persona v2'
    declared = 'tool a\ntool b'
    expect(await step()).toEqual([expect.stringContaining('added at the end of the earlier instructions from declared'), 'tool b'])
    expect(await step()).toEqual([])

    policy = 'plan first'
    expect(await step()).toEqual(['plan first'])

    retire()
    expect(await step()).toEqual(['no tools'])
  })

  it('releases a complete prompt only when one of its live sections changes', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.use(MemorySessionDataService)
    await ctx.use(SessionProjectionRegistry)
    await ctx.use(SystemPrompt, { includeHarnessIdentity: false, snapshot: true })

    let frozen = 'persona v1'
    let declared = 'tool a'
    ctx.systemPrompt.section({ name: 'persona', order: 10, text: () => frozen })
    ctx.systemPrompt.section({ name: 'declared', order: 20, live: true, text: () => declared })
    ctx.systemPrompt.finalize(assembly => ({ ...assembly, sections: assembly.sections.map(section => ({ ...section })) }))

    const session = await createTestSession(ctx, SessionId('snap-live-complete'))
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    expect(admit(session, (await ctx.systemPrompt.assemble({ session })).systemUpdates(false))).toBe(1)

    frozen = 'persona v1\npersona v2'
    expect((await ctx.systemPrompt.assemble({ session })).systemUpdates(false)).toEqual([])

    declared = 'tool a\ntool b'
    const [update] = (await ctx.systemPrompt.assemble({ session })).systemUpdates(false)
    expect(update?.message.content).toContainEqual({ type: 'text', text: 'tool b' })
    expect(update?.message.content).toContainEqual({ type: 'text', text: 'persona v2' })
  })
})
