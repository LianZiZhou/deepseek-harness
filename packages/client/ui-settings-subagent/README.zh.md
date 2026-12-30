---
description: "dsh Web 客户端插件页上的子智能体设置页：subagent 命名空间的委派深度与并行容量，以及 subagent-model-selection 里的子智能体默认模型和 Agent 可选的模型，同一页一次保存。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-subagent

[English](README.md) | 中文

## 概述

在侧栏打开**插件**，在官方分组里选择**子智能体**，即可设置委派可以多深、多宽，子智能体默认使用哪个模型，以及 Agent 可以为子智能体选择哪些模型。页面把 Host 的两个命名空间 `subagent` 与 `subagent-model-selection` 收在一次保存之下；Host 服务其中任一命名空间时页面就存在，并只显示被服务的部分。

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

**运行限制**把**最大递归深度**和**子智能体并行数量上限**并排放置，窄屏时上下堆叠；每个标签旁的信息按钮展开它的规则——深度是一张两行示例表，容量是计数口径——填了不在范围内的整数会阻止保存并在字段下说明。深度让位于工具自己的上限；容量统计同一主 Agent 下所有层级存活的子智能体，主 Agent 不计入。

**模型选择**的第一行是**允许 Agent 为子智能体选择模型**。开启后显示授权列表。关闭后列表隐藏，已勾选的模型会保留。已开启模型选择的旧配置可直接点击一次**保存**，让默认模型的授权生效。打开页面不会写入设置。

**子智能体默认模型**始终显示在第二行。Agent 没有指定模型且委派工具没有自带模型时，子智能体使用此项。选择**与父 Agent 相同**可清除默认模型覆盖。对于没有供应商公布的模型，此菜单只保留已保存的默认项和当前草稿中的默认项。如果目录加载失败，无论开关状态如何，都可以在菜单里点击**重试**。菜单保持打开，重试按钮原位显示至少 800 毫秒的加载动画。

开关开启后，列表上方的**与父 Agent 相同**复选框独立于所有供应商，跟随调用时父 Agent 当前使用的模型。默认项始终勾选且不可取消，包括默认跟随父 Agent 的情况，批量操作也不会改动它。只保留默认项也可以保存。改选其他默认模型后，原默认项恢复之前的手动勾选状态，保存并重新打开页面后也一样。

下方的列表是 Agent 可选择的模型。每行的复选框就是设置本身，保存栏显示新增和移除了多少个模型。多个供应商同名时，这里和默认模型菜单都会在名称后用括号标出供应商 ID。

- **分组**按提供模型的供应商，或在选择**按模型厂商**后按 models.dev 记录的厂商。点击组标题的复选框选中整组，点击标题行其余位置折叠；折叠的组会写出其中已选的模型。超过 20 个模型时，超过 8 个模型的组默认折叠；超过 100 个模型时，所有组默认折叠。加载失败的供应商排在最前，带错误信息和**重试**；Host 已存储但没有适配器公布的路由排在最后的**已保存但当前不可用**分组里，仍可移除，但当前默认项需先更换默认模型。批量操作只要涉及可用模型，就不会选中这类路由。
- **搜索和筛选**覆盖名称、ID、供应商、厂商和描述，以及推理、图片输入和未保存的更改；**已选**只留下选中的模型。结果只在条件变化时重新计算，因此取消勾选后该行仍留在原位。超过四个模型时显示工具栏，它和组标题在页面滚动时保持可见。
- **批量操作**作用于全部结果，包括折叠的组：**全选**、**反选**和**清空**。按住 Shift 点击另一行，会把上一次点击的改动应用到两行之间的所有模型；折叠的组按整组计算，范围缩短时，不再覆盖的模型恢复原状。
- **键盘**操作作用于焦点所在行：↑、↓、Home、End 移动，← 和 → 折叠或展开，空格勾选，Shift+↑ 和 Shift+↓ 扩展范围；Ctrl 或 ⌘ 加 A 全选或清空，加 Shift+I 反选，加 Z 撤销一步。改选默认模型后，之前的步骤不再可撤销。`/` 聚焦搜索框。页面上的键盘按钮列出这些按键，触屏上不显示。

一次**保存**通过各自的命名空间写入两个部分，每次写入都以其草稿读取时的修订号作栅栏。两次写入相互独立：Host 拒绝的部分保留草稿并报告失败，另一部分照常落地；被更新的 Host 修订号超越的模型草稿会以冲突形式报告并要求放弃，而不是覆盖较新的路由。离开页面即丢弃所有草稿。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

宿主半侧是一个空的 `apply`，只为让本包占一条 Loader 行，客户端模块系统据此送出浏览器半侧。浏览器半侧通过 `ctx.configForms.get` 分别绑定两个命名空间：`SubagentLimitsCardController` 用 `ui-primitives` 的共享 `SettingsFormModel` 暂存运行限制，字段规格只接受不低于各自下限的安全整数；`SubagentModelSelectionCardController` 自己维护草稿，因为模型选择要作为一次带修订栅栏的 `mutate` 保存（清除默认路由即取消设置该字段），它把已存储的路由与 `ui-model-selection` 的 `modelDirectories` 服务所持有的目录合并，连接重置时丢弃草稿。该服务持有聊天模型菜单显示的同一份目录，并在每个可能改变目录的 Host 事件（包括凭据变化）后刷新，因此本页不订阅这些事件。`model-list.ts` 不依赖 React，计算分组和勾选规则；`SubagentModelList` 用 `ui-primitives` 的共享 `SelectionList` 渲染它们，折叠、连续勾选和撤销步骤由后者保存，并通过 `selectModels` 把每次改动作为一份完整的选择暂存。`subagentCardFace` 把两者合成 `SubagentCard` 在共享 `SettingsForm` 里渲染的一个 face，保存时校验两部分并写入有改动的那些。页面通过 `ctx.configForms.whileServed` 监视两个命名空间，注册进插件页的 `plugins.item` slot。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [ui-plugin-manager](../ui-plugin-manager/README.zh.md)——插件页以及本页注册进去的 `plugins.item` slot。
- [ui-settings](../ui-settings/README.zh.md)——本页依赖的设置 scope 与"命名空间被服务期间"的监视。
- [ui-primitives](../ui-primitives/README.zh.md)——运行限制部分渲染的设置表单模型与字段。
- [ui-model-selection](../ui-model-selection/README.zh.md)——`modelDirectories` 服务，列表显示它持有的目录。
- [tool-subagent](../../subagent/tool-subagent/README.zh.md)——注册这两个命名空间的委派工具。

-----

<a id="model-experience"></a>
## 模型体验

无，本包是浏览器侧的设置界面，不注册任何模型面。

#### KV 缓存影响

无；本包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **清除默认值会恢复部署值**——**与父 Agent 相同**会移除用户覆盖值；自行设置了 `defaultModel` 的组合会回落到该路由，页面会将其报告为保存失败。
- **厂商只来自 models.dev**——该目录没有收录的模型，以及没有安装 `dsh-model-catalog-models-dev` 的组合里的所有模型，都归入**未知厂商**。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
