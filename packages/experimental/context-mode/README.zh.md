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

`ctx_execute`、`ctx_batch` 以及带 `url` 的 `ctx_index` 在本机 DSH 沙箱之外运行。Session 的沙箱策略不是 `danger-full-access` 时，每次调用都请求批准，理由中写明沙箱模式。`ctx_upgrade` 不注册，因为版本由 npm 依赖决定。工作目录在其他执行主机上的 Session 不会被拦截，它的 `ctx_*` 调用以 `CONTEXT_MODE_NO_WORKSPACE` 失败。

`status()` 返回上游版本、`storageDir`，以及每个工作目录被替换的结果数及其原始字节数和指针字节数。`report({ directory, kind })` 返回上游 `ctx_stats` 或 `ctx_doctor` 的文本，`purge({ directory })` 删除该目录的存储。状态中没有列出的目录以 `contextMode/unknown-workspace` 拒绝，引擎失败以 `contextMode/unavailable` 拒绝。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者细节 — 点击展开</summary>

Worker 为每个 Session id 和工作目录各保持一个上游实例，所以 `ctx_resume` 和会话日志看到的是 DSH Session id，每个项目也有自己的存储。Worker 收到的环境去掉了 `CLAUDE_PROJECT_DIR`、`CLAUDE_PID` 和 `CLAUDE_CODE_SESSION_ID`，并设置 `CONTEXT_MODE_DATA_DIR` 和 `CTX_REPLACE_TRIGGER_BYTES`。Host 与 Worker 之间的消息在两端都用 zod 校验。

`tools/post-execute` 监听器运行在 spill-policy 之内，所以在溢出之前看到工具自身的文本。只有在之前没有策略改写结果、内容全是文本、且调用是本 Host 上 Agent 的直接调用时，它才替换结果。用户提示经 `agent/pre-step` 送到上游；`compaction/start` 被转发，成功的 `compaction/end` 或 `agent/disposed` 关闭该 Session 的实例，使下一个实例的说明带上恢复状态。

上游的 FTS5 trigram 索引无法在更长的 CJK 连续文本中匹配两个 CJK 字符的查询。`storageDir` 中的 `dsh-context-mode.db`（SQLite，`user_version` 1）保存被替换结果中的每一行 CJK 文本（每行最多 400 个字符）以及各目录的统计。当含 CJK 文本的查询让 `ctx_search` 回答 "No hits" 时，Worker 用这张表做子串匹配来回答。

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

`ctx_execute`、`ctx_batch`、`ctx_index`、`ctx_search`、`ctx_resume`、`ctx_stats`、`ctx_doctor` 和 `ctx_purge`，名称、描述和 JSON schema 来自已安装的上游版本。`executionTools: false` 去掉 `ctx_execute` 和 `ctx_batch`。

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

`tests/context-mode.spec.ts` 在 Worker 中运行真实的上游包：替换与检索、CJK 回退、每个工作目录一个存储、按 DSH Session id 恢复、不提供的工具、沙箱外的批准、系统提示段、Remote 方法，以及卸载。`.github/workflows/fork-context-mode-sync.yml` 在 npm 发布新版本且这些测试通过时更新依赖。

</details>
