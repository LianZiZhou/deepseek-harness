---
description: "启用实验性的 context-mode，把大段工具输出留在对话之外并让模型检索它。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-context-mode-bundle

[English](README.md) | 中文

## 概述

此可选 Bundle 组合 [context-mode 服务](../context-mode/README.zh.md) 和它的 [设置视图](../client-ui-context-mode/README.zh.md)。开启后，大段命令、文件、搜索和网页结果在本地建立索引，模型收到一条检索指针代替原文。引擎是采用 Elastic License 2.0 的已发布 `context-mode` npm 包。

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

在**插件**的“更多”列表中开启此 Bundle。Bundle 详情中有设置，以及每个工作目录存储的内容、上游的统计和诊断、清除操作。Session 的沙箱限制命令时，模型的 `ctx_execute`、`ctx_batch` 和 URL 索引会请求批准，因为它们在沙箱之外运行。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者细节 — 点击展开</summary>

`cordis.patch.yml` 插入两行：带 `storageDir: !!js dshHomePath('context-mode')` 的 `context-mode`，以及 `ui-context-mode`。包入口在运行时不导出任何内容。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

[上游 context-mode 文档](https://github.com/mksglu/context-mode#readme)

-----

<a id="model-experience"></a>
## 模型体验

间接影响，通过 [context-mode 服务](../context-mode/README.zh.md#model-experience)，它拥有工具、提示段和被替换的结果。

#### KV Cache 影响

开启或关闭 Bundle 会改变工具列表和系统提示，所以下一个请求从新的前缀开始。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 工作目录在其他执行主机上的 Session 不会被拦截。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者细节 — 点击展开</summary>

此 Bundle 列在 `@deepseek-ai/dsh-official-bundles` 的 `OPTIONAL_BUNDLES` 和 `MORE_BUNDLES` 中，所以 `apps/web/tests/plugin-manager.e2e.ts` 把它列为已禁用。

</details>
