/** The running page: every running agent, subagent, command, and terminal of all Sessions, grouped by kind. */

import { memo, useCallback, type ReactNode } from 'react'
import {
  IconAgentPresetOutlineRegular, IconAgentsOutlineRegular, IconPlayOutlineRegular, IconTerminalOutlineRegular, IconWindowOutlineRegular,
  PageBlank, PageHeading, PageRow, PageRows, Tag, type IconProps,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { Elapsed } from './Elapsed.tsx'
import type { NS } from './locales.ts'
import { RUNNING_KINDS, type RunningItem, type RunningKind } from './running-items.ts'
import { StopControl } from './StopControl.tsx'
import css from './RunningPage.module.css'

/** Business face of the page. */
export interface RunningPageInjected {
  readonly hooks: { readonly items: ObservableSnapshot<readonly RunningItem[]> }
  /** Show the item's Session, and a terminal in its Sidebar. */
  readonly open: (item: RunningItem) => void
  /** Stop the item; resolves to whether the Host accepted the request. */
  readonly stop: (item: RunningItem) => Promise<boolean>
}

/** Full props of the page. */
export type RunningPageProps = PropsRuntime<'main'> & InjectFace<RunningPageInjected> & PropsLocale<typeof NS>

const ICONS: Record<RunningKind, (props: IconProps) => ReactNode> = {
  agent: IconAgentPresetOutlineRegular,
  subagent: IconAgentsOutlineRegular,
  command: IconTerminalOutlineRegular,
  terminal: IconWindowOutlineRegular,
}

interface RunningRowProps extends Pick<RunningPageInjected, 'open' | 'stop'> {
  readonly item: RunningItem
  readonly t: TranslateNS<typeof NS>
}

const RunningRow = memo(function RunningRow({ item, open, stop, t }: RunningRowProps): ReactNode {
  const onOpen = useCallback((): void => { open(item) }, [item, open])
  const onStop = useCallback(() => stop(item), [item, stop])
  const Icon = ICONS[item.kind]
  const owned = item.sessionId !== undefined
  return (
    <PageRow id={`${item.kind}:${item.id}`} name={item.name} onOpen={owned ? onOpen : undefined} icon={<Icon size={16} />}
      meta={[...owned ? [] : [t('unowned')], ...item.owner === undefined ? [] : [item.owner], ...item.facts]}
      tags={(
        <>
          {item.waiting === true ? <Tag tone="warning">{t('tag.waiting')}</Tag> : null}
          {item.foreground === true ? <Tag tone="neutral">{t('tag.foreground')}</Tag> : null}
          {item.byAgent === true ? <Tag tone="neutral">{t('tag.agent')}</Tag> : null}
        </>
      )}
      end={(
        <>
          {item.since === undefined ? null : <Elapsed since={item.since} className={css.elapsed} t={t} />}
          {owned ? <StopControl name={item.name} stopping={item.stopping === true} onStop={onStop} t={t} /> : null}
        </>
      )}
    />
  )
}, (previous, next) => previous.t === next.t && previous.open === next.open && previous.stop === next.stop
  // The list builds new items on every change, and most rows stay equal.
  && JSON.stringify(previous.item) === JSON.stringify(next.item))

/**
 * Render the page. A group without items is left out.
 * @param props - the items hook, the actions, and copy.
 * @returns the page.
 */
export function RunningPage({ useItems, open, stop, t }: RunningPageProps): ReactNode {
  const items = useItems(value => value)
  return (
    <div className={css.page}>
      <div className={css.scroll}>
        <div className={css.content}>
          <PageHeading title={t('panel')} count={items.length === 0 ? undefined : items.length} />
          {items.length === 0
            ? <PageBlank icon={<IconPlayOutlineRegular size={20} />} title={t('empty.title')} hint={t('empty.hint')} />
            : RUNNING_KINDS.map((kind) => {
              const group = items.filter(item => item.kind === kind)
              if (group.length === 0) return null
              const label = t(`group.${kind}`)
              return (
                <section key={kind} className={css.group}>
                  <h3 className={css.groupTitle}>
                    {label}
                    <span className={css.groupCount}>{group.length}</span>
                  </h3>
                  <PageRows label={label}>
                    {group.map(item => <RunningRow key={item.id} item={item} open={open} stop={stop} t={t} />)}
                  </PageRows>
                </section>
              )
            })}
        </div>
      </div>
    </div>
  )
}
