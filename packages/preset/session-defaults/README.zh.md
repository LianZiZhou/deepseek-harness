---
description: "新会话的分层默认值：会话模式、权限、模型、推理强度和起始文本。面向预设聊天框的用户，以及需要了解空白会话得到了哪些值的维护者。"
kind: "package-reference"
---

# @deepseek-ai/dsh-session-defaults

[English](README.md) | 中文

## 概述

`dsh-session-defaults` 决定新会话以什么开始：会话模式、权限预设、模型、推理强度，以及聊天框里已有的文字。用户可以在五个层里填写这些值：全部会话、工作区分组、工作区、供应商或模型。部署自己的默认值是第六层。层的次序决定哪个值生效，用户可以调整次序。会话在第一轮开始之前一直跟随各层；用户在会话里改过的值保持不变。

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

Web 和桌面端以 `session-defaults` 装配本包，所有层都为空。可以在 **设置 → 聊天框预设** 中编辑各层，该页面由 [`dsh-client-ui-session-defaults`](../../client/ui-session-defaults/README.zh.md) 提供；也可以在该条目的配置里编辑，或者使用 [Remote 方法](#combine-the-layers)。各层都为空时，会话的开始方式与没有本包时完全相同。

### 配置

```yaml
- id: session-defaults
  name: '@deepseek-ai/dsh-session-defaults'
  config:
    user:
      agentPreset: standard
      startText: { mode: replace, text: Reply in English. }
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

一个层可以填写 `agentPreset`、`permission`、`model`（`provider` 和 `model`）、`reasoningEffort` 和 `startText` 中的任意几项。供应商层和模型层不能填写 `model`。全部字段都可以在运行中更新。`order` 缺少或重复某一层时，本条目无法启动；手工编辑写坏了正在运行的条目时，服务写日志并继续使用之前的设置。

<a id="combine-the-layers"></a>
### 合并各层

每个字段取最高的、填写了它的层。`startText` 还可以叠加：`append` 在更低层的文字下面另起一行，`replace` 丢弃更低层的文字。模型由不依赖模型的层决定，之后再加入该模型的供应商层和模型层。用户在空白会话里换了模型时，改用新模型的层。

客户端可以用浏览器可用的入口 [`./resolve`](src/resolve.ts) 中的 `planLayers`、`resolveDefaults` 和 `conflictsOf` 算出同样的结果。`sessionDefaults` Remote 命名空间提供 `read()` 和 `save({ settings, expectedRevision })`；`session-defaults/changed` 事件通知客户端重新读取。依据旧版本的保存返回 `session-defaults/conflict`，次序不可用时返回 `session-defaults/invalid`，设置由 `--patch` 覆盖层固定时返回 `session-defaults/read-only`。

### 值在什么时候生效

| 情况 | 结果 |
|---|---|
| 创建顶层会话 | 以各层的值开始。创建者指定的模式或模型保持不变 |
| 设置、普通默认值或分组变化 | 所有打开的空白会话跟随变化 |
| 用户在空白会话里改过某个值 | 该值保持不变，其他值继续跟随 |
| 空白会话在重启后再次打开 | 更新到最新的值，用户自己的改动保持不变 |
| 第一轮已经开始 | 不再改动 |
| 模式、权限、模型或推理强度不可用 | 跳过并写一次日志；其他值照常生效，它变为可用后随即生效 |
| 供应商的模型目录没有在 `catalogWaitMs` 内回答 | 使用上一次的回答。从未得到过回答时，会话以其他各值创建，模型保持不变；回答到达后再应用各层的模型和推理强度，除非第一轮已经开始或用户已经选了模型 |
| 会话属于子智能体 | 不应用各层 |

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

会话模式决定 Agent 装配哪些插件，因此在 Agent 存在之前通过回答 [`agent-preset/new-session`](../agent-preset-registry/README.zh.md#use-this-package) 选定。权限预设、模型和推理强度在 `agent/created` 时写入，创建者会等待它完成，因此第一轮不会更早开始。唯一的例外是没有及时回答的模型目录：目录可能来自网络，会话最多等待 `catalogWaitMs`，读取在后台继续。每个值都经由拥有它的服务写入：`agentPresets.select`、`permissionPresets.set`，以及 Agent 自己的模型选择。部署的默认模型不会改动。

会话得到的值记录在只写日志的事件 `session-defaults/applied` 中；记录没有变化时不写入。字段的当前值与上次记录的值不同时，它属于用户；没有记录时与创建时的值比较。`sessionDefaults` 投影折叠该记录，向客户端提供起始文本，并在第一轮开始时变为 null。

会话的工作区是登记了它的工作区；没有登记时，取主目录包含会话目录的、最深的一个，因为新会话在创建之后才登记。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`Config`、服务、触发时机和 Remote 方法 |
| [`src/resolve.ts`](src/resolve.ts) | 哪些层参与、每个字段的结果和冲突 |
| [`src/settings.ts`](src/settings.ts) | 默认次序，以及对保存的层的检查 |
| [`src/settle.ts`](src/settle.ts) | 一个会话的某个字段应当跟随，还是属于用户 |
| [`src/bounded-reads.ts`](src/bounded-reads.ts) | 有等待上限的模型目录读取，以及每个模型上一次的回答 |
| [`src/session.ts`](src/session.ts) | `session-defaults/applied` 事件和它的投影 |
| [`src/schema.ts`](src/schema.ts) | 各层的配置 schema |
| [`src/types.ts`](src/types.ts) | 与客户端共用的类型 |
| — | 没有发布运行时不变量检查；各层就是 Loader 的配置，每个值由接收它的服务校验。 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [Agent 预设注册表](../agent-preset-registry/README.zh.md)：会话模式，以及选择模式的扩展点。
- [场景套件](../scenario-kits/README.zh.md)：用户为一项任务选择的模式、提示词模板、Skill 和 MCP 服务器清单。

-----

<a id="model-experience"></a>
## 模型体验

### 会话开始

#### 模型看到什么

本包自身不向模型提供任何内容。`agentPreset` 设定的模式决定系统提示词和工具，与用户自己选择该模式时相同。`startText` 设定的文字只作为用户发送的消息的一部分到达模型。

#### Token 影响

除了选定的模式和用户保留在消息里的起始文本，没有额外的 token。

#### KV Cache 影响

没有影响。所有的值都在会话的第一个请求之前确定。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **与默认值相同的指定模型视为没有指定**：程序创建会话时指定的模型恰好是部署的默认模型时，各层可能替换它。
- **所有创建方式都适用**：webhook、定时任务和消息连接器创建的会话同样以各层的值开始；起始文本除外，本包只在 `sessionDefaults` 投影中发布它，由客户端填入聊天框。
- **第一轮可能早于目录的首次回答**：供应商的模型目录很慢时，程序创建会话后立即发送消息，该会话会使用部署的默认模型。缺少回答会写入日志。
- **已关闭的空白会话在选择模式时不知道自己的模型**：重新使用保存过的空白会话时，为用户在其中选过的模型设置的会话模式在会话打开之后才应用。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作上下文——点击展开</summary>

无。

</details>
