/** 供应商与模型的限流恢复偏好。复选框只选择编辑目标，不授予自动继续权限。 */
import { useCallback, useEffect, useId, useMemo, useState, type ChangeEvent, type ReactNode } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ModelCatalogState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import {
  Button, Checkbox, ChoiceMenu, IconSearchOutlineRegular, Input, PageCard, PageRowsSkeleton, SegmentedControl, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { changeRateLimits } from '@deepseek-ai/dsh-command-continue/rules'
import type { RateLimitMode, RateLimitSettings } from '@deepseek-ai/dsh-command-continue/types'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { rateLimitRows, type RateLimitRow } from './rate-limit-list.ts'
import css from './RateLimitSettingsPage.module.css'

type Snapshot = ConfigFormSnapshot<RateLimitSettings>
type Provider = { id: string; name: string }
type Edit = RateLimitMode | 'inherit'
type Tab = 'providers' | 'models'
type Copy = PropsLocale<'chat'>['t']

/** 设置页只消费配置、模型目录与相关读写操作。 */
export interface RateSettingsInjected {
  hooks: { rateSettings: ObservableSnapshot<Snapshot>; rateCatalog: ObservableSnapshot<ModelCatalogState> }
  listProviders: () => Promise<readonly Provider[]>
  retry: () => void
  save: (previous: Snapshot, next: RateLimitSettings) => Promise<boolean>
}

type Props = Pick<PropsRuntime<'settings.section'>, 'useRemoteAccess'> & PropsLocale<'chat'> & InjectFace<RateSettingsInjected>

const PAGE_SIZE = 40
const modes: readonly Edit[] = ['auto', 'ask', 'off', 'inherit']

function RuleMenu({ row, disabled, choose, t }: {
  row?: RateLimitRow
  disabled: boolean
  choose: (mode: Edit) => void
  t: Copy
}): ReactNode {
  const model = row?.model !== undefined
  const items = useMemo(() => modes.filter(mode => mode !== 'inherit' || row === undefined || model).map(id => ({
    id, label: id === 'inherit' && model ? t('rateSettings.follow') : t(`rateSettings.${id}`),
  })), [model, row, t])
  const inherited = model && !row.own
  const label = row === undefined ? t('rateSettings.batchLabel') : t('rateSettings.edit', { name: row.address })
  const mode = row === undefined ? t('rateSettings.batch') : t(`rateSettings.${row.mode}`)
  const select = useCallback((id: string) => {
    const choice = items.find(item => item.id === id)
    if (choice !== undefined) choose(choice.id)
  }, [choose, items])
  return (
    <ChoiceMenu bare label={label} items={items} disabled={disabled} onSelect={select}
      value={mode}
      {...row === undefined ? {} : { selected: inherited ? 'inherit' : row.mode }} />
  )
}

function TargetRow({ row, checked, locked, select, edit, t }: {
  row: RateLimitRow
  checked: boolean
  locked: boolean
  select: (targets: readonly RateLimitRow[], checked: boolean) => void
  edit: (targets: readonly RateLimitRow[], mode: Edit) => Promise<void>
  t: Copy
}): ReactNode {
  const toggle = useCallback((value: boolean) => { select([row], value) }, [select, row])
  const choose = useCallback((mode: Edit) => { void edit([row], mode) }, [edit, row])
  return (
    <div className={css.row} role="group" aria-label={t('rateSettings.select', { name: row.address })}
      data-rate-provider={row.provider} data-rate-model={row.model}>
      <div className={css.identity}>
        <Checkbox className={css.check} label={row.name} checked={checked} disabled={locked} onChange={toggle} />
        {(row.detail !== '' || row.unavailable) && <div className={css.detail}>
          {row.detail}
          {row.unavailable && <span>{t('rateSettings.unavailable')}</span>}
        </div>}
      </div>
      <div className={css.mode}>
        {row.model !== undefined && !row.own && <span>{t('rateSettings.follow')}</span>}
        <RuleMenu row={row} t={t} disabled={locked} choose={choose} />
      </div>
    </div>
  )
}

function RuleEditor({ settings, rows, locked, update, t }: {
  settings: RateLimitSettings
  rows: readonly RateLimitRow[]
  locked: boolean
  update: (next: RateLimitSettings) => Promise<boolean>
  t: Copy
}): ReactNode {
  const group = useId()
  const [tab, setTab] = useState<Tab>('providers')
  const [query, setQuery] = useState('')
  const [onlyRules, setOnlyRules] = useState(false)
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set())
  const [limit, setLimit] = useState(PAGE_SIZE)
  const chosen = useMemo(() => rows.filter(row => selection.has(row.key)), [rows, selection])
  const providerCount = chosen.filter(row => row.model === undefined).length
  const modelCount = chosen.length - providerCount
  const index = useMemo(() => new TextSearchIndex(rows, row => ({
    fuzzy: [row.name, row.provider, row.model, row.detail, t(`rateSettings.${row.mode}`)],
    substring: [row.address, row.unavailable ? t('rateSettings.unavailable') : '',
      row.model !== undefined && !row.own ? t('rateSettings.follow') : ''],
  })), [rows, t])
  const matches = useMemo(() => index.search(query).filter(row =>
    (tab === 'models') === (row.model !== undefined) && (!onlyRules || row.own)), [index, query, tab, onlyRules])
  const count = matches.filter(row => selection.has(row.key)).length
  const select = useCallback((targets: readonly RateLimitRow[], checked: boolean) => {
    setSelection((previous) => {
      const next = new Set(previous)
      for (const row of targets) {
        if (checked) next.add(row.key)
        else next.delete(row.key)
      }
      return next
    })
  }, [])
  const edit = useCallback(async (targets: readonly RateLimitRow[], mode: Edit, batch = false) => {
    if (locked || targets.length === 0) return
    const next = changeRateLimits(settings, targets, mode)
    if (await update(next) && batch) setSelection(new Set())
  }, [locked, settings, update])
  const applyBatch = useCallback((mode: Edit) => { void edit(chosen, mode, true) }, [chosen, edit])
  const selectResults = useCallback((checked: boolean) => { select(matches, checked) }, [matches, select])
  const clear = useCallback(() => { setSelection(new Set()) }, [])
  const more = useCallback(() => { setLimit(n => n + PAGE_SIZE) }, [])
  const switchTab = useCallback((next: Tab) => { setTab(next); setQuery(''); setLimit(PAGE_SIZE) }, [])
  const search = useCallback((event: ChangeEvent<HTMLInputElement>) => { setQuery(event.currentTarget.value); setLimit(PAGE_SIZE) }, [])
  const filter = useCallback((value: boolean) => { setOnlyRules(value); setLimit(PAGE_SIZE) }, [])
  return (
    <section className={css.rules} data-rate-limit-tab={tab} aria-labelledby={`${group}-title`}>
      <div>
        <h3 id={`${group}-title`} className={css.title}>{t('rateSettings.rules')}</h3>
        <p className={css.hint}>{t('rateSettings.rulesHint')}</p>
      </div>
      <div className={css.filters}>
        <SegmentedControl<Tab> id={group} kind="radio" label={t('rateSettings.list')} value={tab} className={css.tabs}
          options={[
            { value: 'providers', label: t('rateSettings.providers'), ...providerCount ? { note: String(providerCount) } : {} },
            { value: 'models', label: t('rateSettings.models'), ...modelCount ? { note: String(modelCount) } : {} },
          ]}
          onChange={switchTab} />
        <Input className={css.search ?? ''} type="search" icon={<IconSearchOutlineRegular size={16} />}
          placeholder={t('rateSettings.search')} aria-label={t('rateSettings.search')} value={query}
          onChange={search} />
        <Checkbox className={css.check} checked={onlyRules} label={t('rateSettings.onlyRules')}
          onChange={filter} />
      </div>
      <PageCard>
        <div className={css.bar}>
          <Checkbox className={css.check} label={t('rateSettings.selectAll')} checked={count > 0 && count === matches.length}
            indeterminate={count > 0 && count < matches.length} disabled={locked || matches.length === 0}
            onChange={selectResults} />
          <div className={css.bulk}>
            {chosen.length > 0 && <>
              <span className={css.hint} role="status">{t('rateSettings.selected', { count: chosen.length })}</span>
              <Button size="sm" disabled={locked} onClick={clear}>{t('rateSettings.clear')}</Button>
            </>}
            <RuleMenu t={t} disabled={locked || chosen.length === 0} choose={applyBatch} />
          </div>
        </div>
        {matches.slice(0, limit).map(row => (
          <TargetRow key={row.key} row={row} checked={selection.has(row.key)} locked={locked} select={select} edit={edit} t={t} />
        ))}
        {matches.length === 0 && <div className={css.empty}>{t(rows.length ? 'rateSettings.noMatch' : 'rateSettings.empty')}</div>}
        {matches.length > limit && <div className={css.empty}>
          <Button size="sm" onClick={more}>{t('rateSettings.more')}</Button>
        </div>}
      </PageCard>
    </section>
  )
}

/**
 * 展示总开关和两级覆盖规则。每次提交后以 Host 确认的设置为准。
 * @param props - 设置快照、目录和宿主操作。
 * @returns 限流恢复设置页。
 */
export function RateLimitSettingsPage({
  useRateSettings, useRateCatalog, useRemoteAccess, listProviders, save, retry, t,
}: Props): ReactNode {
  const state = useRateSettings(snapshot => snapshot)
  const catalog = useRateCatalog(snapshot => snapshot)
  const canWrite = useRemoteAccess('settings/mutate')
  const [providers, setProviders] = useState<readonly Provider[]>([])
  const [readFailed, setReadFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const reload = useCallback(() => { setAttempt(n => n + 1); retry() }, [retry])
  const [write, setWrite] = useState<'pending' | 'failed' | 'idle'>('idle')
  const hint = useId()
  const settings = state.value
  useEffect(() => {
    let active = true
    void listProviders().then((value) => {
      if (active) { setProviders(value); setReadFailed(false) }
    }, () => { if (active) setReadFailed(true) })
    return () => { active = false }
  }, [listProviders, catalog.value, attempt])
  const rows = useMemo(() => settings === undefined ? [] : rateLimitRows(catalog.value, settings, providers),
    [catalog.value, settings, providers])
  const readOnly = !state.writable || !canWrite
  const busy = write === 'pending'
  const loading = catalog.status === 'loading' || catalog.status === 'idle'
  const failed = catalog.status === 'error' || readFailed || (catalog.value?.failures.length ?? 0) > 0
  const update = useCallback(async (next: RateLimitSettings): Promise<boolean> => {
    if (busy || readOnly) return false
    setWrite('pending')
    try {
      const accepted = await save(state, next)
      setWrite(accepted ? 'idle' : 'failed')
      return accepted
    } catch {
      setWrite('failed')
      return false
    }
  }, [busy, readOnly, save, state])
  const setEnabled = useCallback((autoResumeEnabled: boolean) => {
    if (settings !== undefined) void update({ ...settings, autoResumeEnabled })
  }, [settings, update])
  if (state.status !== 'ready' || settings === undefined) return <PageRowsSkeleton label={t('rateSettings.loading')} />
  return (
    <div className={css.page} data-rate-limit-settings>
      <header className={css.head}>
        <h2>{t('rateSettings.title')}</h2>
        <p>{t('rateSettings.intro')}</p>
      </header>
      <PageCard>
        <div className={css.master}>
          <div>
            <div className={css.title}>{t('rateSettings.enable')}</div>
            <p className={css.hint} id={hint}>{t('rateSettings.enableHint')}</p>
          </div>
          <Switch checked={settings.autoResumeEnabled} label={t('rateSettings.enable')} describedBy={hint}
            busy={busy} disabled={readOnly} onChange={setEnabled} />
        </div>
      </PageCard>
      {readOnly && <p role="status" className={css.hint}>{t('rateSettings.readOnly')}</p>}
      {!settings.autoResumeEnabled && <p role="status" className={css.hint}>{t('rateSettings.paused')}</p>}
      {write === 'failed' && <p className={css.error} role="alert">{t('rateSettings.saveFailed')}</p>}
      {failed && <div role="status" className={css.notice}>
        {t('rateSettings.catalogFailed')}
        <Button size="sm" variant="outline" disabled={loading} onClick={reload}>{t('rateSettings.retry')}</Button>
      </div>}
      {loading && rows.length === 0 ? <PageRowsSkeleton label={t('rateSettings.loading')} />
        : <RuleEditor settings={settings} rows={rows} locked={busy || readOnly} update={update} t={t} />}
    </div>
  )
}
