/**
 * Values the interactive-answers Host and its Client exchange.
 * @module @deepseek-ai/dsh-answer-ui/types
 */
import type {} from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'answerUi/local-model': { readonly code: string }
  }
}

/** Which model writes the interfaces. */
export type Generator = 'agent' | 'local'

/** A generated interface as recorded with its tool result, under the `answerUi` key. */
export interface GeneratedUi {
  /** Program text in the `ui` format. */
  readonly source: string
  /** Time the local model took, including loading. */
  readonly elapsedMs: number
}

/** What the Host found out about running a model on this machine. */
export interface Machine {
  readonly platform: string
  readonly arch: string
  readonly memoryBytes: number
  /** Total memory of the largest NVIDIA GPU; absent when none answered. */
  readonly gpuBytes?: number
  /** Resolved llama.cpp server; absent when it is not installed. */
  readonly serverPath?: string
}

/** The model a request would use. */
export interface ModelChoice {
  /** Hugging Face `repository:quantization`, or the path of a GGUF file. */
  readonly model: string
  /** Size of the weights when known. */
  readonly bytes?: number
  /** Whether the machine selected it because the setting is empty. */
  readonly automatic: boolean
}

/** Where the weights would run, which decides how long an interface takes. */
export type Placement = 'gpu' | 'mixed' | 'cpu' | 'insufficient' | 'unknown'

/** Local-model state for the Plugins page. */
export interface LocalModelStatus {
  readonly phase: 'unprepared' | 'preparing' | 'standby' | 'running' | 'failed' | 'external'
  /** Failure text of the last preparation. */
  readonly error?: string
  /** Bytes in the model directory while preparing. */
  readonly downloadedBytes?: number
  readonly machine: Machine
  /** Absent for an external server, which chooses its own model. */
  readonly choice?: ModelChoice
  readonly placement: Placement
}
