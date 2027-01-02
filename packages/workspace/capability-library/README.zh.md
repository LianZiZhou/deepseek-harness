---
description: "安装、更新并在全局或按项目开关 Skill 与 MCP 服务器，面向决定会话可用能力的用户，以及基于该能力库构建管理视图的维护者。"
kind: "package-reference"
---

# @deepseek-ai/dsh-capability-library

[English](README.md) | 中文

## 概述

能力库（capability library）管理会话可以使用的 Skill 和 MCP 服务器。你可以对所有项目或一个工作区分组开关每一项，也可以按项目设置，保存在私有层或可提交的 `.dsh/capabilities.json`。你可以从 git 仓库、文件夹和 skills.sh 目录安装 Skill，复制本机其他 Agent 的 Skill 和 MCP 服务器，并让已安装的 Skill 保持最新。会话保持启动时的能力集合，直到你立即应用某次更改。项目可以在 `.dsh/mcp.json` 中定义自己的 MCP 服务器；每个服务器只有在你信任其确切定义之后才会启动。`ctx.capabilityLibrary` 列出每一项及其来源和调用次数。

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

每个 Host 在存储域设施旁挂载一次该能力库。Web 与 Desktop profile 将其作为 [`dsh-web-app`](../../bundle/web-app/README.zh.md) 的 `capability-library` 行挂载。挂载时它会读取可选的 [Workspace 注册表](../workspace/README.zh.md)及其[分组](../../client/ui-workspace-grouping/README.zh.md)、[Skill 注册表](../../skill/skill/README.zh.md)、[MCP 管理器](../../mcp/mcp-manager/README.zh.md)、[审批服务](../../interaction/user-approval/README.zh.md)、工具服务和 Agent 注册表；没有 Workspace 注册表时，每个会话只使用库级开关。挂载了 Skill 注册表时，能力库还会挂载自己的[文件系统 Skill 发现](#skill-discovery-for-listings)，因此在由 Agent 预设负责 Agent 发现的场景下，列表也包含用户、自定义和项目 Skill。

### 何时选用

当用户需要全局或按项目开关 Skill 或 MCP 服务器时选用它。部署需要对所有用户隐藏某些 Skill 时，继续使用 [`excludedSkills`](../../skill/tool-skill/README.zh.md#use-this-package)。

### 挂载与配置

```yaml
- id: capability-library
  name: '@deepseek-ai/dsh-capability-library'
  config:
    usageRetentionDays: 30
    projectMcpIdleMs: 600000
    projectMcpTrustPrompt: true
    skillDiscovery:
      enabled: true
      customSkillDirs: []
      watch: true
    skillUpdates:
      timeoutMs: 30000
      concurrency: 4
      autoHours: 12
    skillInstall:
      defaultTarget: user-agents
    discover:
      enabled: true
      remoteIcons: true
    agentFolders:
      enabled: true
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `usageRetentionDays` | `30` | DSH 主目录中保留每日调用次数的天数；能力库打开时删除更早的日期，调用次数请求最多汇总这么多天 |
| `projectMcpIdleMs` | `600000` | 项目最后一个 Agent 结束后，其 MCP 服务器继续运行的毫秒数；`0` 表示立即停止 |
| `projectMcpTrustPrompt` | `true` | 通过审批服务询问是否信任每个新增或已变更的项目 MCP 服务器；`false` 时只能通过 `trustProjectMcp` 方法授予信任 |
| `skillDiscovery.enabled` | `true` | 为列表挂载能力库自己的文件系统 Skill 发现；若 Host 的 `skill-filesystem` 行已经发现 Skill，则关闭它 |
| `skillDiscovery.customSkillDirs` | `[]` | 在项目根之后、用户根之前扫描的 Skill 根目录 |
| `skillDiscovery.bundledSkillDir` | `$DSH_BUNDLED_SKILL_DIR` | 随 DSH 发布的 Skill 根目录，其中的 Skill 列为内置；Web profile 指向 `dsh-agent-preset` 的 Skill 目录 |
| `skillDiscovery.dshHome` / `skillDiscovery.agentsHome` | `$DSH_HOME` 或 `~/.dsh` / `$DSH_AGENTS_HOME` 或 `~/.agents` | 扫描其 `skills` 目录的主目录 |
| `skillDiscovery.watch` | `true` | 监视各根目录，使列表无需重启即可显示新增和删除的 Skill |
| `skillUpdates.timeoutMs` | `30000` | Skill 更新检查或更新中每条 git 命令可运行的毫秒数，取值 1000 到 600000；超时的命令被终止，其 Skill 报告 `failed` |
| `skillUpdates.concurrency` | `4` | 同时检查或更新的 Skill 和仓库数，取值 1 到 16 |
| `skillUpdates.autoHours` | `12` | 用户开启自动更新后，两次自动更新之间的小时数，取值 1 到 720 |
| `skillInstall.defaultTarget` | `user-agents` | 用户未另选时安装写入的文件夹：`user-agents` 为 `~/.agents/skills`，`user-dsh` 为 `~/.dsh/skills` |
| `skillInstall.timeoutMs` | `120000` | 安装时每条 git 命令可运行的毫秒数，包括下载 |
| `skillInstall.maxBytes` / `skillInstall.maxFiles` / `skillInstall.maxSkills` | 64 MiB / `5000` / `1000` | 一个 Skill 文件夹最多包含的字节数和文件数，以及一个来源最多列出的 Skill 数 |
| `skillInstall.probeTtlMs` | `1800000` | 已读取的来源及其临时文件在最后一次使用后保留的毫秒数 |
| `discover.enabled` | `true` | 响应目录请求；`false` 时以 `capability-library/discover-disabled` 拒绝，Host 不联系任何目录 |
| `discover.skillsUrl` / `discover.registryUrl` | `https://www.skills.sh` / `https://registry.modelcontextprotocol.io` | Skill 目录和 MCP 注册表的源地址 |
| `discover.timeoutMs` / `discover.cacheMs` | `60000` / `21600000` | 一次目录请求可用的毫秒数，以及热门 Skill 列表在重新读取前的使用时长 |
| `discover.remoteIcons` | `true` | 允许界面从公开主机加载仓库头像和目录图标 |
| `agentFolders.enabled` / `agentFolders.home` | `true` / 用户主目录 | 在该目录下查找其他 Agent 的 Skill 和 MCP 服务器 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-capability-library)是所有可接受字段的完整来源。

<a id="skill-discovery-for-listings"></a>
### 列表使用的 Skill 发现

在 Web 与 Desktop profile 中，每个 Agent 预设挂载自己的 [`skill-filesystem`](../../skill/skill-filesystem/README.zh.md)，Host 行被禁用，因此 Host Skill 注册表本身只报告运行时 Skill。为此能力库在自己的注册表作用域中再挂载一个名为 `capability-library` 的 `skill-filesystem` 提供方，列表读取注册表全局层与该作用域合并后的 Skill。它按预设扫描的根目录和优先级扫描：所列 Workspace 的 `<projectRoot>/.dsh/skills` 与 `<projectRoot>/.agents/skills`、`customSkillDirs`、`~/.dsh/skills`、`~/.agents/skills` 以及 `bundledSkillDir`。没有任何 Agent 的作用域链包含能力库的作用域，因此 Agent 目录仍只含其预设发现的 Skill，skill 工具也仍按每个会话的集合过滤这些目录。预设从 `skillDiscovery` 未列出的根目录添加的 Skill，只有在其名称被存储后才会出现，且 `present: false`。

本地发现的 Skill 已可按名称使用。`list` 通过 `skill.origin` 标明优先来源，通过 `skill.directory` 给出已知的本地目录，通过 `skill.conflicts` 列出其他同名路径或提供方。管理界面可在启用前预览这些字段和 `scope`。能力库就地使用发现的目录；只有[安装](#installing-skills)才会复制。[提示词预设](../../preset/prompt-presets/README.zh.md)和[场景套件](../../preset/scenario-kits/README.zh.md)单独管理。套件按名称引用 Skill 和 MCP 服务器，不管理其文件。

`setSkillSwitch` 批量修改所选名称在某一层的开关。修改开关、回收、检查或安装更新时，传入列表的 `workspaceId`，并通过 `directories` 把每个本地 Skill 名映射到预览时的目录。Host 会重新解析路径，来源缺失、同名冲突或目录变化时不会转而操作其他文件。库级开关按名称作用于所有项目，私有或共享开关仅影响当前项目。结果只统计目标层的实际写入，不统计最终生效状态的变化。

只有用户或项目 Skill 根目录下的独立目录可以回收。目录或指令文件为符号链接、目录内含其他 Skill，或存在同名来源时，不能回收。回收会将整个目录移至与 `skills` 同级的 `skill-trash`，清除库级开关并保留项目覆盖。恢复只写回原位置；原路径被占用或当前范围已存在同名 Skill 时拒绝恢复。移动失败时原件留在原处。

对于 MCP 服务器，`present` 表示已发现，`effective` 描述各层开关的结果，二者都不能证明已连接。只有 `mcpStatus: connected` 才表示已连接。项目信任、注册和名称冲突需另查 `projectMcp`；切换项目开关既不会授予信任，也不会重新连接全局已停用的服务器。

### 层与优先级

一项是按 skill 名称寻址的 Skill，或按 `serverName` 寻址的 MCP 服务器。能力库为会话解析某一项时，采用第一个提及该项的层：项目私有覆盖、项目共享覆盖、项目所属[工作区分组](#group-layers)的覆盖、库级开关；没有任何层提及的项为启用。

| 层 | 存放位置 | 键 |
|---|---|---|
| 库级开关 | DSH 主目录，`capability_library` 存储域；已配置的 MCP 管理器服务器为其条目的 `enabled` | 项 |
| 项目私有覆盖 | DSH 主目录，`capability_library` 存储域 | Workspace id，再按项 |
| 项目共享覆盖 | `<projectRoot>/.dsh/capabilities.json` | 项 |
| 分组覆盖 | DSH 主目录，`capability_library` 存储域 | 分组 id，再按项 |

项目根目录是 Workspace 目录本身或其上方最近一个含有 `.git` 的目录（与项目 Skill 发现的规则相同），找不到时即为 Workspace 目录本身。会话属于目录包含其工作目录且路径最长的 Workspace。共享文件格式如下；写走最后一个覆盖时会删除该文件：

```json
{
  "version": 1,
  "skills": { "pdf": "off" },
  "mcp": { "github": "on" }
}
```

共享文件不是 JSON、不符合该格式或包含无效项时，会以 `capability-library/invalid-shared-layer` 明确失败并指出该文件：在文件被修复或删除之前，列出该项目、写入其共享层以及在其中启动会话都会被拒绝。

<a id="group-layers"></a>
### 分组层

分组和成员来自可选的 `workspaceGroups` 服务，由 [`ui-workspace-grouping`](../../client/ui-workspace-grouping/README.zh.md) 提供。没有这个服务，或项目不属于任何分组时，没有分组层。已删除分组的层仍保留在存储中，但不起作用。

分组层低于项目自己的两层。允许用户排列各层的插件调用 `registerLayerOrder(read)`；`read` 返回 `group-first` 时，分组层高于项目自己的两层。[会话默认值](../../preset/session-defaults/README.zh.md)登记用户在那里设置的次序。只能有一个插件登记，它在结果改变之后调用 `refreshLayers()`。分组层不会信任项目 MCP 服务器，也不改变被关闭的单个工具和场景套装的清单。

`layers()` 读取现有的每个分组和 Workspace 的分组层与项目私有层，并附带 `revision`。`saveLayers({ expectedRevision, groups, workspaces })` 用一次存储操作替换所列 id 的整层；空的层会被删除。依据其他版本的保存以 `capability-library/layers-conflict` 拒绝，未知分组以 `capability-library/unknown-group` 拒绝；任何一部分被拒绝或存储失败时，一项也不写入。

分组层、成员或次序改变后，新会话使用新的结果；已打开的会话保持自己的集合，直到 [`refreshSession`](#session-sets) 或 `applyNow` 重新计算它。有存活 Agent 的项目随即启动或停止它的项目 MCP 服务器。

<a id="mcp-library-wide-switches"></a>
### MCP 库级开关

[MCP 管理器](../../mcp/mcp-manager/README.zh.md) `servers` 字典中的服务器只有一个开关：条目的 `enabled`。能力库把它读作该服务器的库级开关，`setGlobalEnabled` 像 Settings 表单编辑一样，通过设置服务在管理器的条目 id 下写入它；列表把这些服务器标记为 `globalSwitch: 'mcp-manager'`。关闭这样的服务器会在所有地方停止其连接，因此项目覆盖 `on` 无法恢复它；应改为按项目关闭。由插件、服务器行或项目注册的服务器保留存放在 DSH 主目录的能力库自有开关，它在服务器保持连接时对会话隐藏其工具。没有设置服务或管理器条目 id 时，提及已配置服务器的写入会在任何写入前以 `capability-library/mcp-settings-unavailable` 拒绝。

<a id="configured-mcp-servers"></a>
### 已配置的 MCP 服务器

`configuredMcp` 通过设置服务读取管理器的 `servers` 字典并隐去密钥，报告每个服务器的条目、`enabled`、是否来自继承的设置层，以及设置的 revision。`saveMcpServer` 对照其他已配置和已注册的名称校验 [MCP 管理器表单模型](../../mcp/mcp-manager/README.zh.md#server-form-model)的草稿，在所审阅的 revision 下写入条目，并把新的密钥值保存到凭据服务；`removeMcpServer` 删除用户自己的设置所定义的条目，并释放只有它引用的凭据；`removeMcpServers` 对多个名称执行相同操作，并按名称报告失败。编辑保留条目的 `enabled`。revision 已变化时以 `capability-library/mcp-conflict` 拒绝，草稿无效时以 `capability-library/invalid-mcp-server` 拒绝并附带问题，删除继承的条目或设置、凭据写入被拒绝时以 `capability-library/mcp-refused` 拒绝。没有设置服务或管理器条目 id 时，`configuredMcp` 返回 `available: false`，写入以 `capability-library/mcp-settings-unavailable` 拒绝。

`readMcpConfig` 读取粘贴文本所定义的 MCP 服务器：可以是 Claude Code、VS Code、OpenCode 和 Zed 所用格式的 JSON，注释和外层花括号可有可无，也可以是 Codex 的 TOML。每个服务器都附带表单草稿，以及用户仍需填写的值，例如 `<YOUR_API_KEY>`。`importMcpConfig` 保存指定的服务器：把看似密钥的值存入凭据服务，把环境变量替换为当前值，并为已占用的名称加上编号。

`mcpTools` 列出已连接服务器发布的工具，包括因 [`toolLoading`](../../mcp/mcp-client/README.zh.md#on-demand-tool-loading) 而不在工具列表中的工具，以及已关闭的工具。`setMcpTools` 为新会话关闭单个工具，服务器保持连接；按需服务器的目录仍会列出已关闭的工具，但对它的调用会被拒绝；服务器关闭后，此前从它加载的工具同样拒绝调用。`signInMcpServer` 启动使用 OAuth 的服务器的浏览器登录，并返回要打开的页面。`setItemIcon` 保存界面为某一项显示的 PNG、JPEG、WebP 或 GIF 图片。

<a id="installing-skills"></a>
### 安装 Skill

`probeSkills` 读取某个地址中的 Skill 供用户选择：`owner/repo`、GitHub、GitLab、Gitea 或 skills.sh 的页面、任意 git URL、本机文件夹，或粘贴的 `npx skills add` 命令。能力库使用用户的 git 配置和凭据助手，把仓库的一个提交获取到临时文件夹；其中的内容不会运行。携带密码的地址会被拒绝。`checkProbe` 读取所选 Skill 的文件，指出值得先看的行，例如下载并运行代码、读取已存凭据，或在渲染后的页面中隐藏文字。规则只在本机匹配文本，因此没有发现并不表示该 Skill 安全。

`installSkills` 把所选 Skill 复制到用户或项目的 Skill 文件夹，并记录仓库、提交和文件摘要。链接以及嵌套在其他 Skill 之下的 Skill 不会复制。已占用该名称的文件夹保持原样，除非 `replace` 把它移入回收目录。`createSkill` 写入带 `SKILL.md` 的新文件夹，`skillDetail` 返回一个已列出 Skill 的正文、文件和检查结果。

<a id="catalogs"></a>
### 目录

`discoverSkills` 列出 skills.sh 上安装最多的 Skill，或搜索该站点；`skillSummaries` 读取每个 Skill 页面上的描述。热门列表和描述缓存在 DSH 主目录中，因此站点无法访问时仍可打开。`discoverMcp` 不发请求即可列出随 [`data/`](data/) 发布的精选和热门 MCP 服务器，搜索时还会查询官方 MCP 注册表。无法得出启动命令的服务器不会列出。这些请求只发送搜索文字。

### 其他 Agent 的 Skill 和 MCP 服务器

`agentSkills` 在其他编程 Agent 的用户文件夹（例如 `~/.claude/skills` 或 `~/.codex/skills`）中查找 Skill，`agentMcp` 读取它们的用户级 MCP 配置文件。两者都只读取。这样找到的 Skill 与仓库中的 Skill 安装方式相同，`importAgentMcp` 按与粘贴文本相同的规则把服务器复制为已配置的服务器。使用 server-sent events 的服务器标为 `unsupported`。

<a id="skill-updates-from-git"></a>
### 从 git 更新 Skill

`checkSkillUpdates` 报告已安装的 Skill 是否有更新。符合条件的有两类：由能力库或 `skills` 命令行工具从仓库复制的 Skill（后者的锁文件 `~/.agents/.skill-lock.json` 只读取，不写入），以及本身是 git 检出的 Skill。

复制的 Skill 与其仓库当前的文件比较。`update-available` 表示两者不同，`edited` 标记安装后被修改过的副本，`removed` 表示仓库中已没有该 Skill。`updateSkills` 替换副本，并把原文件夹移入回收目录；除非设置 `replaceEdited`，否则保留被修改过的副本。返回结果还列出这些仓库自上次读取以来新增的 Skill。

对于检出，只有 `list` 在 `~/.dsh/skills` 或 `~/.agents/skills` 中标为 `removable`、且目录本身就是 git 检出顶层的 Skill 才符合条件；项目、自定义、内置和插件提供的 Skill 报告 `not-updatable`。对于当前分支跟踪某个远程分支、且没有未提交的修改、未跟踪文件或被忽略的文件的检出，能力库对该远程运行 `git ls-remote`，因此一次检查会使用用户的 git 配置和凭据助手联系每个符合条件的 Skill 的 git 主机；有本地修改的检出报告 `local-changes`，不联系远程。`update-available` 表示远程分支指向 `HEAD` 不包含的提交。`updateSkills` 再次检查每个指定的 Skill，只对有可用更新的干净检出用 `git pull --ff-only` 快进，因此本地修改和本地提交绝不会被覆盖或合并；已分叉的检出报告 `failed`。git 运行时不会弹出终端或 askpass 提示，受 `skillUpdates` 的时限约束，返回 git 的消息前会去掉 URL 中的凭据。能力库在调用方请求时检查。用 `setSkillAutoUpdate` 开启自动更新后，Host 运行期间还会每隔 `skillUpdates.autoHours` 更新一次，不替换被修改过的副本。

<a id="session-sets"></a>
### 会话发生的变化

[skill 工具](../../skill/tool-skill/README.zh.md)会从目录、按名称加载和 `/name` 调用中省略会话集合所排除的 Skill。会话的每个 Agent 都会获得一个工具限制，移除被排除服务器 `mcp__<serverName>__` 命名空间中的所有工具，包括该服务器之后注册的工具；服务器仍保持其唯一的共享连接。会话集合在首次计算时固定，即在 Agent 创建时或首次目录步骤时。写入只影响新会话，以及由[会话默认值](../../preset/session-defaults/README.zh.md#know-when-a-value-applies)刷新的空白会话，除非传入 `applyNow: true`；此时每个集合发生变化的活动会话立即切换，其 Agent 的限制被替换，其模型会在下一次请求前收到一条通知。

会话层位于项目覆盖之上。`registerSessionLayer(provider)` 添加一个提供者，例如[场景套装](../../preset/scenario-kits/README.zh.md)，它在计算会话集合时返回该会话的 Skill 和 MCP 服务器清单；返回的释放函数会移除它。`add` 清单包含每个列出的条目；`only` 清单包含列出的条目，在下层包含时保留其 `keep` 条目和项目自身文件提供的条目，并排除其他所有条目，包括没有任何层指定的 MCP 服务器。`refreshSession(session, notify, stillWanted?)` 在会话层改变后重新计算已固定的集合，替换其 Agent 的限制，并告知其模型 `notify` 中哪些条目发生了变化。`previewSession({ workspaceId, layers, changes, order })` 针对一个并不存在的会话作答：给出每个列出的条目在指定会话层之下的状态，决定它的最高一层（`default`、`project-file`、`library`、`private`、`shared`、带有 id 的 `group`，或某个会话层的序号），以及 `overridden` 中给出相反结果的更低各层。`changes` 接受尚未保存的层，按 `saveLayers` 的规则校验；`order` 代替已登记的次序。

事件 `capability-library/changed` 表示某一层的开关、分组、分组的成员或次序变了；Host 把它转发给客户端。在能力库之外编辑 `.dsh/capabilities.json` 不会发出通知。

<a id="project-mcp-servers"></a>
### 项目 MCP 服务器

项目在 `<projectRoot>/.dsh/mcp.json` 中定义自己的 MCP 服务器。其服务器按传输方式使用 [MCP 管理器](../../mcp/mcp-manager/README.zh.md)条目的字段：`stdio` 使用 `command`、`args`、`env` 以及可选的、相对于项目根目录的 `cwd`（默认即项目根目录）；`streamable-http` 使用 `url` 与 `headers`。值可以使用 `${credential:REF}` 模板；其他任何 `${…}` 都会使文件无效。

```json
{
  "version": 1,
  "servers": {
    "repo-db": { "transport": "stdio", "command": "node", "args": ["tools/db-server.js"], "env": { "DB_TOKEN": "${credential:REPO_DB_TOKEN}" } },
    "docs": { "transport": "streamable-http", "url": "https://docs.example.com/mcp" }
  }
}
```

来自仓库的服务器会在本机执行命令，因此在用户信任之前，能力库不会启动任何此类服务器。信任授予某个 Workspace 中某个服务器定义的 SHA-256 摘要，并保存在 DSH 主目录中；定义发生变化时状态为 `changed`，需要重新信任，被撤销的服务器为 `untrusted`。启用 `projectMcpTrustPrompt` 时，项目中顶层会话的下一个步骤会通过[审批服务](../../interaction/user-approval/README.zh.md)，就当前定义尚无授权的每个服务器发起询问，并指出文件以及命令行或端点；允许即授予信任，对于用户拒绝或无应答方能决定的定义，能力库在本进程内不再询问。没有审批应答方时，信任只能来自 `trustProjectMcp`，管理视图以用户审阅过的摘要调用它；摘要已与文件不符时以 `capability-library/stale-project-mcp` 拒绝。

已信任的服务器在项目有存活 Agent 且其能力集合包含它时，以其名称注册到 MCP 管理器；在项目最后一个 Agent 结束 `projectMcpIdleMs` 之后、其授权被撤销时或其定义变化时注销。项目之外会话的 Agent 永远看不到其工具：在服务器注册之前，它们的限制就已拒绝该服务器的命名空间。名称被全局服务器或其他项目正在运行的服务器占用的服务器不会启动，并列出其 `conflict`。在 `list` 中，项目服务器以 `scope: 'project'` 出现，并遵循与其他 MCP 服务器相同的各层。文件不是 JSON、不符合该格式或包含无效服务器名时，`list` 与 `projectMcp` 以 `capability-library/invalid-project-mcp` 拒绝并指出该文件，项目的服务器一个也不启动。

`importProjectMcp` 把项目的 Claude Code `.mcp.json` 中的服务器复制到 `.dsh/mcp.json`：`stdio` 与 `http` 服务器会被转换，而 `sse` 服务器、使用环境变量展开的值以及 `.dsh/mcp.json` 已定义的名称会连同原因被跳过。导入的服务器初始为未信任。

### 服务 API

| 方法 | Remote | 作用 |
|---|---|---|
| `list({ workspaceId?, days? })` | 是 | 注册表与能力库自身发现为项目目录报告的每个 Skill、MCP 管理器中的每个服务器，以及仅存储设置中提及的每一项，附带来源、范围、`bundled`、`removable`、`present`、库级开关、各层覆盖、生效状态、调用次数和图标；同时返回项目所在的分组、安装文件夹，以及是否开启自动更新 |
| `setGlobalEnabled({ items, enabled, applyNow? })` | 是 | 设置多个项的库级开关；已配置的 MCP 服务器通过其管理器条目设置 |
| `setProjectOverride({ workspaceId, items, value, layer, applyNow? })` | 是 | 在一个项目的 `private` 或 `shared` 层中为多个项写入 `on`、`off` 或 `inherit` |
| `layers()` | 是 | 已保存的[分组层和项目私有层](#group-layers)及其版本 |
| `saveLayers({ expectedRevision, groups?, workspaces? })` | 是 | 一次替换多个分组和 Workspace 的层，或者一项也不写入 |
| `setSkillSwitch({ names, change, workspaceId?, directories?, applyNow? })` | 是 | 设置库级、私有或共享开关，返回已修改的名称、跳过的名称和原因 |
| `removeSkills({ names, workspaceId?, directories? })` | 是 | 回收可移除的 Skill 目录并按名称报告失败原因 |
| `listSkillTrash({ workspaceId? })` | 是 | 列出用户和所选项目中回收的 Skill、原目录和回收时间 |
| `restoreSkills({ ids, workspaceId? })` | 是 | 恢复所选记录，不覆盖已有目录或同名 Skill |
| `callCounts({ days? })` | 是 | 最近 `days` 个 UTC 日（含今天）每项的调用次数；默认 7 |
| `usage()` | 是 | 每项在最近 24 小时每小时、最多 30 天每天的调用次数，以及已知 30 天且从未被调用的已启用服务器 |
| `configuredMcp()` | 是 | 已配置的 MCP 服务器及其隐去密钥的条目、`enabled`、`inherited`、`removable` 和设置 revision |
| `saveMcpServer({ draft, revision, mode })` | 是 | 按表单草稿添加或编辑一个已配置的服务器，并把其密钥保存到凭据服务 |
| `removeMcpServer({ name, revision })`、`removeMcpServers({ names, revision })` | 是 | 删除用户设置所定义的已配置服务器，并释放其凭据 |
| `readMcpConfig({ text })`、`importMcpConfig({ text, names, revision })` | 是 | 读取粘贴文本所定义的服务器；添加其中指定的服务器 |
| `agentMcp()`、`importAgentMcp({ servers, revision })` | 是 | 列出并复制本机其他 Agent 的 MCP 服务器 |
| `mcpTools({ server })`、`setMcpTools({ server, tools, enabled })` | 是 | 列出一个服务器的工具；为新会话开关单个工具 |
| `signInMcpServer({ name })` | 是 | 启动一个服务器的浏览器登录并返回其页面 |
| `setItemIcon({ kind, name, image })` | 是 | 设置某一项的图片，或以 `null` 恢复默认 |
| `probeSkills({ address, workspaceId? })`、`checkProbe({ id, paths })` | 是 | [读取来源中的 Skill](#installing-skills)；检查所选 Skill 的文件 |
| `installSkills({ id, paths, target, workspaceId?, replace? })` | 是 | 把已读取来源中的 Skill 复制到 Skill 文件夹；按名称报告失败 |
| `createSkill({ name, description, instructions, target, workspaceId? })` | 是 | 写入新的 Skill 文件夹 |
| `skillDetail({ name, workspaceId?, directories? })` | 是 | 一个已列出 Skill 的正文、文件和检查结果 |
| `agentSkills()` | 是 | 本机其他 Agent 的 Skill，作为 `installSkills` 可接受的来源 |
| `discoverSkills({ query })`、`skillSummaries({ ids })`、`discoverMcp({ query })` | 是 | 搜索[目录](#catalogs)；查询为空时列出热门条目 |
| `checkSkillUpdates({ names?, workspaceId?, directories? })` | 是 | 指定的或全部已安装 Skill 的[更新状态](#skill-updates-from-git)，以及其仓库新增的 Skill |
| `updateSkills({ names, workspaceId?, directories?, replaceEdited? })` | 是 | 更新有可用更新的副本和干净检出；返回已更新的名称以及其余名称及其状态 |
| `setSkillAutoUpdate({ enabled })` | 是 | 开关自动更新；开启时立即更新一次 |
| `projectMcp({ workspaceId })` | 是 | 项目 `.dsh/mcp.json` 中的服务器及其定义、摘要、信任、运行状态和冲突，以及导入可加入的 `.mcp.json` 名称 |
| `trustProjectMcp({ workspaceId, servers })` | 是 | 按用户审阅过的摘要信任每个指定服务器，然后启动项目会话可用的服务器 |
| `revokeProjectMcp({ workspaceId, names })` | 是 | 撤销信任并停止这些服务器 |
| `importProjectMcp({ workspaceId, names? })` | 是 | 把服务器从 `.mcp.json` 复制到 `.dsh/mcp.json`；返回已导入和已跳过的名称及原因 |
| `effective(session)` | 否 | 会话的固定集合；`enabled({ kind, name })` 逐项作答 |
| `registerSessionLayer(provider)` | 否 | 添加会话层提供者；返回其释放函数 |
| `refreshSession(session, notify, stillWanted?)` | 否 | 重新计算一个会话已固定的集合，并通知其模型指定条目中发生变化的项；新的集合算好时 `stillWanted` 返回 `false` 则保留原来的集合 |
| `previewSession(request)` | 否 | 列出每个条目在一个假设的会话中的状态、决定它的层和被覆盖的层 |
| `registerLayerOrder(read)`、`refreshLayers()` | 否 | 提供分组层的位置并返回释放函数；重新读取它和分组 |

来源按出处对项分组：复制的 Skill 报告安装它的仓库；其他 Skill 目录报告其所在的 `node_modules` 包，否则报告其所在仓库及 `origin` 远程 URL，否则报告该目录；MCP 服务器报告 `npx`、`pnpx`、`bunx`、`pnpm dlx` 或 `npm exec` 启动器运行的 npm 包，否则报告其可执行文件，或其端点 URL 的 origin。无效名称以 `capability-library/invalid-name` 拒绝，未知 Workspace 以 `capability-library/unknown-workspace` 拒绝，超出 1 到 `usageRetentionDays` 的天数以 `capability-library/invalid-days` 拒绝，均发生在任何写入之前。

### 调用次数

一次调用是指一次执行指定了 Skill 的 `skill` 工具，或执行已知 MCP 服务器命名空间中的工具；工具归属于匹配的最长 `serverName`。次数按 UTC 日保存在 DSH 主目录中，最近一天另按小时保存，从不发送到任何地方。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 服务：层的读写、会话集合、Agent 限制、变更通知和调用计数 |
| [`src/layers.ts`](src/layers.ts) | 从已保存的各层和会话层得出每一项的结果 |
| [`src/types.ts`](src/types.ts) | 与 Client 程序共享的请求、视图和错误词汇 |
| [`src/spec.ts`](src/spec.ts) | 存储域与共享文件的 schema |
| [`src/shared-layer.ts`](src/shared-layer.ts) | 项目根目录查找与共享文件的原子写入 |
| [`src/sources.ts`](src/sources.ts) | Skill 目录和 MCP 条目的来源推导 |
| [`src/project-mcp.ts`](src/project-mcp.ts) | `.dsh/mcp.json` 读取、定义摘要、`.mcp.json` 转换以及项目服务器的管理器条目 |
| [`src/configured-mcp.ts`](src/configured-mcp.ts) | 通过设置服务和凭据服务读取、保存和删除 MCP 管理器中已配置的服务器 |
| [`src/mcp-endpoint.ts`](src/mcp-endpoint.ts) | 比较 MCP 条目运行或访问的目标，并在显示的行中隐去密钥 |
| [`src/agent-mcp.ts`](src/agent-mcp.ts) | 从其他 Agent 的文件和粘贴文本读取 MCP 服务器 |
| [`src/agent-skills.ts`](src/agent-skills.ts) | 在其他 Agent 的用户文件夹中查找 Skill |
| [`src/mcp-catalog.ts`](src/mcp-catalog.ts)、[`src/mcp-launch.ts`](src/mcp-launch.ts) | 随包发布的和注册表中的 MCP 服务器，以及启动各个包的命令 |
| [`src/skill-catalog.ts`](src/skill-catalog.ts) | skills.sh 的列表、搜索和描述及其缓存 |
| [`src/skill-address.ts`](src/skill-address.ts)、[`src/skill-repository.ts`](src/skill-repository.ts) | 解析地址；获取一个提交并查找其中的 Skill |
| [`src/skill-installer.ts`](src/skill-installer.ts) | 来源读取、安装记录和已复制 Skill 的更新 |
| [`src/skill-files.ts`](src/skill-files.ts)、[`src/skill-check.ts`](src/skill-check.ts) | 列出 Skill 的文件并计算摘要；找出值得阅读的行 |
| [`src/skill-lock.ts`](src/skill-lock.ts) | 读取 `skills` 命令行工具的锁文件 |
| [`src/usage.ts`](src/usage.ts) | 调用次数的小时与日序列 |
| [`src/skill-updates.ts`](src/skill-updates.ts) | Skill 检出的 git 更新检查与快进更新 |
| [`src/skill-management.ts`](src/skill-management.ts) | 解析选中的 Skill 来源并检查其目录是否包含其他 Skill |
| [`src/skill-trash.ts`](src/skill-trash.ts) | 移动独立 Skill 目录并按记录标识恢复 |
| [`src/locales.ts`](src/locales.ts) | 项目 MCP 信任询问的本地化文本 |

### 能力库的 Skill 发现

Skill 注册表存在时，能力库注册私有的 `FileSystemSkillProvider`。管理列表先把按优先级排序的候选项与注册表的全局快照合并，再按名称去重。操作文件前重新扫描，不依赖注册表缓存。

### 写入与会话集合

层写入在一条串行队列上运行，因此对共享文件或域记录的读改写不会与其他写入交错。共享文件先写入临时同级文件再重命名。每个会话的集合是首次使用时对各层的拷贝，保留到该会话最后一个 Agent 被释放；`applyNow` 写入会重新计算匹配的活动会话集合，只记录答案发生变化的请求项，并替换每个 Agent 的限制作用域。限制使用工具服务的 `denyPrefixes`，因此无需枚举即可覆盖服务器之后的工具。

### 项目服务器生命周期

项目服务器的协调在独立的串行队列上运行。每一轮重新读取项目的文件、各层、授权和存活会话的集合；它注销不再需要的服务器，并在注册某个服务器之前记录其名称并刷新每个 Agent 的限制，使其他项目的 Agent 在该服务器出现第一个工具之前就拒绝该名称。Agent 创建、空闲期结束、信任写入、MCP 覆盖写入，以及分组或层的次序改变，都会启动一轮协调。信任询问在步骤被接纳后从 `agent/pre-step` 发出，其审批审计事件写入该会话的日志。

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

### 项目 MCP 服务器工具

#### 模型看到什么

已信任项目服务器的工具会像任何管理器服务器的工具一样到达项目会话的 Agent，包括通过[自动工具搜索](../../mcp/mcp-client/README.zh.md#automatic-tool-search)；其他会话的 Agent 永远看不到它们。信任询问通过审批服务发给用户，不属于模型上下文。

#### Token 影响

已启动的服务器会增加其工具声明或目录行；未信任的服务器不增加任何内容。

#### KV Cache 影响

会话中途启动或停止的服务器会改变工具列表，或追加工具搜索的变化报告，与任何 MCP 服务器相同。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **被隐藏的 MCP 服务器保持连接** — 项目覆盖 `off` 以及注册服务器的能力库自有开关按 Agent 隐藏工具；只有已配置服务器的库级开关会停止其连接。
- **为已配置服务器存储的开关被忽略** — 本版本较早的构建把每个 MCP 开关都存放在 DSH 主目录；对已配置的服务器，管理器条目的 `enabled` 取代该值，该服务器的下一次写入会删除它。
- **服务器名称之间的前缀歧义** — 排除服务器 `a` 也会隐藏名称以 `a__` 开头的已启用服务器的工具。
- **重启后重新计算集合** — 恢复的会话在下次启动时从当时的各层取得集合；若其 Skill 发生变化，skill 目录随后会追加替换目录。
- **不统计用户 `/name` 调用** — 只有工具执行计入调用次数。
- **项目 MCP 文件被重新读取而非监视** — 对 `.dsh/mcp.json` 的编辑在项目的下一次 Agent 创建、信任写入或覆盖写入时生效。
- **每个名称只运行一个服务器** — 两个项目都定义同名服务器时不能同时运行它；第二个项目列出 `conflict: 'project'`，直到第一个停止。
- **`saveLayers` 需要批量写入** — 存储后端不能用一次操作写入多条记录时，它以 `batch-unsupported` 拒绝；JSON 和 SQLite 后端都支持。
- **信任按 Workspace 授予** — 同一仓库上的另一个 Workspace 会再次询问。
- **不更新更大检出中的 Skill** — 位于用户所克隆检出的子目录中的 Skill 报告 `not-checkout`；请用 git 更新，或从其仓库安装。
- **Skill 目录没有公开的列表接口** — 热门列表读取自 skills.sh 的页面，页面改版后在读取逻辑更新之前只能使用缓存的列表，或没有列表；搜索使用该站点的接口。
- **单个工具的开关对所有项目生效** — 项目覆盖作用于整个服务器。
- **来源仅限本机** — 位于其他执行主机上的 Skill 报告其提供方，而不是仓库或包。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
