/** Which recorded tool results become interfaces of a turn, and how their order and identity are kept. */
import type { SessionEventLikeEntry, SessionLiveEventEntry } from '@deepseek-ai/dsh-api-session-controller/client'
import {
  ConversationNodeAssembler, type ConversationTimelineSnapshot, type ConversationViewDefinition,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionEvent } from '@deepseek-ai/dsh-session/types'
import { expect, it } from 'vitest'
import { answerUiCallDefinition, answerUiDefinition, generatedOf } from '../src/client/turn-interfaces.ts'

const meta = (source: string) => ({ answerUi: { source, elapsedMs: 5, other: true } })

/** Number the events of one Session log. */
const log = (...events: readonly (readonly [string, object])[]): SessionLiveEventEntry[] => events.map(([type, data], index) => ({
  type: 'event', event: { seq: index + 1, time: index, type, data, ...type === 'tool/result' ? { surfaceOp: 'append' } : {} } as never as SessionEvent,
}))
const call = (callId: string, name: string, turn = 3) => ['tool/call', { turn, step: 1, callId, name, arguments: '{}' }] as const
const result = (callId: string, value?: object, turn = 3) => ['tool/result', { turn, step: 1, meta: value, message: { source: { callId } } }] as const
const nested = (id: string, name = 'render_ui') => ({ rootCallId: 'run', parentCallId: 'run', subCallId: `run:ptc:${id}`, name, arguments: {} })
const nestedStart = (id: string, name?: string) => ['tool/ptc-dispatch-start', nested(id, name)] as const
const nestedEnd = (id: string, value?: object, extra = {}) => ['tool/ptc-dispatch', { ...nested(id), isError: false, content: [], meta: value, ...extra }] as const

/** Assemble a log and read the interfaces that each turn publishes. */
function fixture() {
  let timeline: ConversationTimelineSnapshot | undefined
  const view: ConversationViewDefinition = {
    target: 'probe',
    create: () => {
      const read = (input: { readonly timeline: ConversationTimelineSnapshot }) => { timeline = input.timeline; return null }
      return { empty: null, replace: read, apply: read }
    },
  }
  const assembler = new ConversationNodeAssembler(
    { entries: () => [answerUiCallDefinition, answerUiDefinition], fallbackEntry: () => undefined }, { entries: () => [view] })
  assembler.activateTarget('probe')
  const interfaces = (turn: number) => {
    assembler.flush()
    return timeline?.turns.get(turn)?.data.get('answerUi')?.interfaces.map(item => [item.callId, item.source])
  }
  return { assembler, interfaces }
}

const LOG: readonly SessionEventLikeEntry[] = log(
  ['turn/start', { turn: 2 }], ['step/start', { turn: 2, step: 1 }],
  call('old', 'render_ui', 2), result('old', meta('Old'), 2), ['step/end', { turn: 2, step: 1 }], ['turn/end', { turn: 2, reason: {} }],
  ['turn/start', { turn: 3 }], ['step/start', { turn: 3, step: 1 }],
  call('native', 'render_ui'), result('native', meta('N')), call('read', 'read'), result('read', { path: 'a' }),
  call('run', 'run_code'), nestedStart('1'), nestedStart('2'), nestedStart('3'), nestedStart('4', 'read'),
  nestedEnd('4', { path: 'a' }, { name: 'read' }), nestedEnd('3', meta('failed'), { isError: true }), nestedEnd('2', meta('B')), nestedEnd('1', meta('A')),
  result('run'), ['step/end', { turn: 3, step: 1 }], ['turn/end', { turn: 3, reason: {} }],
  ['turn/start', { turn: 4 }], ['turn/end', { turn: 4, reason: {} }],
)
const EXPECTED = [[['old', 'Old']], [['native', 'N'], ['run:ptc:1', 'A'], ['run:ptc:2', 'B']], []]
const TURNS = [2, 3, 4]

it('collects native and nested interfaces of each turn in call order, without failed calls', () => {
  const { assembler, interfaces } = fixture()
  assembler.replaceWindow(LOG, false)
  expect(TURNS.map(interfaces)).toEqual(EXPECTED)
})

it('collects the same interfaces from live events', () => {
  const { assembler, interfaces } = fixture()
  assembler.replaceWindow([], false)
  for (const entry of LOG) {
    assembler.append(entry)
    assembler.flush()
  }
  expect(TURNS.map(interfaces)).toEqual(EXPECTED)
})

it.each(LOG.slice(1).map((_entry, index) => index + 1))('collects the same interfaces when history is loaded in two pages divided at event %i', (at) => {
  const { assembler, interfaces } = fixture()
  assembler.replaceWindow(LOG.slice(at), true)
  assembler.flush()
  assembler.prepend(LOG.slice(0, at), false)
  expect(TURNS.map(interfaces)).toEqual(EXPECTED)
})

it('keeps the published value while nothing changes', () => {
  const { assembler } = fixture()
  assembler.replaceWindow(LOG, false)
  assembler.flush()
  const previous = { kind: 'turn', turn: 3, key: 'answerUi', value: { interfaces: [] } } as const
  const build = (interfaces: readonly never[], scope: 'turn' | 'step' = 'turn') =>
    answerUiDefinition.buildLocationData?.({ state: { turn: 3, interfaces } } as never, scope, previous)
  expect(build(previous.value.interfaces)).toBe(previous)
  expect(build([])).not.toBe(previous)
  expect(build([], 'step')).toBeNull()
  expect(() => answerUiDefinition.start({} as never, { event: { type: 'turn/start' } } as never, undefined as never)).toThrow('requires turn/end')
})

it.each([undefined, null, {}, { answerUi: null }, { answerUi: { source: 'x' } }, { answerUi: { source: 1, elapsedMs: 2 } }])(
  'ignores result metadata without an interface: %j', (value) => { expect(generatedOf(value)).toBeUndefined() })
