/** What a task gets when it applies the open kit, as the Host expands the draft. */

import type { ReactNode } from 'react'
import type { ScenarioKitExpansion, ScenarioKitList } from '@deepseek-ai/dsh-scenario-kits/types'
import { IconWarningOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { KitEditorPartProps } from './KitEditor.tsx'
import { kitWarnings } from './KitSeat.tsx'
import { documentOf, includedKits, nameOfKit, type KitDraft, type KitPageState } from './kit-store.ts'
import { modeNameOf } from './KitsPage.tsx'
import css from './KitsPage.module.css'

/**
 * Render the merged result. The last answer stays while a newer one is on its way.
 * @param props - the editor's props.
 * @returns the card.
 */
export function KitResult(props: KitEditorPartProps): ReactNode {
  const { state, draft, t } = props
  const { status, value, error } = state.preview
  return (
    <section className={css.result} aria-label={t('preview')} aria-busy={status === 'loading'}>
      <h3 className={css.resultTitle}>{t('preview')}</h3>
      {error === null ? null : <p className={css.error} role="alert">{t('draftFailed', { message: error })}</p>}
      {value === null && error === null && <Placeholder label={t('previewLoading')} />}
      {value !== null && (
        <>
          <Warning text={kitWarnings(value, t, 'missingTitle')} />
          <Expansion {...props} expansion={value.expansion} />
          <Repeats state={state} draft={draft} expansion={value.expansion} t={t} />
        </>
      )}
    </section>
  )
}

function Warning({ text }: { readonly text: string | undefined }): ReactNode {
  if (text === undefined) return null
  return (
    <p className={css.warning} role="status">
      <IconWarningOutlineRegular size={14} className={css.warningIcon} />
      {text}
    </p>
  )
}

function Placeholder({ label }: { readonly label: string }): ReactNode {
  return (
    <div className={css.placeholder} role="status" aria-label={label}>
      <span /><span /><span />
    </div>
  )
}

/** Each part of the expansion with the names it brings. */
function Expansion(props: KitEditorPartProps & { readonly expansion: ScenarioKitExpansion }): ReactNode {
  const { state, draft, expansion, t } = props
  const none = <span className={css.none}>{t('part.none')}</span>
  const templates = expansion.promptTemplates.map(id => state.promptTemplates.find(option => option.id === id)?.name ?? id)
  const list = (value: ScenarioKitList | undefined): ReactNode => {
    if (value === undefined) return <span className={css.none}>{t('part.project')}</span>
    return (
      <>
        <span>{t(`mode.${value.mode}`)}</span>
        {value.items.length === 0 ? none : <Names items={value.items} />}
      </>
    )
  }
  // The chain starts with this kit; a task applies it from the far end.
  const order = expansion.chain.map((id, index) => index === 0 ? ownName(draft, t) : nameOfKit(state.rows, id)).reverse()
  return (
    <dl className={css.parts}>
      <div>
        <dt>{t('part.agentPreset')}</dt>
        <dd>{expansion.agentPreset === undefined
          ? <span className={css.none}>{t('field.agentPresetNone')}</span>
          : modeNameOf(props, expansion.agentPreset)}</dd>
      </div>
      <div>
        <dt>{t('part.templates')}</dt>
        <dd>{templates.length === 0 ? none : <ol className={css.steps}>{templates.map(name => <li key={name}>{name}</li>)}</ol>}</dd>
      </div>
      <div><dt>{t('part.skills')}</dt><dd>{list(expansion.skills)}</dd></div>
      <div><dt>{t('part.mcp')}</dt><dd>{list(expansion.mcp)}</dd></div>
      {order.length < 2
        ? null
        : (
          <div>
            <dt>{t('order')}</dt>
            <dd><ol className={css.steps}>{order.map((name, index) => <li key={`${String(index)}:${name}`}>{name}</li>)}</ol></dd>
          </div>
        )}
    </dl>
  )
}

function Names({ items }: { readonly items: readonly string[] }): ReactNode {
  return (
    <ul className={css.chips}>
      {items.map(name => <li key={name} className={css.chip}><span className={css.chipName}>{name}</span></li>)}
    </ul>
  )
}

function ownName(draft: KitDraft, t: KitEditorPartProps['t']): string {
  const name = draft.name.trim()
  return name === '' ? t('newKit') : name
}

/** Names that more than one kit of the chain brings; a task gets each once. */
function Repeats({ state, draft, expansion, t }: Pick<KitEditorPartProps, 't'> & {
  readonly state: KitPageState
  readonly draft: KitDraft
  readonly expansion: ScenarioKitExpansion
}): ReactNode {
  const sources = new Map<string, { readonly item: string; readonly kits: string[] }>()
  for (const [index, id] of [...expansion.chain.entries()].reverse()) {
    const document = index === 0 ? documentOf(draft) : state.rows.find(row => row.kit === id)?.document
    if (document === undefined) continue
    const templateNames = document.promptTemplates?.map(name => state.promptTemplates.find(option => option.id === name)?.name ?? name)
    const groups = [
      ['field.includes', includedKits(document).map(kit => nameOfKit(state.rows, kit))],
      ['part.templates', templateNames ?? []],
      ['part.skills', document.skills?.items ?? []],
      ['part.mcp', document.mcp?.items ?? []],
    ] as const
    for (const [label, names] of groups) {
      for (const name of names) {
        const key = `${label}:${name}`
        const source = sources.get(key) ?? { item: `${t(label)} ${name}`, kits: [] }
        source.kits.push(index === 0 ? ownName(draft, t) : document.name)
        sources.set(key, source)
      }
    }
  }
  const repeated = [...sources].filter(([, source]) => source.kits.length > 1)
  if (repeated.length === 0) return null
  return (
    <ul className={css.repeats}>
      {repeated.map(([key, { item, kits }]) => <li key={key}>{t('merged', { item, names: kits.join(t('listSeparator')) })}</li>)}
    </ul>
  )
}
