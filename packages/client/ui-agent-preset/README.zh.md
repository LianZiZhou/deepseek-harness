---
description: "在 Web 中选择 Agent preset 和新任务默认值，查看各模式的说明与声明的配置。创建与修改引导至创造模式。选择并编辑场景套装。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-agent-preset

[English](README.md) | 中文

## 概述

在 Web 中选择 Agent preset 和新任务默认值，查看各模式的说明与声明的配置。创建与修改引导至创造模式。选择并编辑场景套装。

## 目录

- [使用此包](#use-this-package)
- [场景套装](#scenario-kits)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

分区标题与说明在预设列表上方组成一组；内置与自定义列表之间的距离大于各列表内部的卡片间距。

设置页显示内置与自定义卡片分组、默认项高亮和点击卡片选择；没有 preset 的分组不显示，但自定义分组会保留其创造入口。粗指针设备完整显示卡片描述；其他设备最多显示四行描述，悬停可查看全文。每张卡片都提供「查看配置」，以只读 YAML 打开该 preset 声明的插件列表，使用 Loader 自己的方言（含 `!!js` 条件）；加载失败的 preset 同样可读，因为其诊断信息正指向这份 YAML。Escape 只关闭查看器并将焦点还给卡片；离开设置页会清空查看器，迟到的读取结果不会重新打开它。本页不编辑任何内容：创造入口启动一个创造模式任务，以 bundle 形式创建或覆盖 preset；当 `cordis` preset 在列表中且存在会话流程时提供。

关闭通用设置中的代码工作工具后，新会话选择器和设置页列表提供标准、聊天、创造和自定义预设；开启后还提供 PTC 和极简模式。两种状态下均保留默认值选择和创造入口。选择健康定义作为默认值也会同步当前新任务页面的空白会话。Creator 入口开启一个使用 `cordis` preset 的新任务。

已有轮次但没有 preset 记录的会话（例如导入的 DeepSeek 会话）在输入框工具行的访问模式旁边显示同一个选择器。它显示 Host 为该会话的 Agent 装配的 preset，选择立即生效。选择器保留到有轮次在已记录的 preset 之下开始为止；之后由会话标题栏显示该 preset。选择器显示期间，标题栏不带 preset 标签。输入框工具行不超过 620px 时，选择器只显示图标、不显示 preset 名称，使工具行保持一行；名称仍是它的无障碍名称。

选择器上方有一条引导，说明该会话在继续之前可以切换模式，并介绍标准模式和聊天模式。每个这样的会话都会显示这条引导，直到用户点击关闭，或在输入框的选择器里选过一次 preset；这两种情况都写入浏览器 `localStorage` 的 `dsh.agent-preset.composer-notice-dismissed`，此后该浏览器里的所有会话都不再显示。离开会话或开始一个轮次只是移除引导，不算关闭。引导会盖住输入框编辑区的一部分，所以点击引导会把焦点交给编辑区；这次点击，或在编辑区里的第一次输入，会让引导在该会话里隐藏到页面刷新为止，同样不算关闭。选择器的菜单打开时引导暂时隐藏；列表里没有标准模式或聊天模式时不显示引导。输入框工具行不超过 460px 时，引导从工具行的起始边开始，不再以选择器为中心。

关闭代码工作工具时，沿用现有 Developer tools 订阅清空所有尚未应用的选择。关闭状态被接受后，每个已认证浏览器都会将已保存的内置 PTC 或极简默认值回退为标准模式。已保存的标准、创造和自定义默认值（包括有名称的 PTC 或极简覆盖项）保持不变。关闭后用户仍可重新选择可用预设。已有会话保留所选模式；新会话使用当前默认值。即使已有会话的模式不在菜单中，其标签仍会显示。重新开启代码工作工具不会恢复原默认值或已清除的选择。标准模式缺失或损坏时，默认值保持不变，并显示错误。

已知的内置预设提供只读的模式说明与使用示例对话框。极简模式指南介绍图片读取、自动历史压缩以及会话空闲时的 `/compact` 命令。各页签保留各自的滚动位置；关闭后焦点回到打开它的操作。帮助不会改变新任务默认值。默认徽标取代卡片的分组徽标，预设 id 显示在标题旁。指南文案与示例归本包所有。

插件页**添加插件**箭头菜单中的**让 Agent 创建插件**进入与设置页相同的创造流程，不发送消息，并保留未发送的草稿。读取预设列表或创造模式不可用时，菜单项禁用并说明原因。Host 拒绝切换预设时，两处入口均通过 Toast 显示原因。

进入创造模式会为接收该选择的空白 Session 选择 `cordis`，不改变新任务默认值或代码工作工具设置。尚未绑定工作区或空白 Session 时，选择等待绑定完成后应用。应用后，创造 Session 保留该预设；之后真正创建的新 Session 使用配置的默认值，例如标准模式。

在桌面端，模式选择器中的直接选择切换到另一个内置 preset 时，可选的[产品埋点](../product-analytics/README.zh.md)服务会收到 `agent_preset_switch`：未绑定 Session 的选择在暂存给下一个 Session 时计入，已绑定 Session 的选择在 Host 应用后计入。事件携带按 preset id 映射的来源与目标类别（`cordis` 记为 `creator`；`chat`、`ptc`、`minimal`、`standard` 保持原 id；其他 id 记为 `other`），以及选择时已知的代码工作工具设置。选择自定义目标、被拒绝的选择、Host 最终落在其他 preset 的选择、默认值修改及其空白 Session 同步均不报告；来源模式或代码工作工具设置未知时做出的选择同样不报告。不采集自定义 preset 的 id 和名称。

并列预设的说明从标题下方相同距离开始。较短说明将剩余空间留在下方，卡片页尾保持对齐，不将说明单独垂直居中。

<a id="scenario-kits"></a>
## 场景套装

当 Host 提供[场景套装](../../preset/scenario-kits/README.zh.md)时，新任务页面在提示词预设切换器之前显示套装选择器，[资源库](../ui-plugin-manager/README.zh.md#library)在**提示词预设**之后显示**场景套装**页面。没有 `scenarioKits` Remote 时两者都不出现。

选择器只在已存储至少一个套装的空白任务上显示。它显示任务记录的套装；Host 在创建时应用了项目默认套装时即为该套装。选择套装会立即应用到该任务；**不使用套装** 会清除它。引用了本部署未提供的模式、提示词预设、技能或 MCP 服务器的套装会列出但不能选择，其行会说明缺少的内容。任务的工作目录位于某个工作区时，菜单底部可将所选套装设为本配置的项目默认，或写入项目的 `.dsh/scenario-kit.json` 共享，也可清除当前默认。应用被拒绝时会以 Toast 显示 Host 给出的原因。

页面列出每个套装所选的内容、它引用的套装，并用警告标签显示项目缺少几项，悬停可查看具体名称。点击套装进入它的页面，草稿的结果显示在设置旁边。套装可设置有序的引用列表、模式、提示词预设、技能和 MCP 服务器。添加套装的菜单会排除当前套装和已依赖它的套装。拖动条目的手柄，或聚焦手柄后按上、下方向键可调整顺序。如果引用的套装对同一清单的处理方式不同，请为该清单选择**追加**或**仅限这些**。

技能和 MCP 服务器清单各有三种方式：沿用项目的清单（**继承**）、在其上追加（**追加**），或替换它（**仅限这些**）。**选择**按资源库选中的项目打开资源库的选择器：可按名称或技能描述搜索、按来源筛选、只看已选项、整组勾选或反选匹配项。批量操作只影响匹配的行。项目中没有的名称会带标记保留在套装里，直到你移除它。勾选只修改套装，不会改变资源库开关或服务器信任状态。

结果随每次编辑更新，不会保存，并按资源库选中的项目计算。它显示合并后的内容、套装的应用顺序、重复项来源、缺失或关闭的资源，以及尚未获得信任的项目服务器。**保存**发送开始编辑时的名册修订号，页面保持打开。如果套装在此期间被别处修改，保存会被拒绝，不覆盖任何内容。**取消**和离开页面在丢弃修改前都会先询问。删除自定义套装前，先移除其他套装对它的引用。

套装的 **⋯** 菜单中，**导出**以 YAML 下载该套装及其全部依赖。**新建**旁的菜单有下载所有套装的**全部导出**，以及**导入**：接受粘贴的文本、选择的文件或拖入的文件，可选择是否替换，并报告已导入的套装、跳过的套装和缺失的资源。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`agentPresets/list` 提供列表并标记当前默认值，`agentPresets/read` 为查看器提供一条声明的 YAML；默认值的修改写入 `agent-preset-registry` settings 命名空间。选择器、空白会话同步和只读会话标签使用记录的 preset 标识；会话没有记录时，输入框的选择器用 `agentPresets/composed` 读取它的 Agent 当前装配的 preset，`agentPresetSelectable` 投影为 true 且 `sessionListMetadata` 记录了已开始的轮次时，显示输入框的选择器而不显示标签。这两个值在会话第一个 `turn/start` 的同一帧里变化，所以新会话从新会话选择器直接到标签，不显示输入框的选择器。连接重置和设置更新会刷新列表。列表无法读取时，会话标签通过 `agentPresets/label` 读取已记录 preset 的显示元数据；内置 preset 保留本地化名称，具名覆盖保留自己的名称。

`CreatePluginMenuItem` 使用共享的预设列表 store，向 `plugins.add.actions` 贡献菜单项。选择时先调用页面传入的 `onDismiss()`，再调用与设置页 `creatorDraft` 相同的 `startCreatorDraft` 回调。该回调通过 `AgentPresetSeatController` 暂存 `cordis`（主区空白 Session 列出其他 preset 时不暂存，因为导航会打开另一个空白 Session，原空白 Session 保持不变），再通过显式保留草稿并传入 `agentPreset: 'cordis'` 的 `uiWorkspace.startSession` 调用打开任务，由 Host 以创造模式组合被复用的空白 Session 或新 Session；没有目标工作区时，暂存选择在 Session 绑定可用时应用。暂存选择应用后即清除。代码工作工具开启或关闭时均使用同一个选择器和选择 store，`AgentPresetSeat` 通过共享的 `Toast` 组件显示拒绝原因。

`AgentPresetSeatController.select()` 与 `apply()` 返回本次尝试的结果：Host 提交暂存 preset 时为 `applied`；没有当前 Session 时为 `staged`；忙碌、没有暂存选择、Session 的 preset 已固定或已使用该 preset，或 Host 最终落在其他 preset 时为 `unchanged`；Host 拒绝时为携带原始原因的 `refused`。已开始的 Session 不接收暂存选择，因为它指的是下一个新 Session 的 preset；在 preset 仍可更换的已开始 Session 上做的选择直接交给 Host。选择器注入的 `select` 根据该结果报告 `agent_preset_switch`，并且只返回拒绝原因。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [Scope](../../core/scope/README.zh.md) — 注册隔离。
- [Agent](../../core/agent/README.zh.md) — 会话运行时。
- [Cordis](../../../docs/cordis-primer.zh.md) — 插件配置与生命周期。

<a id="model-experience"></a>
## 模型体验

通过选定的 preset 间接影响模型，其插件拥有模型可见能力。

#### KV Cache effect

选择变更只影响之后的任务，已有插件与提示词保持不变。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- 编辑器接受手动输入的 Skill 名称和 MCP `serverName`。预览检查当前部署中的资源，任务选择器还会检查当前项目。
- Web 不创建也不编辑 preset：配置查看器是只读的；通过创造模式安装的 bundle 声明新 preset，或按行 id 覆盖内置 preset，覆盖会替换整个子插件列表。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
