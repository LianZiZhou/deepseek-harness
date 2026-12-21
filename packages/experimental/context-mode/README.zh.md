---
description: "在 Worker 中运行已发布的 context-mode 包，把大段工具输出存在本地并按需检索。"
kind: "package-reference"
---

# @deepseek-ai/dsh-context-mode

[English](README.md) | 中文

## 概述

`ctx.contextMode` 通过已发布的 [`context-mode`](https://github.com/mksglu/context-mode) npm 包的 OpenCode 2 插件入口，在 Host 的一个 Worker 线程中不加修改地运行它。`bash`、`pwsh`、`read`、`grep` 或 `web_fetch` 的结果达到 `replaceTriggerBytes` 时，全文在本地存储中建立索引，模型收到一条简短指针，指明取回全文的 `ctx_search` 调用。此包还注册上游的 `ctx_*` 工具，把上游的说明加入系统提示，并提供 [设置视图](../client-ui-context-mode/README.zh.md) 读取的 `contextMode` Remote。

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

[context-mode Bundle](../context-mode-bundle/README.zh.md) 启用这一行，并把 `storageDir` 设在 DSH 主目录下。`tools`（默认全部五个）列出结果会被存储的 DSH 工具。`replaceTriggerBytes`（4096，至少 256）是结果被替换的 UTF-8 字节数下限。`gate`（开）让上游拒绝超过其上限的整文件 `read`，并在 `executionTools` 开启时拒绝会淹没对话的 `bash` 或 `pwsh` 命令；拒绝文本告诉模型改用哪个 `ctx_*` 调用。`executionTools`（开）注册 `ctx_execute` 和 `ctx_batch`。`instructions`（开）加入上游的说明。`timeoutMs`（10000，至少 1000）限制一次引擎操作的时长；超时的结果保持原样。

插件加载后，`enabledByDefault` 默认为 `true`。`projectOverrides` 的每项由绝对路径 `directory` 和开关 `enabled` 组成。子目录继承最近的项目设置，遇到独立注册的工作区则按对应项目判断。关闭项目后停止索引、自动替换输出和注入指令，保留已有数据。

`ctx_execute` 和 `ctx_batch` 使用 macOS 的 `sandbox-exec` 进行只读执行，不能联网。在有对应解释器时，支持前台 Shell、JavaScript、TypeScript 和 Python。不支持的主机会拒绝执行。`executionTimeoutMs`（600,000 毫秒）、`executionGraceMs`（1000 毫秒）和 `executionMaxBytes`（8,388,608 字节）分别限制执行时长、终止等待时间和总输出量。

路径索引支持 macOS 和提供 `/proc/self/fd` 的 Linux。一个目录作为一个来源。选择子目录时也从项目根目录起逐层应用 `.gitignore` 规则；明确指定单个文件时不应用忽略规则。遍历时跳过链接、二进制文件、`.git`、`node_modules`、其他已注册工作区和索引库。输入上限 `executionMaxBytes` 包括标题、分隔符和判定能否收录时读取的文件。

`status()` 列出已注册工作区、保存的项目覆盖和历史统计。`updatedAt: 0` 表示暂无数据。[设置页](../client-ui-context-mode/README.zh.md)按项目汇总替换次数、节省的字节和按 UTC 统计的每日用量。`report({ directory, kind })` 查询已有项目的统计或诊断。`purge({ directory })` 清理该项目的当前索引和计数，不删除源文件或旧版数据。未知目录返回 `contextMode/unknown-workspace`。目录身份变化或数据库归属不明确时无法清理。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者细节 — 点击展开</summary>

每个工作目录使用独立的 Worker，`CONTEXT_MODE_DATA_DIR` 固定指向 `storageDir/workspaces` 下的专属目录。Worker 按 DSH 会话标识保存上游实例。关联的 Git 工作树不共用索引。主机和 Worker 双向验证消息。

`tools/post-execute` 监听器运行在 spill-policy 之内，所以在溢出之前看到工具自身的文本。只有在之前没有策略改写结果、内容全是文本、且调用是本 Host 上 Agent 的直接调用时，它才替换结果。用户提示经 `agent/pre-step` 送到上游；`compaction/start` 被转发，成功的 `compaction/end` 或 `agent/disposed` 关闭该 Session 的实例，使下一个实例的说明带上恢复状态。

`storageDir` 下的 `dsh-context-mode.db`（SQLite `user_version` 2）保存目录身份、每日统计和中日韩文检索数据。上游未命中时，Worker 在已替换结果的保存行中查找子串。[升级说明](../../../docs/upgrade-guide/v0.3.0-rc.4/context-mode-workspaces/guide.zh.md)列出仍可查看的旧版累计数据。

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

被拦截工具达到 `replaceTriggerBytes` 的结果变成上游写的一个文本块：存储的大小、来源标签（`bash: <command>`、`read: <path>`、`grep: <pattern>`、`web_fetch: <url>` 或调用 id），以及取回全文的 `ctx_search` 调用。更小的结果和带图片的结果不变。

#### Token 影响

每个被替换的结果缩减为指针，约 60 个 token，而不是原始文本。

#### KV Cache 影响

只追加；指针就是记录在日志中的工具结果，之后的请求原样重复它。

### 上游工具

#### 模型看到的内容

`ctx_*` 默认操作当前本地项目。`workspace` 可指定已注册的工作区标识或绝对根目录，也可通过 `ctx_index.path` 或 `ctx_execute.file` 确定文件所属项目。当前工作区和同组工作区免跨项目审批，即使协作开关关闭也适用。访问组外工作区需逐次批准，审批不可用时拒绝执行。`ctx_purge` 只作用于当前项目。会话受限时，网址索引保留独立的联网审批。

#### Token 影响

Bundle 开启时每个请求固定；大小随上游版本变化。

#### KV Cache 影响

前缀稳定；上游版本变化或 `executionTools` 变化会改变工具列表。

### 上游说明

#### 模型看到的内容

位于 `MCP_SERVERS` 位置的 `context-mode` 系统提示段，内容是上游 `system` 钩子为该 Session 和工作目录返回的文本：何时优先使用 `ctx_*` 工具，以及压缩之后该 Session 的恢复状态。`instructions: false`、Session 在其他执行主机上、或引擎失败时，没有这一段。

#### Token 影响

每个 Session 和目录固定；压缩之后按恢复状态增长。

#### KV Cache 影响

前缀稳定；文本每个 Session 和目录读取一次，压缩、上游版本变化或清除该目录之后重新读取。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 上游采用 Elastic License 2.0，禁止将其作为托管服务提供。上游的 step-finish token 计数没有上报，所以其 `ctx_stats` 的节省只计入它存储的结果。为其他 agent 宿主编写的 `ctx_doctor` 检查可能显示不适用。CJK 回退只覆盖此包替换的结果，不覆盖用 `ctx_index` 或 `ctx_execute` 建立索引的文本。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者细节 — 点击展开</summary>

`tests/context-mode.spec.ts` 验证项目选择、审批和工具结果。`tests/project-store.spec.ts` 验证工作树隔离和清理。`tests/restricted-runner.spec.ts` 验证进程隔离。`.github/workflows/fork-context-mode-sync.yml` 检查上游版本。

</details>
