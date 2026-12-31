/** Drafts 设置页：两项草稿设置，以及本设备上保存的全部草稿。 */
import { useCallback, useId, type ReactNode } from 'react'
import { IconWarningOutlineRegular, PageCard, PageField, PageRowsSkeleton, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { CONFIRM_DRAFT_REMOVAL_FIELD, SEPARATE_WORKSPACE_DRAFTS_FIELD } from '../../submission-settings.ts'
import { DraftList } from './DraftList.tsx'
import type { SavedDraft } from './library.ts'
import type { DRAFTS_LOCALE } from './locales.ts'
import type { DraftPreferenceField } from './preferences.ts'
import css from './DraftsSection.module.css'

/** 注册方提供的草稿、设置和操作。 */
export interface DraftsSectionInjected {
  hooks: {
    drafts: HostObservable<readonly SavedDraft[]>
    separate: HostObservable<boolean>
    confirm: HostObservable<boolean>
    /** 最近一次保存设置是否失败。 */
    failed: HostObservable<boolean>
    locale: HostObservable<LocaleSnapshot>
  }
  setPreference: (field: DraftPreferenceField, value: boolean) => void
  openDraft: (id: SessionId) => void
  /** 删除草稿，返回因提交进行中而保留的 Session。 */
  removeDrafts: (ids: readonly SessionId[]) => readonly SessionId[]
}

/** Drafts 设置页的完整 props。 */
export type DraftsSectionProps =
  PropsRuntime<'settings.section'> & PropsLocale<typeof DRAFTS_LOCALE> & InjectFace<DraftsSectionInjected>

/**
 * 渲染 Drafts 设置页。
 * @param props - 草稿、设置、Session 和 Workspace 列表，以及打开和删除操作。
 * @returns 设置页内容。
 */
export function DraftsSection({
  useDrafts, useSeparate, useConfirm, useFailed, useLocale, useSessions, useWorkspaces, setPreference, openDraft, removeDrafts, close, t,
}: DraftsSectionProps): ReactNode {
  const warningId = useId()
  const drafts = useDrafts(value => value)
  const separate = useSeparate(value => value)
  const confirm = useConfirm(value => value)
  const failed = useFailed(value => value)
  const locale = useLocale(value => value.active)
  const sessions = useSessions(value => value)
  const workspaces = useWorkspaces(value => value)
  const open = useCallback((id: SessionId): void => {
    openDraft(id)
    close()
  }, [openDraft, close])
  const keepSeparate = useCallback((next: boolean): void => { setPreference(SEPARATE_WORKSPACE_DRAFTS_FIELD, next) }, [setPreference])
  const askFirst = useCallback((next: boolean): void => { setPreference(CONFIRM_DRAFT_REMOVAL_FIELD, next) }, [setPreference])
  return (
    <div className={css.page}>
      <h2 className={css.title}>{t('nav')}</h2>
      <PageCard>
        <PageField compact label={t('separate.title')} hint={t('separate.hint')}>
          <Switch checked={separate} label={t('separate.title')} onChange={keepSeparate} />
        </PageField>
        <PageField compact label={t('confirm.title')}>
          <Switch checked={confirm} label={t('confirm.title')} describedBy={confirm ? undefined : warningId} onChange={askFirst} />
        </PageField>
      </PageCard>
      {failed ? <p role="alert" className={css.error}>{t('saveFailed')}</p> : null}
      {confirm ? null : (
        <p id={warningId} role="status" className={css.warning}>
          <IconWarningOutlineRegular size={16} aria-hidden="true" />
          <span>{t('confirm.off')}</span>
        </p>
      )}
      {sessions.phase !== 'ready' || workspaces.phase !== 'ready' ? <PageRowsSkeleton label={t('loading')} /> : (
        <DraftList drafts={drafts} sessions={sessions} workspaces={workspaces} confirm={confirm} locale={locale}
          open={open} remove={removeDrafts} t={t} />
      )}
      <p className={css.footer}>{t('footer')}</p>
    </div>
  )
}
