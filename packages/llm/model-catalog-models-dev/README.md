---
description: "Host model catalog from models.dev: a vendor, family, version, and model hierarchy, route lookup, and a daily conditional refresh stored under the DSH home."
kind: "package-reference"
---

# @deepseek-ai/dsh-model-catalog-models-dev

English | [中文](README.zh.md)

## Summary

This service keeps a trimmed copy of the public [models.dev](https://models.dev) model list on the Host and answers two questions about it: which canonical models exist, grouped vendor, family, version, and model, and which catalog model a Session's provider route and model id refer to. It ships a bundled copy for offline use, downloads `https://models.dev/api.json` once a day with an `If-None-Match` conditional request, and stores the trimmed result under the DSH home. Prompt-template matching and the template editor consume it; the service itself adds nothing to model requests.

## Table of Contents

- [Use this package](#use-this-package)
- [Service API](#service-api)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The base bundle mounts the service as the `model-catalog` row with downloads off, and the Web and Desktop bundle (`dsh-web-app`) turns them on. Other compositions mount `@deepseek-ai/dsh-model-catalog-models-dev`; it injects no other service.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Whether the service downloads at all. `false` serves the stored or bundled copy, arms no schedule, and rejects `refresh`. |
| `url` | `https://models.dev/api.json` | models.dev document URL. A stored copy downloaded from another URL is ignored. |
| `refreshIntervalMs` | `86400000` | Time between scheduled refreshes, counted from the later of the last confirmation and the last attempt; `0` turns scheduled refresh off while `refresh` stays available. |
| `fetchTimeoutMs` | `60000` | Deadline for one download, including its body. |
| `maxBytes` | `67108864` | Largest accepted decoded document in bytes. |
| `dshHome` | `$DSH_HOME`, then `~/.dsh` | Harness home holding the stored copy at `cache/model-catalog-models-dev/index.json`. |

To keep a deployment offline, set `enabled: false` on the `model-catalog` row in a patch layer.

### Network access and stored data

With `enabled: true`, the Host sends an HTTPS `GET` to the configured URL at startup when the served copy is older than `refreshIntervalMs`, then once per interval, and on each `refresh` call. The request carries only `Accept` and, when a downloaded copy is held, `If-None-Match`; it carries no user, Session, or model-selection data. It goes through the process proxy policy of [`dsh-http-proxy`](../../util/http-proxy/README.md). The stored file holds model ids, names, families, release dates, canonical ids, the context window, output limit, image input, and reasoning efforts of the canonical models an agent can use, the full model lists of only the providers a plugin [asked to keep](#service-api), the response's entity tag, and two timestamps; it is rebuilt by the next download when deleted. models.dev data is published under the MIT license.

<a id="service-api"></a>
## Service API

`ctx.modelCatalog` serves every method to Host callers and, through the Remote namespace `modelCatalog`, to browser clients.

| Method | Result |
|---|---|
| `status()` | `ModelCatalogStatus`: `bundled` or `downloaded` source, URL, `retrievedAt`, `checkedAt`, canonical model count, `networkEnabled`, `refreshing`, `nextRefreshAt`, and the last failure until the next success |
| `hierarchy()` | `ModelCatalogHierarchy`: vendors by name, each with nested families and family-less models; each family lists its own models grouped by version, highest first, with unversioned models last, and the families one `-` segment longer |
| `lookup(route)` | `ModelCatalogMatch` with the `ModelCatalogEntry` and `matchedBy`, or `null` |
| `refresh()` | `ModelCatalogRefreshResult`: `updated` or `not-modified` with the status after it; a call during a refresh joins it |

Host plugins also have `keepListings(providers)`, which keeps the full model lists of those models.dev providers in the stored copy until its disposer runs and downloads at once when one is missing, and `listings(provider)`, which returns such a list. A list holds the models that take tools, answer in text, and are not deprecated. [`dsh-llm-pi-ai`](../llm-pi-ai/README.md#sync-models-with-modelsdev) uses both for the providers the user chose to sync.

`refresh` rejects with `model-catalog/refresh-disabled` when `enabled` is `false`, `model-catalog/fetch-failed` for a network failure, timeout, status other than 200 or 304, or a body above `maxBytes`, and `model-catalog/invalid-document` for a body that is not JSON, not a provider map, or lists no model with a canonical id. Every failure leaves the served content unchanged. The `model-catalog/updated` event carries the status after the served content is replaced by a download or by a newer copy another process stored; a `not-modified` confirmation emits nothing. The Web application forwards it to browsers, where `ctx.remote.$on('model-catalog/updated')` receives it.

### Entries and the hierarchy

A `ModelCatalogEntry` has `id`, `name`, `familyPath`, and optional `family`, `version`, and `releaseDate`. A downloaded copy adds `parameters`: context window, output limit, image input, and reasoning efforts. A canonical model also has `canonicalId` (branded `CanonicalModelId`, such as `anthropic/claude-sonnet-5-5`) and `vendor`, the part before `/`. A model that models.dev links to no canonical id has `provider` instead and appears in lookups but not in the hierarchy.

`familyPath` lists the family and each of its `-`-separated prefixes, outermost first, so `claude-haiku` sits under `claude`. `version` is the first number in the name outside parentheses, such as `5.5` in `Claude Sonnet 5.5`, else the first in the id with a following one- or two-digit part read as its minor version, such as `4.5` in `claude-haiku-4-5-20251001`. Parameter sizes such as `70B`, multi-digit dates, and trailing `.0` parts are not part of a version.

### Route lookup

`lookup({ provider, model })` tries, in order: the provider's exact models.dev listing (`provider-model`); the model id as a canonical id, or `<provider>/<model>` (`canonical-id`); and the normalized model id (`normalized-id`). Normalization case-folds the id, drops a leading `vendor/`, and reads `.` as `-`, the rule `normalizedModelId` of [`dsh-llm-pi-ai`](../llm-pi-ai/README.md) uses to borrow reasoning capability. Among normalized candidates the route provider's own canonical model wins, then any canonical model, then a provider-only model, each tie broken by id in code-unit order. The package exports `normalizedModelId`, `familyPath`, and `modelVersion` for consumers that compare selectors.

<a id="understand-the-implementation"></a>
## Understand the implementation

### Trimmed document

The stored and bundled copies use format 2: `models` maps each canonical id to its name, family, and release date, and `providers` maps each provider's model ids that canonical ids cannot recover under normalization, either to a canonical id or to the model's own record; `parameters` holds the limits and capabilities by canonical id, and `listings` the model lists that plugins keep. A canonical model takes its record from the vendor's own listing when models.dev has one; otherwise its name is the one most listings share once a `Vendor: ` prefix and trailing parenthesized qualifiers are removed. A downloaded document's malformed model entries are left out and counted in a warning. The bundled copy omits provider-only models, parameters, and listings to stay small; run `pnpm run gen-model-catalog-snapshot` to regenerate it.

### Refresh and storage

At startup the service reads the stored copy and serves it when it is valid, was downloaded from the configured URL, and is not older than the bundled copy; otherwise it serves the bundled copy. A scheduled refresh first rereads the stored file and adopts a newer copy another process wrote, and downloads only when the content is still due. A download replaces the served content, then writes the file through [`dsh-atomic-write`](../../util/atomic-write/README.md); a failed write is logged, and the process keeps serving the new content while a restart reads the previous file. A failed scheduled refresh is logged and retried one interval later. Disposal aborts a download in progress and waits for it.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Service, configuration, schedule, and stored-copy handling |
| [`src/catalog.ts`](src/catalog.ts) | Trimming, document validation, version and family parsing, hierarchy, and lookup |
| [`src/download.ts`](src/download.ts) | One conditional, bounded download |
| [`src/error.ts`](src/error.ts) | `ModelCatalogError` and its Remote conversion |
| [`src/types.ts`](src/types.ts) | Entries, hierarchy, status, Remote failures, and the event; types only |
| [`scripts/gen-snapshot.ts`](scripts/gen-snapshot.ts) | Regenerates `src/snapshot.generated.ts` |

<a id="model-experience"></a>
## Model Experience

None, as the catalog answers Host and browser lookups and contributes no prompt, tool, or Session event.

#### KV Cache effect

No direct invalidation: the package contributes no request tokens. A consumer that selects prompt text from a lookup owns the effect of that text.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Canonical-only hierarchy** — models without a models.dev canonical id resolve through `lookup` but appear in no vendor of `hierarchy`.
- **Heuristic versions** — a name or id without a number, or one whose first number is not its version, yields no or a wrong `version`; models.dev records no version field.
- **Failure retry waits one interval** — a scheduled refresh that fails at startup, such as when offline, is next attempted one `refreshIntervalMs` later unless `refresh` is called.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

On 2026-12-20 models.dev answered with a weak entity tag, `Cache-Control: public, max-age=0, must-revalidate`, no `Last-Modified`, and an empty 304 for a matching `If-None-Match`; the full document was about 7.2 MB decoded across 330 providers.

</details>
