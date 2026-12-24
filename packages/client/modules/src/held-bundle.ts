/** Bundle snapshots that keep serving the bytes read at composition, compressed while no page requests them. */

import { promisify } from 'node:util'
import { zstdCompress, zstdDecompress } from 'node:zlib'

const compress = promisify(zstdCompress)
const decompress = promisify(zstdDecompress)

/** One immutable bundle snapshot. A later write to the bundle file does not change what it returns. */
export class HeldBundle {
  private held: { readonly bytes: Buffer } | { readonly packed: Buffer }
  private packing: Promise<void> | undefined

  /** @param bytes - complete file content; the caller must not modify it afterwards. */
  constructor(bytes: Buffer) {
    this.held = { bytes }
  }

  /**
   * Read the snapshot without keeping an expanded copy of a compressed one.
   * @returns the original bytes, which the caller must not modify.
   */
  async read(): Promise<Buffer> {
    return 'bytes' in this.held ? this.held.bytes : decompress(this.held.packed)
  }

  /**
   * Replace the original bytes with a compressed copy. Reads during the compression use the original bytes.
   * @returns resolution once the original bytes are released, or kept because this runtime cannot compress.
   */
  pack(): Promise<void> {
    this.packing ??= this.compressOnce()
    return this.packing
  }

  private async compressOnce(): Promise<void> {
    if (!('bytes' in this.held)) return
    try {
      this.held = { packed: await compress(this.held.bytes) }
    } catch (_compressionUnavailable) {
      // The browser Worker runtime has no Zstandard codec; the original bytes stay in use.
    }
  }
}
