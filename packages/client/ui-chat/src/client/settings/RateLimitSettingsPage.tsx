/** 供应商与模型的限流恢复偏好。复选框只选择编辑目标，不授予自动继续权限。 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { ModelCatalogState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import {
  Button, Checkbox, GlyphButton, HintMark, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconCloseOutlineRegular,
  IconCheckOutlineRegular, IconDisableOutlineRegular, IconEyeOffOutlineRegular, IconEyeOutlineRegular, IconLinkOutlineRegular,
  IconQuestionOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular,
  Input, PageCard, PageRowsSkeleton, Pill, Switch, Tag, Tooltip,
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
type Copy = PropsLocale<'chat'>['t']
type EditTargets = (targets: readonly RateLimitRow[], mode: Edit) => void
type SelectTargets = (targets: readonly RateLimitRow[], checked: boolean) => void

/** 设置页只消费配置、模型目录与相关读写操作。 */
export interface RateSettingsInjected {
  hooks: { rateSettings: ObservableSnapshot<Snapshot>; rateCatalog: ObservableSnapshot<ModelCatalogState> }
  listProviders: () => Promise<readonly Provider[]>
  retry: () => void
  save: (previous: Snapshot, next: RateLimitSettings) => Promise<boolean>
}

type Props = Pick<PropsRuntime<'settings.section'>, 'useRemoteAccess'> & PropsLocale<'chat'> & InjectFace<RateSettingsInjected>

/** 一个供应商下的可见内容；head 为 false 时供应商只作为模型的归属标题。 */
interface Group {
  readonly provider: RateLimitRow
  readonly head: boolean
  readonly models: RateLimitRow[]
}

const PAGE_SIZE = 40
const modes = ['auto', 'ask', 'off'] as const
/** 图例、批量按钮与行内控件共用的顺序，图标由此保持同一含义。 */
const edits: readonly Edit[] = ['inherit', ...modes]
const icons = {
  inherit: IconLinkOutlineRegular, auto: IconRefreshOutlineRegular, ask: IconQuestionOutlineRegular, off: IconDisableOutlineRegular,
}

function ModeIcon({ mode }: { mode: Edit }): ReactNode {
  const Icon = icons[mode]
  return <Icon size={16} aria-hidden="true" />
}

function editLabel(mode: Edit, t: Copy): string {
  return t(mode === 'inherit' ? 'rateSettings.follow' : `rateSettings.${mode}`)
}

/** 方向键只移动焦点，按下 Enter 或空格才保存，避免路过“自动继续”时误授权。 */
function walkModes(event: KeyboardEvent<HTMLDivElement>): void {
  const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key]
  if (step === undefined) return
  event.preventDefault()
  const radios = [...event.currentTarget.querySelectorAll<HTMLElement>('[role=radio]')]
  const index = radios.findIndex(radio => radio === document.activeElement)
  radios[(index + step + radios.length) % radios.length]?.focus()
}

function ModePicker({ row, readOnly, busy, edit, t }: {
  row: RateLimitRow
  readOnly: boolean
  busy: boolean
  edit: EditTargets
  t: Copy
}): ReactNode {
  const model = row.model !== undefined
  const value: Edit = model && !row.own ? 'inherit' : row.mode
  return (
    <div className={css.picker} role="radiogroup" aria-label={t('rateSettings.edit', { name: row.address })} onKeyDown={walkModes}>
      {(model ? edits : modes).map((mode) => {
        const checked = mode === value
        const label = checked && mode === 'inherit' ? `${editLabel(mode, t)}: ${editLabel(row.mode, t)}` : editLabel(mode, t)
        return (
          <Tooltip key={mode} label={label} side="top" delayMs={300} portal>
            <button type="button" role="radio" aria-checked={checked} aria-label={label} tabIndex={checked ? 0 : -1}
              disabled={readOnly} aria-disabled={busy || undefined} className={css.segment} data-mode={mode}
              data-effective={mode === row.mode || undefined} onClick={() => { if (!checked) edit([row], mode) }}>
              <ModeIcon mode={mode} />
            </button>
          </Tooltip>
        )
      })}
    </div>
  )
}

function TargetRow({ row, checked, readOnly, busy, select, edit, t, children }: {
  row: RateLimitRow
  checked: boolean
  readOnly: boolean
  busy: boolean
  select: SelectTargets
  edit: EditTargets
  t: Copy
  children?: ReactNode
}): ReactNode {
  const toggle = useCallback((value: boolean) => { select([row], value) }, [select, row])
  return (
    <div className={css.row} role="group" aria-label={t('rateSettings.select', { name: row.address })}
      data-rate-provider={row.provider} data-rate-model={row.model}>
      <div className={css.identity}>
        <Checkbox className={css.check} label={row.name} checked={checked} disabled={readOnly} onChange={toggle} />
        {(row.detail !== '' || row.unavailable || children !== undefined) && <div className={css.detail}>
          {row.detail !== '' && <span>{row.detail}</span>}
          {row.unavailable && <Tag tone="warning">{t('rateSettings.unavailable')}</Tag>}
          {children}
        </div>}
      </div>
      <ModePicker row={row} readOnly={readOnly} busy={busy} edit={edit} t={t} />
    </div>
  )
}

/** 展开模型的按钮；收起时仍显示哪些模型另有设置。 */
function ModelsToggle({ provider, models, open, controls, selected, onToggle, t }: {
  provider: RateLimitRow
  models: readonly RateLimitRow[]
  open: boolean
  controls: string
  selected: number
  onToggle: (provider: string) => void
  t: Copy
}): ReactNode {
  const own = modes.map(mode => ({ mode, count: models.filter(row => row.own && row.mode === mode).length }))
    .filter(({ count }) => count > 0)
  const label = [
    t('rateSettings.models', { name: provider.address, count: models.length }),
    ...own.map(({ mode, count }) => `${editLabel(mode, t)}: ${count}`),
    ...selected ? [t('rateSettings.hidden', { count: selected })] : [],
  ].join(' · ')
  const press = useCallback(() => { onToggle(provider.provider) }, [onToggle, provider.provider])
  const Chevron = open ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular
  return (
    <Tooltip label={label} side="top" delayMs={300} portal>
      <button type="button" className={css.expand} aria-label={label} aria-expanded={open} aria-controls={open ? controls : undefined}
        onClick={press}>
        <Chevron size={14} aria-hidden="true" />
        {models.length}
        {selected > 0 && <span className={css.own}><IconCheckOutlineRegular size={14} aria-hidden="true" />{selected}</span>}
        {own.map(({ mode, count }) => <span key={mode} className={css.own} data-mode={mode}><ModeIcon mode={mode} />{count}</span>)}
      </button>
    </Tooltip>
  )
}

function BatchButton({ mode, label, disabled, busy, apply }: {
  mode: Edit
  label: string
  disabled: boolean
  busy: boolean
  apply: (mode: Edit) => void
}): ReactNode {
  const press = useCallback(() => { apply(mode) }, [apply, mode])
  return (
    <Button size="sm" variant="outline" icon={<ModeIcon mode={mode} />} disabled={disabled} aria-disabled={busy || undefined} onClick={press}>
      {label}
    </Button>
  )
}

function MoreButton({ provider, count, reveal, t }: {
  provider: string
  count: number
  reveal: (provider: string, limit: number) => void
  t: Copy
}): ReactNode {
  const press = useCallback(() => { reveal(provider, count + PAGE_SIZE) }, [count, provider, reveal])
  return <Button size="sm" className={css.more} onClick={press}>{t('rateSettings.more')}</Button>
}

function RuleEditor({ settings, rows, readOnly, busy, update, t }: {
  settings: RateLimitSettings
  rows: readonly RateLimitRow[]
  readOnly: boolean
  busy: boolean
  update: (next: RateLimitSettings) => Promise<boolean>
  t: Copy
}): ReactNode {
  const id = useId()
  const bar = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [onlyRules, setOnlyRules] = useState(false)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set())
  const [limits, setLimits] = useState<ReadonlyMap<string, number>>(new Map())
  // 预览保留打开时的目标，取消勾选后可在原处重新选回。
  const [review, setReview] = useState<ReadonlySet<string> | null>(null)
  const narrowed = review !== null || onlyRules || query.trim() !== ''
  const chosen = useMemo(() => rows.filter(row => selection.has(row.key)), [rows, selection])
  const providerCount = chosen.filter(row => row.model === undefined).length
  const catalog = useMemo(() => {
    const groups = new Map<string, { provider: RateLimitRow; models: RateLimitRow[] }>()
    for (const row of rows) if (row.model === undefined) groups.set(row.provider, { provider: row, models: [] })
    for (const row of rows) if (row.model !== undefined) groups.get(row.provider)?.models.push(row)
    return groups
  }, [rows])
  const index = useMemo(() => new TextSearchIndex(rows, row => ({
    fuzzy: [row.name, row.provider, row.model, row.detail, t(`rateSettings.${row.mode}`)],
    substring: [row.address, catalog.get(row.provider)?.provider.name, row.unavailable ? t('rateSettings.unavailable') : '',
      row.model !== undefined && !row.own ? t('rateSettings.follow') : ''],
  })), [catalog, rows, t])
  const groups = useMemo((): readonly Group[] => {
    const found = new Map<string, { provider: RateLimitRow; head: boolean; models: RateLimitRow[] }>()
    const matches = review === null ? index.search(query) : rows.filter(row => review.has(row.key))
    for (const row of matches) {
      const owner = catalog.get(row.provider)
      if (owner === undefined || (review === null && onlyRules && !row.own)) continue
      const group = found.get(row.provider) ?? { provider: owner.provider, head: false, models: [] }
      found.set(row.provider, group)
      if (row.model === undefined) group.head = true
      else group.models.push(row)
    }
    return [...found.values()]
  }, [catalog, index, onlyRules, query, review, rows])
  const shown = useCallback((group: Group) => {
    if (review !== null) return group.models
    if (!narrowed && !open.has(group.provider.provider)) return []
    return group.models.slice(0, limits.get(group.provider.provider) ?? PAGE_SIZE)
  }, [limits, narrowed, open, review])
  // 全选只涉及屏幕上列出的目标，收起的模型和仅作标题的供应商不在其中。
  const visible = useMemo(() => groups.flatMap(group => [...group.head ? [group.provider] : [], ...shown(group)]), [groups, shown])
  const count = visible.filter(row => selection.has(row.key)).length
  const hidden = chosen.length - count
  const summary = t('rateSettings.selected', { providers: providerCount, models: chosen.length - providerCount })
  const preview = t('rateSettings.review')
  const reviewHint = hidden > 0 ? `${preview} · ${t('rateSettings.hidden', { count: hidden })}` : preview
  const toggleReview = useCallback(() => { setReview(current => current === null ? selection : null) }, [selection])
  const select = useCallback<SelectTargets>((targets, checked) => {
    setSelection((previous) => {
      const next = new Set(previous)
      for (const row of targets) {
        if (checked) next.add(row.key)
        else next.delete(row.key)
      }
      return next
    })
  }, [])
  const edit = useCallback<EditTargets>((targets, mode) => { void update(changeRateLimits(settings, targets, mode)) }, [settings, update])
  /** 批量按钮随选择一起消失，焦点回到同一栏的全选框。 */
  const clear = useCallback(() => {
    setSelection(new Set())
    setReview(null)
    bar.current?.querySelector('input')?.focus()
  }, [])
  const applyBatch = useCallback((mode: Edit) => {
    void update(changeRateLimits(settings, chosen, mode)).then((accepted) => {
      if (!accepted) return
      setReview(null)
      select(chosen, false)
      if (bar.current?.contains(document.activeElement)) bar.current.querySelector('input')?.focus({ preventScroll: true })
    })
  }, [chosen, select, settings, update])
  const selectVisible = useCallback((checked: boolean) => { select(visible, checked) }, [select, visible])
  const reveal = useCallback((provider: string, limit: number) => {
    setLimits(previous => new Map(previous).set(provider, limit))
  }, [])
  const toggleOpen = useCallback((provider: string) => {
    setOpen((previous) => {
      const next = new Set(previous)
      if (!next.delete(provider)) next.add(provider)
      return next
    })
  }, [])
  const search = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setReview(null)
    setQuery(event.currentTarget.value)
    setLimits(new Map())
  }, [])
  const filtered = review === null && onlyRules
  const filter = useCallback(() => { setReview(null); setOnlyRules(!filtered); setLimits(new Map()) }, [filtered])
  const line = { readOnly, busy, select, edit, t }
  return (
    <section className={css.rules} aria-label={t('rateSettings.rules')}>
      <div className={css.filters}>
        <Input className={css.search ?? ''} type="search" icon={<IconSearchOutlineRegular size={16} />}
          placeholder={t('rateSettings.search')} aria-label={t('rateSettings.search')} value={review === null ? query : ''} onChange={search} />
        <Pill className={css.filter} active={filtered} aria-pressed={filtered} onClick={filter}>{t('rateSettings.onlyRules')}</Pill>
        <HintMark label={t('rateSettings.rules')} text={t('rateSettings.rulesHint')} />
      </div>
      <PageCard>
        <div className={css.bar} ref={bar}>
          <div className={css.scope}>
            <Checkbox className={css.check} label={t('rateSettings.selectAll')} checked={count > 0 && count === visible.length}
              indeterminate={count > 0 && count < visible.length} disabled={readOnly || visible.length === 0}
              onChange={selectVisible} />
            {(chosen.length > 0 || review !== null) && <>
              <Tooltip label={reviewHint} portal>
                <Pill active={review !== null} aria-pressed={review !== null} aria-label={`${summary} · ${reviewHint}`} onClick={toggleReview}>
                  <span>{summary}</span>
                  {hidden > 0 ? <><IconEyeOffOutlineRegular size={14} aria-hidden="true" />{hidden}</>
                    : <IconEyeOutlineRegular size={14} aria-hidden="true" />}
                </Pill>
              </Tooltip>
              <GlyphButton label={t('rateSettings.clear')} onClick={clear}><IconCloseOutlineRegular size={14} /></GlyphButton>
            </>}
          </div>
          {chosen.length > 0
            ? <div className={css.bulk} role="toolbar" aria-label={t('rateSettings.batch')}>
              {edits.map(mode => (
                <BatchButton key={mode} mode={mode} disabled={readOnly} busy={busy} apply={applyBatch}
                  label={mode === 'inherit' && providerCount > 0 ? t('rateSettings.inherit') : editLabel(mode, t)} />
              ))}
            </div>
            : <div className={css.legend} aria-hidden="true">
              {edits.map(mode => <span key={mode}><ModeIcon mode={mode} />{editLabel(mode, t)}</span>)}
            </div>}
        </div>
        {groups.map((group) => {
          const { provider, head, models } = group
          const list = shown(group)
          const controls = `${id}-${provider.provider}`
          const all = catalog.get(provider.provider)?.models ?? []
          return (
            <div key={provider.key} className={css.group}>
              {head
                ? <TargetRow row={provider} checked={selection.has(provider.key)} {...line}>
                  {narrowed || all.length === 0 ? undefined : (
                    <ModelsToggle provider={provider} models={all} open={open.has(provider.provider)}
                      controls={controls} onToggle={toggleOpen} t={t}
                      selected={list.length === 0 ? all.filter(row => selection.has(row.key)).length : 0} />
                  )}
                </TargetRow>
                : <div className={css.owner}>{provider.name}{provider.detail !== '' && <span>{provider.detail}</span>}</div>}
              {list.length > 0 && <div id={controls} className={css.models}>
                {list.map(row => <TargetRow key={row.key} row={row} checked={selection.has(row.key)} {...line} />)}
                {models.length > list.length && <MoreButton provider={provider.provider} count={list.length} reveal={reveal} t={t} />}
              </div>}
            </div>
          )
        })}
        {groups.length === 0 && <div className={css.empty}>{t(rows.length ? 'rateSettings.noMatch' : 'rateSettings.empty')}</div>}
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
    <div className={css.page} data-rate-limit-settings data-paused={!settings.autoResumeEnabled || undefined}>
      <header className={css.head}>
        <h2>{t('rateSettings.title')}</h2>
      </header>
      <PageCard>
        <div className={css.master}>
          <div>
            <div className={css.title}>{t('rateSettings.enable')}</div>
            <p className={css.hint} id={hint} role="status">
              {t(settings.autoResumeEnabled ? 'rateSettings.enableHint' : 'rateSettings.paused')}
            </p>
          </div>
          <Switch checked={settings.autoResumeEnabled} label={t('rateSettings.enable')} describedBy={hint}
            busy={busy} disabled={readOnly} onChange={setEnabled} />
        </div>
      </PageCard>
      {readOnly && <p role="status" className={css.hint}>{t('rateSettings.readOnly')}</p>}
      {write === 'failed' && <p className={css.error} role="alert">{t('rateSettings.saveFailed')}</p>}
      {failed && <div role="status" className={css.notice}>
        {t('rateSettings.catalogFailed')}
        <Button size="sm" variant="outline" disabled={loading} onClick={reload}>{t('rateSettings.retry')}</Button>
      </div>}
      {loading && rows.length === 0 ? <PageRowsSkeleton label={t('rateSettings.loading')} />
        : <RuleEditor settings={settings} rows={rows} readOnly={readOnly} busy={busy} update={update} t={t} />}
    </div>
  )
}
