/** Live progress on the running compaction rows of a conversation. */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { CompactionControlSettings, CompactionProgressFrame } from '@deepseek-ai/dsh-compaction-control/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
// Type-only: the Context merges of the services the plugin injects.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: the SlotMap row this module registers into.
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import { CompactionFrame, type CompactionFrameInjected } from './CompactionFrame.tsx'
import { de, en, es, fr, ja, PROGRESS_NS, pt, ru, zh } from './locales.ts'
import { createRunSource, type LiveRun } from './run-source.ts'

export { CompactionProgressView } from './CompactionProgressView.tsx'
export type { CompactionProgressViewProps } from './CompactionProgressView.tsx'
export { COMPACTION_DISPLAYS } from './displays.ts'
export { PROGRESS_NS } from './locales.ts'
export type { ProgressKey, ProgressTranslate } from './locales.ts'

/** Settings entry whose `display` field the in-card menu writes. */
const SETTINGS_ENTRY = 'compaction-control'

/**
 * Register the live progress card around compaction rows.
 * @param ctx - the browser plugin context.
 */
export function applyProgress(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(PROGRESS_NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-compaction: progress dictionaries')
  const settings = ctx.configForms.get<CompactionControlSettings>(SETTINGS_ENTRY)
  const sources = new WeakMap<SessionBinding, ObservableSnapshot<LiveRun | null>>()
  const runOf = (sessionId: SessionId): ObservableSnapshot<LiveRun | null> => {
    const binding = ctx.sessions.binding(sessionId)
    if (binding === undefined) throw new Error(`ui-compaction: session "${sessionId}" is unavailable`)
    let source = sources.get(binding)
    if (source === undefined) {
      source = createRunSource(() => ctx.remote.$stream<CompactionProgressFrame>({
        name: 'compaction progress',
        open: signal => ctx.remote.compactionControl.follow(sessionId, signal),
        // A Host whose service reloaded ends the stream normally; this code asks the stream owner to open it again.
        ended: () => Object.assign(new Error('compaction progress stream ended'), { code: 'gateway/carrier-lost' }),
      }), (error) => {
        // The rows keep their native text, so a Peer without access to the stream still sees that a compaction runs.
        ctx.logger.info('ui-compaction: progress stream stopped', error)
      })
      sources.set(binding, source)
    }
    return source
  }
  ctx.slots.inject('conversation.chat.node.frame', () => ctx.slots.register({
    name: 'conversation.chat.node.frame',
    id: '@deepseek-ai/dsh-client-ui-compaction/progress',
    // Innermost: the card replaces the row content only, so layers of other plugins still wrap the row.
    order: 1_000,
    locale: PROGRESS_NS,
    inject: (sessionId: SessionId): CompactionFrameInjected => ({
      hooks: { compactionRun: runOf(sessionId), compactionSettings: settings },
      selectDisplay: (display) => {
        settings.set('display', display).then((accepted) => {
          if (!accepted) ctx.logger.warn('ui-compaction: the Host refused the progress display "%s"', display)
        }, (error: unknown) => { ctx.logger.warn('ui-compaction: the progress display could not be stored', error) })
      },
    }),
  }, CompactionFrame))
}
