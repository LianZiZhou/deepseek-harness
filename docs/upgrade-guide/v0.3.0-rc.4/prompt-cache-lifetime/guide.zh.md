---
kind: upgrade-guide
description: "cacheRetention: long 现在为 GPT-5.6 及更新模型请求 12 小时的提示词缓存，其写入价格是输入价的 2.5 倍。"
---

# `cacheRetention: long` 的提示词缓存有效期

[English](guide.md) | 中文

## 变更

在 `openai-responses` 路由上，`cacheRetention: long` 过去为 GPT-5.6 及更新模型请求 30 分钟的缓存，与 `short` 相同。现在它请求 12 小时，即这些模型接受的最长有效期。OpenAI 写入 12 小时缓存收取输入价的 2.5 倍，写入 30 分钟缓存收取 1.25 倍。

只有在 `@deepseek-ai/dsh-llm-pi-ai` 的某个供应商下设置了 `cacheRetention: long` 的 profile 受影响。Claude 模型仍为 1 小时缓存，更早的 OpenAI 模型仍为 24 小时缓存。没有设置 `cacheRetention` 的 profile 沿用供应商的默认值。

`cacheRetention` 还接受 `45m` 这样的时长；`none`、`short` 和 `long` 仍然有效。

## 迁移

1. 在 `cordis.patch.yml` 和其他 profile patch 中，查找通过 `openai-responses` 提供 GPT-5.6 或更新模型的供应商下的 `cacheRetention: long`。
2. 要保留 30 分钟缓存，把值改为 `short`。要使用更长的缓存，保持不变。
3. 在侧栏打开**供应商**并选择该供应商。**提示词缓存**会列出已保存的设置下每组模型的有效期和写入价格。
