// @vitest-environment jsdom
/** Drafts 页在设置中的注册：导航名称、图标，以及页面操作连到草稿库和设置。 */
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotTestRuntime, stubConfigForm, usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DraftsSectionInjected } from '../src/client/drafts/DraftsSection.tsx'
import { DraftLibrary } from '../src/client/drafts/library.ts'
import { en, zh } from '../src/client/drafts/locales.ts'
import { DraftPreferences } from '../src/client/drafts/preferences.ts'
import { registerDraftsSection } from '../src/client/drafts/register.tsx'
import type { ConversationSettings } from '../src/submission-settings.ts'

usePinnedBrowserLanguages('zh-CN')

async function bench() {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(async () => {
    cleanup()
    await runtime.dispose()
  })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  await runtime.root.declare({
    'settings.section': { kind: 'list', scope: 'root' }, 'settings.section.icon': { kind: 'list', scope: 'root' },
  }, () => null)
  const setting = (value: boolean) => {
    const store = createSnapshotStore(value)
    return {
      get: () => store.getSnapshot(), getSnapshot: () => store.getSnapshot(),
      subscribe: (listener: () => void) => store.subscribe(listener),
    }
  }
  const preferences = new DraftPreferences(
    { separateWorkspaceDrafts: setting(false), confirmDraftRemoval: setting(true) }, stubConfigForm<ConversationSettings>().scope,
  )
  const library = new DraftLibrary({ live: () => undefined, isPlacedText: () => false, releaseAttachment: vi.fn() })
  const openSession = vi.fn()
  const feature = await runtime.mount({
    inject: ['slots', 'locale'], apply: (ctx) => { registerDraftsSection(ctx, { library, preferences, openSession }) },
  }, {})
  return { runtime, locale, library, preferences, openSession, feature }
}

/** 读取注册行的注入函数；Slot 注册表不保留它的类型。 */
function injectOf(entry: { readonly inject?: unknown }): unknown {
  return entry.inject
}

describe('registerDraftsSection', () => {
  it('adds the page with its name in the current language, and removes it again', async () => {
    const { runtime, locale, feature } = await bench()
    const [page] = runtime.slots.entries('settings.section')
    expect(page!.options.id).toBe('drafts')
    expect(resolveSlotLabel(page!.options.label)).toBe(zh.nav)
    locale.setLocale('en')
    expect(resolveSlotLabel(page!.options.label)).toBe(en.nav)
    await feature.dispose()
    expect(runtime.slots.entries('settings.section')).toHaveLength(0)
    expect(runtime.slots.entries('settings.section.icon')).toHaveLength(0)
  })

  it('connects the page to the saved drafts, the settings, and the main view', async () => {
    const { runtime, library, preferences, openSession } = await bench()
    const [page] = runtime.slots.entries('settings.section')
    const face = (injectOf(page!) as () => DraftsSectionInjected)()
    expect(face.hooks).toMatchObject({ drafts: library, separate: preferences.separate, confirm: preferences.confirm })
    face.openDraft('one' as SessionId)
    expect(openSession).toHaveBeenCalledExactlyOnceWith('one')
    face.setPreference('confirmDraftRemoval', false)
    expect(preferences.confirm.getSnapshot()).toBe(false)
    const remove = vi.spyOn(library, 'remove')
    expect(face.removeDrafts(['one' as SessionId])).toEqual([])
    expect(remove).toHaveBeenCalledExactlyOnceWith(['one'])
  })

  it('draws a heavier icon for the open page', async () => {
    const { runtime } = await bench()
    const Icon = runtime.slots.entries('settings.section.icon')[0]!.component as (props: { size: number; active: boolean }) => ReactNode
    const glyph = (active: boolean): string | undefined =>
      render(<Icon size={16} active={active} />).container.querySelector('svg')?.dataset['icon']
    expect(glyph(false)).toBe('dsw-icon-edit-outline-regular')
    expect(glyph(true)).toBe('dsw-icon-edit-outline-medium')
  })
})
