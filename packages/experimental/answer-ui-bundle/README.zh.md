---
description: "启用实验性的交互式回答：代理回答中可操作的小界面。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-answer-ui-bundle

[English](README.md) | 中文

## 概述

此可选 Bundle 组合[交互式回答服务](../answer-ui/README.zh.md)和它的[显示](../client-ui-answer-ui/README.zh.md)。开启后，如果问题涉及可变的数值或选项，代理可以用滑块、表格和图表作答，并在原处重新计算。也可以改由本地模型编写界面。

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

在**插件 → 更多**中打开**交互式回答**，然后提出一个答案取决于可变数值的问题，例如比较两种贷款。Bundle 页面选择由谁编写界面。

**允许界面使用 DeepSeek Harness** 默认关闭。开启后，界面可以列出你的会话和插件、打开会话，以及建议安装插件。界面由模型编写，可能受网页或文件误导，所以安装前请核对它建议的插件：安装后的插件会以你的权限运行代码。

**使用本地模型**需要本机装有 [llama.cpp](https://github.com/ggml-org/llama.cpp)，或有一个正在运行的 OpenAI 兼容服务。默认模型的最小量化版本占用约 10 GB，因此电脑至少需要 16 GB 内存。32 GB 内存的 Apple 芯片电脑或 20 GB 显存的 GPU 可以运行更好的量化版本，速度也更快。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者细节 — 点击展开</summary>

`cordis.patch.yml` 插入两行：带 `storageDir: !!js dshHomePath('answer-ui')` 的 `answer-ui`，以及 `ui-answer-ui`。包入口在运行时不导出任何内容。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

[提示与组件](../answer-ui/src/prompt.ts)

-----

<a id="model-experience"></a>
## 模型体验

间接影响，通过[交互式回答服务](../answer-ui/README.zh.md#model-experience)，它拥有提示段和工具。

#### KV Cache 影响

开启或关闭 Bundle、更改由谁编写界面，或更改 DeepSeek Harness 的使用权限，会让下一个请求从新的前缀开始。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 没有此插件的客户端（例如 TUI）把程序显示为代码块。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者细节 — 点击展开</summary>

此 Bundle 列在 `@deepseek-ai/dsh-official-bundles` 的 `OPTIONAL_BUNDLES` 和 `MORE_BUNDLES` 中，所以 `apps/web/tests/plugin-manager.e2e.ts` 把它列为已禁用。

</details>
