---
description: "启用实验性的交互式回答：agent 回答中可操作的小界面。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-answer-ui-bundle

[English](README.md) | 中文

## 概述

此可选 Bundle 组合[交互式回答服务](../answer-ui/README.zh.md)和它的[显示](../client-ui-answer-ui/README.zh.md)。开启后，如果问题涉及可变的数值或选项，agent 可以用滑块、表格和图表作答，并在原处重新计算。Agent 自己编写界面，或交给 subagent 编写。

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

在**插件 → 更多**中打开**交互式回答**，然后提出一个答案取决于可变数值的问题，例如比较两种贷款。Bundle 页面选择由谁编写界面。默认的**自动**由主 agent 为每个界面决定；**主 Agent** 和**子智能体**则始终使用对应的编写者。

**允许界面使用 DeepSeek Harness** 默认关闭。开启后，界面可以列出你的会话和插件、打开会话，以及建议安装插件。界面由模型编写，可能受网页或文件误导，所以安装前请核对它建议的插件：安装后的插件会以你的权限运行代码。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者细节 — 点击展开</summary>

`cordis.patch.yml` 插入两行：`answer-ui` 和 `ui-answer-ui`。包入口在运行时不导出任何内容。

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
