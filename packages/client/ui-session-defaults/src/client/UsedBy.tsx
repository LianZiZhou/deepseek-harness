/** 资源库列表里的一行在哪些层作为默认值：第一层的图标和名称，以及其余的数量。 */
import { useEffect, type ReactNode } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { FactoryComponentPropsOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import { layersUsing, type TargetUse } from '@deepseek-ai/dsh-session-defaults/resolve'
import type { SessionDefaultsView } from '@deepseek-ai/dsh-session-defaults/types'
import { layerName } from './catalog.ts'
import { LAYERS } from './layers.ts'
import { useCatalog } from './use-catalog.ts'
import css from './Parts.module.css'

/** 来源标记的完整属性。 */
export type UsedByProps = FactoryComponentPropsOf<'sessionDefaults.usedBy'>

/**
 * 画一项内容的“默认用于”标记。
 * @param props - 内容和已保存的各层。
 * @returns 标记；没有任何一层使用它时不画。
 */
export function UsedBy(props: UsedByProps): ReactNode {
  const { item, load, useSaved } = props
  const view = useSaved(state => state.view)
  useEffect(() => { load() }, [load])
  if (view === null) return null
  const [first, ...rest] = layersUsing(view.settings, item)
  return first === undefined ? null : <Mark {...props} view={view} first={first} rest={rest} />
}

function Mark({ view, first, rest, ...props }: UsedByProps & {
  readonly view: SessionDefaultsView
  readonly first: TargetUse
  readonly rest: readonly TargetUse[]
}): ReactNode {
  const { t } = props
  const catalog = useCatalog(props, view.groups)
  const Icon = LAYERS[first.scope.kind].icon
  const [name = '', ...others] = [first, ...rest].map(({ scope }) => layerName(scope, catalog, t))
  const names = [name, ...others].join(t('list.separator'))
  return (
    <Tooltip label={names} side="top" delayMs={300} portal>
      <span className={css.usedBy} role="img" tabIndex={0} aria-label={t('field.named', { field: t('targets'), value: names })}>
        <Icon size={14} />
        <span className={css.usedByName}>{name}</span>
        {others.length > 0 && <span className={css.usedByMore}>{t('targets.more', { count: others.length })}</span>}
      </span>
    </Tooltip>
  )
}
