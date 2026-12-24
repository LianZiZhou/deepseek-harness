/** Snapshots stay readable before, during, and after their compression. */

import { randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { HeldBundle } from '../src/held-bundle.ts'

const zstd = vi.hoisted(() => ({ available: true, calls: 0 }))

vi.mock('node:zlib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:zlib')>()
  return {
    ...actual,
    zstdCompress: (bytes: Buffer, done: (error: Error | null, result: Buffer) => void) => {
      zstd.calls += 1
      if (!zstd.available) throw new Error('zstdCompress is unavailable')
      actual.zstdCompress(bytes, done)
    },
  }
})

describe('HeldBundle', () => {
  it('returns the original bytes before, during, and after compression', async () => {
    const bytes = Buffer.from('module.exports = "内容";\n'.repeat(200))
    const bundle = new HeldBundle(bytes)
    expect(await bundle.read()).toBe(bytes)
    const packing = bundle.pack()
    expect(await bundle.read()).toBe(bytes)
    await packing
    const read = await bundle.read()
    expect(read).not.toBe(bytes)
    expect(read).toEqual(bytes)
  })

  it('compresses once', async () => {
    const bundle = new HeldBundle(randomBytes(64))
    zstd.calls = 0
    await Promise.all([bundle.pack(), bundle.pack()])
    await bundle.pack()
    expect(zstd.calls).toBe(1)
  })

  it('keeps the original bytes in a runtime without Zstandard', async () => {
    zstd.available = false
    try {
      const bytes = Buffer.from('module.exports = {}\n')
      const bundle = new HeldBundle(bytes)
      await bundle.pack()
      expect(await bundle.read()).toBe(bytes)
    } finally {
      zstd.available = true
    }
  })
})
