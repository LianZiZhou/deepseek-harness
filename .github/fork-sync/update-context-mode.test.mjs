import assert from 'node:assert/strict'
import test from 'node:test'
import { MINIMUM_RELEASE_AGE_MS, pickVersion, pin } from './update-context-mode.mjs'

const now = Date.parse('2026-12-20T00:00:00Z')
const at = age => new Date(now - age).toISOString()

test('picks the newest stable release old enough for pnpm', () => {
  const times = {
    created: at(10 * MINIMUM_RELEASE_AGE_MS), modified: at(0),
    '2.2.22': at(5 * MINIMUM_RELEASE_AGE_MS), '2.2.23': at(3 * MINIMUM_RELEASE_AGE_MS),
    '2.10.0': at(2 * MINIMUM_RELEASE_AGE_MS), '2.11.0-rc.1': at(2 * MINIMUM_RELEASE_AGE_MS),
    '3.0.0': at(MINIMUM_RELEASE_AGE_MS / 2),
  }
  assert.equal(pickVersion(times, '2.2.22', now), '2.10.0')
})

test('keeps the pin when nothing newer is admitted', () => {
  assert.equal(pickVersion({ '2.2.22': at(9e9), '2.2.21': at(9e9), '2.2.23': at(1000) }, '2.2.22', now), undefined)
  assert.throws(() => pickVersion({}, '^2.2.22', now), /exact stable pin/u)
})

test('rewrites exactly one dependency pin', () => {
  const manifest = '{\n  "dependencies": {\n    "context-mode": "2.2.22"\n  }\n}\n'
  assert.equal(pin(manifest, '2.2.22', '2.2.23'), manifest.replace('2.2.22', '2.2.23'))
  assert.throws(() => pin(manifest, '2.2.21', '2.2.23'), /exactly one/u)
})
