---
description: "新会话的分层默认值：场景套装、会话模式、权限、模型、推理强度、起始文本和提示词预设。面向预先设定新会话的用户，以及想了解空白会话得到了什么的维护者。"
kind: "package-reference"
---

# @deepseek-ai/dsh-session-defaults

[English](README.md) | 中文

## 概述

`dsh-session-defaults` 决定新会话以什么开始：场景套装、会话模式、权限预设、模型、推理强度、提示词预设，以及聊天框里已有的文字。用户可以在五个层里填写这些值：全部会话、工作区分组、工作区、供应商或模型。部署自己的默认值是第六层。用户可以调整层的次序，次序决定哪个值生效。会话在第一轮开始之前一直跟随各层；用户在会话里改过的值保持不变。预览显示一个新会话将会得到的全部内容，以及每一项由哪一层给出。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

Web 和桌面端以 `session-defaults` 装配本包，所有层都为空。可以在 **资源库 → 新会话默认** 中编辑各层，该页面由 [`dsh-client-ui-session-defaults`](../../client/ui-session-defaults/README.zh.md) 提供；也可以在该条目的配置里编辑，或者使用 [Remote 方法](#combine-the-layers)。各层都为空时，会话的开始方式与没有本包时完全相同。

### 配置

```yaml
- id: session-defaults
  name: '@deepseek-ai/dsh-session-defaults'
  config:
    user:
      kit: office
      agentPreset: standard
      startText: { mode: replace, text: Reply in English. }
      promptPresets: { mode: append, items: [house-style] }
    providers:
      deepseek:
        models:
          deepseek-v4-pro:
            permission: read-only
            startText: { mode: append, text: Think before you edit. }
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `order` | `default`、`user`、`group`、`workspace`、`provider`、`model` | 每个层恰好出现一次，从优先级最低到最高 |
| `user` | `{}` | 全部会话的值 |
| `groups.<id>` | 未设置 | 一个分组中各工作区的值 |
| `workspaces.<id>` | 未设置 | 一个工作区的值 |
| `providers.<id>.defaults` | 未设置 | 一个供应商全部模型的值 |
| `providers.<id>.models.<model>` | 未设置 | 一个模型的值 |
| `catalogWaitMs` | `100` | 创建会话时等待供应商的模型目录回答一次的上限，单位毫秒，最大 60000 |

一个层可以填写以下任意几项：

| 层的字段 | 值 |
|---|---|
| `kit` | [场景套装](../scenario-kits/README.zh.md)的 id；`''` 表示不使用套装 |
| `agentPreset` | 会话模式的 id |
| `permission` | 权限预设的名称 |
| `model` | `provider` 和 `model`。供应商层和模型层不能填写 |
| `reasoningEffort` | 该模型的一个推理强度 |
| `startText` | `mode`（`replace` 或 `append`）和 `text` |
| `promptPresets` | `mode`（`replace` 或 `append`）和 `items`，即[提示词预设](../prompt-presets/README.zh.md)的 id 列表 |

本条目的全部字段都可以在运行中更新。`order` 缺少或重复某一层时，本条目无法启动；手工编辑写坏了正在运行的条目时，服务写日志并继续使用之前的设置。

<a id="combine-the-layers"></a>
### 合并各层

每个字段取最高的、填写了它的层。`startText` 和 `promptPresets` 还可以叠加：`append` 接在更低层给出的内容之后，其中 `startText` 另起一行；`replace` 丢弃更低层给出的内容。`default` 层包括匹配模型的提示词预设和部署默认的提示词预设，因此高于该层的 `replace` 也会丢弃它们。提示词预设的应用顺序由预设自己决定。

模型由不依赖模型的层决定，之后再加入该模型的供应商层和模型层。用户在空白会话里换了模型时，改用新模型的层。

客户端可以用浏览器可用的入口 [`./resolve`](src/resolve.ts) 中的 `planLayers`、`resolveDefaults` 和 `conflictsOf` 算出同样的结果；该入口还有 `layersUsing`、`withTarget` 和 `withoutTarget`，供编辑器列出、添加和取消以某个套装或提示词预设为默认值的层。`sessionDefaults` Remote 命名空间提供 `read()`、`save({ settings, expectedRevision })` 和 [`preview(request)`](#preview-a-new-session)；`session-defaults/changed` 事件通知客户端重新读取。依据旧版本的保存返回 `session-defaults/conflict`，次序不可用时返回 `session-defaults/invalid`，设置由 `--patch` 覆盖层固定时返回 `session-defaults/read-only`。

### 把套装设为默认值

一个会话使用一个套装：由指定了套装的最高一层决定。套装的值紧接在这一层之下参与合并，因此该层自己填写的值优先于套装，套装优先于所有更低的层。被更高层覆盖的套装不提供任何内容。会话会记录套装，并由此得到套装的 Skill 和 MCP 服务器清单。

套装可以指定模型，而模型决定加入哪些供应商层和模型层，因此分两步解析：

1. 由不依赖模型的层选出套装和模型。
2. 加入该模型的供应商层和模型层，再选一次套装。这两层指定的套装不会设置模型；第一步的套装即使在这里被覆盖，它定出的模型也保持不变。

用户在会话里选择的套装高于全部的层，选择“不使用套装”也是如此。不使用套装时，各个值就是各层自己给出的值。

工作区的默认套装就是工作区层的 `kit`。场景套装为工作区提供的私有默认套装是同一个值；第一次保存时，场景套装保存的私有默认套装会移到这里。工作区层没有指定套装时，使用工作区的共享文件 `.dsh/scenario-kit.json`。只由该文件选中的套装不提供权限，没有该文件时会生效的套装仍然提供它的权限，因此随项目而来的文件不会决定权限。该文件的套装可以选择模型，之后该模型的层照常生效，包括用户在其中设置的权限。

没有存储的套装，或者引用了部署不提供的名称的套装，会被跳过并写一次日志，改用下一个更低层的套装。删除套装会把它从所有层中清除。没有存储或没有启用的提示词预设同样会被跳过，其余的照常生效。

<a id="preview-a-new-session"></a>
### 预览新会话

`preview(request)` 返回一个新的顶层会话将会得到的全部内容。它不写入任何会话或设置。

| 请求 | 含义 |
|---|---|
| `workspaceId` | 会话所在的工作区；省略时会话不属于任何工作区 |
| `route`、`kit` | 用户在会话里选择的模型和套装；`kit: null` 表示选择了不使用套装 |
| `settings` | 用来代替已保存内容的全部层 |
| `capabilities` | 分组和工作区的 Skill 和 MCP 服务器开关中尚未保存的部分，形式为 `{ groups, workspaces }` |
| `draftKit`、`draftPromptPreset` | 尚未保存的套装或提示词预设，形式为 `{ id, document }`，代替或补充已保存的 |

| 结果 | 含义 |
|---|---|
| `session` | 会话得到的模式、权限、模型及其推理强度，以及起始文本 |
| `resolved` | 每个字段的结果，以及给出值的每一层；`via` 是该值所属的套装 |
| `conflicts` | 某一层或其套装的值被不同的值覆盖的字段；不计算 `default` 层 |
| `skipped` | 没有生效的值和原因 |
| `kit` | 套装、选择它的层、它的内容，以及其中已关闭、未获信任或不提供的项目 |
| `promptPresets` | 会运行的提示词预设和全部原因，以及被独占预设或 `replace` 排除的预设 |
| `capabilities` | 每一项 Skill 和 MCP 服务器、会话能否使用它、决定这一点的最高的一层，以及 `overridden` 中给出相反结果的更低各层 |

没有套装，或者没有组合拥有它们的包时，`kit`、`promptPresets` 和 `capabilities` 缺省。工作区不存在时，预览返回 `session-defaults/unknown-workspace`；次序不可用时返回 `session-defaults/invalid`；套装草稿不可用时返回 `scenario-kit/invalid`；项目中保存 Skill 和 MCP 服务器开关的文件不可用时返回 `capability-library/invalid-shared-layer`。尚未保存的开关不可用时，返回的错误与保存它们时相同。预览用到的模型、权限、套装、提示词预设，或 Skill 和 MCP 服务器的开关变化时，以及迟到的模型目录回答之后，也会发出 `session-defaults/changed`。

<a id="skills-and-mcp-servers"></a>
### Skill 和 MCP 服务器

分组和工作区的开关不在本包的设置里。它们由[能力库](../../workspace/capability-library/README.zh.md#group-layers)保存，编辑器通过能力库的 `layers()` 和 `saveLayers()` 读写，版本也是单独的。本包提供次序：`order` 中 `group` 高于 `workspace` 时，分组的开关高于工作区自己的两层开关。其他层没有自己的开关；套装带来它的清单。

清空一层时，保存去掉该层的设置，并为它保存空的开关。恢复默认次序时，保存 `./resolve` 中的 `DEFAULT_ORDER`。

<a id="know-when-a-value-applies"></a>
### 值在什么时候生效

| 情况 | 结果 |
|---|---|
| 创建顶层会话 | 以各层的值开始。创建者指定的模式或模型保持不变 |
| 设置、普通默认值、分组，或者 Skill 和 MCP 服务器的开关变化 | 所有打开的空白会话跟随变化 |
| 用户在空白会话里改过某个值 | 该值保持不变，其他值继续跟随 |
| 空白会话在重启后再次打开 | 更新到最新的值，用户自己的改动保持不变 |
| 用户在空白会话里选择或取消套装 | 会话得到该选择对应的值；用户在这之后手动改过的值保持不变 |
| 第一轮已经开始 | 只有提示词预设继续跟随设置和会话的模型。套装、Skill、MCP 服务器和其他值保持不变 |
| 模式、权限、模型、推理强度、套装或提示词预设不可用 | 跳过并写一次日志；其他值照常生效，它变为可用后随即生效 |
| 供应商的模型目录没有在 `catalogWaitMs` 内回答 | 使用上一次的回答。从未得到过回答时，会话以其他各值创建，模型保持不变；回答到达后再应用各层的模型和推理强度，除非第一轮已经开始或用户已经选了模型 |
| 会话属于子智能体 | 不应用各层 |

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

会话模式决定 Agent 装配哪些插件，因此在 Agent 存在之前通过回答 [`agent-preset/new-session`](../agent-preset-registry/README.zh.md#use-this-package) 选定。权限预设、模型和推理强度在 `agent/created` 时写入，创建者会等待它完成，因此第一轮不会更早开始。唯一的例外是没有及时回答的模型目录：目录可能来自网络，会话最多等待 `catalogWaitMs`，读取在后台继续。每个值都经由拥有它的服务写入：`agentPresets.select`、`permissionPresets.set`，以及 Agent 自己的模型选择。部署的默认模型不会改动。

[场景套装](../scenario-kits/README.zh.md)通过 `driveDefaults` 交出默认套装：由本包选出套装，由场景套装记录它并检查它引用的名称。用户更换套装时，与本包自己的写入在同一个会话队列中运行。[提示词预设](../prompt-presets/README.zh.md)通过 `registerDefaultsSource` 读取添加的预设；这是同步调用，因此每个会话的答案都事先算好；空白会话刚换模型时先回答 `'pending'`，直到重新解析完它的层。这两个包和能力库都是可选的。

预览使用与新会话相同的步骤：`planLayers` 和 `resolveDefaults`、可用性检查、提示词预设的 `explainNewSession`，以及能力库的 `previewSession`。

会话得到的值记录在只写日志的事件 `session-defaults/applied` 中；记录没有变化时不写入。字段的当前值与上次记录的值不同时，它属于用户；没有记录时与创建时的值比较。`sessionDefaults` 投影折叠该记录，向客户端提供起始文本，并在第一轮开始时变为 null。

会话的工作区是登记了它的工作区；没有登记时，取主目录包含会话目录的、最深的一个，因为新会话在创建之后才登记。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`Config`、服务、触发时机和 Remote 方法 |
| [`src/resolve.ts`](src/resolve.ts) | 解析和设置编辑操作的入口，可在浏览器中使用 |
| [`src/plan.ts`](src/plan.ts) | 哪些层参与、哪个套装生效，以及它的值在哪里加入 |
| [`src/merge.ts`](src/merge.ts) | 每个字段的结果、来源和冲突 |
| [`src/settings.ts`](src/settings.ts) | 默认次序，以及对保存的层的检查 |
| [`src/targets.ts`](src/targets.ts) | 以某个套装或提示词预设为默认值的层，以及添加和取消 |
| [`src/stored-settings.ts`](src/stored-settings.ts) | 在配置中读写各层 |
| [`src/planner.ts`](src/planner.ts) | 排出一个会话的层，并去掉不能使用的套装、模型和推理强度 |
| [`src/place.ts`](src/place.ts) | 会话所在的工作区和分组 |
| [`src/session-values.ts`](src/session-values.ts) | 检查并写入模式和权限 |
| [`src/kit-link.ts`](src/kit-link.ts) | 与场景套装的连接 |
| [`src/template-source.ts`](src/template-source.ts) | 供提示词预设读取的、每个会话的预设 |
| [`src/prompt-preset-plan.ts`](src/prompt-preset-plan.ts) | 新会话的提示词预设和原因 |
| [`src/preview.ts`](src/preview.ts) | 新会话的完整结果 |
| [`src/settle.ts`](src/settle.ts) | 一个会话的某个字段应当跟随，还是属于用户 |
| [`src/bounded-reads.ts`](src/bounded-reads.ts) | 有等待上限的模型目录读取，以及每个模型上一次的回答 |
| [`src/session.ts`](src/session.ts) | `session-defaults/applied` 事件和它的投影 |
| [`src/schema.ts`](src/schema.ts) | 各层的配置 schema |
| [`src/types.ts`](src/types.ts)、[`src/preview-types.ts`](src/preview-types.ts) | 与客户端共用的类型 |
| — | 没有发布运行时不变量检查；各层就是 Loader 的配置，每个值由接收它的服务校验。 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [Agent 预设注册表](../agent-preset-registry/README.zh.md)：会话模式，以及选择模式的扩展点。
- [场景套装](../scenario-kits/README.zh.md)：为某类工作准备的默认值、提示词模板、Skill 和 MCP 服务器清单。
- [提示词预设](../prompt-presets/README.zh.md)：改写系统提示词的规则，以及多个预设的次序和匹配。
- [能力库](../../workspace/capability-library/README.zh.md)：会话能使用哪些 Skill 和 MCP 服务器。

-----

<a id="model-experience"></a>
## 模型体验

### 会话开始

#### 模型看到什么

本包自身不向模型提供任何内容。`agentPreset` 设定的模式决定系统提示词和工具，与用户自己选择该模式时相同。提示词预设改变系统提示词，套装决定 Skill 目录和 MCP 工具，详见各自的包。`startText` 设定的文字只作为用户发送的消息的一部分到达模型。

#### Token 影响

除了选定的模式、提示词预设、套装和用户保留在消息里的起始文本，没有额外的 token。

#### KV Cache 影响

开始时没有影响：所有的值都在会话的第一个请求之前确定。用户在已经开始的会话里换模型时，新模型各层的提示词预设代替之前模型的，系统提示词从下一步起改变，与自行匹配模型的预设相同。修改设置使已经开始的会话增减提示词预设时也是如此。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **与默认值相同的指定模型视为没有指定**：程序创建会话时指定的模型恰好是部署的默认模型时，各层可能替换它。
- **所有创建方式都适用**：webhook、定时任务和消息连接器创建的会话同样以各层的值开始；起始文本除外，本包只在 `sessionDefaults` 投影中发布它，由客户端填入聊天框。
- **第一轮可能早于目录的首次回答**：供应商的模型目录很慢时，程序创建会话后立即发送消息，该会话会使用部署的默认模型。缺少回答会写入日志。
- **已关闭的空白会话在选择模式时不知道自己的模型**：重新使用保存过的空白会话时，为用户在其中选过的模型设置的会话模式在会话打开之后才应用。
- **设置和开关先后保存**：两者的版本各自独立，因此第一次保存成功之后，第二次仍可能被拒绝。
- **在应用之外编辑 `.dsh/capabilities.json` 没有通知**：客户端重新读取预览才能看到这类改动，打开的空白会话要到下一次有通知的变化时才跟随。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作上下文——点击展开</summary>

无。

</details>
