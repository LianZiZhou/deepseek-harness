/** What drafted model rows inherit by id, asked of the Host as the ids are typed. */

import { useEffect, useState } from 'react'
import type { LlmModelDefaults } from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelsOperations } from './operations.ts'

/** Milliseconds an id stays unchanged before the Host is asked about it. */
const TYPING_PAUSE_MS = 150

const NONE: ReadonlyMap<string, LlmModelDefaults> = new Map()

/** Inputs of {@link useModelDefaults}. */
interface ModelDefaultsQuery {
  /** Ids to describe; an empty id is skipped. */
  readonly ids: readonly string[]
  /** Settings namespace whose adapter family answers. */
  readonly settingsNs: string
  /** Route being edited, when the card edits one. */
  readonly provider: string | undefined
  /** Wire protocol the form names. */
  readonly api: string | undefined
  /** Whether the stored route reads models.dev. */
  readonly synced: boolean
  readonly operations: Pick<ModelsOperations, 'describeModelDefaults'>
  /** Receives the Host's message when it gives no answer; must keep its identity between renders. */
  readonly onRefused: (message: string) => void
}

/**
 * Ask the Host once per id and route what a row declaring only that id inherits.
 * @param query - the drafted ids, the route facts that decide the answer, and the Host operation.
 * @returns the answers so far by id; an id without one is still being asked, or was refused.
 */
export function useModelDefaults(query: ModelDefaultsQuery): ReadonlyMap<string, LlmModelDefaults> {
  const { ids, settingsNs, provider, api, synced, operations, onRefused } = query
  const route = JSON.stringify([settingsNs, provider, api, synced])
  const [answers, setAnswers] = useState({ route, byId: NONE })
  const byId = answers.route === route ? answers.byId : NONE
  const missing = JSON.stringify([...new Set(ids)].filter(id => id.length > 0 && !byId.has(id)))
  useEffect(() => {
    const models = JSON.parse(missing) as string[]
    if (models.length === 0) return
    let current = true
    const timer = setTimeout(() => {
      void operations.describeModelDefaults(settingsNs, {
        ...provider === undefined ? {} : { provider },
        ...api === undefined ? {} : { api },
        models,
      }).then((answer) => {
        if (!current) return
        if (answer.kind === 'refused') {
          onRefused(answer.message)
          return
        }
        setAnswers(previous => ({
          route,
          byId: new Map([...previous.route === route ? previous.byId : NONE, ...answer.models.map(model => [model.id, model] as const)]),
        }))
      })
    }, TYPING_PAUSE_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [api, missing, onRefused, operations, provider, route, settingsNs])
  return byId
}
