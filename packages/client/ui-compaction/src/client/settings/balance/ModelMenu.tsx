/** 从目录里选一个模型的菜单，带搜索框。 */

import { useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { ModelCatalogModel } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { CompactionSettingsTranslate } from '../locales.ts'
import type { ModelCatalogState } from '../model-catalog.ts'
import type { ModelNames } from '../model-names.ts'
import { SelectMenu } from '../SelectMenu.tsx'
import type { ModelRoute } from './plan.ts'

/** {@link ModelMenu} 的属性。 */
export interface ModelMenuProps {
  /** 菜单按钮的 id，在页面内唯一。 */
  readonly id: string
  /** 选模型的用途，和模型名一起作为按钮的名称。 */
  readonly label: string
  /** 选中的模型；目录没有默认模型且用户没选过时为空。 */
  readonly route: ModelRoute | undefined
  readonly catalog: ModelCatalogState
  readonly names: ModelNames
  /** 在标题旁边时不画底色。 */
  readonly quiet?: boolean
  readonly t: CompactionSettingsTranslate
  readonly onSelect: (route: ModelRoute) => void
}

/** Key of a menu row: ids of providers and models can hold any character. */
function routeKey(route: ModelRoute): string {
  return JSON.stringify([route.provider, route.model])
}

/**
 * 渲染菜单。
 * @param props - 选中的模型、目录和回调。
 * @returns 菜单按钮；没有选中模型且目录为空时不渲染。
 */
export function ModelMenu({ id, label, route, catalog, names, quiet = false, t, onSelect }: ModelMenuProps): ReactNode {
  const [query, setQuery] = useState('')
  const indexes = useMemo(() => catalog.groups.map(group => ({
    group,
    index: new TextSearchIndex(group.models, (model: ModelCatalogModel) => ({ fuzzy: [model.name, model.id, group.name], substring: [] })),
  })), [catalog.groups])
  const items = useMemo((): MenuEntry[] => indexes.flatMap(({ group, index }): MenuEntry[] => {
    const models = index.search(query)
    return models.length === 0
      ? []
      : [
        { type: 'label', id: `provider:${group.id}`, text: group.name },
        ...models.map(model => ({ id: routeKey({ provider: group.id, model: model.id }), label: model.name })),
      ]
  }), [indexes, query])
  const select = useCallback((key: string): void => {
    const [provider, model] = JSON.parse(key) as [string, string]
    onSelect({ provider, model })
  }, [onSelect])
  if (route === undefined && catalog.groups.length === 0) return null
  return (
    <SelectMenu
      id={id}
      label={label}
      value={route === undefined ? t('modelSize.choose') : names.model(route.provider, route.model)}
      items={items}
      selected={route === undefined ? '' : routeKey(route)}
      disabled={false}
      quiet={quiet}
      search={{ label: t('model.search'), value: query, emptyMessage: t('model.searchEmpty'), onChange: setQuery }}
      onSelect={select}
    />
  )
}
