/** Reads what this machine offers for local inference and selects model weights that fit. */
import { execFile } from 'node:child_process'
import type { Machine, ModelChoice, Placement } from './types.ts'

const GB = 1_000_000_000

/** Smallest weights of the default model. Sizes are those of the published files. */
const SMALLEST_WEIGHTS = { model: 'unsloth/Inkling-2-Mini-GGUF:UD-IQ2_XXS', bytes: 8.49 * GB }
/** Weights of the default model, largest first. */
const DEFAULT_WEIGHTS: readonly { readonly model: string; readonly bytes: number }[] = [
  { model: 'unsloth/Inkling-2-Mini-GGUF:UD-Q4_K_XL', bytes: 17.63 * GB },
  { model: 'unsloth/Inkling-2-Mini-GGUF:UD-Q3_K_XL', bytes: 13.63 * GB },
  { model: 'unsloth/Inkling-2-Mini-GGUF:UD-IQ3_XXS', bytes: 11.66 * GB },
  SMALLEST_WEIGHTS,
]

/** Memory for the context and compute buffers beside the weights. */
const OVERHEAD_BYTES = 1.5 * GB
/** Share of system memory the weights may take while the user keeps working. */
const MEMORY_SHARE = 0.7

/** Memory facts a placement is computed from. */
export type MemoryFacts = Pick<Machine, 'platform' | 'arch' | 'memoryBytes' | 'gpuBytes'>

/**
 * Decide where weights of a given size run.
 * @param bytes - size of the weights; undefined for a model whose size is unknown.
 * @param machine - memory facts.
 * @returns the placement.
 */
export function placementOf(bytes: number | undefined, machine: MemoryFacts): Placement {
  if (bytes === undefined) return 'unknown'
  const need = bytes + OVERHEAD_BYTES
  const shared = machine.memoryBytes * MEMORY_SHARE
  // Apple silicon runs the GPU from system memory.
  if (machine.platform === 'darwin' && machine.arch === 'arm64') return need <= shared ? 'gpu' : 'insufficient'
  const gpu = machine.gpuBytes ?? 0
  if (need <= gpu) return 'gpu'
  if (need > gpu + shared) return 'insufficient'
  // A small GPU still computes the dense layers, which is much faster than the CPU alone.
  return gpu >= 6 * GB ? 'mixed' : 'cpu'
}

/**
 * Select the weights for this machine.
 * @param setting - configured model; empty selects the largest default weights that fit.
 * @param machine - memory facts.
 * @returns the model, its size when known, and whether the machine selected it.
 */
export function chooseModel(setting: string, machine: MemoryFacts): ModelChoice {
  if (setting !== '') {
    const known = DEFAULT_WEIGHTS.find(weights => weights.model === setting)
    return { model: setting, automatic: false, ...known === undefined ? {} : { bytes: known.bytes } }
  }
  const fitting = DEFAULT_WEIGHTS.filter(weights => placementOf(weights.bytes, machine) !== 'insufficient')
  const inGpu = fitting.find(weights => placementOf(weights.bytes, machine) === 'gpu')
  return { ...inGpu ?? fitting[0] ?? SMALLEST_WEIGHTS, automatic: true }
}

/**
 * Ask the NVIDIA driver for the largest GPU's memory.
 * @param signal - cancellation.
 * @returns total bytes, or undefined without a driver or GPU.
 */
export async function nvidiaMemory(signal: AbortSignal): Promise<number | undefined> {
  const text = await new Promise<string>((resolve) => {
    execFile('nvidia-smi', ['--query-gpu=memory.total', '--format=csv,noheader,nounits'],
      { signal, timeout: 5_000, windowsHide: true }, (error, stdout) => { resolve(error === null ? stdout : '') })
  })
  const sizes = text.split('\n').map(Number).filter(size => size > 0)
  return sizes.length === 0 ? undefined : Math.max(...sizes) * 1024 * 1024
}
