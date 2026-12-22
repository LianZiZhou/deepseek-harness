---
kind: upgrade-guide
description: "The pi-ai 1.11.0 catalog removes 57 chat model entries, lowers token limits on several gateway routes and drops one reasoning level on two models."
---

# pi-ai 1.11.0 model catalog changes

English | [中文](guide.zh.md)

## Change

Upgrading pi-ai from 1.10.0 to 1.11.0 removes the following entries from the built-in chat catalog. DSH reports missing entries in stored `modelOverrides` and rejects new overrides for these IDs.

| Provider | Removed model IDs |
|---|---|
| `azure` | `gpt-5`, `gpt-5-mini`, `gpt-5-nano`, `gpt-5-pro`, `o3`, `o3-pro` |
| `cloudflare-ai-gateway` | `claude-sonnet-4-5`, `gpt-4.1-nano`, `gpt-5`, `gpt-5-mini`, `gpt-5-nano`, `o3`, `o3-mini`, `o4-mini` |
| `github-copilot` | `mai-code-1.1-flash` |
| `huggingface` | `Qwen/Qwen3.8-Flash-Next`, `inclusionAI/Ling-3.0-flash`, `inclusionAI/Ling-3.0-flash-VL` |
| `meta` | `muse-spark-1.2-contributor`, `muse-spark-1.3-contributor` |
| `nvidia` | `mistralai/mistral-large-4-1t-a52b` |
| `openai` | `gpt-5`, `gpt-5-mini`, `gpt-5-nano`, `gpt-5-pro`, `o3`, `o3-pro` |
| `opencode` | `seaglass-alpha-free`, `tidepool-alpha-free` |
| `opencode-go` | `muse-ember-1.1-free`, `muse-spark-1.2-contributor`, `muse-spark-1.3-contributor` |
| `openrouter` | `inclusionai/ling-3.0-flash-vl`, `meta/muse-ember-1.1:free`, `meta/muse-spark-1.2-contributor`, `meta/muse-spark-1.3-contributor`, `z-ai/glm-4.5`, `z-ai/glm-4.5v`, `z-ai/glm-5-turbo`, `~google/gemini-hydrogen-latest` |
| `together` | `Qwen/Qwen3.6-Plus`, `Qwen/Qwen3.7-Max`, `Qwen/Qwen3.7-Plus`, `Qwen/Qwen3.8-Flash`, `Qwen/Qwen4-Max` |
| `vercel-ai-gateway` | `meta/muse-spark-1.2-contributor`, `meta/muse-spark-1.3-contributor`, `minimax/minimax-m2.7`, `moonshotai/kimi-k2`, `openai/o1`, `openai/o4-mini`, `thinkingmachines/inkling` |
| `zai` | `glm-4.7`, `glm-5-turbo`, `glm-5.2`, `glm-5.2-highspeed`, `glm-5.3-highspeed` |

An explicit `models` entry containing only a removed ID loses its catalog limits. On `azure`, `cloudflare-ai-gateway`, `github-copilot`, `opencode`, `opencode-go` and `openrouter`, DSH cannot infer its protocol without route overrides. On the other providers, the entry resolves with route defaults. Catalog removal alone does not establish whether the endpoint still serves the model.

`maxTokens` decreases on `baseten`, `cloudflare-ai-gateway`, `cloudflare-workers-ai`, `openrouter` and `vercel-ai-gateway`; for example, `moonshotai/Kimi-K3.1-Pro` on `baseten` drops from 1,048,576 to 131,072. `contextWindow` decreases on `huggingface`, `openrouter` and `vercel-ai-gateway`; for example, `qwen/qwen4-35b-a3b` on `openrouter` drops from 1,048,576 to 500,000.

On `google`, `gemini-flash-latest` loses `minimal`. On `radius`, `mistral-large-4` loses `off`. Requests specifying an unsupported level fail before dispatch.

## Migration

1. On the Providers page in the sidebar, check each affected provider. Replace removed IDs in your default model, presets and affected Sessions. DSH does not substitute another model automatically.
2. In `cordis.patch.yml` and other profile patches, remove stale `providers.<provider>.modelOverrides.<id>` entries and update `providers.<provider>.models`. To keep a model the endpoint still serves, confirm its protocol and capabilities and [configure a custom route](../../../../packages/llm/llm-pi-ai/README.md) if necessary.
3. Check explicit `maxTokens`, `contextWindow` and `reasoning` settings against the selected model. Restart the profile, check for model diagnostics and send a short prompt on each affected route.
