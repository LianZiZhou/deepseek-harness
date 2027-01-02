---
description: "在沙箱中运行交互式回答的界面程序，在对话中绘制，并编辑相关设置。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-answer-ui

[English](README.md) | 中文

## 概述

此 Client 插件把回答中的 `ui` 代码块或 `render_ui` 调用的结果变成可操作的界面。程序在 Web Worker 内的 QuickJS 解释器中运行，返回组件描述；页面用自己的控件绘制这份描述。插件还绘制[交互式回答 Bundle](../answer-ui-bundle/README.zh.md) 的设置。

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

界面在回答到达的过程中出现：每个写完的语句和组件都会绘制，其余部分未完成时控件就可以使用。程序有错误时，能运行的部分照常显示，并说明其他部分失败的原因。**显示源码**把界面换成它的程序。

一个回答可以包含多个界面，中间穿插文字。它们共享数值，所以一个界面中的控件也会改变其他界面。滑块两端的按钮每次移动一步。图表支持选择时，点击或拖动图表可以选中一个点；示意图中的图形可以拖动。两者也都可以用方向键操作。

界面中的按钮可以准备一条消息。文字和数据会放进输入框，由用户查看后发送；不会自动发送任何内容。

Bundle 页面选择由谁编写界面：**自动**、**主 Agent** 或**子智能体**。**保存**会一起应用所有未保存的设置。

**允许界面使用 DeepSeek Harness** 默认关闭，开启前会弹窗说明风险。保存为开启后，程序可以列出会话和插件，按钮可以打开列表中的会话，`PluginCard` 显示一个插件。卡片的标题、描述和状态来自插件页，而不是程序。插件页没有列出的包标为**未核实**；它的按钮打开已填好包名的安装对话框，由用户在那里检查和安装。此设置关闭时，界面会说明原因。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者细节 — 点击展开</summary>

`src/client/runtime/split.ts` 找出未完成程序中已写完的语句；`compile.ts` 转换 JSX，去掉模型常加的 import 和外层组件，补上缺少的状态声明，显示写在顶层的列表和条件表达式，并让出错的语句不影响其他语句。对同一个名字的第二次声明会被报告并略去。组件绘制失败时，会在最后一条语句之后再绘制一次，因为它可能使用了在下方声明的名字。写在卡片标签之间的声明会在卡片之前运行。`guest.ts` 在 QuickJS 内运行，提供 `useState`、`useMemo`、组件和 `send`。唯一的宿主函数是数字和日期格式化。

同一段 Markdown 文字中的 `ui` 围栏是同一个程序的各个块：Chat 的围栏 slot 传入 `earlier`，即该围栏之前各围栏的内容，`UiPrograms.open()` 据此找到包含它们的程序。某个块逐字重复先前的声明时，使用先前的值；用不同的内容声明同一个名字时，该块在自己的作用域中运行，所以互不相关的界面不会相互影响。

每个程序有 32 MB 内存、每次运行 100 ms 和 4,000 个组件的上限。`UiPrograms` 会结束三秒内没有响应的 Worker；它运行过的其他程序在下次使用时会从源码和初始值重新开始。Worker 是一个包含解释器和编译器的文件，随第一个界面启动。

`turn-interfaces.ts` 按调用顺序收集一个轮次中成功的 `render_ui` 调用所记录的界面，轮次结束处把它们显示在回答下方。原生调用读取 `tool/result`，由 `run_code` 程序发起的调用读取 `tool/ptc-dispatch`。

`harness.ts` 在保存的设置为开启时发布列表，关闭时收回。`UiPrograms` 只把程序读取过的列表发给它。列表不含已归档、空白和 subagent 会话，最多 200 个会话。

`view/flow.ts` 按读者的用途为相邻组件分组：输入排成标签对齐的设置行，数字共用一行，列表项和插件各成列表，按钮放在界面末尾；输入与结果之间有一条分隔线。因此程序不需要写布局；样式使用主题 token 和设置页所用的基础组件。

`runtime/` 不依赖页面。`view/props.ts` 在绘制组件前检查每个属性，没有组件接受 URL、HTML 或样式。`view/Drawing.tsx` 只绘制它列出的 SVG 图形，接受数字、路径数据、主题色调和普通颜色。它把图形缩放到卡片宽度，但线条和文字保持以像素计的大小。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

[JavaScript 版 QuickJS](https://github.com/justjake/quickjs-emscripten) · [Host 服务](../answer-ui/README.zh.md)

-----

<a id="model-experience"></a>
## 模型体验

无，因为插件只在浏览器中绘制程序。界面中的文字只有作为用户发送的消息才会到达模型。

#### KV Cache 影响

没有影响。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 可以使用 DeepSeek Harness 的界面能把会话标题写进它准备的消息。用户发送前可以在输入框中看到这些内容。
- 页面打开期间会保留控件的位置。重新加载后，界面从默认值开始。
- 程序不能设置样式，也不能显示图片和链接；图表只有折线图和柱状图，示意图没有动画。
- 界面只在回答的同一段文字内共享数值；两段文字之间的工具调用会把它们分开。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者细节 — 点击展开</summary>

`tests/runtime.client.spec.ts` 在解释器中运行程序，包括未完成的文本、修复和限制。`tests/view.client.spec.tsx` 渲染组件。`tests/mount.client.spec.ts` 检查注册和释放。

</details>
