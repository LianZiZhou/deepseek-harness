/** Starts the sandbox Worker from its embedded text. */
import workerSource from './worker.ts?raw'

/**
 * Start a Worker.
 * @returns the Worker, which answers after its interpreter loaded.
 */
export function spawnSandbox(): Worker {
  const url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }))
  try {
    return new Worker(url, { name: 'dsh-answer-ui' })
  } finally {
    // The Worker has already taken the text by the time the constructor returns.
    URL.revokeObjectURL(url)
  }
}
