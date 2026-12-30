---
description: "Host Remote owner for settings and credential configuration surfaces, including redacted reads, writes, credential references, and native document opening."
kind: "package-reference"
---
# Settings Controller

English | [中文](README.zh.md)

## Summary

`@deepseek-ai/dsh-api-settings-controller` exposes the generated `ctx.remote.settings`, `ctx.remote.credentials`, `ctx.remote.authorization`, and `ctx.remote.models` namespaces for browser configuration surfaces — the settings document, the credentials a deployment holds, the sign-ins that obtain a credential by talking to the human, and the model catalog. It returns redacted settings and credential metadata, supports settings and credential writes without returning secret values, and opens provider-owned settings or Agent preset locations on the Host desktop. When the settings, credential, or authorization provider is absent, its namespace remains registered and returns an actionable configuration error. The model controller requires the LLM registry and Agent default-model service.

## Table of Contents

- [Use this package](#use-this-package)
- [Configuration](#configuration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount this package as a Loader entry in a profile that serves browser configuration. The entry registers the settings, credentials, and authorization namespaces independently of their providers so a missing provider produces a named configuration error at invocation. Its generated descriptors enter the strict Typert registry, while the settings and credential Definitions remain plain Cordis Services with no wire obligations of their own.

`describe(refs)` answers one map keyed by the requested names, so a settings page describing every reference its rows carry settles those rows together. It accepts at most 64 names per call, reports an invalid name or empty write value as `bad-request`, and copies each answer field by field — a provider returning more than `CredentialInfo` declares cannot widen what crosses. The view may include a provider-generated `masked` preview, never the full stored value. Valid `set(ref, value)` and `unset(ref)` calls report a provider refusal as `credential-rejected`, carrying the provider's message with only the reference in its details. Full secret values cross in this direction only: no method here returns one.

`models.catalog()` lists routable providers and models, the deployment default, reasoning options, input types, each model's maker when `dsh-model-catalog-models-dev` is installed, active auxiliary tasks when the profile provides them, and per-provider failures. The Automatic preview uses the same provider listings and reports a blocked lookup separately from a fallback to the primary model. `models.initializeDefaultModel()` saves the first available account model after login when no other provider has a configured API key, and retains a saved default that names a listed account model together with its reasoning effort; credential checks use configured references independently of model availability. A provider with no available models rejects initialization with `models/provider-models-unavailable`; missing settings or credential services reject it with `models/provider-credentials-unavailable`.

`settings.describe()` returns deployment facts and every namespace under `redactSecrets: true`. `settings.update`, `settings.replace`, and `settings.mutate` expose the settings service's three write operations and return the namespace's new redacted view; stale writes use `settings-conflict` and other provider refusals use `settings-rejected`.

`authorization.list()` answers every sign-in this composition offers, and `authorization.begin(key, method)` runs one. That call is the whole conversation rather than a request/response pair: it stays open while the human is away in their own browser tab, and the flow's notices and questions arrive meanwhile as the forwarded `api-authorization/notice`, `api-authorization/prompt`, and `api-authorization/prompt-closed` events, each carrying the attempt's id. The page answers each question with `authorization.answer(attempt, prompt, value)` or refuses it with `authorization.decline(attempt, prompt)`, and `authorization.cancel(key)` withdraws a running attempt from a second call, because a Cancel button holds no handle on the call it is cancelling. Answering a question that is no longer open is refused rather than ignored, and a broken flow reports as `authorization/rejected` with the flow's own message. No method here returns a credential, because no flow hands one to its caller. Each listed sign-in states in `signedIn` whether its record is stored, and `authorization.signOut(key)` deletes that record and cancels a running attempt.

`settings.openSettingsDocument()` prepares the provider-owned document and opens it with the native text editor; it accepts no browser-supplied filesystem target.

-----

<a id="configuration"></a>
## Configuration

| Field | Default | Meaning |
|---|---|---|

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-api-settings-controller) is the exhaustive source for accepted fields and their JSDoc.

-----

<a id="model-experience"></a>
## Model Experience

None, as settings and credential configuration are browser and Host state and register no prompt, tool, or session event.

#### KV Cache effect

No direct effect; reading or writing these configuration values does not alter model requests already in flight.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The batch bound is fixed at 64 references and is not a deployment-configurable field.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
