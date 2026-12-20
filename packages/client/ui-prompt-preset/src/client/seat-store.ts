/**
 * The per-session switcher's model.
 *
 * Unlike the agent-preset seat there is nothing to stage: the templates a task
 * runs may change at any point, so each toggle writes straight through as a
 * hand-made toggle of that task only, and the session's own projection reports
 * the resulting stack.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the ctx.remote merge into this program.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PromptTemplateToggleState } from '@deepseek-ai/dsh-prompt-presets/types'

/** One option the switcher offers. */
export interface PresetOption {
  /** The preset id, or `''` for "no preset". */
  id: string
  /** What the menu shows. */
  name: string
  /** The preset's own one-sentence summary, shown under its name. */
  description?: string
  /** Whether the template can apply; a disabled one can only be turned off. */
  enabled: boolean
}

/** Everything the switcher renders. */
export interface PromptPresetSeatState {
  status: 'idle' | 'loading' | 'ready' | 'unavailable'
  /** Every stored preset, plus nothing-selected as the leading option. */
  options: readonly PresetOption[]
  /** Whether a switch is in flight. */
  switching: boolean
  /** The last refused switch, cleared by the next one. */
  error: string | null
}

const INITIAL: PromptPresetSeatState = {
  status: 'idle',
  options: [],
  switching: false,
  error: null,
}

type RosterResult = Awaited<ReturnType<ClientContext['remote']['promptPresets']['list']>>

/**
 * One roster read shared by every switcher, so opening another session does not re-read it.
 * Only a successful read is reused; a roster change or reconnect must call {@link invalidate}.
 */
export class PromptPresetRosterReader {
  private pending: Promise<RosterResult> | undefined

  constructor(private readonly ctx: ClientContext) {}

  /**
   * Join the current read, or start one.
   * @returns the shared roster result.
   */
  read(): Promise<RosterResult> {
    if (this.pending !== undefined) return this.pending
    const pending = this.ctx.remote.promptPresets.list().then((result) => {
      if (!result.ok && this.pending === pending) this.pending = undefined
      return result
    }, (error: unknown) => {
      if (this.pending === pending) this.pending = undefined
      throw error
    })
    this.pending = pending
    return pending
  }

  /** Drop the shared result; the next read asks the Host again. */
  invalidate(): void {
    this.pending = undefined
  }
}

/** Roster and switching for one session's prompt-preset control. */
export class PromptPresetSeatController {
  /** What the control renders, bound by the renderer as `usePromptPresetSeat`. */
  readonly store: SnapshotStore<PromptPresetSeatState> = createSnapshotStore(INITIAL)

  /** Monotonic read generation, so a late roster cannot overwrite a newer one. */
  private generation = 0

  constructor(
    private readonly ctx: ClientContext,
    /** The session this seat switches, when one is bound. */
    private readonly sessionId: () => SessionId | undefined,
    /** The roster read this seat shares with every other seat. */
    private readonly roster: PromptPresetRosterReader,
  ) {}

  /** Merge one patch into the rendered state. */
  private set(patch: Partial<PromptPresetSeatState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }

  /**
   * Read the roster the menu offers.
   * @returns when the newest read has been applied.
   */
  async load(): Promise<void> {
    const generation = ++this.generation
    if (this.store.getSnapshot().status === 'idle') this.set({ status: 'loading' })
    const result = await this.roster.read()
    if (generation !== this.generation) return
    if (!result.ok) {
      // A deployment that composes no store renders no control at all.
      this.set({ status: 'unavailable', options: [] })
      return
    }
    this.set({
      status: 'ready',
      options: result.value.presets.map(row => ({
        id: row.promptPreset,
        name: row.name,
        ...row.description === undefined || row.description === '' ? {} : { description: row.description },
        enabled: row.enabled,
      })),
    })
  }

  /**
   * Switch this session's preset.
   * @param id - the preset to run, or `''` to run none.
   * @returns when the write has settled.
   */
  async select(id: string): Promise<void> {
    await this.write(sessionId => this.ctx.remote.promptPresets.select(sessionId, id === '' ? null : id))
  }

  /**
   * Turn one template on or off in this session only, or hand it back to the model.
   * @param id - the template.
   * @param state - `on`, `off`, or `auto`.
   * @returns when the write has settled.
   */
  async toggle(id: string, state: PromptTemplateToggleState): Promise<void> {
    await this.write(sessionId => this.ctx.remote.promptPresets.toggle(sessionId, id, state))
  }

  /**
   * Drop every hand-made toggle of this session, so its model alone decides.
   * @returns when the write has settled.
   */
  async reset(): Promise<void> {
    await this.write(sessionId => this.ctx.remote.promptPresets.resetToggles(sessionId))
  }

  /** Run one write against the bound session, one at a time, keeping its refusal. */
  private async write(call: (sessionId: SessionId) => Promise<{ ok: true } | { ok: false; error: { message: string } }>): Promise<void> {
    const sessionId = this.sessionId()
    if (sessionId === undefined || this.store.getSnapshot().switching) return
    this.set({ switching: true, error: null })
    const result = await call(sessionId)
    this.set({ switching: false, ...result.ok ? {} : { error: result.error.message } })
  }

  /** Clear the last refusal, once the person has seen it. */
  clearError(): void {
    this.set({ error: null })
  }
}
