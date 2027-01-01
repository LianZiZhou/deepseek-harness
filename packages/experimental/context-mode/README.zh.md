---
description: "在 Worker 中运行已发布的 context-mode 包，把大段工具输出存在本地并按需检索。"
kind: "package-reference"
---

# @deepseek-ai/dsh-context-mode

[English](README.md) | 中文

## 概述

`ctx.contextMode` 通过已发布的 [`context-mode`](https://github.com/mksglu/context-mode) npm 包的 OpenCode 2 插件入口，在 Host 的一个 Worker 线程中不加修改地运行它。`bash`、`pwsh`、`read`、`grep` 或 `web_fetch` 的结果达到 `replaceTriggerBytes` 时，全文在本地存储中建立索引，模型收到一条简短指针，指明取回全文的 `ctx_search` 调用。此包还注册上游的 `ctx_*` 工具，把项目工具选择建议加入系统提示，并提供 [设置视图](../client-ui-context-mode/README.zh.md) 读取的 `contextMode` Remote。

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

[context-mode Bundle](../context-mode-bundle/README.zh.md) 启用这一行，并把 `storageDir` 设在 DSH 主目录下。`tools`（默认全部五个）列出结果会被存储的 DSH 工具。`replaceTriggerBytes`（4096，至少 256）是结果被替换的 UTF-8 字节数下限。`gate`（开）让上游拒绝超过其上限的整文件 `read`，并在 `executionTools` 开启时拒绝会淹没对话的 `bash` 或 `pwsh` 命令；拒绝文本告诉模型改用哪个 `ctx_*` 调用。`executionTools`（开）注册 `ctx_execute` 和 `ctx_batch`。`instructions`（开）加入工具选择建议和会话恢复状态。`timeoutMs`（10000，至少 1000）限制一次引擎操作的时长；超时的结果保持原样。

插件加载后，`enabledByDefault` 默认为 `true`。`projectOverrides` 的每项由绝对路径 `directory` 和开关 `enabled` 组成。子目录继承最近的项目设置，遇到独立注册的工作区则按对应项目判断。关闭项目后停止索引、自动替换输出和注入指令，保留已有数据。

`ctx_execute` 和 `ctx_batch` 使用 macOS 的 `sandbox-exec` 进行只读执行，不能联网。在有对应解释器时，支持前台 Shell、JavaScript、TypeScript 和 Python。不支持的主机会拒绝执行。`executionTimeoutMs`（600,000 毫秒）、`executionGraceMs`（1000 毫秒）和 `executionMaxBytes`（8,388,608 字节）分别限制执行时长、终止等待时间和总输出量。`ctx_execute` 的参数定义把 `timeoutMs` 的上限写为 `executionTimeoutMs`，超出的值按该上限执行。

路径索引支持 macOS 和提供 `/proc/self/fd` 的 Linux。一个目录作为一个来源。选择子目录时也从项目根目录起逐层应用 `.gitignore` 规则；明确指定单个文件时不应用忽略规则。遍历时跳过链接、二进制文件、`.git`、`node_modules`、其他已注册工作区和索引库。输入上限 `executionMaxBytes` 包括标题、分隔符和判定能否收录时读取的文件。

数据同步把项目的索引与 Claude Code、Codex 等程序在 `~/.context-mode` 中共用的数据库合并。默认关闭，由 `syncByDefault` 或 `syncOverrides` 中的项目条目（规则与 `projectOverrides` 相同）开启，且该项目须启用上下文模式。开启后，DSH 记录的提示词、命令、编辑和索引文本可在这些程序中搜索，反之亦然。关闭后不再复制；已复制的文本仍保留在两侧，在 DSH 中清理只删除 DSH 的那一份。新建或恢复的 Agent 收到第一条消息前，DSH 先执行同步，最多等待 `syncWaitMs`（5,000 毫秒）；超时后会话先开始，同步继续进行。同步失败不会阻止会话。`sharedDir` 可更换共享目录，未设置时依次采用 `CONTEXT_MODE_DATA_DIR` 和 `~/.context-mode`。

同步只合并项目当前工作树的记录。一侧重新索引的文件或网址会取代另一侧的旧内容。两侧都改过时保留两份内容，并把该文档列为冲突。`syncConflicts: ask`（默认）由用户在[设置页](../client-ui-context-mode/README.zh.md)选择；`agent` 让模型通过 `ctx_conflicts` 处理。在一侧删除的记录仍保留在另一侧，也不会再复制回来。

`status()` 列出已注册工作区、保存的项目覆盖和历史统计。`updatedAt` 表示最近一次成功记录工具结果的时间（Unix 毫秒），无记录时为零。Worker 请求失败时，`health` 提供插件本次运行的失败请求数、最近失败的时间及类别，以及已有的最近成功时间。工具预检和结果处理是独立请求。只有失败记录的项目不能查看报告或清理索引。[设置页](../client-ui-context-mode/README.zh.md)按项目汇总替换次数、节省的字节和按 UTC 统计的每日用量。`report({ directory, kind })` 查询已有项目的统计或诊断。`purge({ directory })` 清理该项目的当前索引和计数，不删除源文件或旧版数据。未知目录返回 `contextMode/unknown-workspace`。目录身份变化或数据库归属不明确时无法清理。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者细节 — 点击展开</summary>

每个工作目录使用独立的 Worker，`CONTEXT_MODE_DATA_DIR` 固定指向 `storageDir/workspaces` 下的专属目录。Worker 按 DSH 会话标识保存上游实例。关联的 Git 工作树不共用索引。主机和 Worker 双向验证消息。

`tools/post-execute` 监听器运行在 spill-policy 之内，所以在溢出之前看到工具自身的文本。只有在之前没有策略改写结果、内容全是文本、且 Agent 和工具都在本机时，它才替换结果。`run_code` 保留完整对象，直接对该对象调用 `inspect` 时显示搜索指针。子调用不受直接调用的门禁限制。在 `agent/pre-step` 中，Worker 等待上游完成可缓存的会话初始化，再把用户提示交给后台写入；`compaction/start` 被转发，成功的 `compaction/end` 或 `agent/disposed` 关闭该 Session 的实例，使下一个实例的说明带上恢复状态。

`storageDir` 下的 `dsh-context-mode.db`（SQLite `user_version` 2）保存目录身份、每日统计和中日韩文检索数据。macOS 重新挂载卷时可能改变设备号。只有目录、Git 标记（若有）和已绑定数据库的路径及文件标识（inode 和出生时间）匹配，新旧设备号一一对应且工作树归属通过验证，才能重新绑定。上游未命中时，Worker 在已替换结果的保存行中查找子串。[升级说明](../../../docs/upgrade-guide/v0.3.0-rc.4/context-mode-workspaces/guide.zh.md)列出仍可查看的旧版累计数据。

同步在独立的 Worker 中运行，耗时较长的合并不会延迟工具调用。它用短事务复制记录及其文本分块、三元组行、行单元和行号区间；数据库的表结构版本与 `SYNC_SCHEMA_VERSION` 不同时拒绝处理。`storageDir` 下的 `dsh-context-mode-sync.db` 记录两侧都有过的条目、每个文档最近一次的共同内容、冲突和已处理的提示。任一数据库重建后，这份历史作废并重新完整合并。`ctx_index` 把单个文件存为以工作树相对路径命名的文档，与上游一致，因此同一文件在两侧可以对应。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

[上游 context-mode 文档](https://github.com/mksglu/context-mode#readme)

-----

<a id="model-experience"></a>
## 模型体验

### 被替换的工具结果

#### 模型看到的内容

满足替换条件的文本达到 `replaceTriggerBytes` 时，模型收到包含字节数和 `ctx_search` 调用的指针。对于上游默认保留的短结果，Worker 主动索引并使用确认后的来源编号。错误、指定范围的读取、未达阈值的结果及带图片的结果保持原样。

#### Token 影响

统计比较工具展示文本与指针的字节数，不代表计费用量。程序可能只读取部分字段，并不展示原文。

#### KV Cache 影响

只追加；指针就是记录在日志中的工具结果，之后的请求原样重复它。

### 上游工具

#### 模型看到的内容

`ctx_*` 默认操作当前本地项目。`workspace` 可指定已注册的工作区标识或绝对根目录，也可通过 `ctx_index.path` 或 `ctx_execute.file` 确定文件所属项目。当前工作区和同组工作区免跨项目审批，即使协作开关关闭也适用。访问组外工作区需逐次批准，审批不可用时拒绝执行。`ctx_purge` 只作用于当前项目。会话受限时，网址索引保留独立的联网审批。

#### Token 影响

Bundle 开启时每个请求固定；大小随上游版本变化。

#### KV Cache 影响

前缀稳定；上游版本变化或 `executionTools` 变化会改变工具列表。

### 冲突处理

#### 模型看到的内容

仅在 `syncConflicts: agent` 时，`ctx_conflicts` 工具列出两侧都改过的文档，每一侧从首个不同处开始显示，并接受要保留的一侧。会话开始前的同步留下冲突时，`context-mode-conflicts` 段说明冲突数量，要求模型在依赖这些文档的搜索结果前先行处理。

#### Token 影响

每个请求多一个工具定义，有冲突时多一句提示；每次最多列出十个冲突，每个包含两段各 2,000 字符的摘录。

#### KV Cache 影响

前缀稳定；冲突数只在创建 Agent 时读取一次，更改处理方式会改变工具列表。

### 上游说明

#### 模型看到的内容

位于 `MCP_SERVERS` 位置的 `context-mode` 系统提示段建议用 `ctx_search` 查找已索引的结果，支持本地执行时建议用 `ctx_batch` 和 `ctx_execute` 处理大型输出，并保留压缩后的会话恢复状态。`instructions: false`、Session 在其他执行主机上或引擎失败时，没有这一段。

#### Token 影响

每个 Session 和目录固定；压缩之后按恢复状态增长。

#### KV Cache 影响

前缀稳定；文本每个 Session 和目录读取一次，压缩、上游版本变化或清除该目录之后重新读取。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 上游采用 Elastic License 2.0，禁止将其作为托管服务提供。上游的 step-finish token 计数没有上报，所以其 `ctx_stats` 的节省只计入它存储的结果。为其他 agent 宿主编写的 `ctx_doctor` 检查可能显示不适用。CJK 回退只覆盖此包替换的结果，不覆盖用 `ctx_index` 或 `ctx_execute` 建立索引的文本。
- DSH 使用上游的 OpenCode 入口，因此其他程序把 DSH 的记录显示为 `opencode`。冲突和共享数据库列表只涉及本机。同步在 Agent 启动时或手动触发时运行，不会持续进行。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者细节 — 点击展开</summary>

`tests/context-mode.spec.ts` 验证项目选择、审批和工具结果。`tests/project-store.spec.ts` 验证工作树隔离和清理。`tests/restricted-runner.spec.ts` 验证进程隔离。`tests/sync-engine.spec.ts` 合并两个真实数据库，`tests/sync-service.spec.ts` 验证开关、冲突、提示和删除。`.github/workflows/fork-context-mode-sync.yml` 检查上游版本。

</details>
