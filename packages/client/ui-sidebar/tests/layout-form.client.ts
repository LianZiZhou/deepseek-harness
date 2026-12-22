/** In-memory settings form that stores arrangement edits as the Host does. */
import { vi } from 'vitest'
import { stubConfigForm, type StubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import type { PanelLayoutValues } from '../src/client/panel-layout.ts'

/** Arrangement a deployment without stored choices resolves to. */
export const DEFAULT_LAYOUT: PanelLayoutValues = { panelOrder: [], hiddenPanels: [], showMore: true }

/** Settings form of the sidebar plus the service face that serves it. */
export interface LayoutForm extends StubConfigForm<PanelLayoutValues> {
  /** `ctx.configForms` stand-in. */
  readonly service: { get: () => StubConfigForm<PanelLayoutValues>['scope']; whileServed: ReturnType<typeof vi.fn> }
}

/**
 * Build the form.
 * @param user - stored choices; undefined leaves the form loading.
 * @returns the form and its service face.
 */
export function layoutForm(user?: Partial<PanelLayoutValues>): LayoutForm {
  const form = stubConfigForm<PanelLayoutValues>()
  const accept = (next: Partial<PanelLayoutValues>): void => {
    form.publish({ status: 'ready', writable: true, user: next, value: { ...DEFAULT_LAYOUT, ...next } })
  }
  form.mutate.mockImplementation((ops) => {
    const next = new Map(Object.entries((form.scope.getSnapshot().user ?? {}) as Record<string, unknown>))
    for (const op of ops) {
      const [field] = op.path as [string]
      if (op.op === 'set') next.set(field, op.value)
      else next.delete(field)
    }
    accept(Object.fromEntries(next))
    return Promise.resolve(true)
  })
  if (user !== undefined) accept(user)
  return {
    ...form,
    service: {
      get: () => form.scope,
      whileServed: vi.fn((_namespaces: readonly string[], register: () => () => void) => register()),
    },
  }
}
