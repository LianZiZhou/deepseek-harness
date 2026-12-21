/** 仅在用户请求翻译时加载模型和主机偏好，发送前保留可编辑的本地草稿。 */
import { useCallback, useMemo, useState, type ChangeEvent, type ReactNode } from 'react'
import { Button, Input, Menu, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TranslationSettings } from '../translation-settings.ts'
import type { Translate } from './presentation.ts'
import type { TranslationActions, TranslationResult } from './translation.ts'
import css from './OverviewTranslation.module.css'

interface Props {
  readonly name: string
  readonly markdown: string
  readonly actions: TranslationActions
  readonly t: Translate
}

type Options = Awaited<ReturnType<TranslationActions['load']>>

/**
 * 翻译原始 Markdown，不依赖页面中渲染出的片段。
 * @param props - 当前概述、翻译操作和界面文案。
 * @returns 翻译入口及其确认对话框。
 */
export function OverviewTranslation(props: Props): ReactNode {
  const { actions, t } = props
  const [state, setState] = useState<Options | 'loading' | 'error' | null>(null)
  const close = useCallback(() => { setState(null) }, [])
  const load = useCallback(() => {
    setState('loading')
    void actions.load().then((options) => {
      setState(options.catalog.groups.some(group => group.models.length > 0) ? options : 'error')
    }, () => { setState('error') })
  }, [actions])
  return (
    <div className={css.actions}>
      <Button variant="outline" size="sm" onClick={load} disabled={state === 'loading'} aria-busy={state === 'loading'}>
        {t('translateOverview')}
      </Button>
      {state === 'error' && <span role="alert">{t('translationNoModels')}</span>}
      {state !== null && typeof state === 'object' && (
        <TranslationForm {...props} {...state} close={close} />
      )}
    </div>
  )
}

function Choice({ label, value, items, disabled, select }: {
  label: string
  value: string
  items: { id: string; label: string }[]
  disabled: boolean
  select: (id: string) => void
}): ReactNode {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => { setOpen(false) }, [])
  const toggle = useCallback(() => { setOpen(value => !value) }, [])
  const choose = useCallback((id: string) => { close(); select(id) }, [close, select])
  const current = items.find(item => item.id === value)?.label
  return (
    <div className={css.field}>
      {label}
      <Menu open={open} items={items} selectedId={value} portal autoFocus
        onClose={close} onSelect={choose}
        anchor={(
          <Button variant="outline" aria-haspopup="menu" aria-expanded={open} aria-label={`${label}: ${current}`}
            disabled={disabled} onClick={toggle}>
            <span className={css.value}>{current}</span>
          </Button>
        )} />
    </div>
  )
}

function TranslationForm({ name, markdown, catalog, preferences, actions, t, close }: Props & Options & { close: () => void }): ReactNode {
  const routes = useMemo(() => catalog.groups.flatMap(group => group.models.map(model => ({
    id: JSON.stringify([group.id, model.id]), label: `${group.name} / ${model.name}`,
    provider: group.id, model: model.id, reasoning: model.reasoning,
  }))), [catalog])
  const [prefs, setPrefs] = useState(preferences)
  const [draft, setDraft] = useState<TranslationSettings>(() => preferences.saved ?? {
    provider: catalog.default.provider, model: catalog.default.model,
    effort: catalog.default.reasoningEffort ?? '', language: '', instructions: '',
  })
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<TranslationResult | 'saveFailed' | null>(null)
  const savedRoute = routes.find(row => row.provider === draft.provider && row.model === draft.model)
  const route = savedRoute ?? routes[0]
  const efforts = route?.reasoning?.efforts ?? []
  const preferred = savedRoute && efforts.find(level => level.id === draft.effort)
  const effort = preferred ?? efforts.find(level => level.id === route?.reasoning?.defaultEffort) ?? efforts[0]
  const settings = useMemo(() => ({
    ...draft, provider: route?.provider ?? draft.provider, model: route?.model ?? draft.model, effort: effort?.id ?? '',
  }), [draft, route, effort])
  const recovery = result && typeof result === 'object' && 'open' in result ? result : undefined
  const change = useCallback((fields: Partial<TranslationSettings>): void => {
    setDraft({ ...settings, ...fields })
    setResult(null)
  }, [settings])
  const chooseModel = useCallback((id: string) => {
    const selected = routes.find(row => row.id === id)
    if (selected) change({ provider: selected.provider, model: selected.model, effort: '' })
  }, [routes, change])
  const chooseEffort = useCallback((id: string) => { change({ effort: id }) }, [change])
  const setLanguage = useCallback((event: ChangeEvent<HTMLInputElement>) => { change({ language: event.target.value }) }, [change])
  const setNotes = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => { change({ instructions: event.target.value }) }, [change])
  const dismiss = useCallback(() => { if (!busy) close() }, [busy, close])
  const open = useCallback(() => { recovery?.open(); close() }, [recovery, close])
  const save = useCallback(async (value: TranslationSettings | undefined): Promise<void> => {
    if (prefs.revision === undefined) return
    setBusy(true)
    try {
      setPrefs(await actions.save(value, prefs.revision))
      setResult(null)
    } catch {
      setResult('saveFailed')
    } finally {
      setBusy(false)
    }
  }, [actions, prefs.revision])
  const remember = useCallback(() => { void save(settings) }, [save, settings])
  const clear = useCallback(() => { void save(undefined) }, [save])
  const send = useCallback(() => {
    setBusy(true)
    const resolved = { ...settings, language: settings.language.trim() || t('translationLanguageDefault') }
    void actions.send(resolved, name, markdown, t('translationTitle', { name })).then((outcome) => {
      if (outcome.kind === 'sent') close()
      else { setResult(outcome); setBusy(false) }
    })
  }, [actions, settings, name, markdown, close, t])
  if (!route) return null
  return (
    <Modal open title={t('translateOverview')} closeLabel={t('close')} onClose={dismiss}
      className={css.dialog as string} contentClassName={css.content as string}
      description={t('translationDisclosure')} footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
          {recovery ? (
            <Button variant="primary" onClick={open}>{t('translationOpen')}</Button>
          ) : (
            <Button variant="primary" disabled={busy} onClick={send}>{t('translationSend')}</Button>
          )}
        </>
      )}>
      {recovery ? (
        <p role="alert">{t(recovery.kind === 'unknown' ? 'translationUnknown' : 'translationOpenFailed')}</p>
      ) : (
        <div className={css.form} aria-busy={busy}>
          <Choice label={t('translationModel')} items={routes} value={route.id} disabled={busy} select={chooseModel} />
          {effort && (
            <Choice label={t('translationEffort')} value={effort.id} disabled={busy} select={chooseEffort}
              items={efforts.map(level => ({ id: level.id, label: level.name }))} />
          )}
          <label className={css.field}>
            {t('translationLanguage')}
            <Input value={draft.language} disabled={busy} placeholder={t('translationLanguageDefault')}
              onChange={setLanguage} />
          </label>
          <label className={css.field}>
            {t('translationInstructions')}
            <textarea className={css.instructions} rows={3} value={draft.instructions} disabled={busy}
              onChange={setNotes} />
          </label>
          {prefs.revision !== undefined && (
            <>
              <span className={css.hint}>{t('translationShared')}</span>
              <div className={css.actions}>
                <Button disabled={busy} variant="outline" size="sm" onClick={remember}>{t('translationRemember')}</Button>
                {prefs.saved && <Button disabled={busy} size="sm" onClick={clear}>{t('translationClear')}</Button>}
              </div>
            </>
          )}
          {result === 'saveFailed' && <span role="alert">{t('translationSaveFailed')}</span>}
          {result && typeof result === 'object' && <span role="alert">{t(result.kind === 'uploadFailed' ? 'translationUploadFailed' : 'translationUnsent')}</span>}
        </div>
      )}
    </Modal>
  )
}
