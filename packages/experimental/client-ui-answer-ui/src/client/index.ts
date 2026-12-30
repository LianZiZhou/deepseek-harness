/** Browser entry of interactive answers. */
import type { Context } from '@deepseek-ai/cordis'
import answerUiRemote from '@deepseek-ai/dsh-answer-ui/remote'
import { mountAnswerUi } from './mount.ts'
import { spawnSandbox } from './runtime/spawn.ts'

export { inject } from './mount.ts'

/**
 * Activate interactive answers.
 * @param ctx - Client runtime.
 * @returns complete UI and Remote disposer.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountAnswerUi(ctx, answerUiRemote, spawnSandbox)
}
