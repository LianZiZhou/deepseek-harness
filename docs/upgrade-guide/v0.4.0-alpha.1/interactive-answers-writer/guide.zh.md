---
kind: upgrade-guide
description: "交互式回答不再运行本地模型；主 agent 选择自己编写界面，或交给 subagent 编写。"
---

# 替换交互式回答的本地模型

[English](guide.md) | 中文

## 变更

实验性插件**交互式回答**原来可以启动 llama.cpp，由你电脑上的模型编写界面。该模型已移除，因为编写一个界面的时间可能超过它的时间限制。

- `answer-ui` 行的 `generator` 接受 `auto`、`agent` 和 `subagent`。默认值从 `agent` 改为 `auto`：主 agent 把小界面写在回答里，也可以调用 `render_ui`，由 subagent 编写界面。新增的可选字段 `subagentReasoningEffort` 设置该 subagent 的思考强度。
- `generator: local` 仍可加载，等同于 `auto`。Host 会记录一条警告。
- `localModel`、`localServer`、`localEndpoint`、`idleMinutes`、`storageDir`、`contextTokens`、`maxOutputTokens`、`startTimeoutMs` 和 `generateTimeoutMs` 不再起作用。
- `ctx.answerUi` 不再有 `localStatus()`、`prepareLocal()` 和 `stopLocal()`，`@deepseek-ai/dsh-answer-ui/types` 不再导出本地模型的类型。

早先 Session 中的界面仍会显示。如果原来用本地模型是为了让界面描述留在本机，请注意，现在描述会发送给 subagent 使用的模型提供方。

## 迁移

1. 打开**插件 → 交互式回答**，选择由谁编写界面。要保留原来的默认行为，选择**主 Agent**，或在 profile 的 `answer-ui` 行中设置 `generator: agent`。
2. 从设置过这些字段的 profile 或 patch 中删除上面列出的字段和 `generator: local`。下次启动后不再出现警告。
3. 如果下载过模型，删除 DSH home 中的 `answer-ui` 目录（默认为 `~/.dsh/answer-ui`），或你设置为 `storageDir` 的目录。权重占用约 10 GB 到几十 GB。如果只为此插件安装了 llama.cpp，可以卸载它。
4. 提出做一个贷款计算器，确认界面出现在回答中或回答下方。
