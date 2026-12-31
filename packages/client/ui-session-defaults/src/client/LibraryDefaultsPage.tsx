/** 资源库的“新会话默认”页，以及它在左侧列表里的图标。 */
import type { ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { IconNewChatOutlineRegular, PageRoot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { DefaultsEditor } from './DefaultsEditor.tsx'
import { DefaultsGate, type DefaultsEditorInjected } from './EditorParts.tsx'

/** 完整的组件属性。 */
export type LibraryDefaultsPageProps =
  PropsRuntime<'library.page'> & PropsLocale<'settings.sessionDefaults'> & InjectFace<DefaultsEditorInjected>

/**
 * 画资源库要求的部分。
 * @param props - 组合后的插槽属性。
 * @returns 图标或页面；这一页没有可数的条目，数量处没有内容。
 */
export function LibraryDefaultsPage(props: LibraryDefaultsPageProps): ReactNode {
  const { t, view } = props
  switch (view) {
    case 'icon': return <IconNewChatOutlineRegular size={16} />
    case 'count': return null
    case 'page': return (
      <PageRoot entry={null}>
        <DefaultsGate title={t('library.title')} face={props}>{parts => <DefaultsEditor {...parts} title={t('library.title')} />}</DefaultsGate>
      </PageRoot>
    )
    /* v8 ignore next 2 -- 各部分是封闭的联合类型。 */
    default: return assertNever(view)
  }
}
