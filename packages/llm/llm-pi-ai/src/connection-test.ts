/**
 * Finds the request that tests a provider draft. It lists models where the protocol allows, because that request also
 * shows whether the endpoint refuses the key; it never sends a model request.
 * @module dsh-llm-pi-ai/connection-test
 */

import { LlmError } from '@deepseek-ai/dsh-llm'
import type { EndpointProbe, LlmEndpointDraft } from '@deepseek-ai/dsh-llm'
import { catalogModels, catalogProvider } from './catalog.ts'
import { isListable, listingRequest } from './discovery.ts'
import type { StoredModelDiscoveryProfile } from './discovery.ts'

/** What the Host knows about the named route beyond the draft. */
export interface StoredConnection extends StoredModelDiscoveryProfile {
  readonly baseURL?: string
  readonly api?: string
}

/**
 * The test request of one provider draft. Unset fields come from the stored route, then from the installed catalog.
 * @param request - the draft.
 * @param stored - Host-owned facts of the named route, when it is configured.
 * @returns the address, headers, and whether they carry a credential.
 * @throws LlmError `DISCOVERY_FAILED` when the draft names no endpoint, and `INVALID_CREDENTIAL` for an unusable key.
 */
export async function connectionProbe(
  request: LlmEndpointDraft,
  stored: StoredConnection | undefined,
): Promise<Pick<EndpointProbe, 'url' | 'headers' | 'authenticated'>> {
  const provider = request.provider ?? ''
  const model = catalogModels(provider).values().next().value
  const baseURL = [request.baseURL, stored?.baseURL, catalogProvider(provider)?.baseUrl, model?.baseUrl]
    .find(candidate => candidate !== undefined && candidate !== '')
  if (baseURL === undefined || !URL.canParse(baseURL)) {
    throw new LlmError('this provider has no fixed endpoint to test; enter its base URL first', 'DISCOVERY_FAILED')
  }
  const api = request.api ?? stored?.api ?? model?.api
  if (api === undefined || !isListable(api)) return { url: baseURL, headers: {}, authenticated: false }
  return await listingRequest(baseURL, api, request.apiKey, stored)
}
