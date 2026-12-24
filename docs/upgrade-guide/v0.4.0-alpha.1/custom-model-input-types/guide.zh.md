---
kind: upgrade-guide
description: "未声明 input 的自定义 pi-ai 模型会沿用同名内置模型的图片输入能力。"
---

# 自定义 pi-ai 模型的输入类型

[English](guide.md) | 中文

## 变更

`llm-pi-ai` 路由自身目录未描述的模型（例如自定义接口的所有模型），现在除路由的 `defaultInput` 外，还接受同名内置模型的输入类型。此前只接受 `defaultInput`，未配置时即为文本。名称匹配沿用推理等级已有的规则：`claude-opus-4.8` 和 `anthropic/claude-opus-4.8` 都能找到 `claude-opus-4-8`。

受影响的是条目中没有 `input` 或 `input` 为空的模型。DSH 现在会把图片发送给这类模型，不再拦下。如果端点提供该模型时不支持图片，会拒绝这些请求。

## 迁移

1. 如果端点上的这类模型不接受图片，请打开**供应商**，进入该供应商，展开模型的**模型选项**，取消勾选**图片**并保存。使用 `cordis.patch.yml` 时，在 `providers.<provider>.models` 下该模型的条目中设置 `input: [text]`。
2. `input` 非空的条目无需修改，含义不变。
3. 在供应商页面展开该模型即可确认：勾选的输入类型就是 DSH 使用的类型。
