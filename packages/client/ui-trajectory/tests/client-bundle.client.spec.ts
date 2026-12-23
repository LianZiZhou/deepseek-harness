// @vitest-environment jsdom
/**
 * 调用构建产物交给模块加载器的工厂，在真实的 SlotRegistry 中验证轨迹视图的注册与卸载。
 * 未构建 lib/client.js 时跳过。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { afterEach, describe, expect, it, onTestFinished } from 'vitest'
import { UiConversation } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'

const PLUGIN_ID = '@deepseek-ai/dsh-client-ui-trajectory'

interface Handoff {
  id: string
  factory: (require: (spec: string) => unknown) => Record<string, unknown>
  meta?(): {
    stylesheets?: Readonly<Record<string, {
      text(context: { asset(reference: string): string }): string
    }>>
  }
}
type Win = { __ModuleLoader__?: { load(h: Handoff): void } }

function readBundle(): string | undefined {
  try {
    // import.meta.url is http-scheme in the jsdom pool; vitest runs from the
    // repo root, so resolve the artifact repo-relatively instead.
    return readFileSync(resolve('packages/client/ui-trajectory/lib/client.js'), 'utf8')
  } catch {
    return undefined
  }
}

afterEach(() => {
  delete (window as Win).__ModuleLoader__
  for (const el of document.querySelectorAll('style')) el.remove()
})

describe('tsdown client artifact', () => {
  const code = readBundle()

  async function loadArtifact() {
    let handoff: Handoff | undefined
    ;(window as Win).__ModuleLoader__ = { load: (h) => { handoff = h } }
    // The implied-eval ban targets accidental string execution, not this
    // deliberate built-bundle fixture running in the window scope.
    // oxlint-disable-next-line typescript/no-implied-eval, typescript/no-unsafe-call
    new Function(code!)()
    expect(handoff).toBeDefined()
    const modules = new Map<string, unknown>([
      ['react', await import('react')],
      ['react/jsx-runtime', await import('react/jsx-runtime')],
      ['react-dom', await import('react-dom')],
      ['@tanstack/react-virtual', await import('@tanstack/react-virtual')],
      ['@deepseek-ai/dsh-client-store', await import('@deepseek-ai/dsh-client-store')],
      ['@deepseek-ai/dsh-client-ui-conversation/client', await import('@deepseek-ai/dsh-client-ui-conversation/client')],
      ['@deepseek-ai/dsh-client-ui-primitives/client', await import('@deepseek-ai/dsh-client-ui-primitives/client')],
    ])
    const exports = handoff!.factory((spec) => {
      if (!modules.has(spec)) throw new Error(`unexpected require: ${spec}`)
      return modules.get(spec)
    })
    return { handoff: handoff!, exports }
  }

  it.skipIf(code === undefined)('hands off with the manifest id and a DI-require factory', async () => {
    const { handoff, exports } = await loadArtifact()
    expect(handoff.id).toBe(PLUGIN_ID)
    expect(exports.apply).toBeTypeOf('function')
    expect(exports.inject).toEqual([
      'slots', 'sessions', 'uiSession', 'uiConversation', 'locale', 'remote', 'remote:toolResults',
    ])
  })

  it.skipIf(code === undefined)('registers only the trajectory view and removes it on disposal', async () => {
    const { exports } = await loadArtifact()
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const slots = new SlotRegistry(ctx)
    ctx.provide('uiSession', { provide: () => () => {} } as never)
    // The conversation entry's role: the ring must be declared before riders land.
    slots.register({
      name: 'root',
      children: { 'conversation.view': { kind: 'list', scope: 'session' } },
    }, (_p: { renderSlot?: unknown }) => null)
    // 只注册视图，不渲染会话内容，因此无需绑定分页数据。
    const sessions = { binding: () => undefined }
    ctx.provide('sessions', sessions)
    const uiConversation = new UiConversation(ctx, sessions as never)
    const { events, views } = uiConversation
    ctx.provide('remote', { $on: () => () => {} } as never)
    ctx.provide('remote:toolResults', {})
    ctx.provide('configForms', { get: () => stubConfigForm().scope } as never)
    const locale = await import('@deepseek-ai/dsh-client-locale/client')
    await ctx.plugin({ inject: [...locale.inject], apply: locale.apply })
    const fiber = ctx.plugin(exports as { apply: (ctx: Context) => void })
    await fiber.await()
    expect(slots.entries('conversation.view').map(e => e.options.id)).toEqual(['trajectory'])
    expect(events.entries().length).toBeGreaterThan(0)
    expect(views.entries()).toHaveLength(1)
    await fiber.dispose()
    expect(slots.entries('conversation.view')).toHaveLength(0)
    expect(events.entries()).toEqual([])
    expect(views.entries()).toEqual([])
  })

  it.skipIf(code === undefined)('provides stylesheet text through metadata without injecting it during factory execution', async () => {
    const before = [...document.querySelectorAll('style')]
    const { handoff } = await loadArtifact()
    expect([...document.querySelectorAll('style')]).toEqual(before)
    expect(typeof handoff.meta).toBe('function')
    const stylesheets = handoff.meta!().stylesheets
    expect(stylesheets).toBeDefined()
    const resources = Object.entries(stylesheets!)
    expect(resources.length).toBeGreaterThan(0)
    for (const [path, stylesheet] of resources) {
      expect(path).toMatch(/^src\/client\/.+\.css$/u)
      expect(typeof stylesheet.text).toBe('function')
      const text = stylesheet.text({ asset: reference => reference })
      expect(text).toBeTypeOf('string')
      expect(text.trim().length).toBeGreaterThan(0)
      expect(text).toMatch(/\{[^}]+\}/)
    }
    expect([...document.querySelectorAll('style')]).toEqual(before)
  })
})
