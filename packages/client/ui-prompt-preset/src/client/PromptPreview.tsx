/**
 * What the draft would actually produce, as the Host answered it.
 *
 * The section list is the working view: it names what a `remove` can target and
 * shows what a `substitute` changed. Section text renders literally — never as
 * Markdown, which would swallow the `{{…}}` groups and fences a prompt carries.
 */

import { useCallback, useId, useMemo, useState, type MouseEvent, type ReactNode } from 'react'
import {
  Button, Checkbox, ChoiceMenu, GlyphButton, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular,
  IconRefreshOutlineRegular, IconWarningOutlineRegular, Modal, PageRowsSkeleton, SegmentedControl, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PromptPresetPreviewSection, PromptPresetWarningCode } from '@deepseek-ai/dsh-prompt-presets/types'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PreviewScope, PreviewState } from './page-store.ts'
import type { PromptPresetKey } from './locales.ts'
import { PreviewText, promptSource, sectionExcerpt } from './PreviewText.tsx'
import css from './PromptPreview.module.css'

/** How each Host warning code is worded; the Host sends codes, never sentences. */
const WARNING_KEYS = {
  'invalid-pattern': 'preview.warn.invalidPattern',
  'pattern-too-long': 'preview.warn.patternTooLong',
  'invalid-section-id': 'preview.warn.invalidSectionId',
  'duplicate-section': 'preview.warn.duplicateSection',
  'unknown-section': 'preview.warn.unknownSection',
  'no-match': 'preview.warn.noMatch',
  'protected-section-kept': 'preview.warn.protectedKept',
  'complete-section-overridden': 'preview.warn.completeOverridden',
  'render-failed': 'preview.warn.renderFailed',
  'unknown-preset': 'preview.warn.unknownPreset',
  'empty-prompt': 'preview.warn.emptyPrompt',
  'earlier-templates-replaced': 'preview.warn.earlierTemplatesReplaced',
} as const satisfies Record<PromptPresetWarningCode, PromptPresetKey>

/**
 * The sentence one warning code gets.
 * @param code - the code the Host sent, which a newer Host may have widened.
 * @returns its locale key, or the fallback that prints the code verbatim.
 */
function warningKey(code: string): PromptPresetKey {
  return Object.hasOwn(WARNING_KEYS, code)
    ? WARNING_KEYS[code as PromptPresetWarningCode]
    : 'preview.warn.unknown'
}

/** What one section row reports against the untransformed assembly. */
type Change = 'added' | 'removed' | 'changed' | undefined

/** Each change wears the status color a diff gives it. */
const CHANGE_TONE = { added: 'success', removed: 'danger', changed: 'warning' } as const

/** Everything the preview pane renders and reports. */
export interface PromptPresetPreviewProps {
  /** The Host's last answer. */
  preview: PreviewState
  /** Title of the task whose prompt the preview assembles; null while none is open. */
  task: string | null
  /** Redraw now, ignoring the debounce. */
  onRefresh: () => void
  /** What the preview applies the draft with. */
  scope: PreviewScope
  /** Preview the draft over the task's other presets, or alone. */
  onScope: (scope: PreviewScope) => void
  /** The draft's preset id, whose own warnings need no preset name. */
  draftId: string
  /** Display names by preset id, for attributing sections and warnings. */
  names: Readonly<Record<string, string>>
  /** Localized copy. */
  t: TranslateNS<'settings.promptPreset'>
}

/** Rows keep the full baseline for inspection, including sections missing from the candidate. */
interface Row {
  section: PromptPresetPreviewSection
  baseline: PromptPresetPreviewSection | undefined
  change: Change
}

function sectionRows(preview: Pick<PreviewState, 'sections' | 'baseline'>): Row[] {
  const before = new Map(preview.baseline.map(section => [section.name, section]))
  const present = new Set(preview.sections.map(section => section.name))
  const rows: Row[] = []
  // Anchor removed sections before the next surviving baseline neighbor; candidate order stays authoritative.
  const preceding = new Map<string, Row[]>()
  let removed: Row[] = []
  for (const section of preview.baseline) {
    if (!present.has(section.name)) removed.push({ section, baseline: section, change: 'removed' })
    else if (removed.length > 0) {
      preceding.set(section.name, removed)
      removed = []
    }
  }
  for (const section of preview.sections) {
    const baseline = before.get(section.name)
    const change = !baseline ? 'added' : section.text !== baseline.text ? 'changed' : undefined
    for (const row of preceding.get(section.name) ?? []) rows.push(row)
    rows.push({ section, baseline, change })
  }
  return rows.concat(removed)
}

function SectionTags({ row, t, changes, source }: {
  row: Row
  t: PromptPresetPreviewProps['t']
  changes: boolean
  /** The name of the preset whose rule created the section, when several presets applied. */
  source: string | undefined
}) {
  return <>
    {changes && row.change !== undefined && <Tag tone={CHANGE_TONE[row.change]}>{t(`preview.tag.${row.change}`)}</Tag>}
    {source !== undefined && row.change !== 'removed' && <Tag tone="outline">{t('preview.fromTemplate', { name: source })}</Tag>}
    {row.section.protectedSection === true && <Tag tone="quiet">{t('preview.tag.protected')}</Tag>}
  </>
}

function SectionText({ row, highlight }: { row: Row; highlight: boolean }) {
  return <PreviewText className={css.text} current={highlight && row.change === 'removed' ? undefined : row.section}
    baseline={row.baseline} highlight={highlight} />
}

function PromptText({ preview, highlight }: { preview: PreviewState; highlight: boolean }) {
  const current = useMemo(() => promptSource(preview.prompt, preview.sections), [preview.prompt, preview.sections])
  const baseline = useMemo(() => highlight ? promptSource(preview.baselinePrompt, preview.baseline) : undefined,
    [highlight, preview.baselinePrompt, preview.baseline])
  return <PreviewText current={current} baseline={baseline} highlight={highlight} className={css.prompt} />
}

/** Accept only the listed values of a choice that a control reports as text. */
function choice<Value extends string>(values: readonly Value[], apply: (value: Value) => void): (id: string) => void {
  return (id) => {
    const value = values.find(candidate => candidate === id)
    if (value !== undefined) apply(value)
  }
}

/**
 * Render the preview: what it applies, its warnings, then either the section list or the prompt.
 * @param props - the Host's answer, the previewed task, and localized copy.
 * @returns the pane.
 */
export function PromptPresetPreview({ preview, task, onRefresh, scope, onScope, draftId, names, t }: PromptPresetPreviewProps): ReactNode {
  const [view, setView] = useState<'sections' | 'prompt'>('sections')
  const id = useId()
  const chooseScope = useMemo(() => choice<PreviewScope>(['stack', 'alone'], onScope), [onScope])
  const scopes = { stack: t('preview.withStack'), alone: t('preview.alone') }
  if (task === null) {
    return (
      <section className={css.root} aria-label={t('preview.heading')}>
        <header className={css.head}><h3 className={css.heading}>{t('preview.heading')}</h3></header>
        <p className={css.blank}>{t('preview.needsSession')}</p>
      </section>
    )
  }
  const loading = preview.status === 'loading'
  return (
    <section className={css.root} aria-label={t('preview.heading')}>
      <header className={css.head}>
        <h3 className={css.heading}>{t('preview.heading')}</h3>
        <span className={css.task} title={task}>{t('preview.task', { task })}</span>
        {/* A redraw shows on the button, so the content below never shifts. */}
        <span className={css.refresh} data-busy={loading || undefined}>
          {loading ? <span className={css.hidden} role="status">{t('preview.loading')}</span> : null}
          <GlyphButton label={t('preview.refresh')} onClick={onRefresh}><IconRefreshOutlineRegular size={16} /></GlyphButton>
        </span>
      </header>
      <div className={css.toolbar}>
        <SegmentedControl
          id={id} label={t('preview.heading')} value={view} onChange={setView}
          options={[{ value: 'sections', label: t('preview.sections') }, { value: 'prompt', label: t('preview.prompt') }]}
        />
        <span className={css.scope}>
          <ChoiceMenu bare label={t('preview.scope')} value={scopes[scope]} selected={scope} onSelect={chooseScope}
            items={[{ id: 'stack', label: scopes.stack }, { id: 'alone', label: scopes.alone }]} />
        </span>
      </div>
      <Warnings preview={preview} draftId={draftId} names={names} t={t} />
      {preview.status === 'error'
        ? <p className={css.error} role="alert">{t('preview.error', { message: preview.error ?? '' })}</p>
        : null}
      <div role="tabpanel" id={`${id}-${view}-panel`} aria-labelledby={`${id}-${view}`} className={css.panel}>
        {loading && preview.sections.length === 0 && preview.baseline.length === 0
          ? <PageRowsSkeleton label={t('preview.loading')} rows={5} />
          : <PreviewBody view={view} preview={preview} names={names} t={t} />}
      </div>
    </section>
  )
}

/** What the candidate could not do exactly as written. */
function Warnings({ preview, draftId, names, t }: Pick<PromptPresetPreviewProps, 'preview' | 'draftId' | 'names' | 't'>): ReactNode {
  if (preview.warnings.length === 0) return null
  return (
    <ul className={css.warnings}>
      {preview.warnings.map((warning, index) => {
        const text = t(warningKey(warning.code), {
          position: String((warning.rule ?? 0) + 1),
          section: warning.section ?? '',
          detail: warning.detail ?? '',
        })
        const template = warning.template
        return (
          <li className={css.warning} role="alert" key={`${warning.code}-${String(index)}`}>
            <IconWarningOutlineRegular size={14} className={css.warningIcon} />
            {template === undefined || template === draftId
              ? text
              : t('preview.inTemplate', { template: names[template] ?? template, warning: text })}
          </li>
        )
      })}
    </ul>
  )
}

/** The section list, or the prompt as one text or grouped by section. */
function PreviewBody({ view, preview, names, t }: Pick<PromptPresetPreviewProps, 'preview' | 'names' | 't'> & {
  readonly view: 'sections' | 'prompt'
}): ReactNode {
  const [layout, setLayout] = useState<'text' | 'grouped'>('text')
  const [highlight, setHighlight] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const { sections, baseline } = preview
  const rows = useMemo(() => sectionRows({ sections, baseline }), [sections, baseline])
  const close = useCallback((): void => { setSelected(null) }, [])
  const toggle = useCallback((name: string): void => {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (!next.delete(name)) next.add(name)
      return next
    })
  }, [])
  const detail = rows.find(row => row.section.name === selected)
  if (selected !== null && detail === undefined) setSelected(null)
  const groups = useMemo(() => highlight ? rows : rows.filter(row => row.change !== 'removed'), [highlight, rows])
  const stacked = preview.templates.length > 1
  const sourceOf = (row: Row): string | undefined => {
    const template = row.section.fromTemplate
    return stacked && template !== undefined ? names[template] ?? template : undefined
  }
  const allOpen = groups.every(row => expanded.has(row.section.name))
  const foldAll = useCallback((): void => {
    setExpanded(allOpen ? new Set() : new Set(groups.map(row => row.section.name)))
  }, [allOpen, groups])
  const list = (shown: readonly Row[], collapsible: boolean): ReactNode => (
    <ul className={css.sections}>
      {shown.map(row => (
        <SectionItem key={row.section.name} row={row} changes={!collapsible || highlight} highlight={highlight}
          open={collapsible ? expanded.has(row.section.name) : undefined} source={sourceOf(row)}
          onPress={collapsible ? toggle : setSelected} t={t} />
      ))}
    </ul>
  )
  if (view === 'sections') {
    return (
      <>
        {list(rows, false)}
        {detail === undefined
          ? null
          : (
            <Modal open title={t('preview.detail', { section: detail.section.name })} closeLabel={t('preview.close')}
              className={css.detail as string} contentClassName={css.detailContent as string} backdropBlur={false} onClose={close}
            >
              <div className={css.controls}>
                <Checkbox checked={highlight} onChange={setHighlight} label={t('preview.highlightChanges')} />
                <SectionTags row={detail} t={t} changes source={sourceOf(detail)} />
              </div>
              <SectionText row={detail} highlight={highlight} />
            </Modal>
          )}
      </>
    )
  }
  const layouts = { text: t('preview.textOnly'), grouped: t('preview.grouped') }
  return (
    <>
      <div className={css.controls}>
        <ChoiceMenu bare label={t('preview.layout')} value={layouts[layout]} selected={layout}
          onSelect={choice<'text' | 'grouped'>(['text', 'grouped'], setLayout)}
          items={[{ id: 'text', label: layouts.text }, { id: 'grouped', label: layouts.grouped }]} />
        <Checkbox checked={highlight} onChange={setHighlight} label={t('preview.highlightChanges')} />
        {layout === 'grouped' && (
          <Button size="sm" variant="ghost" className={css.fold} onClick={foldAll}>
            {t(allOpen ? 'preview.foldAll' : 'preview.unfoldAll')}
          </Button>
        )}
      </div>
      {layout === 'text' ? <PromptText preview={preview} highlight={highlight} /> : list(groups, true)}
    </>
  )
}

/** One section: a row that opens its text in a dialog, or unfolds it in place where `open` is set. */
function SectionItem({ row, changes, highlight, open, source, onPress, t }: {
  readonly row: Row
  readonly changes: boolean
  readonly highlight: boolean
  /** Whether the text shows under the row; undefined for a row that opens the dialog. */
  readonly open: boolean | undefined
  readonly source: string | undefined
  readonly onPress: (name: string) => void
  readonly t: PromptPresetPreviewProps['t']
}): ReactNode {
  const { section } = row
  const press = useCallback((event: MouseEvent<HTMLButtonElement>): void => {
    // Safari does not focus a pressed button, and the dialog returns focus to the focused element.
    event.currentTarget.focus()
    onPress(section.name)
  }, [onPress, section.name])
  const Chevron = open === true ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular
  return (
    <li className={css.section}>
      <button type="button" className={css.row} aria-haspopup={open === undefined ? 'dialog' : undefined} aria-expanded={open} onClick={press}>
        <span className={css.summary}>
          <span className={css.sectionHead}>
            <code className={css.sectionName} dir="auto">{section.name}</code>
            <SectionTags row={row} t={t} changes={changes} source={source} />
          </span>
          {open === undefined
            ? <span className={css.oneLine} dir="auto" aria-hidden="true">{sectionExcerpt(section)}</span>
            : null}
        </span>
        <Chevron className={css.chevron} size={14} aria-hidden="true" />
      </button>
      {open === true ? <SectionText row={row} highlight={highlight} /> : null}
    </li>
  )
}
