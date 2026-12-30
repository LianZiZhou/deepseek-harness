/**
 * Save staged plugin edits only on explicit submission. Unmount discards them. Hide controls when the Host
 * stops serving the namespace.
 * @see [Component catalog](../../../README.md#component-catalog)
 */

import { useEffect, useRef, type ReactNode } from 'react'
import { Button } from '../Button.tsx'
import type { SettingsFormShell } from './form-model.ts'
import css from './SettingsForm.module.css'

/** The copy the form frame renders, from the owning plugin's dictionary. */
export interface SettingsFormLabels {
  /** Shown in place of the controls while the namespace is not served. */
  unavailable: string
  /** Shown over the controls while the document is read-only. */
  readOnly: string
  /** Shown beside the save after a save the Host did not accept. */
  saveFailed: string
  /** Shown instead after a save that sent nothing, because another writer changed what it would overwrite; {@link saveFailed} stands in. */
  conflict?: string
  /** The save control. */
  save: string
  /** The save control while a save is crossing the wire. */
  saving: string
}

/** Form chrome shared by every settings page. */
export interface SettingsFormProps {
  /** The frame's copy. */
  labels: SettingsFormLabels
  /** The form state: availability, writability, and what a save would do. */
  state: SettingsFormShell
  /** Write every staged edit. */
  onSave: () => void
  /** Drop every staged edit; the form calls it when it leaves the page. */
  onDiscard: () => void
  /** Remove the first direct child's top padding when the surrounding page owns the leading gap. */
  flushStart?: boolean
  /**
   * Copy of the save bar for a form longer than the window. The bar replaces the trailing save control: it appears
   * while edits are staged or a save was refused, stays at the bottom of the scroll area, and offers a discard.
   */
  saveBar?: { unsaved: string; discard: string }
  /** The plugin's controls. */
  children: ReactNode
}

/**
 * Render one plugin's settings form.
 * @param props - the form's copy, state, controls, optional leading-inset normalization and save bar, and save and discard actions.
 * @returns the form, or the unavailable line while the namespace is not served.
 */
export function SettingsForm(props: SettingsFormProps) {
  const { state, labels } = props
  const discard = useRef(props.onDiscard)
  discard.current = props.onDiscard
  useEffect(() => () => { discard.current() }, [])
  if (!state.available) return <p className={css.unavailable} role="status">{labels.unavailable}</p>
  const blocked = !state.dirty || state.invalid || state.saving
  return (
    <div className={css.form} data-flush-start={props.flushStart || undefined}>
      {!state.writable ? <p className={css.readOnly} role="status">{labels.readOnly}</p> : null}
      {props.children}
      {props.saveBar !== undefined
        ? <SaveBar {...props} copy={props.saveBar} blocked={blocked} />
        : <SaveFooter {...props} blocked={blocked} />}
    </div>
  )
}

/** What the form says about a save that did not land. */
function failureText(labels: SettingsFormLabels, state: SettingsFormShell): string {
  return state.conflict === true ? labels.conflict ?? labels.saveFailed : labels.saveFailed
}

/** The save control that ends a form without a save bar. */
function SaveFooter({ labels, state, blocked, onSave }: Pick<SettingsFormProps, 'labels' | 'state' | 'onSave'> & { blocked: boolean }) {
  return (
    <div className={css.footer}>
      {state.failed ? <p className={css.failed} role="status">{failureText(labels, state)}</p> : null}
      <button
        type="button"
        className={css.save}
        disabled={blocked}
        onClick={onSave}
      >
        {state.saving ? labels.saving : labels.save}
      </button>
    </div>
  )
}

/** The floating alternative to the trailing save control, absent while there is nothing to save. */
function SaveBar({ labels, state, copy, blocked, onSave, onDiscard }: Pick<SettingsFormProps, 'labels' | 'state' | 'onSave' | 'onDiscard'> & {
  copy: { unsaved: string; discard: string }
  blocked: boolean
}) {
  if (!state.dirty && !state.failed) return null
  return (
    <div className={css.bar}>
      <p className={state.failed ? css.failed : css.unsaved} role="status">{state.failed ? failureText(labels, state) : copy.unsaved}</p>
      <Button size="sm" variant="outline" disabled={state.saving} onClick={onDiscard}>{copy.discard}</Button>
      <Button size="sm" variant="primary" disabled={blocked} onClick={onSave}>{state.saving ? labels.saving : labels.save}</Button>
    </div>
  )
}
