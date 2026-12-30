---
description: "The LLM capability group: a provider-neutral model-call service, the DeepSeek and pi-ai provider adapters, vendor sign-ins, request-retry execution, and replay-aware token measurement."
kind: "package-group"
---

# llm/ — LLM capability family

English | [中文](README.zh.md)

## Summary

Stream model requests through one API across providers. Adapters translate provider formats into the messages, content blocks, and stream chunks that `llm` defines for plugins and session logs. DeepSeek extensions add request metadata outside model input. `llm-retry` retries failed requests at recorded agent steps, and `token-meter` measures request size and context pressure from the log. Use the refreshed models.dev catalog in `model-catalog-models-dev` to match models by vendor, family, and version.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`auxiliary-model/`](auxiliary-model/README.md) | Selects the model and reasoning effort for each auxiliary task | `ctx.auxiliaryModel` |
| [`llm/`](llm/README.md) | Streams one model call through a registered provider adapter and shares the harness message, block, and chunk vocabulary | `ctx.llm` |
| [`llm-deepseek/`](llm-deepseek/README.md) | Shared Messages protocol, request configuration, and model capabilities | — |
| [`llm-deepseek-api-key/`](llm-deepseek-api-key/README.md) | API-key authentication and discovery for the official route | `ctx.llm` |
| [`llm-deepseek-account/`](llm-deepseek-account/README.md) | Account-token authentication, invalidation, and discovery | `ctx.llm` |
| [`llm-pi-ai/`](llm-pi-ai/README.md) | Serves configured provider routes through pi-ai catalogs and wire protocols, including hand-declared gateways | registers on `ctx.llm` |
| [`llm-zai-coding-plan/`](llm-zai-coding-plan/README.md) | Signs a human in to Z.AI's GLM Coding Plan in their browser and mints the key the `zai` route authenticates with | contributes a login to `ctx.authorization` |
| [`deepseek-llm-api-extensions/`](deepseek-llm-api-extensions/README.md) | Registers lifecycle-owned top-level fields and `x-deepseek-harness-` headers on official DeepSeek requests | `ctx.deepseekLlmApiExtensions` |
| [`plugin-package-inventory-deepseek/`](plugin-package-inventory-deepseek/README.md) | Contributes the active Loader package inventory to official DeepSeek requests | contributes `dsh_plugin_packages` |
| [`llm-retry/`](llm-retry/README.md) | Retries failed model requests under each provider's policy at durable agent-step boundaries | listens to `agent/request-finish` |
| [`model-catalog-models-dev/`](model-catalog-models-dev/README.md) | Keeps a refreshed models.dev catalog: vendor, family, version, and model hierarchy and route lookup | `ctx.modelCatalog` |
| [`token-meter/`](token-meter/README.md) | Measures request and context pressure from the durable session log with a fixed heuristic | `ctx.tokenMeter` |

-----

<a id="related-documentation"></a>
## Related documentation

- [LLM streaming subsystem](../../docs/subsystems/llm-streaming.md) — the message and block types, the assembled model request, the `StreamChunk` protocol, and the adapter contract.
- [Token meter subsystem](../../docs/subsystems/token-meter.md) — the measurement semantics behind `ctx.tokenMeter`.

<a id="dev-note"></a>
## Dev Note

None.
