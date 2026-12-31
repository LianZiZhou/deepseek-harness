/** 把 Drafts 页和它的导航图标加入设置。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { IconEditOutlineMedium, IconEditOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { DraftsSection, type DraftsSectionInjected } from './DraftsSection.tsx'
import type { DraftLibrary } from './library.ts'
import { de, DRAFTS_LOCALE, en, es, fr, ja, pt, ru, zh } from './locales.ts'
import type { DraftPreferences } from './preferences.ts'

const SECTION_ID = 'drafts'

/** Drafts 页依赖的草稿数据和导航。 */
export interface DraftsSectionPorts {
  readonly library: DraftLibrary
  readonly preferences: DraftPreferences
  readonly openSession: (id: SessionId) => void
}

/**
 * 注册 Drafts 设置页、导航图标和文案，随 Context 一起移除。
 * @param ctx - Client 根 Context。
 * @param ports - 草稿库、草稿设置和导航。
 */
export function registerDraftsSection(ctx: Context, { library, preferences, openSession }: DraftsSectionPorts): void {
  ctx.effect(() => ctx.locale.register(DRAFTS_LOCALE, { zh, en, ja, es, fr, de, ru, pt }), 'ui-conversation: drafts dictionaries')
  const t = ctx.locale.bind(DRAFTS_LOCALE)
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: SECTION_ID,
    // 在限流恢复（24.75）之后、远程连接（25）之前。
    order: 24.8,
    label: () => t('nav'),
    locale: DRAFTS_LOCALE,
    inject: (): DraftsSectionInjected => ({
      hooks: {
        drafts: library, separate: preferences.separate, confirm: preferences.confirm, failed: preferences.failed, locale: ctx.locale,
      },
      setPreference: (field, value) => { preferences.set(field, value) },
      openDraft: openSession,
      removeDrafts: ids => library.remove(ids),
    }),
  }, DraftsSection))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({ name: 'settings.section.icon', id: SECTION_ID }, DraftsIcon))
}

/** 设置导航里的图标，选中时用较粗的一款。 */
function DraftsIcon({ size, active }: PropsRuntime<'settings.section.icon'>) {
  return active ? <IconEditOutlineMedium size={size} /> : <IconEditOutlineRegular size={size} />
}
