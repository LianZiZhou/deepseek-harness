/**
 * One rule in the stack: its position, its on/off state, and its own fields.
 *
 * Reordering is explicit buttons rather than dragging, so a keyboard reaches
 * every move directly.
 */

import { Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconTrashOutlineRegular, IconWarningOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PromptRule } from '@deepseek-ai/dsh-prompt-presets/types'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { ruleBlocker } from './preset-model.ts'
import type { Blocker, DraftRule } from './preset-model.ts'
import { RuleFields } from './RuleFields.tsx'
import css from './RuleCard.module.css'

/** Everything one rule card renders and reports. */
export interface RuleCardProps {
  /** The rule and its stable editor key. */
  entry: DraftRule
  /** Its position in the stack, from one. */
  position: number
  /** How many rules the stack holds, so the ends disable their move button. */
  total: number
  /** Whether an earlier enabled `replace` leaves this rule nothing to act on. */
  shadowed: boolean
  /** The first save blocker, when it belongs to this card. */
  stackBlocker?: Blocker | undefined
  /** A localized preview warning about this rule's effect on the stack it applies in. */
  stackWarning?: string | undefined
  /** Whether a save is in flight. */
  disabled: boolean
  /** Section names the current preview offers. */
  sectionNames: readonly string[]
  /** Names the deployment protects from removal and rewriting. */
  protectedSections: readonly string[]
  /** Replace this rule's own fields. */
  onChange: (rule: PromptRule) => void
  /** Turn the rule on or off without deleting it. */
  onToggle: (enabled: boolean) => void
  /** Move the rule one position earlier or later. */
  onMove: (direction: -1 | 1) => void
  /** Delete the rule. */
  onDelete: () => void
  /** Localized copy. */
  t: TranslateNS<'settings.promptPreset'>
}

/**
 * Render one rule of the stack.
 * @param props - the rule, its position, its callbacks, and localized copy.
 * @returns the card.
 */
export function RuleCard({
  entry, position, total, shadowed, disabled, sectionNames, protectedSections, stackBlocker, stackWarning,
  onChange, onToggle, onMove, onDelete, t,
}: RuleCardProps) {
  const enabled = entry.rule.enabled !== false
  const blocker = stackBlocker ?? ruleBlocker(entry.rule, protectedSections)
  const invalid = enabled && blocker !== undefined
  const kindName = t(`rule.${entry.rule.kind}.name`)

  return (
    <li className={css.card} aria-label={`${String(position)}. ${kindName}`} data-off={enabled ? undefined : true}>
      <div className={css.head}>
        <span className={css.title}>
          <span className={css.kindLine}>
            <span className={css.kind}>{kindName}</span>
            {invalid && (
              <Tag tone="danger">
                <IconWarningOutlineRegular size={12} />
                {t('rule.badge.invalid')}
              </Tag>
            )}
            {!enabled && <Tag tone="quiet">{t('rule.badge.disabled')}</Tag>}
            {enabled && shadowed && <Tag tone="quiet">{t('rule.badge.shadowed')}</Tag>}
          </span>
          <span className={css.hint}>{t(`rule.${entry.rule.kind}.hint`)}</span>
        </span>
        <span className={css.controls}>
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('rule.moveUp', { position: String(position), total: String(total) })}
            title={t('rule.moveUp', { position: String(position), total: String(total) })}
            disabled={disabled || position === 1}
            onClick={() => { onMove(-1) }}
          >
            <IconChevronUpOutlineRegular size={16} />
          </button>
          <button
            type="button"
            className={css.iconButton}
            aria-label={t('rule.moveDown', { position: String(position), total: String(total) })}
            title={t('rule.moveDown', { position: String(position), total: String(total) })}
            disabled={disabled || position === total}
            onClick={() => { onMove(1) }}
          >
            <IconChevronDownOutlineRegular size={16} />
          </button>
          <button
            type="button"
            className={`${css.iconButton} ${css.iconButtonDanger}`}
            aria-label={t('rule.delete')}
            title={t('rule.delete')}
            disabled={disabled}
            onClick={onDelete}
          >
            <IconTrashOutlineRegular size={16} />
          </button>
          <Switch
            checked={enabled}
            onChange={onToggle}
            label={t('rule.enabled')}
            disabled={disabled}
            className={css.toggle}
          />
        </span>
      </div>
      {stackWarning === undefined
        ? null
        : (
          <p className={css.warning} role="status">
            <IconWarningOutlineRegular size={14} className={css.warningIcon} />
            {stackWarning}
          </p>
        )}
      <RuleFields
        rule={entry.rule}
        onChange={onChange}
        disabled={disabled || !enabled}
        sectionNames={sectionNames}
        protectedSections={protectedSections}
        blocker={blocker}
        t={t}
      />
      {blocker !== undefined && (
        <p className={css.error} role="alert">{t(blocker.key, blocker.params)}</p>
      )}
    </li>
  )
}
