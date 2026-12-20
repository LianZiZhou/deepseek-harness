/** Lossless argument repair for MCP tools that automatic tool search serves. */

import { expect, it } from 'vitest'
import { repairToolArguments } from '../src/argument-repair.ts'

const schema = {
  type: 'object',
  properties: {
    count: { type: 'integer' },
    ratio: { type: 'number' },
    dry: { type: 'boolean' },
    id: { type: 'string' },
    tags: { type: 'array', items: { type: 'integer' } },
    filter: { type: 'object', properties: { limit: { type: 'number' } } },
    either: { anyOf: [{ type: 'number' }, { type: 'string' }] },
  },
}

it('converts values that fail their declared type when the conversion keeps their information', () => {
  expect(repairToolArguments(schema, {
    count: '42', ratio: '-1.5e3', dry: 'true', id: 7, tags: '[1, 2]', filter: '{"limit": "5"}',
  })).toEqual({ count: 42, ratio: -1500, dry: true, id: '7', tags: [1, 2], filter: { limit: 5 } })
  expect(repairToolArguments(schema, { tags: { values: ['3', 4] } })).toEqual({ tags: [3, 4] })
  expect(repairToolArguments({ type: 'array', items: schema }, [{ count: '1' }])).toEqual([{ count: 1 }])
})

it('leaves lossy, ambiguous, and already valid values unchanged', () => {
  const args = {
    count: '1.5', ratio: '007', dry: 'yes', id: 'x', tags: { a: [1], b: [2] },
    filter: '{"limit": 99999999999999999999}', either: '3', extra: '4',
  }
  expect(repairToolArguments(schema, args)).toBe(args)
  expect(repairToolArguments(schema, { count: '9007199254740993', ratio: ' 1', tags: '[1,' })).toEqual({ count: '9007199254740993', ratio: ' 1', tags: '[1,' })
  const valid = { count: 1, tags: [1] }
  expect(repairToolArguments(schema, valid)).toBe(valid)
})
