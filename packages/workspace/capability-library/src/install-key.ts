/**
 * Keys of installation and repository records.
 * @module @deepseek-ai/dsh-capability-library/src/install-key
 */

import { createHash } from 'node:crypto'

/**
 * A storage key for text that a key may not contain, such as a path or URL.
 * @param text - the text.
 * @returns 32 hexadecimal digits of its SHA-256 digest.
 */
export function digestKey(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 32)
}

/**
 * The key a Skill folder's installation is recorded under.
 * @param directory - the absolute folder.
 * @returns the key.
 */
export function installKey(directory: string): string {
  return digestKey(directory)
}
