/** One rule of the stack: a line that says what it does, and its fields under the line while it is open. */

import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import {
  GlyphButton, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconTrashOutlineRegular, IconWarningOutlineRegular,
  OrderedRow, Switch, Tag, type RowOrder,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PromptRule } from '@deepseek-ai/dsh-prompt-presets/types'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { ruleBlocker, ruleComplaint, ruleSummary } from './preset-model.ts'
import type { Blocker, DraftRule } from './preset-model.ts'
import { RuleFields } from './RuleFields.tsx'
import css from './RuleRow.module.css'

/** Everything one rule renders and reports. */
export interface RuleRowProps {
  /** The rule and its stable editor key. */
  readonly entry: DraftRule
  /** Its position in the stack, from one. */
  readonly position: number
  /** The stack's drag state; absent on a read-only roster. */
  readonly order: RowOrder | undefined
  /** Whether the fields show. */
  readonly open: boolean
  /** Whether an earlier enabled `replace` leaves this rule nothing to act on. */
  readonly shadowed: boolean
  /** The first save blocker, when it belongs to this rule. */
  readonly stackBlocker: Blocker | undefined
  /** A localized preview warning about this rule's effect on the stack it applies in. */
  readonly stackWarning: string | undefined
  /** Whether fields refuse edits. */
  readonly disabled: boolean
  /** Section names available before this rule in the preview. */
  readonly sectionNames: readonly string[]
  /** Names the deployment protects from removal and rewriting. */
  readonly protectedSections: readonly string[]
  readonly onOpen: (key: string) => void
  readonly onChange: (key: string, rule: PromptRule) => void
  /** Turn the rule on or off without deleting it. */
  readonly onToggle: (key: string, enabled: boolean) => void
  readonly onDelete: (key: string) => void
  /** Localized copy. */
  readonly t: TranslateNS<'settings.promptPreset'>
}

/**
 * Render one rule of the stack.
 * @param props - the rule, its position and state, its callbacks, and localized copy.
 * @returns the row.
 */
export function RuleRow({
  entry, position, order, open, shadowed, disabled, sectionNames, protectedSections, stackBlocker, stackWarning,
  onOpen, onChange, onToggle, onDelete, t,
}: RuleRowProps): ReactNode {
  const { key, rule } = entry
  const enabled = rule.enabled !== false
  // The stack names the rule's own complaint first, which an untouched rule keeps to itself.
  const pending = entry.fresh === true && stackBlocker?.key === ruleBlocker(rule, protectedSections)?.key
  const blocker = (pending ? undefined : stackBlocker) ?? ruleComplaint(entry, protectedSections)
  const complaint = blocker === undefined ? undefined : t(blocker.key, blocker.params)
  const invalid = enabled && complaint !== undefined
  const kindName = t(`rule.${rule.kind}.name`)
  const summary = ruleSummary(rule)
  const flip = useCallback((): void => { onOpen(key) }, [key, onOpen])
  const change = useCallback((next: PromptRule): void => { onChange(key, next) }, [key, onChange])
  const toggle = useCallback((next: boolean): void => { onToggle(key, next) }, [key, onToggle])
  const remove = useCallback((): void => { onDelete(key) }, [key, onDelete])
  const fields = useRef<HTMLDivElement>(null)
  // A rule that has just been added is there to be filled in.
  const added = useRef(entry.fresh === true)
  useEffect(() => {
    if (!open || !added.current) return
    added.current = false
    fields.current?.querySelector<HTMLElement>('input, textarea')?.focus()
  }, [open])
  const Chevron = open ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular
  return (
    <OrderedRow id={key} order={order} label={`${String(position)}. ${kindName}`} off={!enabled} className={css.rule}
      gripLabel={t('rule.reorder', { position: String(position) })} gripHint={t('rule.reorderHint')}
    >
      <div className={css.head}>
        <button type="button" className={css.toggle} aria-expanded={open} onClick={flip}>
          <Chevron size={14} aria-hidden="true" className={css.chevron} />
          <span className={css.title}>
            <span className={css.kindLine}>
              <span className={css.kind}>{kindName}</span>
              {invalid ? <Tag tone="danger">{t('rule.badge.invalid')}</Tag> : null}
              {!enabled && order === undefined ? <Tag tone="quiet">{t('rule.badge.disabled')}</Tag> : null}
              {enabled && shadowed ? <Tag tone="quiet">{t('rule.badge.shadowed')}</Tag> : null}
            </span>
            {!open && summary !== undefined && (
              <span className={css.summary}>
                {summary.target === undefined ? null : <code>{summary.target}</code>}
                {summary.text === undefined ? null : <span className={css.summaryText}>{summary.text}</span>}
              </span>
            )}
          </span>
        </button>
        {order === undefined ? null : (
          <span className={css.controls}>
            <GlyphButton label={t('rule.delete')} danger disabled={disabled} onClick={remove}>
              <IconTrashOutlineRegular size={16} />
            </GlyphButton>
            <Switch checked={enabled} onChange={toggle} label={t('rule.enabled')} disabled={disabled} />
          </span>
        )}
      </div>
      {stackWarning === undefined
        ? null
        : (
          <p className={css.warning} role="status">
            <IconWarningOutlineRegular size={14} className={css.warningIcon} />
            {stackWarning}
          </p>
        )}
      {open
        ? (
          <div ref={fields} className={css.body}>
            <RuleFields
              rule={rule}
              onChange={change}
              disabled={disabled || !enabled}
              sectionNames={sectionNames}
              protectedSections={protectedSections}
              blocker={blocker}
              t={t}
            />
          </div>
        )
        : null}
      {complaint === undefined || (!open && !enabled) ? null : <p className={css.error} role="alert">{complaint}</p>}
    </OrderedRow>
  )
}
