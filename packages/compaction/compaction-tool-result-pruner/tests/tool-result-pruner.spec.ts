import { imageOffloadProjection } from '@deepseek-ai/dsh-compaction-image-offload/projection'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { MemorySessionDataService, createUnpublishedSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { type ToolCallId , createMessage, createToolResultMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import {
  type SessionId,
  SessionSeq,
} from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session-store'
import type { SurfaceEvent } from '@deepseek-ai/dsh-session'
import { SpillStore } from '@deepseek-ai/dsh-spill'
import type { SaveTextSpill, SpillLocator, SpillRef } from '@deepseek-ai/dsh-spill'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import ToolResultPruner, {
  codePointLength,
  DEFAULTS,
  PRUNE_MARKER,
  resolveConfig,
} from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import type { PruneOptions, ToolResultPruneConfig } from '@deepseek-ai/dsh-compaction-tool-result-pruner'

const MODEL = 'test-model'
const SMALL: ToolResultPruneConfig = {
  thresholdChars: 50,
  headChars: 4,
  tailChars: 3,
  keepRecentResults: 0,
}

/** Per-use service Context with an explicit in-memory provider for independent fixtures. */
function serviceContext(): Context {
  const ctx = new Context()
  // Service constructors self-register, so `ctx.tokenMeter` resolves for the
  // shadow-price pricing without a full plugin boot.
  new MemorySessionDataService(ctx)
  new SessionProjectionRegistry(ctx)
  void new TokenMeter(ctx)
  return ctx
}

function service(config: ToolResultPruneConfig = SMALL, ctx: Context = serviceContext()): ToolResultPruner {
  return new ToolResultPruner(ctx, config)
}

/** Pricing oracle mirroring the service's estimator for expectations. */
const METER_CTX = new Context()
new PersistedSessionDataService(METER_CTX)
new SessionProjectionRegistry(METER_CTX)
const METER = new TokenMeter(METER_CTX)

function appendToolStep(
  session: Session,
  turn: number,
  call: string,
  content: ContentBlock[],
  extra: Record<string, unknown> = {},
): number {
  const callId = brandString<ToolCallId>(call)
  session.append('turn/start', {
    turn,
  })
  session.append('step/start', { turn, step: 1 })
  session.append('assistant/message', {
    stream: [],
    turn,
    step: 1,
    message: createMessage({
      role: 'assistant',
      content: [{ type: 'tool-call', id: callId, name: 'bash', arguments: '{}' }],
      source: {
        kind: 'model',
        ...{ provider: MODEL, model: MODEL },
      },
    }),
  }, { surfaceOp: 'append' })
  session.append('tool/call', { turn, step: 1, callId, name: 'bash', arguments: '{}' })
  const result = session.append('tool/result', {
    turn,
    step: 1,
    message: createToolResultMessage({ callId, content, isError: extra['error'] !== undefined }),
    ...extra,
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn, step: 1 })
  session.append('turn/end', { turn, reason: { kind: 'completed' } })
  return result.seq
}

/** Opens a turn whose first answer follows every tool result so far. */
function readResults(session: Session, turn: number): void {
  session.append('turn/start', { turn })
  session.append('step/start', { turn, step: 1 })
  session.append('assistant/message', {
    stream: [],
    turn,
    step: 1,
    message: createMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'read' }],
      source: { kind: 'model', provider: MODEL, model: MODEL },
    }),
  }, { surfaceOp: 'append' })
}

/** Keeps saved texts in memory and fails while `down`. */
class MemorySpillStore extends SpillStore {
  readonly saves: SaveTextSpill[] = []
  down = false

  async saveText(input: SaveTextSpill): Promise<SpillRef> {
    if (this.down) throw new Error('disk full')
    this.saves.push(input)
    return {
      locator: brandString<SpillLocator>(`/spill/${this.saves.length}.txt`),
      bytes: input.content.length,
      retrievalHint: 'Read it.',
    }
  }
}

function resultTexts(session: Session): string[] {
  return session.deriveMessages().flatMap(message => (
    message.role === 'tool' && message.content[0]?.type === 'text' ? [message.content[0].text] : []
  ))
}

describe('tool-result pruning configuration', () => {
  it('preserves a logged image offload when pruning the same result later', async () => {
    const ctx = serviceContext()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('prune-offloaded'), projections: [imageOffloadProjection] })
    const seq = appendToolStep(session, 1, 'shot', [
      { type: 'text', text: 'x'.repeat(200) },
      { type: 'image', attachment: {
        attachmentId: `sha256:${'a'.repeat(64)}` as never, mediaType: 'image/png', bytes: 1, width: 1, height: 1,
      } },
    ])
    session.append('image/offload', { targets: [{ seq: SessionSeq(seq), imageIndexes: [0] }] })
    readResults(session, 2)
    const pruned = await service().pruneSession(session)
    expect(pruned.pruned).toHaveLength(1)
    const replacement = session.snapshotEvents().at(-1)!
    expect(replacement.type).toBe('tool/result')
    expect(JSON.stringify(session.deriveEventMessage(replacement))).toContain('"offloaded":true')
    expect(JSON.stringify((await createUnpublishedSession(ctx, { id: brandString<SessionId>('restored-offloaded'), seed: session.snapshotEvents(), projections: [imageOffloadProjection] })).deriveMessages())).toContain('"offloaded":true')
    expect(JSON.stringify(session.eventAt(SessionSeq(seq)))).not.toContain('offloaded')
  })

  it('resolves detached immutable defaults and partial overrides', () => {
    const raw = { thresholdChars: 100, headChars: 20, tailChars: 10 }
    const resolved = resolveConfig(raw)
    raw.headChars = 1
    expect(resolved).toEqual({ thresholdChars: 100, headChars: 20, tailChars: 10, keepRecentResults: 12 })
    expect(Object.isFrozen(resolved)).toBe(true)
    expect(DEFAULTS).toEqual({ thresholdChars: 8192, headChars: 4096, tailChars: 1024, keepRecentResults: 12 })
    expect(Object.isFrozen(DEFAULTS)).toBe(true)
  })

  it('loads a configuration that still names the removed wireCut, and warns when it was on', () => {
    const warned = (wireCut: boolean): string[] => {
      const ctx = serviceContext()
      const warnings: string[] = []
      ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
      // oxlint-disable-next-line typescript/no-deprecated -- Covers configurations that still name the retired setting.
      expect(service({ wireCut }, ctx).config).toEqual(DEFAULTS)
      return warnings
    }

    expect(warned(false)).toEqual([])
    expect(warned(true)).toEqual([expect.stringContaining('`wireCut` was removed and has no effect')])
  })

  it('rejects stale keys, invalid scalars, and an output budget above threshold', () => {
    const bad = [
      [{ thresholdChars: 0 }, /thresholdChars .* positive integer/],
      [{ headChars: -1 }, /headChars .* non-negative integer/],
      [{ tailChars: 1.5 }, /tailChars .* non-negative integer/],
      [{ keepRecentResults: -1 }, /keepRecentResults .* non-negative integer/],
      [{ thresholdChars: 50, headChars: 20, tailChars: 20 }, /headChars \+ marker \+ tailChars/],
      [{ threshold: 10 }, /unknown key "threshold"/],
    ] as Array<[unknown, RegExp]>
    for (const [config, pattern] of bad) {
      expect(() => resolveConfig(config as ToolResultPruneConfig)).toThrow(pattern)
    }
  })
})

describe('ToolResultPruner content transform', () => {
  it('measures text code points only and skips content within threshold', () => {
    const prune = service()
    const blocks = [
      { type: 'text', text: 'a😀b' },
      { type: 'reasoning', text: 'not measured' },
    ] satisfies ContentBlock[]
    expect(prune.measureContent(blocks)).toBe(3)
    expect(prune.pruneContent(blocks)).toBeNull()
    expect(codePointLength('a😀b')).toBe(3)
  })

  it('keeps configured head and tail without splitting surrogate pairs', () => {
    const prune = service()
    const result = prune.pruneContent([{ type: 'text', text: '😀'.repeat(60) }])
    expect(result).toEqual([{
      type: 'text',
      text: `${'😀'.repeat(4)}${PRUNE_MARKER}${'😀'.repeat(3)}`,
    }])
    expect(prune.measureContent(result!)).toBeLessThanOrEqual(50)
    expect(result![0]).toMatchObject({ type: 'text' })
    expect((result![0] as { text: string }).text).not.toContain('\uFFFD')
  })

  it('preserves non-text blocks and their relative ordering across removed text', () => {
    const prune = service()
    const reasoning: ContentBlock = { type: 'reasoning', text: 'private-rich-block' }
    const call: ContentBlock = {
      type: 'tool-call',
      id: brandString<ToolCallId>('nested'),
      name: 'nested',
      arguments: '{}',
    }
    const result = prune.pruneContent([
      { type: 'text', text: 'A'.repeat(40) },
      reasoning,
      { type: 'text', text: 'B'.repeat(30) },
      call,
      { type: 'text', text: 'C'.repeat(30) },
    ])
    expect(result).toEqual([
      { type: 'text', text: `AAAA${PRUNE_MARKER}` },
      reasoning,
      call,
      { type: 'text', text: 'CCC' },
    ])
    expect(prune.measureContent(result!)).toBeLessThanOrEqual(50)
  })

  it('supports zero-sized head and tail while still shrinking', () => {
    const prune = service({
      thresholdChars: codePointLength(PRUNE_MARKER),
      headChars: 0,
      tailChars: 0,
    })
    const result = prune.pruneContent([{ type: 'text', text: 'x'.repeat(100) }])
    expect(result).toEqual([{ type: 'text', text: PRUNE_MARKER }])
    expect(prune.measureContent(result!)).toBe(prune.config.thresholdChars)
  })

  it('applies budgets given for one call in place of the configured ones', () => {
    const prune = service({ thresholdChars: 1_000, headChars: 100, tailChars: 100 })
    const blocks: ContentBlock[] = [{ type: 'text', text: `${'a'.repeat(150)}${'b'.repeat(150)}` }]

    expect(prune.pruneContent(blocks)).toBeNull()
    expect(prune.pruneContent(blocks, { thresholdChars: 200, headChars: 20, tailChars: 10 }))
      .toEqual([{ type: 'text', text: `${'a'.repeat(20)}${PRUNE_MARKER}${'b'.repeat(10)}` }])
    expect(() => prune.pruneContent(blocks, { thresholdChars: 100, headChars: 80, tailChars: 80 }))
      .toThrow('ToolResultPruneConfig: headChars + marker + tailChars (199) must be at most thresholdChars (100)')
    expect(prune.config).toMatchObject({ thresholdChars: 1_000, headChars: 100, tailChars: 100 })
  })
})

describe('ToolResultPruner session transaction', () => {
  it('prunes a stable snapshot, preserves all data, and cites the replaced result', async () => {
    const ctx = serviceContext()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('preserve') })
    const originalSeq = appendToolStep(session, 1, 'one', [{
      type: 'text',
      text: 'x'.repeat(100),
    }], {
      isError: true,
      error: { name: 'ExitError', code: 'EXIT_1' },
      meta: { diff: ['a', 'b'] },
      futureField: { nested: true },
    })
    readResults(session, 2)

    const result = await service().pruneSession(session)
    expect(result.pruned).toHaveLength(1)
    expect(result.charsRemoved).toBeGreaterThan(0)
    const entry = result.pruned[0]!
    expect(entry).toMatchObject({ originalSeq, callId: brandString<ToolCallId>('one'), charsBefore: 100 })
    expect(entry.charsAfter).toBeLessThanOrEqual(50)

    const original = session.snapshotEvents()[originalSeq]!
    const replacement = session.snapshotEvents()[entry.replacementSeq]! as SurfaceEvent
    expect(original).toMatchObject({
      type: 'tool/result',
      data: {
        message: {
          content: [{ type: 'text', text: 'x'.repeat(100) }],
        },
      },
    })
    expect(replacement).toMatchObject({
      type: 'tool/result',
      data: {
        turn: 1,
        step: 1,
        isError: true,
        message: {
          source: { kind: 'tool', callId: brandString<ToolCallId>('one') },
          role: 'tool',
          toolCallId: brandString<ToolCallId>('one'),
          isError: true,
        },
        error: { name: 'ExitError', code: 'EXIT_1' },
        meta: { diff: ['a', 'b'] },
        futureField: { nested: true },
      },
      surfaceOp: { op: 'replace', startSeq: originalSeq, endSeq: originalSeq },
      sourceEventSeqs: [originalSeq],
    })
    expect(session.surface.nodes).not.toContain(originalSeq)

    // Shadow-price protocol: the metering event sits directly before the
    // replacement and prices the shadowed node with the shared estimator.
    if (original.type !== 'tool/result') throw new Error('original is not a tool/result')
    expect(session.snapshotEvents()[entry.replacementSeq - 1]).toMatchObject({
      type: 'compaction/prune',
      data: {
        shadowedRange: { start: originalSeq, end: originalSeq },
        shadowedSeqs: [originalSeq],
        shadowedTokenCount: METER.estimateMessage(original.data.message),
      },
    })
  })

  it('prunes multiple results, skips short ones, and converges in one pass', async () => {
    const ctx = serviceContext()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('multiple') })
    appendToolStep(session, 1, 'a', [{ type: 'text', text: 'A'.repeat(100) }])
    appendToolStep(session, 2, 'b', [{ type: 'text', text: 'short' }])
    appendToolStep(session, 3, 'c', [{ type: 'text', text: 'C'.repeat(80) }])
    readResults(session, 4)
    const prune = service()
    const first = await prune.pruneSession(session)
    const second = await prune.pruneSession(session)
    expect(first.pruned.map(entry => entry.callId)).toEqual([brandString<ToolCallId>('a'), brandString<ToolCallId>('c')])
    expect(first.charsRemoved).toBe(
      first.pruned.reduce((sum, entry) => sum + entry.charsBefore - entry.charsAfter, 0),
    )
    expect(second).toEqual({ pruned: [], charsRemoved: 0 })
  })

  it('replays to the identical pruned model messages', async () => {
    const ctx = serviceContext()
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('replay') })
    appendToolStep(session, 1, 'a', [{ type: 'text', text: 'A'.repeat(100) }])
    readResults(session, 2)
    await service().pruneSession(session)
    const replay = await createUnpublishedSession(ctx, { id: session.id, seed: session.snapshotEvents() })
    expect(replay.deriveMessages()).toEqual(session.deriveMessages())
    expect(replay.surface.replaceGeneration).toBe(session.surface.replaceGeneration)
  })
})

describe('results a pass keeps whole and copies it saves', () => {
  const LARGE = 'x'.repeat(1_000)
  const WITH_ROOM: ToolResultPruneConfig = { thresholdChars: 400, headChars: 100, tailChars: 50, keepRecentResults: 0 }

  async function results(ctx: Context, count: number): Promise<Session> {
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>('results') })
    for (let turn = 1; turn <= count; turn += 1) appendToolStep(session, turn, `call-${turn}`, [{ type: 'text', text: LARGE }])
    return session
  }

  it('keeps results that no answer has followed, unless told to include them', async () => {
    const ctx = serviceContext()
    const prune = service(WITH_ROOM, ctx)
    const session = await results(ctx, 2)
    session.append('turn/start', { turn: 3 })

    expect(prune.prunableTokens(session)).toBeGreaterThan(0)
    expect((await prune.pruneSession(session)).pruned.map(entry => entry.callId)).toEqual(['call-1'])
    expect(resultTexts(session)[1]).toBe(LARGE)
    expect(prune.prunableTokens(session)).toBe(0)

    expect((await prune.pruneSession(session, { includeRecent: true })).pruned.map(entry => entry.callId)).toEqual(['call-2'])
  })

  it('keeps the newest results the configuration names', async () => {
    const ctx = serviceContext()
    const session = await results(ctx, 5)
    readResults(session, 6)

    const { pruned } = await service({ ...WITH_ROOM, keepRecentResults: 2 }, ctx).pruneSession(session)

    expect(pruned.map(entry => entry.callId)).toEqual(['call-1', 'call-2', 'call-3'])
  })

  it('prunes the newest results too, oldest first, as far as the tokens to free need them', async () => {
    const ctx = serviceContext()
    const prune = service({ ...WITH_ROOM, keepRecentResults: 3 }, ctx)
    const session = await results(ctx, 5)
    readResults(session, 6)
    appendToolStep(session, 7, 'unread', [{ type: 'text', text: LARGE }])
    const pass = async (options: PruneOptions): Promise<string[]> => (
      (await prune.pruneSession(session, options)).pruned.map(entry => entry.callId)
    )
    // The three newest results are call-4, call-5, and the unread one.
    const older = prune.prunableTokens(session)
    const each = older / 3

    expect(prune.prunableTokens(session, { freeTokens: older })).toBe(older)
    expect(prune.prunableTokens(session, { freeTokens: older + 1 })).toBe(older + each)
    expect(prune.prunableTokens(session, { freeTokens: Number.POSITIVE_INFINITY })).toBe(older + 2 * each)
    expect(await pass({ freeTokens: older + 1 })).toEqual(['call-1', 'call-2', 'call-3', 'call-4'])
    expect(await pass({ freeTokens: 0 })).toEqual([])
    expect(await pass({ freeTokens: Number.POSITIVE_INFINITY })).toEqual(['call-5'])
    expect(resultTexts(session).at(-1)).toBe(LARGE)
  })

  it('saves the whole text first and names the copy and the omitted size in the marker', async () => {
    const ctx = serviceContext()
    const store = new MemorySpillStore(ctx)
    const session = await results(ctx, 1)
    readResults(session, 2)

    const { pruned } = await service(WITH_ROOM, ctx).pruneSession(session)

    expect(store.saves).toEqual([{
      owner: { sessionId: session.id },
      source: { kind: 'pruned-result', callId: 'call-1' },
      suggestedName: 'tool-result.txt',
      content: LARGE,
    }])
    expect(pruned[0]).toMatchObject({ saved: '/spill/1.txt' })
    const [text] = resultTexts(session)
    expect(text).toBe(
      `${'x'.repeat(100)}\n\n[... 850 characters removed here to free context; the text before the removal is saved at: `
      + `/spill/1.txt. Read it. ...]\n\n${'x'.repeat(50)}`,
    )
  })

  it('shortens the kept head when the marker would pass the threshold, and drops the locator when it cannot fit', async () => {
    const saved = { locator: brandString<SpillLocator>('/spill/1.txt'), bytes: 1_000, retrievalHint: 'Read it.' }
    const blocks: ContentBlock[] = [{ type: 'text', text: LARGE }]
    const limits = { thresholdChars: 200, headChars: 100, tailChars: 50 }
    const prune = service()

    const tight = prune.pruneContent(blocks, limits, saved)!
    expect(prune.measureContent(tight)).toBeLessThanOrEqual(200)
    expect(JSON.stringify(tight)).toContain('/spill/1.txt')

    const longPath = { ...saved, locator: brandString<SpillLocator>(`/spill/${'d'.repeat(300)}.txt`) }
    expect(prune.pruneContent(blocks, limits, longPath)).toEqual(prune.pruneContent(blocks, limits))
  })

  it('leaves a result alone that another rewrite replaced while its copy was written', async () => {
    const ctx = serviceContext()
    new MemorySpillStore(ctx)
    const session = await results(ctx, 1)
    readResults(session, 2)
    const prune = service(WITH_ROOM, ctx)

    const [first, second] = await Promise.all([prune.pruneSession(session), prune.pruneSession(session)])

    expect(first.pruned).toHaveLength(1)
    expect(second).toEqual({ pruned: [], charsRemoved: 0 })
    expect(session.snapshotEvents().filter(event => event.type === 'compaction/prune')).toHaveLength(1)
  })

  it('prunes without a locator and warns when the copy cannot be saved', async () => {
    const ctx = serviceContext()
    const store = new MemorySpillStore(ctx)
    store.down = true
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => void warnings.push(message)) as typeof ctx.logger.warn
    const session = await results(ctx, 1)
    readResults(session, 2)

    const { pruned } = await service(WITH_ROOM, ctx).pruneSession(session)

    expect(pruned).toHaveLength(1)
    expect(pruned[0]).not.toHaveProperty('saved')
    expect(resultTexts(session)[0]).toContain('[... tool result middle pruned ...]')
    expect(warnings).toEqual([expect.stringContaining('cannot save the result of call-1: disk full')])
  })
})
