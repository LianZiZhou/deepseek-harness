/**
 * Bounded parallel calls.
 * @module @deepseek-ai/dsh-capability-library/src/map-limited
 */

/**
 * Map items with a bounded number of pending calls.
 * @param items - the items.
 * @param limit - most calls pending at once.
 * @param run - the call.
 * @returns the results in item order.
 */
export async function mapLimited<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length })
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const at = next++
      results[at] = await run(items[at] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}
