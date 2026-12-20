/** Typed refresh failures of the models.dev model catalog. */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type {} from './types.ts'

/**
 * Every {@link ModelCatalogError} code:
 * - `MODEL_CATALOG_REFRESH_DISABLED`: network refresh is disabled by `enabled: false`.
 * - `MODEL_CATALOG_FETCH_FAILED`: the document could not be downloaded (network, timeout, status, or size).
 * - `MODEL_CATALOG_INVALID_DOCUMENT`: the downloaded document is not models.dev provider JSON.
 */
export const MODEL_CATALOG_ERROR_CODES = [
  'MODEL_CATALOG_REFRESH_DISABLED',
  'MODEL_CATALOG_FETCH_FAILED',
  'MODEL_CATALOG_INVALID_DOCUMENT',
] as const

/** One {@link ModelCatalogError} code. */
export type ModelCatalogErrorCode = typeof MODEL_CATALOG_ERROR_CODES[number]

/** A refresh failure; the served catalog is unchanged after every one. */
export class ModelCatalogError extends HarnessError {
  override readonly code: ModelCatalogErrorCode

  /**
   * @param message - diagnostic naming the URL and the failure.
   * @param code - one of {@link MODEL_CATALOG_ERROR_CODES}.
   * @param reason - the failure without the URL.
   * @param path - JSON path of the offending value for `MODEL_CATALOG_INVALID_DOCUMENT`, otherwise empty.
   * @param options - standard Error options; `cause` keeps the network or file failure.
   */
  constructor(message: string, code: ModelCatalogErrorCode, readonly reason: string, readonly path = '', options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'ModelCatalogError'
    this.code = code
  }

  /**
   * Report a downloaded value that is not models.dev provider JSON.
   * @param path - JSON path of the offending value.
   * @param reason - what the value fails.
   * @returns an `MODEL_CATALOG_INVALID_DOCUMENT` failure.
   */
  static invalidDocument(path: string, reason: string): ModelCatalogError {
    return new ModelCatalogError(`models.dev document is invalid at ${path}: ${reason}`, 'MODEL_CATALOG_INVALID_DOCUMENT', reason, path)
  }

  /**
   * The Remote failure a client receives for this failure.
   * @param url - the configured document URL.
   * @returns the matching `model-catalog/*` RemoteError with this failure as `cause`.
   */
  toRemote(url: string): RemoteError {
    switch (this.code) {
      case 'MODEL_CATALOG_REFRESH_DISABLED':
        return new RemoteError('model-catalog/refresh-disabled', this.message, {}, { cause: this })
      case 'MODEL_CATALOG_FETCH_FAILED':
        return new RemoteError('model-catalog/fetch-failed', this.message, { url, reason: this.reason }, { cause: this })
      case 'MODEL_CATALOG_INVALID_DOCUMENT':
        return new RemoteError('model-catalog/invalid-document', this.message, { url, path: this.path, reason: this.reason }, { cause: this })
      default:
        return assertNever(this.code, 'model catalog error code')
    }
  }
}
