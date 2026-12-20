---
description: "Skill 与 MCP 服务器的开关及按项目覆盖，面向决定会话可用能力的用户与维护者，以及基于该能力库构建管理视图的开发者。"
kind: "package-reference"
---

# @deepseek-ai/dsh-capability-library

[English](README.md) | 中文

## 概述

能力库（capability library）决定每个会话可以使用哪些 Skill 和 MCP 服务器。每一项都有一个库级开关，每个项目都可以用开启、关闭或继承覆盖它。项目覆盖私有地存放在 DSH 主目录中，或存放在项目中可提交的 `.dsh/capabilities.json` 中；私有覆盖优先。会话在首次需要时，从包含其工作目录的 Workspace 取得能力集合，并保持该集合，直到某次写入要求立即生效，此时也会告知其模型。`ctx.capabilityLibrary` 为管理视图列出各项的来源、项目状态和近期调用次数。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

每个 Host 在存储域设施旁挂载一次该能力库。Web 与 Desktop profile 将其作为 [`dsh-web-app`](../../bundle/web-app/README.zh.md) 的 `capability-library` 行挂载。挂载时它会读取可选的 [Workspace 注册表](../workspace/README.zh.md)、[Skill 注册表](../../skill/skill/README.zh.md)、[MCP 管理器](../../mcp/mcp-manager/README.zh.md)、工具服务和 Agent 注册表；没有 Workspace 注册表时，每个会话只使用库级开关。

### 何时选用

当用户需要全局或按项目开关 Skill 或 MCP 服务器时选用它。部署需要对所有用户隐藏某些 Skill 时，继续使用 [`excludedSkills`](../../skill/tool-skill/README.zh.md#use-this-package)；服务器完全不应连接时，继续使用 MCP 条目的 `enabled`。

### 挂载与配置

```yaml
- id: capability-library
  name: '@deepseek-ai/dsh-capability-library'
  config:
    usageRetentionDays: 30
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `usageRetentionDays` | `30` | DSH 主目录中保留每日调用次数的天数；能力库打开时删除更早的日期，调用次数请求最多汇总这么多天 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-capability-library)是所有可接受字段的完整来源。

### 层与优先级

一项是按 skill 名称寻址的 Skill，或按 `serverName` 寻址的 MCP 服务器。能力库为会话解析某一项时，采用第一个提及该项的层：项目私有覆盖、项目共享覆盖、库级开关；没有任何层提及的项为启用。

| 层 | 存放位置 | 键 |
|---|---|---|
| 库级开关 | DSH 主目录，`capability_library` 存储域 | 项 |
| 项目私有覆盖 | DSH 主目录，`capability_library` 存储域 | Workspace id，再按项 |
| 项目共享覆盖 | `<projectRoot>/.dsh/capabilities.json` | 项 |

项目根目录是 Workspace 目录本身或其上方最近一个含有 `.git` 的目录（与项目 Skill 发现的规则相同），找不到时即为 Workspace 目录本身。会话属于目录包含其工作目录且路径最长的 Workspace。共享文件格式如下；写走最后一个覆盖时会删除该文件：

```json
{
  "version": 1,
  "skills": { "pdf": "off" },
  "mcp": { "github": "on" }
}
```

共享文件不是 JSON、不符合该格式或包含无效项时，会以 `capability-library/invalid-shared-layer` 明确失败并指出该文件：在文件被修复或删除之前，列出该项目、写入其共享层以及在其中启动会话都会被拒绝。

### 会话发生的变化

[skill 工具](../../skill/tool-skill/README.zh.md)会从目录、按名称加载和 `/name` 调用中省略会话集合所排除的 Skill。会话的每个 Agent 都会获得一个工具限制，移除被排除服务器 `mcp__<serverName>__` 命名空间中的所有工具，包括该服务器之后注册的工具；服务器仍保持其唯一的共享连接。会话集合在首次计算时固定，即在 Agent 创建时或首次目录步骤时。写入只影响新会话，除非传入 `applyNow: true`；此时每个集合发生变化的活动会话立即切换，其 Agent 的限制被替换，其模型会在下一次请求前收到一条通知。

### 服务 API

| 方法 | Remote | 作用 |
|---|---|---|
| `list({ workspaceId?, days? })` | 是 | 注册表为项目目录报告的每个 Skill、MCP 管理器中的每个服务器，以及仅存储设置中提及的每一项，附带来源、范围、`bundled`、`present`、库级开关、各层覆盖、生效状态和调用次数 |
| `setGlobalEnabled({ items, enabled, applyNow? })` | 是 | 设置多个项的库级开关 |
| `setProjectOverride({ workspaceId, items, value, layer, applyNow? })` | 是 | 在一个项目的 `private` 或 `shared` 层中为多个项写入 `on`、`off` 或 `inherit` |
| `callCounts({ days? })` | 是 | 最近 `days` 个 UTC 日（含今天）每项的调用次数；默认 7 |
| `effective(session)` | 否 | 会话的固定集合；`enabled({ kind, name })` 逐项作答 |

来源按出处对项分组：Skill 目录报告其所在的 `node_modules` 包，否则报告其所在仓库及 `origin` 远程 URL，否则报告该目录；MCP 服务器报告 `npx`、`pnpx`、`bunx`、`pnpm dlx` 或 `npm exec` 启动器运行的 npm 包，否则报告其可执行文件，或其端点 URL 的 origin。无效名称以 `capability-library/invalid-name` 拒绝，未知 Workspace 以 `capability-library/unknown-workspace` 拒绝，超出 1 到 `usageRetentionDays` 的天数以 `capability-library/invalid-days` 拒绝，均发生在任何写入之前。

### 调用次数

一次调用是指一次执行指定了 Skill 的 `skill` 工具，或执行已知 MCP 服务器命名空间中的工具；工具归属于匹配的最长 `serverName`。次数按 UTC 日保存在 DSH 主目录中，从不发送到任何地方。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 服务：层的读写、会话集合、Agent 限制、变更通知和调用计数 |
| [`src/types.ts`](src/types.ts) | 与 Client 程序共享的请求、视图和错误词汇 |
| [`src/spec.ts`](src/spec.ts) | 存储域与共享文件的 schema |
| [`src/shared-layer.ts`](src/shared-layer.ts) | 项目根目录查找与共享文件的原子写入 |
| [`src/sources.ts`](src/sources.ts) | Skill 目录和 MCP 条目的来源推导 |

### 写入与会话集合

层写入在一条串行队列上运行，因此对共享文件或域记录的读改写不会与其他写入交错。共享文件先写入临时同级文件再重命名。每个会话的集合是首次使用时对各层的拷贝，保留到该会话最后一个 Agent 被释放；`applyNow` 写入会重新计算匹配的活动会话集合，只记录答案发生变化的请求项，并替换每个 Agent 的限制作用域。限制使用工具服务的 `denyPrefixes`，因此无需枚举即可覆盖服务器之后的工具。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [工具限制](../../../docs/subsystems/tools.zh.md) — 能力库为被排除的 MCP 服务器安装的单 Agent 过滤器。
- [Workspace 子系统](../../../docs/subsystems/workspace.zh.md) — 其 id 作为私有层键的项目。
- [域存储](../../storage/storage-domain/README.zh.md) — 私有层的持久存储。

-----

<a id="model-experience"></a>
## 模型体验

### 立即生效的变更通知

#### 模型看到的内容

当带 `applyNow: true` 的写入改变了某个活动会话的集合后，该会话的下一次请求会携带一条持久的 user 角色消息，其来源类型为 `capability-change`、形式为 `notice`，按请求顺序列出变化的项；`Now available` 和 `No longer available` 行仅在列出某项时出现。

##### 变更通知模板

```markdown
<system-reminder>
The user changed which skills and MCP servers this session can use.
Now available: MCP server `<serverName>`, skill `<name>`.
No longer available: MCP server `<serverName>`, skill `<name>`.
Tools of an MCP server that is no longer available cannot be called. Use only skills in the latest skill catalog.
</system-reminder>
```

#### Token 影响

每次立即生效的变更、每个会话保留一条简短消息，与变化项数量成正比；不使用 `applyNow` 时没有 token。

#### KV Cache 影响

仅追加：通知位于可复用前缀之后。限制移除或恢复的工具声明会从下一次请求起改变工具列表，可能使从工具 schema 位置开始的复用失效。

### Skill 目录与 MCP 工具

#### 模型看到的内容

[skill 工具](../../skill/tool-skill/README.zh.md#model-experience)的目录只列出会话集合中的 Skill，工具列表只包含 Agent 限制保留可见的 MCP 工具声明。

#### Token 影响

排除项会减少目录和工具 schema 的 token；除通知外，能力库自身不增加 token。

#### KV Cache 影响

会话集合是固定的，因此其目录和工具列表保持前缀稳定，直到 `applyNow` 写入改变它。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **被隐藏的 MCP 服务器保持连接** — 能力库按 Agent 隐藏工具；停止连接仍由 MCP 条目的 `enabled: false` 控制。
- **服务器名称之间的前缀歧义** — 排除服务器 `a` 也会隐藏名称以 `a__` 开头的已启用服务器的工具。
- **重启后重新计算集合** — 恢复的会话在下次启动时从当时的各层取得集合；若其 Skill 发生变化，skill 目录随后会追加替换目录。
- **不统计用户 `/name` 调用** — 只有工具执行计入调用次数。
- **来源仅限本机** — 位于其他执行主机上的 Skill 报告其提供方，而不是仓库或包。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
