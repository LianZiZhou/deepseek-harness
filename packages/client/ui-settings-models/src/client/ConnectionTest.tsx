/** A button that reaches a provider with the values on screen, and what came of it. */

import { useCallback, useState } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LlmEndpointDraft } from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelsKey } from './locales.ts'
import type { ConnectionTestOutcome, ModelsOperations } from './operations.ts'
import styles from './ModelsSection.module.css'
import css from './ProviderAccounts.module.css'

/** How a test's outcome reads: fine, answered but not usable, or not reached. */
type Tone = 'ok' | 'warning' | 'error'

/**
 * Word one test outcome. An accepted request does not show that the key is valid, since some endpoints list models
 * without one, so success names only the connection.
 * @param outcome - what the test answered.
 * @param t - section copy.
 * @returns the text and how it reads.
 */
export function connectionOutcome(
  outcome: ConnectionTestOutcome,
  t: (key: ModelsKey) => string,
): { readonly tone: Tone; readonly text: string } {
  if (outcome.kind === 'refused') return { tone: 'error', text: outcome.message }
  const { reachable, latencyMs, status, credentialRejected, message } = outcome.result
  if (!reachable) return { tone: 'error', text: `${t('testUnreachable')}${message === undefined ? '' : ` ${message}`}` }
  const time = latencyMs === undefined ? '' : ` · ${String(Math.round(latencyMs))} ms`
  if (credentialRejected === true) return { tone: 'warning', text: `${t('testKeyRejected')}${time}` }
  return status !== undefined && status >= 400
    ? { tone: 'warning', text: `${t('testStatus').replace('{status}', () => String(status))}${time}` }
    : { tone: 'ok', text: `${t('testOk')}${time}` }
}

/** Props of {@link ConnectionTest}. */
export interface ConnectionTestProps {
  /** Namespace whose adapter family tests. */
  settingsNs: string
  /** The values on screen. */
  request: LlmEndpointDraft
  /** The page's Host operations. */
  operations: Pick<ModelsOperations, 'testConnection'>
  /** Section copy. */
  t: (key: ModelsKey) => string
  /** Whether the values cannot be tested yet. */
  disabled: boolean
  /** Whether it stands in a heading line, where the outcome precedes the button. */
  inline?: boolean
}

/**
 * Render the test button and the outcome of the values it last tested; editing them withdraws it.
 * @param props - the values, the operation, and copy.
 * @returns the button row.
 */
export function ConnectionTest({ settingsNs, request, operations, t, disabled, inline = false }: ConnectionTestProps): ReactNode {
  const [running, setRunning] = useState(false)
  const [last, setLast] = useState<{ readonly of: string; readonly outcome: ConnectionTestOutcome } | undefined>(undefined)
  const current = JSON.stringify(request)
  const run = useCallback((): void => {
    setRunning(true)
    setLast(undefined)
    void operations.testConnection(settingsNs, request).then((outcome) => {
      setLast({ of: JSON.stringify(request), outcome })
      setRunning(false)
    })
  }, [operations, request, settingsNs])
  const shown = last?.of === current ? connectionOutcome(last.outcome, t) : undefined
  return (
    <div className={css.test} data-inline={inline || undefined}>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled || running}
        title={inline && disabled ? t('testNeedsAddress') : undefined}
        onClick={run}
      >
        {t(running ? 'testRunning' : 'test')}
      </Button>
      <span role="status" className={css.outcome} data-tone={shown?.tone}>
        {shown === undefined ? null : <span className={css.outcomeDot} aria-hidden="true" />}
        {shown?.text}
      </span>
      {disabled && !inline ? <span className={styles['advancedHint']}>{t('testNeedsAddress')}</span> : null}
    </div>
  )
}
