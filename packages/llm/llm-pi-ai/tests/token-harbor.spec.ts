/** 直连免费模型的账号确认；测试传输不连接真实服务。 */
import { describe, expect, it, vi } from 'vitest'
import { tokenHarborWait } from '../src/token-harbor.ts'

const free = 'deepseek-flash:free'
const endpoint = 'https://tokenharbor.ai/v1/chat/completions'
const init = { headers: { authorization: 'Bearer fixture', 'x-example': 'ignored' } }

function allowance() {
  return {
    exhausted: true, activated: true, models_enabled: true, models: [free],
    reset_at: new Date(Date.now() + 604_800_000).toISOString(),
  }
}

describe('Token Harbor free tier', () => {
  it('checks the matching free pool without forwarding the prompt or unrelated headers', async () => {
    const reply = allowance()
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json(reply))
    const { signal } = new AbortController()
    const start = Date.now()
    const wait = await tokenHarborWait(free, endpoint, init, send, signal)
    expect(wait).toBeGreaterThanOrEqual(Date.parse(reply.reset_at) - Date.now())
    expect(wait).toBeLessThanOrEqual(Date.parse(reply.reset_at) - start)
    expect(send).toHaveBeenCalledExactlyOnceWith('https://tokenharbor.ai/api/cli/free-tier', {
      headers: { authorization: 'Bearer fixture' }, signal, redirect: 'error',
    })
  })

  it('does not query paid models, other endpoints, cancelled requests or unknown accounts', async () => {
    const send = vi.fn<typeof fetch>()
    const { signal } = new AbortController()
    await tokenHarborWait('deepseek-flash', endpoint, init, send, signal)
    await tokenHarborWait(free, 'https://example.org/v1/chat/completions', init, send, signal)
    await tokenHarborWait(free, endpoint, undefined, send, signal)
    await tokenHarborWait(free, endpoint, init, send, AbortSignal.abort())
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    { exhausted: false, used_pct: 100 }, { free_unavailable: true }, { models_enabled: false },
    { activated: false }, { models: ['deepseek-flash'] }, { reset_at: null }, { reset_at: '2040-02-31T00:00:00Z' },
    { reset_at: '2020-01-01T00:00:00Z' }, { reset_at: 'later' },
  ])('does not assume a free reset for %j', async (fields) => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...allowance(), ...fields }))
    expect(await tokenHarborWait(free, endpoint, init, send, new AbortController().signal)).toBeUndefined()
  })

  it('leaves the original failure intact when the check is unavailable or oversized', async () => {
    const send = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ ...allowance(), extra: 'x'.repeat(70_000) }))
    for (let i = 0; i < 3; i++) {
      expect(await tokenHarborWait(free, endpoint, init, send, new AbortController().signal)).toBeUndefined()
    }
  })
})
