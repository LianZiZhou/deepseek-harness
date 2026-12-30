/** Which recorded tool results become interfaces of a turn, and how their order and identity are kept. */
import type { SessionEventLike } from '@deepseek-ai/dsh-api-session-controller/client'
import { expect, it } from 'vitest'
import { answerUiDefinition as definition, generatedOf } from '../src/client/turn-interfaces.ts'

type Update = Parameters<typeof definition.update>
type Data = NonNullable<ReturnType<NonNullable<typeof definition.buildLocationData>>>

const start: SessionEventLike = { type: 'turn/start', data: { turn: 3 } } as never
const result = (callId: string, meta: unknown, extra = {}): SessionEventLike =>
  ({ type: 'tool/result', surfaceOp: 'append', data: { turn: 3, meta, message: { source: { callId } } }, ...extra }) as never
const meta = (source: string) => ({ answerUi: { source, elapsedMs: 5, other: true } })

it('collects the interfaces of one turn in call order', () => {
  expect(definition.match(start)).toEqual({ id: '3', role: 'start' })
  expect(definition.match(result('a', meta('A')))).toEqual({ id: '3', role: 'update' })
  expect(definition.match(result('a', { other: 1 }))).toBeNull()
  expect(definition.match({ type: 'turn/end', data: { turn: 3 } } as never)).toBeNull()
  const reader = undefined as never
  let state = definition.start({} as never, { event: start } as never, reader)
  for (const event of [result('a', meta('A')), result('x', {}), start, result('b', meta('B'))]) {
    state = definition.update({ state } as Update[0], { event } as Update[1])
  }
  const build = (scope: string, context: object, previous?: Data) =>
    definition.buildLocationData?.(context as never, scope as never, previous as never)
  const data = build('turn', { state })
  expect(data).toEqual({ kind: 'turn', turn: 3, key: 'answerUi', value: {
    interfaces: [{ source: 'A', elapsedMs: 5, callId: 'a' }, { source: 'B', elapsedMs: 5, callId: 'b' }],
  } })
  expect(build('turn', { state }, data ?? undefined)).toBe(data)
  expect(build('turn', { state: { ...state, interfaces: [] } }, data ?? undefined)).not.toBe(data)
  expect(build('step', { state })).toBeNull()
  expect(build('turn', {})).toBeNull()
  expect(() => definition.start({} as never, { event: result('a', {}) } as never, reader)).toThrow('requires turn/start')
})

it.each([undefined, null, {}, { answerUi: null }, { answerUi: { source: 'x' } }, { answerUi: { source: 1, elapsedMs: 2 } }])(
  'ignores result metadata without an interface: %j', (value) => { expect(generatedOf(value)).toBeUndefined() })
