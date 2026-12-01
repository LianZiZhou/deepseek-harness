/** Dependency payloads that the Python runtime executable omits from its pkg archive. */

/**
 * pkg ignore globs for the sherpa-onnx Node binding and every `sherpa-onnx-<platform>` native package.
 * The SenseVoice provider starts its worker as `[process.execPath, worker.js]`; the Python runtime executable reads
 * that path as a profile name, so the binding has no reachable load path there. The provider reports the missing
 * binding before preparation downloads; Web, Desktop and npm installations keep their native packages.
 */
export const SHERPA_ONNX_ASSET_IGNORES = [
  '**/node_modules/sherpa-onnx-node/**',
  '**/node_modules/sherpa-onnx-*/**',
]
