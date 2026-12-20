/** Request metadata exposed to pi-ai transport-header and payload contributors. */

import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

/** Model-hidden routing metadata from the exact prepared adapter call. */
export interface PiAiRequestHeaderContext extends Readonly<Pick<GenerateOptions<string>,
  'provider' | 'model' | 'sessionId' | 'purpose'>> {
  /** Resolved endpoint of the model selected for this call. */
  readonly baseURL: string
}

/** Routing metadata for one provider payload that pi-ai is about to send. */
export interface PiAiPayloadContext extends PiAiRequestHeaderContext {
  /** pi-ai wire API of the selected model, such as `openai-responses`; it selects the payload's JSON fields. */
  readonly api: string
}
