/**
 * Human-facing `/compact` command over the backend-independent compaction seam.
 * @module @deepseek-ai/dsh-command-compact
 */

import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CommandDefinitionId } from '@deepseek-ai/dsh-commands/types'
import { ManualCompactionError } from '@deepseek-ai/dsh-compaction'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'

export const name = 'command-compact'
export const inject = ['commands', 'compaction']

/**
 * Longest note accepted after `/compact`, in Unicode code points. A note directs one summary;
 * text of this length already belongs in the conversation, which the summary reads.
 */
const MAX_NOTE_CHARS = 2_000

const INPUT_HINT = '[what to keep or drop]'

/** Fail loudly if a locally closed union gains an unhandled member. */
/* v8 ignore start -- closed-union backstop is unreachable without violating the TypeScript contract */
function assertNever(value: never): never {
  throw new TypeError(`unknown manual compaction error code: ${String(value)}`)
}
/* v8 ignore stop */

/** Convert expected capability failures into concise human-only outcomes. */
function expectedFailure(error: ManualCompactionError): CommandResult {
  switch (error.code) {
    case 'busy':
      return {
        kind: 'error',
        text: 'Cannot compact now because the agent is busy or another compaction is running. Try again when it finishes.',
      }
    case 'cancelled':
      return { kind: 'error', text: 'Compaction cancelled.' }
    case 'changed':
      return {
        kind: 'error',
        text: 'The history changed during compaction, so the summary was not used. Try again, or check the session log for details.',
      }
    case 'summary':
      return {
        kind: 'error',
        text: 'Compaction could not produce a usable summary. Check the session log for the cause.',
      }
    case 'commit':
      return {
        kind: 'error',
        text: 'Compaction failed while replacing history, so part of the history may have changed. Check the conversation before you try again.',
      }
    case 'persistence':
      return {
        kind: 'error',
        text: 'Compaction finished, but the session could not be saved.',
      }
    /* v8 ignore next 2 -- ManualCompactionErrorCode is closed and every member is handled above */
    default: return assertNever(error.code)
  }
}

/** Execute one manual compaction request; text after the command name directs its summary. */
async function executeCompact(
  ctx: Context,
  invocation: CommandInvocation,
): Promise<CommandResult> {
  const note = invocation.rawInput.trim()
  const noteChars = Array.from(note).length
  if (noteChars > MAX_NOTE_CHARS) {
    return {
      kind: 'error',
      text: `Usage: /compact ${INPUT_HINT} (at most ${MAX_NOTE_CHARS} characters; this note has ${noteChars})`,
    }
  }
  try {
    const result = await ctx.compaction.compactNow(
      invocation.agent, invocation.signal, invocation.commandId, note.length === 0 ? undefined : note,
    )
    if (result === null) return { kind: 'success', text: 'Nothing to compact yet.' }
    return {
      kind: 'success',
      text: `Compacted ${result.shadowedSeqs.length} history items (~${result.shadowedTokenCount} tokens).`,
      sourceEventSeq: result.summarySeq,
    }
  } catch (error: unknown) {
    if (invocation.signal.aborted) return { kind: 'error', text: 'Compaction cancelled.' }
    if (error instanceof ManualCompactionError) return expectedFailure(error)
    throw error
  }
}

/**
 * Register `/compact` for every composed human-command adapter.
 * @param ctx - context carrying the command registry and the compaction seam.
 */
export function apply(ctx: Context): void {
  const active = new Set<Promise<CommandResult>>()
  const handler = (invocation: CommandInvocation): Promise<CommandResult> => {
    const operation = executeCompact(ctx, invocation)
    active.add(operation)
    const retire = (): void => { active.delete(operation) }
    // Both branches retire without rethrowing, so the derived observer promise
    // cannot become an unhandled mirror of an expected handler rejection.
    void operation.then(retire, retire)
    return operation
  }

  ctx.effect(function* () {
    // Yield drain before registration: composite teardown is LIFO, so no new
    // invocation can enter while already-started handler promises quiesce.
    yield async () => { await Promise.allSettled(active) }
    yield ctx.commands.register({
      definitionId: brandString<CommandDefinitionId>('@deepseek-ai/dsh-command-compact'),
      name: 'compact',
      description: 'Compact older conversation history, with an optional note on what to keep or drop',
      input: { hint: INPUT_HINT, optional: true },
      handler,
    })
  }, 'command-compact lifecycle')
}
