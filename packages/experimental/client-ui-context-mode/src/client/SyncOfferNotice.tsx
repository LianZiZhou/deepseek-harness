/** 对话输入区上方的一行提示：这台电脑上有其他程序的 context-mode 数据，可以到插件设置页开启同步。 */
import { useCallback, useEffect } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { GlyphButton, IconCloseOutlineRegular, IconDatabaseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { resolveWorkingDirectory } from '@deepseek-ai/dsh-util-workspace-path'
import type {} from '@deepseek-ai/dsh-working-directory/types'
import type { NS } from './locales.ts'
import type { SyncOfferInjected } from './sync.ts'
import css from './SyncOfferNotice.module.css'

/** Props of the offer entry in the input dock. */
export type SyncOfferNoticeProps = PropsRuntime<'conversation.input.dock'> & PropsLocale<typeof NS> & InjectFace<SyncOfferInjected>

/**
 * 渲染开启同步的提示。链接和关闭按钮都算作答复，答复后同一目录不再提示。
 * @param props - 会话的工作目录读数、每个目录的答复、插件页导航是否可用，以及答复操作。
 * @returns 一行提示；会话没有本地工作目录、Host 不要求提示或插件页不可用时为 null。
 */
export function SyncOfferNotice(props: SyncOfferNoticeProps) {
  const { useSession, useProjection, useContextModeOffers, useContextModeNavigation, checkOffer, openSyncSettings, dismissOffer, t } = props
  // 选择了远程执行主机的会话没有本地目录，共享目录只和本机的目录同步。
  const remote = (useProjection('workingDirectoryHost') ?? undefined) !== undefined
  const local = resolveWorkingDirectory(useProjection('workingDirectory'), useSession(session => session.cwd))
  const directory = remote ? undefined : local
  const offer = useContextModeOffers(offers => directory === undefined ? undefined : offers[directory])
  const navigation = useContextModeNavigation(value => value)
  useEffect(() => { if (directory !== undefined) checkOffer(directory) }, [directory, checkOffer])
  const onOpen = useCallback(() => { if (directory !== undefined) openSyncSettings(directory) }, [directory, openSyncSettings])
  const onDismiss = useCallback(() => { if (directory !== undefined) dismissOffer(directory) }, [directory, dismissOffer])
  if (offer?.show !== true || !navigation) return null
  return (
    <div className={css.seat}>
      <div className={css.notice} role="status">
        <IconDatabaseOutlineRegular className={css.icon} size={16} aria-hidden="true" />
        <span className={css.body}>
          <span className={css.text}>{t(offer.hasRecords ? 'offerRecords' : 'offerFound')}</span>
          <button type="button" className={css.link} onClick={onOpen}>{t('offerLink')}</button>
        </span>
        <GlyphButton label={t('offerDismiss')} onClick={onDismiss}><IconCloseOutlineRegular size={14} /></GlyphButton>
      </div>
    </div>
  )
}
