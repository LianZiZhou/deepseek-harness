/**
 * Browser-safe failure vocabulary and model catalog values of the configuration
 * surfaces this package serves, plus the sign-in conversation's wire views and
 * its forwarded Cordis events. The redacted views live with their seam in
 * `@deepseek-ai/dsh-settings/types`, whose Cordis event declarations already
 * register that file for the Client compilation face.
 *
 * @module @deepseek-ai/dsh-api-settings-controller/types
 */

import type { AuxiliarySlotDescriptor } from '@deepseek-ai/dsh-auxiliary-model/types'
import type { LlmModelBadge, ModelModality } from '@deepseek-ai/dsh-llm/types'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /**
     * Every seam refusal that is not a stale write: an unregistered or malformed
     * namespace, a read-only provider, schema validation, storage.
     */
    'settings/rejected': { readonly ns: string }
    /**
     * The stored revision moved after the caller read it. Its own outcome rather
     * than an invalid request: the caller must re-read and re-apply.
     */
    'settings/conflict': { readonly ns: string; readonly expected: number; readonly actual: number }
    /**
     * The provider refused a valid credential write, for example because the
     * stored document no longer parses. The details name only the reference,
     * never the value.
     */
    'credential/rejected': { readonly ref: string }
    /**
     * A sign-in flow failed. A withdrawn or declined attempt is not here: the
     * seam reports those as a `cancelled` outcome, so everything carried by this
     * code is the flow itself breaking, with the flow's own message.
     */
    'authorization/rejected': { readonly key: string }
    /** Default-model initialization cannot inspect configured provider API keys. */
    'models/provider-credentials-unavailable': Record<string, never>
    /** The account provider lists no model to save as the default. */
    'models/provider-models-unavailable': { readonly provider: string }
  }
}

/** Confirmation that the settings document was handed to the native editor. */
export interface SettingsDocumentOpenValue {
  readonly opened: true
}

/** One registered sign-in as a configuration page sees it. */
export interface AuthorizationEntryView {
  /** The credential record this flow writes, in `<scope>/<id>` form. */
  readonly key: string
  /** User-facing name of what is being authorized. */
  readonly label: string
  /** The methods the flow offers, most preferred first. */
  readonly methods: readonly AuthorizationMethodView[]
  /** Whether an attempt for this key is running right now, started by any page. */
  readonly inFlight: boolean
  /** Whether the credential store holds a usable record for this key. */
  readonly signedIn: boolean
}

/** One way a sign-in can be run, as offered to a page. */
export interface AuthorizationMethodView {
  /** Flow-owned identifier, echoed back when a page picks this method. */
  readonly id: string
  /** User-facing label for a picker. */
  readonly label: string
}

/** How one sign-in ended, as its own caller sees it. */
export interface AuthorizationOutcomeView {
  /** `authorized` once the record is committed; `cancelled` when the human declined or the page gave up. */
  readonly status: 'authorized' | 'cancelled'
}

/** One choice offered by a sign-in's `select` question. */
export interface AuthorizationPromptOptionView {
  /** Value answered with when this option is chosen. */
  readonly id: string
  /** User-facing label. */
  readonly label: string
  /** Extra context a capable page renders beside the label. */
  readonly description?: string
}

/** Progress from a running sign-in, or what the human must do next. Never carries a secret. */
export interface AuthorizationNoticeEvent {
  /** The attempt reporting it. */
  readonly attempt: string
  /** The flow key that attempt is authorizing. */
  readonly key: string
  /** What is happening, or what to do next. */
  readonly message: string
  /** A page the human must open to continue. */
  readonly url?: string
  /** A short code the human must enter on that page. */
  readonly code?: string
}

/** A question a running sign-in needs answered before it can continue. */
export interface AuthorizationPromptEvent {
  /** The attempt asking it. */
  readonly attempt: string
  /** The flow key that attempt is authorizing. */
  readonly key: string
  /** This question's id, which its answer must carry back. */
  readonly prompt: string
  /** How the question should be presented; `secret` differs from `text` only in that a page masks it. */
  readonly kind: 'text' | 'secret' | 'select'
  /** What to ask. */
  readonly message: string
  /** Placeholder for a `text` or `secret` question. */
  readonly placeholder?: string
  /** The choices of a `select` question. */
  readonly options?: readonly AuthorizationPromptOptionView[]
}

/**
 * One question the flow itself withdrew, leaving the sign-in running. A flow
 * racing a browser callback against a typed answer retires the losing question
 * this way, and a page that keeps showing it would be collecting an answer
 * nothing is waiting for.
 */
export interface AuthorizationPromptClosedEvent {
  /** The attempt that asked the question. */
  readonly attempt: string
  /** The withdrawn question's id. */
  readonly prompt: string
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * A running sign-in reported progress, or what the human must do next.
     * @mode emit
     * @param notice - the attempt, its flow key, and the message with any page or code it refers to.
     */
    'api-authorization/notice'(notice: AuthorizationNoticeEvent): void
    /**
     * A running sign-in needs a question answered before it can continue.
     * @mode emit
     * @param prompt - the attempt, its flow key, the question id, and how to present it.
     */
    'api-authorization/prompt'(prompt: AuthorizationPromptEvent): void
    /**
     * A running sign-in withdrew one of its own questions.
     * @mode emit
     * @param closed - the attempt and the withdrawn question's id.
     */
    'api-authorization/prompt-closed'(closed: AuthorizationPromptClosedEvent): void
  }
}

/** One adapter-owned reasoning effort for an exact model route. */
export interface ModelReasoningEffort {
  readonly id: string
  readonly name: string
  readonly description?: string
}

/** Selectable reasoning metadata for one exact model route. */
export interface ModelReasoning {
  readonly efforts: readonly ModelReasoningEffort[]
  readonly defaultEffort?: string
}

/** One model displayed inside its provider group. */
export interface ModelCatalogModel {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly reasoning?: ModelReasoning
  /** Accepted request modalities as the adapter lists them; absent means unknown. */
  readonly inputModalities?: readonly ModelModality[]
  /** Model maker as models.dev names it, such as `anthropic`; absent when the model catalog lists no maker or is not installed. */
  readonly vendor?: string
  /** Provider-authored label shown beside the name; display data only. */
  readonly badge?: LlmModelBadge
}

/** One provider and its successfully loaded model catalog. */
export interface ModelProviderGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly ModelCatalogModel[]
}

/** One provider whose model catalog lookup failed. */
export interface ModelCatalogFailure {
  readonly id: string
  readonly name: string
  readonly message: string
}

/** Exact model route saved as the deployment default. */
export interface ModelCatalogSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** Host-generation model catalog and the default used by unconfigured Sessions. */
export interface ModelCatalog {
  readonly default: ModelCatalogSelection
  /** Tasks that offer model selection in this profile. Absent without the auxiliary service. */
  readonly auxiliarySlots?: readonly AuxiliarySlotDescriptor[]
  /** Automatic selection for these listings, 'primary' for fallback, or null when discovery failed. */
  readonly auxiliaryAutomatic?: ModelCatalogSelection | 'primary' | null
  /** Provider routes with at least one currently available catalog model. */
  readonly routableProviders: readonly string[]
  readonly groups: readonly ModelProviderGroup[]
  readonly failures: readonly ModelCatalogFailure[]
}
