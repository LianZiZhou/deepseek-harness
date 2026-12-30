/**
 * The per-kind field sets of one rule.
 *
 * Every rule kind edits different things, so the row delegates its body here
 * and keeps its order, switch, and delete controls identical across kinds.
 */

import { useCallback, type ChangeEvent } from 'react'
import { Checkbox, Input, TextArea } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PromptRule } from '@deepseek-ai/dsh-prompt-presets/types'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { Blocker } from './preset-model.ts'
import { SectionPicker } from './SectionPicker.tsx'
import css from './RuleRow.module.css'

/** What one rule body needs to render and report. */
export interface RuleFieldsProps {
  /** The rule being edited. */
  rule: PromptRule
  /** Called with the rule as it now stands. */
  onChange: (rule: PromptRule) => void
  /** Whether editing is blocked while a save is in flight. */
  disabled: boolean
  /** Names available at this rule in the preview. */
  sectionNames: readonly string[]
  /** Names the deployment protects from removal and rewriting. */
  protectedSections: readonly string[]
  /** First field or stack complaint for this rule. */
  blocker: Blocker | undefined
  /** Localized copy. */
  t: TranslateNS<'settings.promptPreset'>
}

/** One rule kind's own fields. */
type FieldsOf<Kind extends PromptRule['kind']> = Omit<RuleFieldsProps, 'rule'> & { rule: Extract<PromptRule, { kind: Kind }> }

/**
 * The text field and interpolation checkbox every text-carrying rule shows.
 * @param props - the rule, its change callback, the field's height, whether the text is the refused field, and localized copy.
 * @returns the text field followed by its checkbox.
 */
function RuleText({ rule, onChange, rows, blocker, disabled, t }: Pick<
  FieldsOf<'prepend' | 'append' | 'replace' | 'insert' | 'rewrite'>, 'rule' | 'onChange' | 'blocker' | 'disabled' | 't'
> & { rows: number }) {
  const setText = useCallback((text: string) => { onChange({ ...rule, text }) }, [onChange, rule])
  const setInterpolate = useCallback((interpolate: boolean) => { onChange({ ...rule, interpolate }) }, [onChange, rule])
  return (
    <>
      <TextArea
        value={rule.text}
        onChange={setText}
        ariaLabel={t('rule.field.text')}
        placeholder={t('rule.field.textPlaceholder')}
        rows={rows}
        maxRows={24}
        invalid={blocker?.key === 'rule.error.textRequired'}
        disabled={disabled}
      />
      <Checkbox
        checked={rule.interpolate === true}
        onChange={setInterpolate}
        label={t('rule.field.interpolate')}
        className={css.interpolate}
        disabled={disabled}
      />
    </>
  )
}

/** A rule that adds text at one end of the prompt as a section of its own. */
function AddedTextFields(props: FieldsOf<'prepend' | 'append'>) {
  const { rule, onChange, disabled, blocker, t } = props
  const setSectionId = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const { sectionId: _previous, ...rest } = rule
    const sectionId = event.target.value
    onChange(sectionId === '' ? rest : { ...rest, sectionId })
  }, [onChange, rule])
  return (
    <div className={css.fields}>
      <RuleText {...props} rows={3} />
      <label className={css.label}>
        {t('rule.field.sectionId')}
        <Input
          value={rule.sectionId ?? ''}
          placeholder={t('rule.field.autoId')}
          aria-invalid={blocker?.key === 'rule.error.duplicateSection' || blocker?.key === 'rule.error.sectionIdInvalid'}
          disabled={disabled}
          spellCheck={false}
          onChange={setSectionId}
        />
      </label>
    </div>
  )
}

/** A rule that puts text after one section, or in place of it. */
function OneSectionFields(props: FieldsOf<'insert' | 'rewrite'>) {
  const { rule, onChange, disabled, sectionNames, protectedSections, blocker, t } = props
  const insert = rule.kind === 'insert'
  const value = insert ? rule.after : rule.section
  const setSection = useCallback(([section = '']: string[]) => {
    onChange(rule.kind === 'insert' ? { ...rule, after: section } : { ...rule, section })
  }, [onChange, rule])
  return (
    <div className={css.fields}>
      <SectionPicker
        names={sectionNames}
        disabled={disabled}
        t={t}
        multiple={false}
        selected={value === '' ? [] : [value]}
        label={t(insert ? 'rule.field.after' : 'rule.field.section')}
        invalid={blocker !== undefined && blocker.key !== 'rule.error.textRequired'}
        {...insert ? {} : { protectedSections }}
        onChange={setSection}
      />
      <RuleText {...props} rows={3} />
    </div>
  )
}

function RemoveFields({ rule, onChange, disabled, sectionNames, protectedSections, blocker, t }: FieldsOf<'remove'>) {
  const setSections = useCallback((sections: string[]) => { onChange({ ...rule, sections }) }, [onChange, rule])
  return (
    <SectionPicker
      names={sectionNames}
      disabled={disabled}
      t={t}
      multiple
      selected={rule.sections}
      label={t('rule.field.sections')}
      protectedSections={protectedSections}
      invalid={blocker !== undefined}
      onChange={setSections}
    />
  )
}

function SubstituteFields({ rule, onChange, disabled, sectionNames, blocker, t }: FieldsOf<'substitute'>) {
  const setPattern = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    onChange({ ...rule, pattern: event.target.value })
  }, [onChange, rule])
  const setFlags = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    onChange({ ...rule, flags: event.target.value })
  }, [onChange, rule])
  const setReplacement = useCallback((replacement: string) => { onChange({ ...rule, replacement }) }, [onChange, rule])
  const setSections = useCallback((sections: string[]) => { onChange({ ...rule, sections }) }, [onChange, rule])
  return (
    <div className={css.fields}>
      <div className={css.row}>
        <label className={css.label}>
          {t('rule.field.pattern')}
          <Input
            value={rule.pattern}
            placeholder={t('rule.field.patternPlaceholder')}
            aria-label={t('rule.field.pattern')}
            aria-invalid={blocker !== undefined}
            spellCheck={false}
            disabled={disabled}
            onChange={setPattern}
          />
        </label>
        <label className={css.flags}>
          {t('rule.field.flags')}
          <Input
            value={rule.flags ?? ''}
            aria-label={t('rule.field.flags')}
            spellCheck={false}
            disabled={disabled}
            onChange={setFlags}
          />
        </label>
      </div>
      <TextArea
        value={rule.replacement}
        onChange={setReplacement}
        ariaLabel={t('rule.field.replacement')}
        placeholder={t('rule.field.replacementPlaceholder')}
        rows={2}
        maxRows={8}
        monospace
        disabled={disabled}
      />
      <SectionPicker
        names={sectionNames}
        disabled={disabled}
        t={t}
        multiple
        selected={rule.sections ?? []}
        label={t('rule.field.sections')}
        emptySelectionLabel={t('rule.field.sectionsAll')}
        onChange={setSections}
      />
    </div>
  )
}

/**
 * Render the fields one rule kind owns.
 * @param props - the rule, its change callback, and localized copy.
 * @returns the field set.
 */
export function RuleFields({ rule, ...props }: RuleFieldsProps) {
  switch (rule.kind) {
    case 'prepend':
    case 'append': return <AddedTextFields {...props} rule={rule} />
    case 'replace': return <div className={css.fields}><RuleText {...props} rule={rule} rows={6} /></div>
    case 'insert':
    case 'rewrite': return <OneSectionFields {...props} rule={rule} />
    case 'remove': return <RemoveFields {...props} rule={rule} />
    case 'substitute': return <SubstituteFields {...props} rule={rule} />
    /* v8 ignore next -- the kind union is closed. */
    default: return assertNever(rule)
  }
}
