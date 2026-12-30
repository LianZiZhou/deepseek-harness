/** The `idle-context` settings as the page and the provider pages read them, with writes that apply at once. */

import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SettingsFormPathOp, SettingsFormScope } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { IdleContextSettings, ResolvedIdleRule } from '@deepseek-ai/dsh-idle-context/types'
import { clearWrite, fieldWrite, type IdleField, type IdleRules, type IdleScope } from './rules.ts'

/** Settings namespace of the Host's idle rules. */
export const IDLE_NS = 'idle-context'

/** The stored settings, and whether the last write reached them. */
export interface IdleSettingsState extends IdleContextSettings {
  /** Whether the Host serves the settings. */
  readonly available: boolean
  /** Whether the Host document accepts writes. */
  readonly writable: boolean
  /** Whether the last write was refused or lost. */
  readonly failed: boolean
}

/** Writes of the settings; each applies at once. */
export interface IdleSettingsActions {
  /** Set one field of a scope, or take it from the less specific level again with `undefined`. */
  readonly setField: <Field extends IdleField>(scope: IdleScope, field: Field, value: ResolvedIdleRule[Field] | undefined) => void
  /** Remove every field of a scope. */
  readonly clearScope: (scope: IdleScope) => void
  /** Choose how many Sessions are refreshed; 0 sets no limit. */
  readonly setMaxSessions: (count: number) => void
  /** Choose whether conversations show what is planned. */
  readonly setShowStatus: (shown: boolean) => void
}

/** Bridges the settings scope onto the surfaces that edit idle rules. */
export class IdleSettingsController implements Disposable {
  /** Settings snapshot, bound by the renderer as `useIdleSettings`. */
  readonly store: SnapshotStore<IdleSettingsState>
  /** Edits of the settings page and the provider sections. */
  readonly actions: IdleSettingsActions = {
    setField: (scope, field, value) => { this.write(rules => fieldWrite(rules, scope, field, value)) },
    clearScope: (scope) => { this.write(rules => clearWrite(rules, scope)) },
    setMaxSessions: (value) => { this.write(() => [{ op: 'set', path: ['maxRefreshedSessions'], value }]) },
    setShowStatus: (value) => { this.write(() => [{ op: 'set', path: ['showStatus'], value }]) },
  }

  private readonly unsubscribe: () => void
  private failed = false
  /** Settles with the last write, so each write is built from the rules the one before it left. */
  private writes: Promise<void> = Promise.resolve()

  /** @param scope - the bound settings scope of the `idle-context` namespace. */
  constructor(private readonly scope: SettingsFormScope<IdleContextSettings>) {
    this.store = createSnapshotStore(this.read())
    this.unsubscribe = scope.subscribe(() => { this.store.set(this.read()) })
  }

  /** Release the settings subscription. */
  [Symbol.dispose](): void { this.unsubscribe() }

  private read(): IdleSettingsState {
    const { status, writable, value } = this.scope.getSnapshot()
    return {
      available: status === 'ready' && value !== undefined, writable, failed: this.failed,
      rule: value?.rule ?? {}, providers: value?.providers ?? {},
      maxRefreshedSessions: value?.maxRefreshedSessions ?? 0, showStatus: value?.showStatus ?? true,
    }
  }

  private write(build: (rules: IdleRules) => readonly SettingsFormPathOp[]): void {
    this.writes = this.writes.then(async () => {
      const { value } = this.scope.getSnapshot()
      const ops = value === undefined ? [] : build(value)
      if (ops.length === 0) return
      this.failed = !await this.send(ops)
      this.store.set(this.read())
    })
  }

  private async send(ops: readonly SettingsFormPathOp[]): Promise<boolean> {
    try {
      return await this.scope.mutate(ops)
    } catch (_transportFailure) {
      // The connection dropped before an answer; the surfaces report it as a write that was not stored.
      return false
    }
  }
}
