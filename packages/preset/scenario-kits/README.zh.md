---
description: "场景套装：面向使用现成 Agent 预设、提示词模板以及 Skill 和 MCP 服务器清单来开始某类工作的用户和维护者。"
kind: "package-reference"
---

# @deepseek-ai/dsh-scenario-kits

[English](README.md) | 中文

## 概述

`dsh-scenario-kits` 存储场景套装并把它们应用到会话。一个套装为某类工作指定 Agent 预设、权限、模型及其推理强度、新会话的起始文字、有序的提示词模板、Skill 清单和 MCP 服务器清单，例如“办公”、“编程 · 前端”或“编程 · 后端”。每个部分都是可选的。套装可以按顺序引用多个套装，项目可以设置默认套装。本包自身不拥有任何能力：应用套装时，它把套装记录到会话日志，再把各部分交给拥有它们的服务。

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

在运行 Agent 且组合了设置服务的位置挂载此行；它提供 `ctx.scenarioKits`。`dsh-web-app` 包以 `scenario-kits` 挂载它，并附带一个“办公”套装，该套装使用智能体模式（`ptc`）并加入随包提供的 `office` Skill。

### 配置套装

```yaml
- id: scenario-kits
  name: '@deepseek-ai/dsh-scenario-kits'
  config:
    kits:
      coding:
        name: Coding
        icon: code
        agentPreset: ptc
        permission: workspace-write
        model: { provider: deepseek, model: deepseek-v4-pro }
        reasoningEffort: high
        startText: { mode: append, text: 'Fix ' }
        promptTemplates: [house-style]
        skills: { mode: add, items: [git-workflow] }
      coding-frontend:
        name: Coding · Frontend
        includes: [coding]
        skills: { mode: only, items: [react-patterns] }
        mcp: { mode: only, items: [browser] }
    alwaysOn:
      skills: [dsh-doc]
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `kits` | `{}` | 所有已存储的套装，以符合 `[a-z0-9][a-z0-9-]*` 的 id 为键。易变字段：编辑无需重新挂载即可到达运行中的存储 |
| `projectDefaults` | `{}` | 各项目的私有默认套装，以 Workspace id 为键。易变字段，同上 |
| `alwaysOn` | `{ skills: [], mcp: [] }` | `only` 清单永远不排除的 Skill 和 MCP 服务器 |
| `maxKits` | `64` | 一个部署最多存储的套装数 |
| `maxItems` | `128` | 一个套装的模板、Skill 或 MCP 服务器清单最多包含的条目数 |
| `maxStartTextLength` | `16384` | 一个套装的起始文字最多包含的字符数 |
| `catalogWaitMs` | `100` | 检查套装的模型时，等待供应商模型目录的上限，单位毫秒 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-scenario-kits)是所有可接受字段的完整来源。

每个套装都有 `name`，并可选 `description`、`icon`（`layers`、`code`、`globe`、`database`、`terminal`、`mail`、`plan` 或 `users`）、`includes`、`extends`、`agentPreset`、`permission`、`model`、`reasoningEffort`、`startText`、`promptTemplates`、`skills` 和 `mcp`。没有 `model` 的 `reasoningEffort` 用于会话已有的模型。`startText` 由[新会话默认值](../session-defaults/README.zh.md)填入新会话的聊天框；没有该包时它不起作用。资源库页面通过设置表单把套装写入当前配置档的 `cordis.patch.yml`，与提示词预设的存储方式相同；包附带的套装不能删除。上面的编程示例没有随包提供，因为它们的 Skill 和模板不属于任何包：等这些 Skill 和模板存在后，再通过资源库页面或此 Config 添加。

### 选择清单模式

Skill 或 MCP 服务器清单的 `mode` 由作者选择，没有默认值。

| 模式 | 会话的集合 |
|---|---|
| `add` | 项目的集合加上每个列出的条目，包括被全库开关或项目覆盖关闭的条目 |
| `only` | 列出的条目，加上下层包含的 `alwaysOn` 条目和项目自身文件提供的条目（`.dsh/skills`、`.agents/skills`、`.dsh/mcp.json`）；其他条目全部排除 |

各层按以下顺序依次作用于前一层的结果：[能力库](../../workspace/capability-library/README.zh.md)的全库开关、项目覆盖、套装，以及会话自身的临时提示词模板开关。

### 按顺序组合套装

用 `includes: [frontend, backend]` 组合套装。旧格式的 `extends` 指定第一个父套装，排在 `includes` 之前。每个依赖只展开一次，先于引用它的套装。如果两个父套装都引用 `base`，展开顺序是 `base`、`frontend`、`backend`、当前套装。会话记录的 `chain` 按反序列出这些 ID，首项为所选套装。

提示词模板、Skill 和 MCP 服务器分别按 ID 或名称去重，保留首次出现的顺序。按展开顺序，最后显式指定的 Agent 预设、权限和模型生效，推理强度也是如此；但指定了模型、没有指定推理强度的套装会去掉继承的推理强度。起始文字按展开顺序拼接；`startText` 使用 `replace` 的套装会丢弃它之前的文字。每个清单都可以显式选择 `only` 或 `add`，不会替换继承的条目。如果直接父套装的清单模式不同，当前套装必须明确选择一种，即使父套装的模式也是继承的。

保存或应用前，校验会拒绝自引用、重复直接引用、缺失套装、循环引用和未解决的清单模式冲突，并指出出错路径。

### 应用套装

`apply(agent, kit)` 把套装应用到接收的会话，`apply(agent, null)` 清除套装。会话记录一条带套装 id 及其展开结果的 `scenario-kit/applied` 事件，因此恢复或分叉的会话即使在存储的套装改变后，仍保留其运行时的清单。随后：

- 空白会话通过 `agentPresets.select` 以套装的 Agent 预设组合；已开始的会话保留其预设，结果报告 `locked`。
- 空白会话还会采用套装的权限、模型和推理强度。已开始的会话保留自己的值，结果对每个不同的值报告 `locked`。供应商目录中没有的模型或推理强度，以及拒绝切换的权限预设，报告 `unavailable` 并保留会话原来的值；其余部分照常应用。目录没有在 `catalogWaitMs` 之内回答时，仍会写入模型。
- 套装的提示词模板与匹配会话模型的模板一起进入会话的模板栈，上一个套装的模板退出。它们通过默认值来源交给[提示词预设](../prompt-presets/README.zh.md)，因此不是手动开关：用户可以手动关闭其中一个，清除套装也会保留用户的全部开关。模板栈按全局模板顺序应用。
- Skill 和 MCP 服务器清单成为该会话在能力库中的层，能力库随即重新计算会话的集合。已开始会话的模型会收到一条通知，列出可用性发生变化的清单条目。

没有记录自身套装的子代理会话使用其委派父会话的 Skill 和 MCP 服务器清单，不采用套装的其他部分。

事件还会记录来源 `origin`：`apply` 为 `user`，默认套装为 `default`。只有用户在会话中作出选择之后，会话状态和 `scenarioKit` 投影中的 `chosen` 才为 true，选择不使用套装也算；默认套装不再影响这样的会话。

### 设置项目默认值

`setProjectDefault({ workspaceId, kit, layer })` 设置或清除项目的默认套装。`private` 层是本配置档的 `projectDefaults`；`shared` 层是 `<projectRoot>/.dsh/scenario-kit.json`，团队可以提交它；私有默认值优先。项目中未记录套装选择的新空白顶层会话以默认套装开始，包括它的权限、模型和推理强度。共享文件的格式如下：

```json
{
  "version": 1,
  "default": "coding-frontend"
}
```

共享文件不是 JSON 或不符合此格式时，以 `scenario-kit/invalid-shared-default` 明确失败，并指出该文件。

只由共享文件选中的套装不提供权限：该文件随仓库而来，打开一个项目不能改变其会话的权限。会话记录的展开结果中没有权限。手动应用同一个套装时会设置它的权限。

[新会话默认值](../session-defaults/README.zh.md)运行时，由它按各层决定每个新会话的默认套装，各项目的私有默认值也在那里存储和读取。本包通过 `driveDefaults(driver)` 移交，自己不再应用默认值；该插件停止后，本包重新接手。

### 缺失的引用

套装引用由其他服务提供的 Agent 预设、权限预设、提示词模板、Skill 和 MCP 服务器。名册在套装上标出每个缺失项（`missing`），应用启动后存储会为每个存在缺失引用的套装记录一次日志，`apply` 在记录任何内容之前以 `scenario-kit/missing-referent` 拒绝这样的套装。指向这类套装的项目默认值不会被应用，并记录一条警告。预览还会区分能力库已关闭的资源（`disabled`）和需要信任的项目 MCP 定义（`untrusted`）。供应商目录中没有的模型单独列出（`unavailable`）；目录还没有回答时不列出任何内容。这三种提示都不阻止选择套装，选择套装也不会授予信任。

### 导出和导入

`exportYaml(kits)` 生成一个 YAML 文档，其 `kits` 映射包含指定的套装及其祖先；空列表导出所有套装。`importYaml({ yaml, replace })` 在一次写入中存储文档中的套装，并报告已导入的套装、被跳过的套装及原因，以及引用在本部署中缺失的已导入套装。字段无效、id 属于附带套装、已存储且 `replace` 关闭，或引用关系和清单模式未通过保存校验的套装会被跳过。替换已有套装时，校验失败的批次不会覆盖任何原文档。

### Remote API

| 方法 | 作用 |
|---|---|
| `list({ workspaceId? })` | 所有套装及其展开结果、缺失引用和来源，以及项目的默认值 |
| `get(kit, workspaceId?)` | 一行套装 |
| `preview(kit, document, { workspaceId? })` | 按列表和导入报告使用的项目检查草稿，不写入配置 |
| `save(kit, document, expectedRevision?)` | 创建套装或整体替换一个套装 |
| `deleteKit(kit)` | 删除没有被其他套装引用的用户套装，以及指向它的私有默认值 |
| `setProjectDefault(request)` | 在一个层中设置或清除项目的默认值 |
| `exportYaml(kits)` / `importYaml(request)` | YAML 交换 |
| `sessionState(agent)` / `apply(agent, kit)` | 读取或更改接收会话的套装；`apply` 返回 Agent 预设、权限、模型和推理强度各自的结果 |

没有设置服务，或者家目录补丁或 `--patch` 覆盖层设置了此条目时，写入以 `scenario-kit/read-only` 失败；传入的修订号过期，或配置在校验后、写入前发生变化时以 `scenario-kit/conflict` 失败。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 服务入口：Config、默认套装、应用、能力库层、`@Remote` 接口 |
| [`src/stored-kits.ts`](src/stored-kits.ts) | 已存储的套装和私有默认值：读取、校验，以及通过设置服务写入 |
| [`src/session-fields.ts`](src/session-fields.ts) | 把套装的 Agent 预设、权限、模型和推理强度写入空白会话 |
| [`src/referents.ts`](src/referents.ts) | 检查套装引用的名称是否存在、已开启并获得信任 |
| [`src/project-default.ts`](src/project-default.ts) | `.dsh/scenario-kit.json` 文件 |
| [`src/driver.ts`](src/driver.ts) | 与决定默认套装的插件之间互相提供的操作 |
| [`src/importing.ts`](src/importing.ts) | 一次 YAML 导入接受哪些套装 |
| [`src/expand.ts`](src/expand.ts) | 校验、预览和应用共用的依赖顺序及清单模式 |
| [`src/schema.ts`](src/schema.ts) | 运行时 schema 及其无法表达的检查 |
| [`src/session.ts`](src/session.ts) | `scenario-kit/applied` 事件和 `scenarioKit` 投影 |
| [`src/yaml.ts`](src/yaml.ts) | YAML 交换文档 |
| [`src/types.ts`](src/types.ts) | 客户端安全的载荷、失败代码和声明合并 |

### 顺序

对同一会话的多次应用逐个执行。事件在各部分交出之前追加，因此读取 `scenarioKit` 投影的能力库层在能力库重新计算该会话时能看到新清单。项目默认值在 `agent/created` 中通过同一个按会话排队的队列应用。由另一个插件决定默认套装时，`apply` 在该插件的会话队列中运行，因此用户选择的套装不会与同时重新计算的默认值交错。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [提示词预设](../prompt-presets/README.zh.md) — 套装添加的模板。
- [新会话默认值](../session-defaults/README.zh.md) — 按模型、供应商、Workspace 和 Workspace 分组设置默认套装，以及预览一个新会话。
- [Agent 预设注册表](../agent-preset-registry/README.zh.md) — 为什么预设部分只作用于空白会话。
- [能力库](../../workspace/capability-library/README.zh.md) — 清单成为的会话层。
- [Agent 预设界面](../../client/ui-agent-preset/README.zh.md#scenario-kits) — Web 套装选择器与资源库的场景套装页面。

<a id="model-experience"></a>
## 模型体验

### 应用套装

#### 模型看到的内容

本包不直接向模型提供任何内容。模型看到 Agent 预设的工具和提示词、提示词模板的变换，以及能力库允许的 Skill 目录和 MCP 工具。套装的起始文字是聊天框里的草稿，只有成为用户发送的消息的一部分之后，模型才会看到。对已开始的会话应用套装时，会追加能力库的通知，列出可用性发生变化的清单条目。

#### Token 影响

本包自身没有；`only` 清单通常会缩小 Skill 目录和 MCP 工具列表。

#### KV Cache 影响

对空白会话应用套装不会改变模型已读取的任何内容。对已开始的会话应用套装时，若改变模板栈则会改变系统提示词，若改变 MCP 可见性则会改变工具列表，因此下一次请求从第一个改变的 token 起不再共享缓存前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **模板顺序是全局的** — 套装的 `promptTemplates` 清单决定它添加哪些模板，而不决定模板的应用顺序；模板栈按提示词预设存储的全局顺序应用。
- **较早版本记录的会话保留其开关** — 没有 `origin` 的事件把套装的模板记录成了手动开关，因此下一次更换套装会移除它们，包括用户也手动开启过的模板。
- **选择套装只有通过新会话默认值才会改变聊天框的文字** — 没有该包时，`startText` 会被存储和预览，但不会填入。
- **引用按 Host 的列表检查** — Host 的 Skill 注册表未列出的 Skill 会被视为缺失，即使客户端侧的来源提供了它。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景 — 点击展开</summary>

无。

</details>
