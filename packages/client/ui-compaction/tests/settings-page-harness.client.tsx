/** The settings page over a working document, a catalog, and model facts, for the page specs. */

import { render, type RenderResult } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { vi, type Mock } from 'vitest'
import { bindSnapshotSelector, RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CompactionControlSettings, CompactionModelFacts } from '@deepseek-ai/dsh-compaction-control/types'
import type { CompactionProgressInput } from '../src/client/contract/progress.ts'
import { CompactionProgressView } from '../src/client/progress/CompactionProgressView.tsx'
import { ModelFactsReader } from '../src/client/settings/balance/model-facts.ts'
import { CompactionSettingsPage, type CompactionSettingsPageProps } from '../src/client/settings/CompactionSettingsPage.tsx'
import { SummaryModelCatalog } from '../src/client/settings/model-catalog.ts'
import { CompactionPageController } from '../src/client/settings/page-controller.ts'
import { UsageReader } from '../src/client/settings/usage/usage-reader.ts'
import { GROUPS, LARGE, memoryForm, MINI, progressT, t } from './settings-harness.client.ts'

export interface PageOptions {
  readonly value?: Partial<CompactionControlSettings>
  readonly providersPage?: boolean
  readonly catalog?: object
  readonly facts?: Readonly<Record<string, readonly CompactionModelFacts[]>>
  /** What the Host answers for the user's own requests; without one it does not serve them. */
  readonly usage?: { readonly read: () => Promise<object>; readonly refresh: () => Promise<object> }
}

/** The rendered page with the calls it can make. */
export interface RenderedPage {
  readonly form: ReturnType<typeof memoryForm>
  readonly read: Mock
  readonly describeProvider: Mock
  readonly close: Mock
  readonly openProviders: Mock
  readonly view: RenderResult
}

/** Draws the registered progress view without a Slot renderer; progress-factory.client.spec covers the registration. */
export const renderFactorySlot: PropsRenderFactories['renderFactorySlot'] = (_name, input) =>
  <CompactionProgressView {...input as CompactionProgressInput} t={progressT} />

/**
 * Render the page.
 * @param options - stored settings, the catalog, and the facts of its models by provider.
 * @returns the page and the calls it can make.
 */
export function renderPage(options: PageOptions = {}): RenderedPage {
  const { value = {}, providersPage = true, catalog = { ok: true, value: { groups: GROUPS } }, facts = { openai: [LARGE, MINI] } } = options
  const ctx = new Context()
  const form = memoryForm(value)
  const read = vi.fn(() => Promise.resolve(catalog))
  const describeProvider = vi.fn((provider: string) => Promise.resolve(facts[provider] === undefined
    ? { ok: false, error: new RemoteError('compaction-control/models-unavailable', 'down', { provider }) }
    : { ok: true, value: { provider, models: facts[provider] } }))
  const { usage } = options
  void new TestRemote(ctx, {
    models: { catalog: read }, compactionControl: { describeProvider }, ...usage === undefined ? {} : { compactionInsights: usage },
  })
  const usageReader = new UsageReader(ctx)
  const reader = new ModelFactsReader(ctx)
  const face = new CompactionPageController(form.scope, new SummaryModelCatalog(ctx)).inject()
  const { hooks, ...actions } = face
  const close = vi.fn()
  const openProviders = vi.fn()
  const props = {
    ...actions, t, progressT, renderFactorySlot, close, openProviders,
    useCompactionPage: bindSnapshotSelector(hooks.compactionPage),
    useModelCatalog: bindSnapshotSelector(hooks.modelCatalog),
    ensureModelFacts: (providers: readonly string[]) => { reader.ensure(providers) },
    useModelFacts: bindSnapshotSelector(reader.store),
    ensureUsage: () => { usageReader.ensure() },
    updateUsage: () => { usageReader.update() },
    useUsage: bindSnapshotSelector(usageReader.store),
    useProvidersPage: bindSnapshotSelector(createSnapshotStore(providersPage)),
    useMediaQuery: () => true,
  } as CompactionSettingsPageProps
  const view = render(<CompactionSettingsPage {...props} />)
  return { form, read, describeProvider, close, openProviders, view }
}
