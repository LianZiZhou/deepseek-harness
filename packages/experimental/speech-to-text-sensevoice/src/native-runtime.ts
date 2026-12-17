/** Locate the installed sherpa-onnx Node binding without loading it. */
import { createRequire } from 'node:module'
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Error code for an installation that omits the sherpa-onnx binding or its platform package. */
export const SPEECH_RUNTIME_MISSING = 'SPEECH_RUNTIME_MISSING'

/** The local speech runtime is absent from this installation; preparation cannot succeed by downloading models. */
export class SpeechRuntimeMissingError extends HarnessError {
  override readonly code: typeof SPEECH_RUNTIME_MISSING = SPEECH_RUNTIME_MISSING

  /**
   * @param target - `<platform>-<arch>` of the Host process.
   * @param options - the module resolution failure as `cause`.
   */
  constructor(target: string, options?: ErrorOptions) {
    super(`The local speech runtime is not included in this installation (${target}). Use the DSH Desktop app or an npm installation of DSH for local speech recognition.`,
      SPEECH_RUNTIME_MISSING, options)
    this.name = 'SpeechRuntimeMissingError'
  }
}

/**
 * Resolve `sherpa-onnx-node` and the `sherpa-onnx-<platform>-<arch>` package that sherpa-onnx loads its binding from.
 * sherpa-onnx spells Windows `win`.
 * @param platform - Host platform.
 * @param arch - Host CPU architecture.
 * @returns the resolved native binding file.
 * @throws {SpeechRuntimeMissingError} when either package is not installed; other resolution failures propagate.
 */
export function resolveNativeRuntime(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  try {
    const binding = createRequire(import.meta.url).resolve('sherpa-onnx-node/package.json')
    return createRequire(binding).resolve(`sherpa-onnx-${platform === 'win32' ? 'win' : platform}-${arch}/sherpa-onnx.node`)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error
    throw new SpeechRuntimeMissingError(`${platform}-${arch}`, { cause: error })
  }
}
