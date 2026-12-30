/** The summary prompt: the text in effect, the templates to start from, and the rules that follow a custom prompt. */

import { useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { COMPACTION_RULES, isDefaultGuidance } from '@deepseek-ai/dsh-compaction/instruction'
import { Button, ChoiceMenu, TextArea, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CompactionSettingsTranslate } from './locales.ts'
import { MAX_PROMPT_LENGTH, PROMPT_TEMPLATE_IDS, PROMPT_TEMPLATES, templateOf } from './prompt-templates.ts'
import css from './PromptEditor.module.css'

/** Props of {@link PromptEditor}. */
export interface PromptEditorProps {
  /** The staged prompt; blank text stores the shipped one. */
  readonly prompt: string
  /** Whether the prompt has more than {@link MAX_PROMPT_LENGTH} characters, which blocks the save. */
  readonly tooLong: boolean
  readonly disabled: boolean
  readonly t: CompactionSettingsTranslate
  readonly onChange: (prompt: string) => void
}

/** A user's own prompt that a template replaced. */
interface Replaced {
  readonly previous: string
  readonly by: string
}

/**
 * Render the editor.
 * @param props - the prompt and its writer.
 * @returns the prompt card's content.
 */
export function PromptEditor({ prompt, tooLong, disabled, t, onChange }: PromptEditorProps): ReactNode {
  const [replaced, setReplaced] = useState<Replaced | undefined>(undefined)
  const template = templateOf(prompt)
  const items = useMemo((): MenuEntry[] => PROMPT_TEMPLATE_IDS.map(id => ({
    id,
    label: (
      <span className={css.template}>
        <span>{t(`template.${id}`)}</span>
        <span className={css.description}>{t(`template.${id}.description`)}</span>
      </span>
    ),
  })), [t])
  const replace = useCallback((next: string): void => {
    // A shipped text can be chosen again from the menu; only the user's own words need an undo.
    setReplaced(template === undefined && prompt.trim() !== '' ? { previous: prompt, by: next } : undefined)
    onChange(next)
  }, [onChange, prompt, template])
  const select = useCallback((chosen: string): void => {
    const id = PROMPT_TEMPLATE_IDS.find(candidate => candidate === chosen)
    if (id !== undefined && id !== template) replace(PROMPT_TEMPLATES[id])
  }, [replace, template])
  const restore = useCallback((): void => { replace(PROMPT_TEMPLATES.default) }, [replace])
  const undo = useCallback((previous: string): void => {
    onChange(previous)
    setReplaced(undefined)
  }, [onChange])
  return (
    <div className={css.editor}>
      <div className={css.head}>
        <div className={css.text}>
          <div className={css.title}>{t('prompt.label')}</div>
          <p className={css.hint}>{t('prompt.hint')}</p>
        </div>
        <div className={css.actions}>
          <Button variant="ghost" size="sm" disabled={disabled || template === 'default'} onClick={restore}>{t('prompt.restore')}</Button>
          <ChoiceMenu
            label={t('prompt.templates')}
            value={template === undefined ? t('compactAt.custom') : t(`template.${template}`)}
            items={items}
            selected={template ?? ''}
            disabled={disabled}
            onSelect={select}
          />
        </div>
      </div>
      <TextArea value={prompt} onChange={onChange} ariaLabel={t('prompt.label')} rows={8} maxRows={18} invalid={tooLong} disabled={disabled} />
      <div className={css.foot}>
        {tooLong ? <span className={css.tooLong} role="alert">{t('prompt.tooLong', { limit: MAX_PROMPT_LENGTH })}</span> : null}
        <span className={css.replaced} role="status">
          {replaced !== undefined && replaced.by === prompt
            ? (
              <>
                {t('prompt.replaced')}
                <button type="button" className={css.undo} disabled={disabled} onClick={() => { undo(replaced.previous) }}>
                  {t('prompt.undo')}
                </button>
              </>
            )
            : null}
        </span>
        <span className={css.count} data-over={tooLong || undefined}>
          {t('prompt.count', { count: prompt.trim().length, limit: MAX_PROMPT_LENGTH })}
        </span>
      </div>
      {isDefaultGuidance(prompt) ? null : (
        <figure className={css.rules}>
          <figcaption className={css.rulesLabel}>{t('prompt.rules')}</figcaption>
          <div className={css.rulesText}>{COMPACTION_RULES}</div>
        </figure>
      )}
    </div>
  )
}
