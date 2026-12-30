---
kind: upgrade-guide
description: "The pi-ai 1.12.0 catalog removes 22 chat model entries, lowers the capacities of 11 models and drops image input on one."
---

# pi-ai 1.12.0 model catalog changes

English | [中文](guide.zh.md)

## Change

Upgrading pi-ai from 1.11.0 to 1.12.0 removes the following entries from the built-in chat catalog. DSH reports missing entries in stored `modelOverrides` and rejects new overrides for these IDs.

| Provider | Removed model IDs |
|---|---|
| `amazon-bedrock` | `amazon.nova-2-lite-v1:0`, `anthropic.claude-fable-5-1`, `anthropic.claude-fable-5-2`, `anthropic.claude-haiku-4-5-20251001-v1:0`, `anthropic.claude-opus-4-1-20250805-v1:0`, `anthropic.claude-opus-4-5-20251101-v1:0`, `anthropic.claude-sonnet-4-5-20250929-v1:0`, `meta.llama4-maverick-17b-instruct-v1:0`, `meta.llama4-scout-17b-instruct-v1:0`, `mistral.pixtral-large-2502-v1:0`, `writer.palmyra-x4-v1:0`, `writer.palmyra-x5-v1:0` |
| `huggingface` | `nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B-BF16`, `thinkingmachines/Inkling-Small` |
| `opencode`, `opencode-go` | `subq-savant-1.4-free` |
| `openrouter` | `inclusionai/ling-3.0-flash`, `nvidia/nemotron-3-nano-30b-a3b`, `scaledown/toolcall-fast:free`, `thinkingmachines/inkling-small` |
| `vercel-ai-gateway` | `moonshotai/kimi-k2.7-code`, `moonshotai/kimi-k2.7-code-highspeed` |

Every removed `amazon-bedrock` ID remains in the catalog with at least one region prefix, such as `us.`, `eu.` or `global.`. For example, `amazon.nova-2-lite-v1:0` remains as `us.amazon.nova-2-lite-v1:0`.

An explicit `models` entry containing only a removed ID loses its catalog defaults. Without a route-level `api`, DSH cannot infer the protocol on `opencode`, `opencode-go` or `openrouter`. On `amazon-bedrock`, the entry also needs a `baseURL`. On `huggingface` and `vercel-ai-gateway`, the entry still resolves with inherited or route defaults. Catalog removal alone does not establish whether the endpoint still serves the model.

`maxTokens` decreases for 8 models on `openrouter`, and `contextWindow` for 5 models on `openrouter`, `huggingface` and `vercel-ai-gateway`. For example, `openrouter/minimax/minimax-m4` drops from 943,718 to 524,288 output tokens, and `huggingface/Qwen/Qwen3.8-27B` from 1,000,000 to 262,144 context tokens.

`opencode/nemotron-3.5-super-vl-free` no longer declares image input.

## Migration

1. In Settings → Models, check each affected provider. Replace removed IDs in your default model, presets and affected Sessions. DSH does not substitute another model automatically.
2. In `cordis.patch.yml` and other profile patches, remove stale `providers.<provider>.modelOverrides.<id>` entries and update `providers.<provider>.models`. To keep a model the endpoint still serves, confirm its protocol and capabilities and [configure a custom route](../../../../packages/llm/llm-pi-ai/README.md) if necessary.
3. Check explicit `maxTokens` and `contextWindow` settings against the selected model.
4. Restart the profile, check for model diagnostics and send a short prompt on each affected route.
