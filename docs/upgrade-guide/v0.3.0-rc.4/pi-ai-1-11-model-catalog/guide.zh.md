---
kind: upgrade-guide
description: "pi-ai 1.11.0 目录移除了 57 个聊天模型条目，降低了部分网关路由的 token 上限，并取消了 2 个模型的各一个推理档位。"
---

# pi-ai 1.11.0 模型目录变更

[English](guide.md) | 中文

## 变更

pi-ai 从 1.10.0 升级到 1.11.0 后，内置聊天模型目录移除了下列条目。已保存的 `modelOverrides` 引用这些 ID 时，DSH 会报告目录条目缺失，并拒绝为这些 ID 新增覆盖配置。

| 提供商 | 已移除的模型 ID |
|---|---|
| `azure` | `gpt-5`、`gpt-5-mini`、`gpt-5-nano`、`gpt-5-pro`、`o3`、`o3-pro` |
| `cloudflare-ai-gateway` | `claude-sonnet-4-5`、`gpt-4.1-nano`、`gpt-5`、`gpt-5-mini`、`gpt-5-nano`、`o3`、`o3-mini`、`o4-mini` |
| `github-copilot` | `mai-code-1.1-flash` |
| `huggingface` | `Qwen/Qwen3.8-Flash-Next`、`inclusionAI/Ling-3.0-flash`、`inclusionAI/Ling-3.0-flash-VL` |
| `meta` | `muse-spark-1.2-contributor`、`muse-spark-1.3-contributor` |
| `nvidia` | `mistralai/mistral-large-4-1t-a52b` |
| `openai` | `gpt-5`、`gpt-5-mini`、`gpt-5-nano`、`gpt-5-pro`、`o3`、`o3-pro` |
| `opencode` | `seaglass-alpha-free`、`tidepool-alpha-free` |
| `opencode-go` | `muse-ember-1.1-free`、`muse-spark-1.2-contributor`、`muse-spark-1.3-contributor` |
| `openrouter` | `inclusionai/ling-3.0-flash-vl`、`meta/muse-ember-1.1:free`、`meta/muse-spark-1.2-contributor`、`meta/muse-spark-1.3-contributor`、`z-ai/glm-4.5`、`z-ai/glm-4.5v`、`z-ai/glm-5-turbo`、`~google/gemini-hydrogen-latest` |
| `together` | `Qwen/Qwen3.6-Plus`、`Qwen/Qwen3.7-Max`、`Qwen/Qwen3.7-Plus`、`Qwen/Qwen3.8-Flash`、`Qwen/Qwen4-Max` |
| `vercel-ai-gateway` | `meta/muse-spark-1.2-contributor`、`meta/muse-spark-1.3-contributor`、`minimax/minimax-m2.7`、`moonshotai/kimi-k2`、`openai/o1`、`openai/o4-mini`、`thinkingmachines/inkling` |
| `zai` | `glm-4.7`、`glm-5-turbo`、`glm-5.2`、`glm-5.2-highspeed`、`glm-5.3-highspeed` |

如果显式配置的 `models` 条目只填写了已移除的 ID，该条目会失去目录中的上限值。没有路由级覆盖配置时，DSH 在 `azure`、`cloudflare-ai-gateway`、`github-copilot`、`opencode`、`opencode-go` 和 `openrouter` 上无法推断协议。在其他提供商上，条目会采用路由默认值解析。仅凭目录移除无法判断端点是否仍提供该模型。

`baseten`、`cloudflare-ai-gateway`、`cloudflare-workers-ai`、`openrouter` 和 `vercel-ai-gateway` 上部分模型的 `maxTokens` 降低，例如 `baseten` 上的 `moonshotai/Kimi-K3.1-Pro` 从 1,048,576 降至 131,072。`huggingface`、`openrouter` 和 `vercel-ai-gateway` 上部分模型的 `contextWindow` 降低，例如 `openrouter` 上的 `qwen/qwen4-35b-a3b` 从 1,048,576 降至 500,000。

`google` 上的 `gemini-flash-latest` 取消了 `minimal` 档位。`radius` 上的 `mistral-large-4` 取消了 `off` 档位。指定了不支持的档位时，请求会在发送前失败。

## 迁移

1. 在设置 → 模型中检查受影响的提供商。替换默认模型、预设和受影响 Session 中已移除的 ID。DSH 不会自动替换模型。
2. 在 `cordis.patch.yml` 和其他 profile 补丁中删除失效的 `providers.<provider>.modelOverrides.<id>` 条目，并更新 `providers.<provider>.models`。若要保留端点仍提供的模型，请确认其协议和能力，必要时[配置自定义路由](../../../../packages/llm/llm-pi-ai/README.zh.md)。
3. 对照所选模型检查显式配置的 `maxTokens`、`contextWindow` 和 `reasoning`。重新启动 profile，检查有无模型配置诊断，并通过每条受影响的路由发送一条简短提示词。
