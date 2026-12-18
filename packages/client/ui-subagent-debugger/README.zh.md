---
description: "子代理信息调试的浏览器窗口：按到达顺序列出代理间被拦截的信息，每条都可查看、编辑并选择发送或中断，并提供插件页上的设置卡片。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-subagent-debugger

[English](README.md) | 中文

## 概述

子代理信息调试窗口展示由 [Host 部分](../../subagent/subagent-message-debugger/README.zh.md) 拦截的主代理与子代理之间的每条信息。左侧按到达顺序列出信息；右侧展示选中的信息，你可以在那里编辑文本，并选择「发送」或「中断发送」。有信息被拦截时窗口会自动打开。插件页上的卡片决定拦截哪些信息。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 设置

插件页上的「子代理信息调试」卡片在开关变化时立即写入 Host 条目的设置。「拦截」选择「请求」（首条任务与 `send_message` 追加信息）和「响应」（子代理结束时创建者收到的通知）；「方向」选择「主 → 子」和「子 → 主」。信息的类型和方向都开启时才会被拦截。请求和响应默认关闭，因此在你开启其中之一之前不会拦截任何信息。「打开调试窗口」会打开窗口。

### 窗口

左侧每一行用上传图标表示请求、下载图标表示响应，并显示发送方与接收方名称（`lead` 是主代理）以及方向、类型和状态。被拦截的行图标显示为琥珀色。选中一行后右侧展示该信息：

- 顶部重复两端名称，并标注方向、类型、子代理第一条信息的「首条任务」以及状态。
- 文本框中是信息文本。信息被拦截期间可以编辑；还原按钮会恢复原始文本。图片等非文本块只显示数量，并原样发送。
- 「发送」送达原始或编辑后的文本。「中断发送」会停止这条信息：中断首条任务会让子代理启动失败，中断的请求会以错误形式返回给发送方，中断的响应不会到达创建者。

回应之后，该行保留结果（「已发送」「已编辑并发送」「已中断」，或在拦截未获回应就结束时显示「发送方已不再等待」），文本变为只读，选择移到下一条被拦截的信息。「清除已处理」会移除已回应的行；窗口最多保留最近 200 条已回应的行。关闭窗口后被拦截的信息继续等待；右下角的按钮显示待处理数量并可重新打开窗口。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`apply` 创建一个 `createDebuggerStore()` 句柄，并用 `store.hold` 回应转发来的 `subagent-debugger/intercept` waterfall：它追加一条待处理条目、打开窗口，并返回由 `store.answer` 以决定结算的 promise。请求的 signal 中止时，条目变为 `cancelled`，拦截以 Host 会忽略的放行决定结束。窗口以 headless `Modal` 注册到 `shell.overlay`；关闭时同一条目渲染启动按钮。插件页卡片在 `subagent-message-debugger` 配置表单可用时注册到 `plugins.item`，并通过 `ctx.configForms` 写入字段。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [subagent-message-debugger](../../subagent/subagent-message-debugger/README.zh.md) — Host 部分、它的设置，以及发送与中断的效果。
- [ui-plugin-manager](../ui-plugin-manager/README.zh.md) — 插件页与 `plugins.item` slot。

-----

<a id="model-experience"></a>
## 模型体验

间接影响，经由 [Host 部分](../../subagent/subagent-message-debugger/README.zh.md#model-experience)：它把本窗口发送的文本送达接收方模型，或阻止被中断的信息。

#### KV Cache 影响

本包自身不发送模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **窗口是页面内对话框** — 它覆盖在当前页面之上，而不是操作系统窗口，因此打开时会遮住后面的对话。
- **只能编辑文本** — 图片等非文本块原样发送。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
