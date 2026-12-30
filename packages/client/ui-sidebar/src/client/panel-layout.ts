/** Order and visibility of the global panel entries, stored in the sidebar's Host configuration. */
import type { SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import type { SyncedConfig } from '@deepseek-ai/dsh-client-config/types'
import { createSnapshotStore, type ObservableSnapshot, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SidebarConfig } from '../types.ts'

/** Side of the target entry on which a moved entry lands. */
export type DropSide = 'before' | 'after'

/** Stored arrangement values as the browser reads them. */
export interface PanelLayoutValues {
  readonly panelOrder: readonly string[]
  readonly hiddenPanels: readonly string[]
  readonly showMore: boolean
}

/** Current arrangement and what the user can do with it. */
export interface PanelLayoutState extends PanelLayoutValues {
  /** Whether the Host stores edits; without it an edit lasts until the page reloads. */
  readonly editable: boolean
  /** Whether any stored or page-local value replaces the default arrangement. */
  readonly customized: boolean
}

/** Arrangement source and its mutations. */
export interface PanelLayout {
  /** Current arrangement; the reference changes only with its values. */
  readonly state: ObservableSnapshot<PanelLayoutState>
  /**
   * Apply one edit at once and store it.
   * @param change - fields to replace.
   * @returns true once the Host stored the edit or the page kept it; false when the Host refused it, after which the
   * stored arrangement shows again. Transport failures reject.
   */
  readonly edit: (change: Partial<PanelLayoutValues>) => Promise<boolean>
  /**
   * Return to the default arrangement.
   * @returns the same settlement as {@link edit}.
   */
  readonly reset: () => Promise<boolean>
  /**
   * Follow the stored values until the returned disposer runs.
   * @returns the disposer.
   */
  readonly start: () => () => void
}

type Field = keyof PanelLayoutValues

const FIELDS = ['panelOrder', 'hiddenPanels', 'showMore'] as const satisfies readonly Field[]
const NO_PANELS: readonly string[] = []

function same(a: PanelLayoutValues[Field], b: PanelLayoutValues[Field]): boolean {
  return typeof a === 'boolean' || typeof b === 'boolean'
    ? a === b
    : a.length === b.length && a.every((id, index) => id === b[index])
}

function overrides(user: unknown): boolean {
  return typeof user === 'object' && user !== null && FIELDS.some(field => field in user)
}

/**
 * Create the arrangement source. Values delivered with the plugin show before the settings form answers.
 * @param synced - the sidebar's synced Host configuration.
 * @param form - the sidebar's settings form, which carries the writes.
 * @returns the arrangement and its mutations.
 */
export function createPanelLayout(synced: SyncedConfig<SidebarConfig>, form: ConfigForm<PanelLayoutValues>): PanelLayout {
  // The latest edit, shown until the Host settles it. A later edit builds on it and carries its fields again.
  let pending: PanelLayoutValues | undefined
  let seq = 0

  const stored = (): PanelLayoutValues => {
    const { status, value } = form.getSnapshot()
    if (status === 'ready' && value !== undefined) return value
    return {
      panelOrder: synced.panelOrder.get() ?? NO_PANELS,
      hiddenPanels: synced.hiddenPanels.get() ?? NO_PANELS,
      showMore: synced.showMore.get() ?? true,
    }
  }
  const compute = (): PanelLayoutState => {
    const { status, writable, user } = form.getSnapshot()
    const { panelOrder, hiddenPanels, showMore } = pending ?? stored()
    return {
      panelOrder, hiddenPanels, showMore,
      editable: status === 'ready' && writable,
      customized: pending !== undefined || overrides(user),
    }
  }
  const store: SnapshotStore<PanelLayoutState> = createSnapshotStore(compute(), { flush: 'sync' })
  const publish = (): void => {
    const previous = store.getSnapshot()
    const next = compute()
    if (previous.editable === next.editable && previous.customized === next.customized
      && FIELDS.every(field => same(previous[field], next[field]))) return
    store.set(next)
  }
  const write = async (ops: readonly SettingsPathOpView[]): Promise<boolean> => {
    const own = ++seq
    publish()
    if (!store.getSnapshot().editable) return true
    try {
      return await form.mutate(ops)
    } finally {
      if (own === seq) {
        pending = undefined
        publish()
      }
    }
  }

  return {
    state: store,
    edit: (change) => {
      const shown = pending ?? stored()
      const next: PanelLayoutValues = { ...shown, ...change }
      const accepted = stored()
      const fields = FIELDS.filter(field => !same(next[field], shown[field]) || !same(next[field], accepted[field]))
      if (fields.length === 0) return Promise.resolve(true)
      pending = next
      return write(fields.map((field) => {
        const value = next[field]
        return { op: 'set', path: [field], value: typeof value === 'boolean' ? value : [...value] }
      }))
    },
    reset: () => {
      pending = undefined
      return write(FIELDS.map(field => ({ op: 'unset', path: [field] })))
    },
    start: () => {
      const offs = [form.subscribe(publish), ...FIELDS.map(field => synced[field].subscribe(publish))]
      publish()
      return () => { for (const off of offs) off() }
    },
  }
}

/**
 * Merge the stored order with the registered panels. A panel the stored order does not name follows its neighbor in
 * the default order, so a newly installed panel appears where it would by default.
 * @param defaults - registered panel ids in default order.
 * @param stored - stored panel ids, which may name panels that are not registered.
 * @returns every stored and registered id once.
 */
export function completeOrder(defaults: readonly string[], stored: readonly string[]): string[] {
  const order = [...new Set(stored)]
  defaults.forEach((id, index) => {
    if (order.includes(id)) return
    const neighbor = defaults[index - 1]
    order.splice(neighbor === undefined ? 0 : order.indexOf(neighbor) + 1, 0, id)
  })
  return order
}

/**
 * Move one id beside another.
 * @param order - current ids.
 * @param id - id to move.
 * @param target - id it lands beside.
 * @param side - side of the target.
 * @returns the new order, or the same order when either id is missing or both are equal.
 */
export function movePanel(order: readonly string[], id: string, target: string, side: DropSide): readonly string[] {
  if (id === target || !order.includes(id) || !order.includes(target)) return order
  const rest = order.filter(entry => entry !== id)
  rest.splice(rest.indexOf(target) + (side === 'after' ? 1 : 0), 0, id)
  return rest
}
