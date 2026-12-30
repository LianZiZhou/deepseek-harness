/** The page Remote that the plugin provides, over a real recorder in a temporary directory. */
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import * as plugin from '@deepseek-ai/dsh-perf-snapshot'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function mount(broken = false) {
  const parent = await mkdtemp(join(tmpdir(), 'perf-controller-'))
  cleanups.push(() => rm(parent, { recursive: true, force: true }))
  const directory = join(parent, 'snapshots')
  if (broken) await writeFile(directory, '')
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  ctx.provide('commands', { register: () => () => {} } as never)
  await ctx.plugin(plugin, plugin.Config({ directory, cpuProfileMs: 0, autoCapture: false, processTree: 'host' }))
  return ctx.perfSnapshot
}

it('serves the recording, takes window reports, and pauses', async () => {
  const controller = await mount()
  expect(await controller.status()).toMatchObject({ recording: true, retentionHours: 24 })
  expect(await controller.report({ spanMs: 1_000, blockedMs: 0, inputDelayMs: 0, stalls: [{ agoMs: 400, durationMs: 300, scripts: [] }] }))
    .toEqual({ intervalMs: 5_000, stallThresholdMs: 200 })
  const range = { from: Date.now() - 60_000, to: Date.now() }
  expect((await controller.timeline(range)).stalls).toMatchObject([{ source: 'window', durationMs: 300 }])
  expect((await controller.hotspots(range, new AbortController().signal)).window).toEqual([])
  expect(await controller.processes(0)).toEqual([])
  expect(await controller.setRecording(false)).toMatchObject({ recording: false })
})

it('saves one snapshot at a time and lists it', async () => {
  const controller = await mount()
  const first = controller.save({})
  await expect(controller.save({})).rejects.toMatchObject({ code: 'perfSnapshot/busy' })
  const { directory } = await first
  const range = await controller.save({ range: { from: Date.now() - 1_000, to: Date.now() } })
  expect(new Set((await controller.snapshots()).map(row => row.directory))).toEqual(new Set([directory, range.directory]))
})

it('names a file-system failure', async () => {
  const controller = await mount(true)
  await expect(controller.save({})).rejects.toMatchObject({ code: 'perfSnapshot/storage' })
})
