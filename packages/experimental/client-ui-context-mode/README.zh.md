---
description: "在插件页编辑 context-mode 设置，查看或清除它为各工作目录存储的内容。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-context-mode

[English](README.md) | 中文

## 概述

此 Client 插件在插件页绘制 [context-mode Bundle](../context-mode-bundle/README.zh.md) 的设置和状态。设置表单编辑 `context-mode` 行，状态区读取 [`contextMode` Remote](../context-mode/README.zh.md)，列出每个工作目录存储的内容。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

Bundle 启用这一行。Bundle 卡片显示一行摘要。详情中有 `gate`、`executionTools` 和 `instructions` 的开关，以及 `replaceTriggerBytes` 的输入框（从 256 起的整数）；保存控件写入该行、Host 重启插件之后更改生效。

Bundle 开启时，详情还显示上游版本和存储目录，并为每个工作目录显示一行：被替换的结果数、留在对话之外的字节数，以及它占原始大小的比例。每一行可以以文本形式打开上游的统计或诊断，并在第二次确认后清除该目录的存储。失败显示在相关的那一行。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者细节 — 点击展开</summary>

表单以 `context-mode` 注册到 `ctx.configForms`，其视图以 Bundle 的键放入 `plugins.bundle.config`。状态区以 `context-mode-status` 注册到 `plugins.detail.section`，只在 Bundle 自己的页面且已启用时渲染。状态在该区挂载时读取，清除之后再次读取。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

[context-mode 服务](../context-mode/README.zh.md)

-----

<a id="model-experience"></a>
## 模型体验

无，因为设置表单和统计视图只在浏览器中编辑配置、读取存储，不增加模型输入。

#### KV Cache 影响

无影响；保存的设置只通过重启后的服务进入模型请求。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- `tools` 列表和 `timeoutMs` 没有输入框；它们在 profile 的 `cordis.yml` 中编辑。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者细节 — 点击展开</summary>

`tests/mount.client.spec.ts` 用 Remote 替身覆盖表单、摘要和状态区。

</details>
