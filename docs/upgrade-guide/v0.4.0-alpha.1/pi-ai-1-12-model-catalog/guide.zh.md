---
kind: upgrade-guide
description: "pi-ai 1.12.0 目录移除了 22 个聊天模型条目，降低了 11 个模型的容量，并为 1 个模型取消了图片输入。"
---

# pi-ai 1.12.0 模型目录变更

[English](guide.md) | 中文

## 变更

pi-ai 从 1.11.0 升级到 1.12.0 后，内置聊天模型目录移除了下列条目。已保存的 `modelOverrides` 引用这些 ID 时，DSH 会报告目录条目缺失，并拒绝为这些 ID 新增覆盖配置。

| 提供商 | 已移除的模型 ID |
|---|---|
| `amazon-bedrock` | `amazon.nova-2-lite-v1:0`、`anthropic.claude-fable-5-1`、`anthropic.claude-fable-5-2`、`anthropic.claude-haiku-4-5-20251001-v1:0`、`anthropic.claude-opus-4-1-20250805-v1:0`、`anthropic.claude-opus-4-5-20251101-v1:0`、`anthropic.claude-sonnet-4-5-20250929-v1:0`、`meta.llama4-maverick-17b-instruct-v1:0`、`meta.llama4-scout-17b-instruct-v1:0`、`mistral.pixtral-large-2502-v1:0`、`writer.palmyra-x4-v1:0`、`writer.palmyra-x5-v1:0` |
| `huggingface` | `nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B-BF16`、`thinkingmachines/Inkling-Small` |
| `opencode`、`opencode-go` | `subq-savant-1.4-free` |
| `openrouter` | `inclusionai/ling-3.0-flash`、`nvidia/nemotron-3-nano-30b-a3b`、`scaledown/toolcall-fast:free`、`thinkingmachines/inkling-small` |
| `vercel-ai-gateway` | `moonshotai/kimi-k2.7-code`、`moonshotai/kimi-k2.7-code-highspeed` |

`amazon-bedrock` 上每个已移除的 ID 在目录中仍保留至少一个带区域前缀的条目，前缀如 `us.`、`eu.` 或 `global.`。例如，`amazon.nova-2-lite-v1:0` 仍以 `us.amazon.nova-2-lite-v1:0` 提供。

如果显式配置的 `models` 条目只填写了已移除的 ID，该条目会失去目录默认值。没有路由级 `api` 时，DSH 在 `opencode`、`opencode-go` 和 `openrouter` 上无法推断协议。在 `amazon-bedrock` 上，该条目还需要 `baseURL`。在 `huggingface` 和 `vercel-ai-gateway` 上，条目仍可解析，并采用继承的默认值或路由默认值。仅凭目录移除无法判断端点是否仍提供该模型。

`openrouter` 上 8 个模型的 `maxTokens` 降低，`openrouter`、`huggingface` 和 `vercel-ai-gateway` 上共 5 个模型的 `contextWindow` 降低。例如，`openrouter/minimax/minimax-m4` 的输出上限从 943,718 降至 524,288 个 token，`huggingface/Qwen/Qwen3.8-27B` 的上下文窗口从 1,000,000 降至 262,144 个 token。

`opencode/nemotron-3.5-super-vl-free` 不再声明支持图片输入。

## 迁移

1. 在设置 → 模型中检查受影响的提供商。替换默认模型、预设和受影响 Session 中已移除的 ID。DSH 不会自动替换模型。
2. 在 `cordis.patch.yml` 和其他 profile 补丁中删除失效的 `providers.<provider>.modelOverrides.<id>` 条目，并更新 `providers.<provider>.models`。若要保留端点仍提供的模型，请确认其协议和能力，必要时[配置自定义路由](../../../../packages/llm/llm-pi-ai/README.zh.md)。
3. 对照所选模型检查显式配置的 `maxTokens` 和 `contextWindow`。
4. 重新启动 profile，检查有无模型配置诊断，并通过每条受影响的路由发送一条简短提示词。
