/** An in-memory idle-context document and the page over it, for the idle specs. */

import { render } from '@testing-library/react'
import { vi, type Mock } from 'vitest'
import { bindSnapshotSelector, makeTranslate, stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { CompactionModelFacts } from '@deepseek-ai/dsh-compaction-control/types'
import type { IdleContextSettings } from '@deepseek-ai/dsh-idle-context/types'
import type { SettingsFormPathOp } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { IdleSettingsController } from '../src/client/settings/idle/controller.ts'
import { IdleSettingsPage, type IdleSettingsPageProps } from '../src/client/settings/idle/IdleSettingsPage.tsx'
import { en, type IdleTranslate } from '../src/client/settings/idle/locales.ts'
import type { ModelCatalogState } from '../src/client/settings/model-catalog.ts'
import { GROUPS } from './settings-harness.client.ts'

export const t: IdleTranslate = makeTranslate(en, commonEn)

export const IDLE_DEFAULTS: IdleContextSettings = { rule: {}, providers: {}, maxRefreshedSessions: 3, showStatus: true }

function applyOps(value: IdleContextSettings, ops: readonly SettingsFormPathOp[]): IdleContextSettings {
  const next = structuredClone(value) as IdleContextSettings & Record<string, unknown>
  for (const op of ops) {
    let node: Record<string, unknown> = next
    for (const key of op.path.slice(0, -1)) node = (node[key] ??= {}) as Record<string, unknown>
    const last = op.path.at(-1)!
    if (op.op === 'set') node[last] = op.value
    else Reflect.deleteProperty(node, last)
  }
  return next
}

/** Serve one document that applies path edits. */
export function idleForm(value: Partial<IdleContextSettings> = {}, writable = true) {
  const form = stubConfigForm<IdleContextSettings>()
  let current: IdleContextSettings = { ...IDLE_DEFAULTS, ...value }
  form.publish({ status: 'ready', value: current, base: IDLE_DEFAULTS, user: {}, revision: 1, writable })
  form.mutate.mockImplementation((ops) => {
    current = applyOps(current, ops)
    form.publish({ value: current })
    return Promise.resolve(true)
  })
  return { ...form, value: () => current }
}

/** Render the page over a document. */
export function renderIdlePage(options: {
  readonly value?: Partial<IdleContextSettings>
  readonly writable?: boolean
  readonly models?: readonly CompactionModelFacts[]
  readonly still?: boolean
} = {}) {
  const form = idleForm(options.value, options.writable)
  const controller = new IdleSettingsController(form.scope)
  const ensureModelFacts: Mock<IdleSettingsPageProps['ensureModelFacts']> = vi.fn()
  const catalog: ModelCatalogState = { status: 'ready', groups: GROUPS }
  const props = {
    ...controller.actions, t, ensureModelFacts, ensureCatalog: vi.fn(), retryCatalog: vi.fn(),
    useIdleSettings: bindSnapshotSelector(controller.store),
    useModelCatalog: bindSnapshotSelector(createSnapshotStore(catalog)),
    useModelFacts: bindSnapshotSelector(createSnapshotStore(new Map([['openai', options.models ?? []]]))),
    useMediaQuery: () => options.still ?? true,
  } as IdleSettingsPageProps
  const view = render(<IdleSettingsPage {...props} />)
  return { form, controller, ensureModelFacts, view }
}
