/** What a checkpoint repeats from the user and where it says the replaced messages are saved. */

import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import { compactCheckpointSource } from '@deepseek-ai/dsh-compaction'
import type { CompactionId } from '@deepseek-ai/dsh-compaction'
import ToolResultPruner from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import { createAssistantMessage, createDeveloperMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { MessageSource, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Session, SessionSeq, UserMessage } from '@deepseek-ai/dsh-session'
import { SpillStore } from '@deepseek-ai/dsh-spill'
import type { SaveTextSpill, SpillLocator, SpillRef } from '@deepseek-ai/dsh-spill'
import { priceRange } from '../src/region.ts'
import { fitUserMessages } from '../src/user-messages.ts'
import { agentOf, conversation, harness, ScriptedAdapter, TALK, writes } from './scripted-engine.ts'
import type { Harness } from './scripted-engine.ts'

const SIGNAL = new AbortController().signal

/** Keeps saved texts in memory and fails while `down`. */
class MemorySpillStore extends SpillStore {
  readonly saves: SaveTextSpill[] = []
  down = false
  /** Runs before each save, which waits for it. */
  beforeSave: () => Promise<void> | void = () => {}

  async saveText(input: SaveTextSpill): Promise<SpillRef> {
    await this.beforeSave()
    if (this.down) throw new Error('disk full')
    this.saves.push(input)
    return {
      locator: brandString<SpillLocator>(`/spill/${this.saves.length}.txt`),
      bytes: input.content.length,
      retrievalHint: 'Search it with grep.',
    }
  }
}

let step = 1
function inject(session: Session, source: { readonly kind: string }, text: string): UserMessage {
  const message = createUserMessage({ content: [{ type: 'text', text }], source: source as MessageSource })
  session.append('user/message', message, { surfaceOp: 'append' })
  return message
}

const say = (session: Session, text: string): UserMessage => inject(session, { kind: 'user' }, text)

/** The notice that the Session controller adds when the user edits a sent message. */
function revise(session: Session, original: UserMessage, text: string): void {
  const source = { kind: 'message-edit', form: 'notice', summary: 'Edited message', messageId: original.id, text }
  inject(session, source, '<message-edit>diff</message-edit>')
}

/** Replace surface nodes with a checkpoint whose compaction saved no copy, and return its seq. */
function nestCheckpoint(session: Session, shadowedSeqs: SessionSeq[]): SessionSeq {
  const compactionId = brandString<CompactionId>(`nested-${shadowedSeqs[0]}`)
  const range = { start: shadowedSeqs[0]!, end: shadowedSeqs.at(-1)! }
  const summary = session.append('compaction/summary', {
    compactionId, summary: [{ type: 'text', text: 'nested' }], shadowedRange: range, shadowedSeqs, shadowedTokenCount: 1, ...TALK,
  })
  return session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'nested' }], source: compactCheckpointSource(compactionId),
  }), { sourceEventSeqs: [...shadowedSeqs, summary.seq], surfaceOp: { op: 'replace', startSeq: range.start, endSeq: range.end } }).seq
}

/** One tool step: a call with its result, and any text before the call. */
function act(session: Session, name: string, args: string, result: string, isError = false): void {
  step += 1
  const callId = brandString<ToolCallId>(`call-${step}`)
  session.append('step/start', { turn: 2, step })
  session.append('assistant/message', {
    turn: 2, step, stream: [],
    message: createAssistantMessage({ content: [{ type: 'tool-call', id: callId, name, arguments: args }], source: TALK }),
  }, { surfaceOp: 'append' })
  session.append('tool/call', { turn: 2, step, callId, name, arguments: args })
  session.append('tool/result', {
    turn: 2, step, message: createToolResultMessage({ callId, content: [{ type: 'text', text: result }], isError }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 2, step })
}

function checkpoint(session: Session): string {
  const message = session.deriveMessages().find(({ source }) => source.kind === 'compact-checkpoint')
  return message?.content.map(block => block.type === 'text' ? block.text : '').join('') ?? ''
}

async function compactAll({ engine }: Pick<Harness, 'engine'>, session: Session): Promise<void> {
  await engine.compactRegion(session.surface.nodes[0]!, session.surface.nodes.at(-1)!, agentOf(session), SIGNAL)
}

const between = (text: string, tag: string): string => text.split(`<${tag}>\n`)[1]?.split(`\n</${tag}>`)[0] ?? ''

describe('user messages a checkpoint repeats', () => {
  it('keeps what the user said and answered word for word, oldest first, across repeated compactions', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) }, { quoteTokens: 0 })
    const session = await conversation(run.ctx, 20_000)
    say(session, 'Never push to main.')
    act(session, 'ask_user_question', '{"question":"Which port?"}', '{"answer":"4317"}')
    act(session, 'bash', '{"command":"ls"}', 'a.ts')
    await compactAll(run, session)
    say(session, 'Keep the tests offline.')
    act(session, 'exit_plan_mode', '{"plan":"# Plan"}', 'their feedback: split it in two', true)
    say(session, 'z'.repeat(8_000))

    await compactAll(run, session)

    const repeated = between(checkpoint(session), 'user-messages')
    const positions = [
      '[User] Never push to main.',
      '[Assistant asked] ask_user_question({"question":"Which port?"})\n[Result] {"answer":"4317"}',
      '[User] Keep the tests offline.',
      'their feedback: split it in two',
    ].map(text => repeated.indexOf(text))
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
    expect(positions[0]).toBeGreaterThan(-1)
    expect(repeated).not.toContain('a.ts')
    expect(checkpoint(session)).toContain('still apply unless a later message changes them')
  })

  it.each([
    [2_100, 'user-messages'],
    [30, 'recent-messages'],
  ] as const)('keeps the answer with %i characters around a rule in <%s> only', async (padding, section) => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) }, { quoteTokens: 2048 })
    const session = await conversation(run.ctx, 20_000)
    const answer = `${'A'.repeat(padding)}NEVER DEPLOY${'Z'.repeat(padding)}`
    act(session, 'ask_user_question', '{"question":"Any restrictions?"}', answer)

    await compactAll(run, session)

    const text = checkpoint(session)
    expect(between(text, 'recent-messages')).toContain('[Tool result] A')
    expect(text.match(/NEVER DEPLOY/g)).toEqual(['NEVER DEPLOY'])
    expect(between(text, section)).toContain(answer)
  })

  it('keeps a short answer with its question when the pair exceeds the quote budget', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) }, { quoteTokens: 100 })
    const session = await conversation(run.ctx, 20_000)
    const args = JSON.stringify({ question: 'Q'.repeat(800) })
    act(session, 'ask_user_question', args, 'No release.')
    say(session, 'Run the tests.')

    await compactAll(run, session)

    const text = checkpoint(session)
    expect(between(text, 'recent-messages')).toBe('[User] Run the tests.')
    expect(between(text, 'user-messages')).toContain(`[Assistant asked] ask_user_question(${args})\n[Result] No release.`)
  })

  it('keeps feedback from a failed question even when failed calls are not quoted', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) }, {
      includeFailedToolCalls: false, quoteTokens: 200,
    })
    const session = await conversation(run.ctx, 20_000)
    say(session, 'Review the plan.')
    act(session, 'exit_plan_mode', '{}', 'Split it in two.', true)
    act(session, 'bash', '{}', 'unrelated error', true)

    await compactAll(run, session)

    const text = checkpoint(session)
    expect(between(text, 'recent-messages')).toBe('[User] Review the plan.')
    expect(between(text, 'user-messages')).toContain('[Assistant asked] exit_plan_mode({})\n[Result] Split it in two.')
    expect(text).not.toContain('unrelated error')
  })

  it('leaves out empty messages and those that the recent quote already records', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) }, { quoteTokens: 200 })
    const session = await conversation(run.ctx, 20_000)
    say(session, 'Use tabs.')
    say(session, '')
    session.append('developer/message', {
      turn: 2, step: 1,
      message: createDeveloperMessage({ source: { kind: 'tool-registry' }, content: [{ type: 'tool-removal', toolName: 'search' }] }),
    }, { surfaceOp: 'append' })
    act(session, 'bash', '{"command":"build"}', 'y'.repeat(4_000))
    say(session, 'Now fix the parser.')

    await compactAll(run, session)

    expect(between(checkpoint(session), 'user-messages')).toMatch(/\[User\] Use tabs\.$/)
    expect(between(checkpoint(session), 'recent-messages')).toContain('[User] Now fix the parser.')
  })

  it('repeats an edited message with its newest text, in its old place', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) }, { quoteTokens: 0 })
    const session = await conversation(run.ctx, 20_000)
    const original = say(session, 'Deploy to production.')
    say(session, 'Then write the changelog.')
    revise(session, original, 'Deploy to staging.')
    await compactAll(run, session)
    const elsewhere = createUserMessage({ content: [{ type: 'text', text: 'not in this Session' }], source: { kind: 'user' } })
    revise(session, original, 'Deploy to staging only.')
    revise(session, elsewhere, 'Keep the logs.')
    say(session, 'z'.repeat(20_000))
    await compactAll(run, session)

    const repeated = between(checkpoint(session), 'user-messages')
    expect(repeated).toContain('[User] Deploy to staging only.\n\n[User] Then write the changelog.\n\n[User] Keep the logs.')
    expect(repeated).not.toContain('production')
  })

  it('repeats what is behind a checkpoint that follows quoted messages', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) }, { quoteTokens: 30_000 })
    const session = await conversation(run.ctx, 40_000)
    const rule = say(session, 'Never touch billing.')
    act(session, 'bash', '{"command":"build"}', 'y'.repeat(20_000))
    const nodes = session.surface.nodes
    const from = nodes.findIndex(seq => session.deriveEventMessage(session.snapshotEvents()[seq]!)?.id === rule.id)
    await run.engine.compactRegion(nodes[from]!, nodes.at(-1)!, agentOf(session), SIGNAL)
    expect(session.surface.nodes.length).toBeGreaterThan(1)
    act(session, 'bash', '{"command":"test"}', 'passed')
    await compactAll(run, session)

    expect(between(checkpoint(session), 'recent-messages')).not.toContain('Never touch billing.')
    expect(between(checkpoint(session), 'user-messages')).toContain('[User] Never touch billing.')
  })

  it('repeats no prompt that a goal, a schedule, or another agent wrote', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) }, { quoteTokens: 0 })
    const session = await conversation(run.ctx, 20_000)
    say(session, 'Never touch billing.')
    for (const kind of ['goal', 'schedule', 'agent-message', 'webhook']) inject(session, { kind }, `prompt of a ${kind}`)
    await compactAll(run, session)

    expect(between(checkpoint(session), 'user-messages')).toMatch(/\[User\] Never touch billing\.$/)
  })

  it('keeps user messages and recent dialogue in half of the room when the checkpoint must shrink', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) }, { quoteTokens: 30_000 })
    const session = await conversation(run.ctx, 2_000)
    say(session, 'Never push to main.')
    say(session, 'p'.repeat(6_000))
    act(session, 'bash', '{"command":"build"}', 'y'.repeat(2_000))
    const before = run.ctx.tokenMeter.measure(session).totalTokens
    await compactAll(run, session)

    expect(between(checkpoint(session), 'user-messages')).toContain('Never push to main.')
    expect(between(checkpoint(session), 'recent-messages')).not.toBe('')
    expect(run.ctx.tokenMeter.measure(session).totalTokens).toBeLessThan(before * 0.6)
  })

  it('repeats none when the budget is zero', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) }, { quoteTokens: 0, userMessageTokens: 0 })
    const session = await conversation(run.ctx, 20_000)

    await compactAll(run, session)

    expect(checkpoint(session)).not.toContain('<user-messages>')
  })

  it('cuts the longest messages first and leaves middle ones out only when that is not enough', () => {
    const price = (text: string): number => text.length
    const log = `[User] ${'l'.repeat(10_000)}`
    const rule = '[User] never push'

    expect(fitUserMessages([], 100, price)).toBeUndefined()
    expect(fitUserMessages([rule, log], 20_000, price)).toBe(`${rule}\n\n${log}`)
    const cut = fitUserMessages([rule, log, rule], 5_000, price)!
    expect(cut.length).toBeLessThanOrEqual(5_000)
    expect(cut.length).toBeGreaterThan(4_800)
    expect(cut.startsWith(`${rule}\n\n[User] lll`)).toBe(true)
    expect(cut.endsWith(`\n\n${rule}`)).toBe(true)
    expect(fitUserMessages([rule, log, log, rule], 500, price))
      .toBe(`${rule}\n\n[... 2 user messages left out ...]\n\n${rule}`)
    expect(fitUserMessages([log, log], 500, price)).toBeUndefined()
    expect(fitUserMessages([rule, log], 500, price)).toBeUndefined()
    expect(fitUserMessages([log, log, rule, rule], 500, price))
      .toBe(`[... 2 user messages left out ...]\n\n${rule}\n\n${rule}`)
  })
})

describe('saved copy of the replaced messages', () => {
  async function withStore(ctx: Context): Promise<MemorySpillStore> {
    return new MemorySpillStore(ctx)
  }

  it('saves complete tool arguments and results and names every earlier copy too', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) })
    const store = await withStore(run.ctx)
    const session = await conversation(run.ctx, 20_000)
    act(session, 'bash', '{"command":"pnpm test"}', `${'line\n'.repeat(2_000)}Error: port 4317 in use`, true)
    await compactAll(run, session)
    say(session, 'q'.repeat(40_000))
    await compactAll(run, session)

    expect(store.saves.map(({ owner, source }) => [owner.sessionId, source.kind])).toEqual([
      [session.id, 'compaction-record'], [session.id, 'compaction-record'],
    ])
    expect(store.saves[0]!.content).toContain('[tool call] bash({"command":"pnpm test"})')
    expect(store.saves[0]!.content).toContain(`tool error =====\n${'line\n'.repeat(2_000)}Error: port 4317 in use`)
    expect(store.saves[1]!.content).toContain('checkpoint of the part before this record')
    expect(store.saves[1]!.content).not.toContain('short summary')

    expect(checkpoint(session)).toContain('- /spill/1.txt\n- /spill/2.txt\n')
    expect(checkpoint(session)).toContain('search those files first; what is missing here is usually there. Search it with grep.')
    expect(checkpoint(session).split('</compacted-summary>')[1]).toMatch(/never fill it in from memory\.$/)
    expect(session.snapshotEvents().findLast(event => event.type === 'compaction/summary')?.data).toMatchObject({
      records: [{ locator: '/spill/1.txt' }, { locator: '/spill/2.txt', retrievalHint: 'Search it with grep.' }],
    })
  })

  it('lists only the newest copies of a long session, and every earlier one in the last file', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) })
    const store = await withStore(run.ctx)
    const session = await conversation(run.ctx, 20_000)
    for (let compaction = 1; compaction <= 13; compaction += 1) {
      say(session, 'q'.repeat(8_000))
      await compactAll(run, session)
    }

    const listed = [...checkpoint(session).matchAll(/^- (.*)$/gm)].map(match => match[1])
    expect(listed).toEqual([
      '[... 3 earlier files, named at the top of the last file below ...]',
      ...Array.from({ length: 10 }, (_, index) => `/spill/${index + 4}.txt`),
    ])
    expect(store.saves).toHaveLength(13)
    for (let file = 1; file <= 12; file += 1) expect(store.saves[12]!.content).toContain(`\n- /spill/${file}.txt\n`)
  })

  it('records the reasoning of a reply, and the text of a checkpoint that has no summary event', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) })
    const store = await withStore(run.ctx)
    const session = await conversation(run.ctx, 20_000)
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'checkpoint copied from another Session' }],
      source: compactCheckpointSource(brandString<CompactionId>('elsewhere')),
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 2, step: 2 })
    session.append('assistant/message', {
      turn: 2, step: 2, stream: [],
      message: createAssistantMessage({
        content: [
          { type: 'reasoning', text: 'The port is taken.' },
          { type: 'image', attachment: {
            attachmentId: brandString<AttachmentId>(`sha256:${'a'.repeat(64)}`), mediaType: 'image/png', bytes: 1, width: 1, height: 1,
          } },
          { type: 'text', text: 'Use 4318.' },
        ],
        source: TALK,
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 2, step: 2 })

    await compactAll(run, session)

    expect(store.saves[0]!.content).toContain('assistant =====\n[thinking] The port is taken.\nUse 4318.')
    expect(store.saves[0]!.content).toContain('checkpoint copied from another Session')
    expect(between(checkpoint(session), 'user-messages')).not.toContain('checkpoint copied from another Session')
  })

  it('prices no range whose ends have left the surface', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) })
    const session = await conversation(run.ctx, 20_000)
    const [first, last] = [session.surface.nodes[0]!, session.surface.nodes.at(-1)!]
    const before = run.ctx.tokenMeter.measure(session)
    await compactAll(run, session)

    expect(priceRange(before, first, last)).toMatchObject({ start: first, end: last })
    expect(priceRange(run.ctx.tokenMeter.measure(session), first, last)).toBeNull()
  })

  it('leaves an empty reply out of the copy, and needs no signal', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) })
    const store = await withStore(run.ctx)
    const session = await conversation(run.ctx, 20_000)
    session.append('step/start', { turn: 2, step: 1 })
    const empty = session.append('assistant/message', {
      turn: 2, step: 1, stream: [], message: createAssistantMessage({ content: [], source: TALK }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 2, step: 1 })
    act(session, 'bash', '{"command":"build"}', 'built')

    await run.engine.compactRegion(session.surface.nodes[0]!, session.surface.nodes.at(-1)!, agentOf(session))

    expect(store.saves[0]!.content).toContain('built')
    expect(store.saves[0]!.content).not.toContain(`[${empty.seq}]`)
  })

  it('saves nothing under saveRecord: false', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) }, { saveRecord: false })
    const store = await withStore(run.ctx)
    const session = await conversation(run.ctx, 20_000)

    await compactAll(run, session)

    expect(store.saves).toEqual([])
    expect(checkpoint(session)).not.toContain('are saved')
  })

  it('saves what an earlier compaction could not, and says when the newest part is missing', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) })
    const store = await withStore(run.ctx)
    const session = await conversation(run.ctx, 20_000)
    await compactAll(run, session)
    act(session, 'bash', '{"command":"a"}', `second part ${'s'.repeat(8_000)}`)
    store.down = true
    await compactAll(run, session)
    expect(checkpoint(session)).toContain('Only some of the messages, tool calls, and tool results of that span are saved')
    expect(checkpoint(session)).toContain('what is missing here may be there.')
    expect(checkpoint(session)).toContain('- /spill/1.txt\n')

    act(session, 'bash', '{"command":"b"}', `third part ${'t'.repeat(8_000)}`)
    store.down = false
    await compactAll(run, session)

    expect(checkpoint(session)).toContain('The complete messages, tool calls, and tool results of that span are saved')
    expect(checkpoint(session)).toContain('- /spill/1.txt\n- /spill/2.txt\n')
    expect(store.saves[1]!.content).toMatch(/checkpoint of the part before this record[^]*second part[^]*third part/)
  })

  it('saves the complete text of a result that pruning cut before', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) })
    const store = await withStore(run.ctx)
    const session = await conversation(run.ctx, 20_000)
    act(session, 'bash', '{"command":"log"}', `${'y'.repeat(30_000)}NEEDLE${'y'.repeat(30_000)}`)
    await new ToolResultPruner(run.ctx).pruneSession(session, { includeRecent: true })
    expect(JSON.stringify(session.deriveMessages())).not.toContain('NEEDLE')

    await compactAll(run, session)

    expect(store.saves.at(-1)!.source.kind).toBe('compaction-record')
    expect(store.saves.at(-1)!.content).toContain('NEEDLE')
  })

  it('reads through thousands of nested checkpoints', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) }, { quoteTokens: 0 })
    const store = await withStore(run.ctx)
    const session = await conversation(run.ctx, 20_000)
    say(session, 'Never touch billing.')
    let shadowed = [...session.surface.nodes]
    for (let level = 0; level < 4_000; level += 1) shadowed = [nestCheckpoint(session, shadowed)]
    say(session, 'z'.repeat(20_000))
    await compactAll(run, session)

    expect(between(checkpoint(session), 'user-messages')).toContain('[User] Never touch billing.')
    expect(store.saves.at(-1)!.content).toContain('user =====\nNever touch billing.')
  })

  it('ends a compaction that is cancelled while its copy is being saved', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) })
    const store = await withStore(run.ctx)
    const session = await conversation(run.ctx, 20_000)
    const nodes = session.surface.nodes
    for (const atOnce of [true, false]) {
      const controller = new AbortController()
      store.beforeSave = () => {
        const cancel = (): void => { controller.abort(new Error('stopped by the user')) }
        if (atOnce) cancel()
        else setImmediate(cancel)
        return new Promise(() => {})
      }
      await expect(run.engine.compactRegion(nodes[0]!, nodes.at(-1)!, agentOf(session), controller.signal))
        .rejects.toThrow('stopped by the user')
    }
    expect(run.warnings).toEqual([])

    store.beforeSave = () => {}
    await compactAll(run, session)
    expect(checkpoint(session)).toContain('short summary')
  })

  it('compacts without a copy when none can be saved, and says so in a warning', async () => {
    const run = await harness({ talk: new ScriptedAdapter(writes('short summary')) })
    const store = await withStore(run.ctx)
    store.down = true
    const session = await conversation(run.ctx, 20_000)

    await compactAll(run, session)

    expect(checkpoint(session)).toContain('short summary')
    expect(checkpoint(session)).not.toContain('are saved')
    expect(session.snapshotEvents().findLast(event => event.type === 'compaction/summary')?.data).not.toHaveProperty('records')
    expect(run.warnings).toEqual([expect.stringContaining('cannot save the messages it replaces: disk full')])
  })
})
