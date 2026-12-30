/**
 * A roster managed in the home patch: `$DSH_HOME/cordis.patch.yml` outranks
 * the profile's own patch. Presets set there apply in every profile, and an
 * edit through the store is written back into that file. A `--patch` overlay
 * outranks every file the editor writes, so an edit there is refused as
 * read-only with the files to edit instead of a raw editor error.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { cleanup, harness, ENTRY } from './harness.ts'

afterEach(cleanup)

const HOME_PATCH = JSON.stringify([{
  id: ENTRY,
  config: {
    presets: { shared: { name: 'Shared', rules: [{ kind: 'append', text: 'FROM HOME.' }] } },
    default: 'shared',
  },
}])

describe('a roster in the home patch', () => {
  it('applies the home layer over the bundle layer', async () => {
    const bench = await harness({ presets: { bundled: { name: 'Bundled', rules: [] } } }, [], { homePatch: HOME_PATCH })
    const roster = bench.store.list()
    expect(roster.presets.map(row => row.promptPreset)).toEqual(['shared'])
    expect(roster.default).toBe('shared')
  })

  it('writes an edit into the home patch that sets the roster', async () => {
    const bench = await harness({}, [], { homePatch: HOME_PATCH, commands: true })
    await bench.store.setDefault('')
    expect(bench.store.list().default).toBe('')
    expect(readFileSync(join(bench.home, 'cordis.patch.yml'), 'utf8')).not.toContain('default: shared')

    const execution = await bench.ctx.commands.execute(bench.agent(), '/prompt-preset default shared', [], new AbortController().signal)
    expect(execution?.result).not.toMatchObject({ kind: 'error' })
    expect(bench.store.list().default).toBe('shared')
  })

  it('refuses an edit to a roster a command-line overlay sets and names the files to edit', async () => {
    const bench = await harness({}, [], { overlayPatch: HOME_PATCH, commands: true })
    const failure = remoteErrorOf(await bench.store.setDefault('').catch((error: unknown) => error))
    expect(failure?.code).toBe('prompt-preset/read-only')
    expect(failure?.message).toContain('--patch overlay')
    expect(bench.store.list().default).toBe('shared')

    const execution = await bench.ctx.commands.execute(bench.agent(), '/prompt-preset default off', [], new AbortController().signal)
    expect(execution?.result).toMatchObject({ kind: 'error' })
  })
})
