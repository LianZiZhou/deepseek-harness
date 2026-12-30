---
description: "来自 models.dev 的 Host 模型目录：厂商、系列、版本、模型层级，路由查找，以及存放在 DSH home 下的每日条件刷新。"
kind: "package-reference"
---

# @deepseek-ai/dsh-model-catalog-models-dev

[English](README.md) | 中文

## 概述

本服务在 Host 上保存公开 [models.dev](https://models.dev) 模型列表的精简副本，并回答两个问题：有哪些规范模型（按厂商、系列、版本、模型分组），以及 Session 的提供方路由与模型 id 对应目录中的哪个模型。它随包附带一份离线副本，每天以 `If-None-Match` 条件请求下载一次 `https://models.dev/api.json`，并把精简结果存放在 DSH home 下。提示词模板匹配与模板编辑器使用它；服务本身不向模型请求添加任何内容。

## 目录

- [使用本包](#use-this-package)
- [服务 API](#service-api)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

基础 bundle 以 `model-catalog` 行挂载本服务并关闭下载，Web 与 Desktop bundle（`dsh-web-app`）打开下载。其他组合挂载 `@deepseek-ai/dsh-model-catalog-models-dev` 即可；它不注入其他服务。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 是否进行任何下载。`false` 时使用已存储或随包副本，不安排定时刷新，并拒绝 `refresh`。 |
| `url` | `https://models.dev/api.json` | models.dev 文档 URL。从其他 URL 下载的已存储副本会被忽略。 |
| `refreshIntervalMs` | `86400000` | 定时刷新的间隔，从最近一次确认与最近一次尝试中较晚者起算；`0` 关闭定时刷新，`refresh` 仍可用。 |
| `fetchTimeoutMs` | `60000` | 单次下载（含响应体）的截止时间。 |
| `maxBytes` | `67108864` | 接受的解码后文档最大字节数。 |
| `dshHome` | `$DSH_HOME`，其次 `~/.dsh` | 存放副本的 Harness home，路径为 `cache/model-catalog-models-dev/index.json`。 |

要让部署保持离线，在某个 patch 层中为 `model-catalog` 行设置 `enabled: false`。

### 网络访问与存储的数据

`enabled: true` 时，若当前副本早于 `refreshIntervalMs`，Host 在启动时向配置的 URL 发送一次 HTTPS `GET`，之后每个间隔一次，每次调用 `refresh` 也会发送。请求只携带 `Accept`，持有已下载副本时还携带 `If-None-Match`；不携带任何用户、Session 或模型选择数据。请求遵循 [`dsh-http-proxy`](../../util/http-proxy/README.zh.md) 的进程代理策略。存储文件包含模型 id、名称、系列、发布日期、规范 id，可供 agent 使用的规范模型的上下文窗口、输出上限、图片输入与推理强度，仅限插件[要求保留](#service-api)的提供方的完整模型列表，以及响应的实体标签和两个时间戳；删除后由下一次下载重建。models.dev 数据以 MIT 许可证发布。

<a id="service-api"></a>
## 服务 API

`ctx.modelCatalog` 向 Host 调用方提供全部方法，并通过 Remote 命名空间 `modelCatalog` 提供给浏览器客户端。

| 方法 | 结果 |
|---|---|
| `status()` | `ModelCatalogStatus`：来源 `bundled` 或 `downloaded`、URL、`retrievedAt`、`checkedAt`、规范模型数量、`networkEnabled`、`refreshing`、`nextRefreshAt`，以及在下次成功前保留的最近一次失败 |
| `hierarchy()` | `ModelCatalogHierarchy`：按名称排列的厂商，每个包含嵌套系列和无系列模型；每个系列按版本（从高到低，无版本的模型在最后）列出自身模型，以及多一个 `-` 段的子系列 |
| `lookup(route)` | 包含 `ModelCatalogEntry` 与 `matchedBy` 的 `ModelCatalogMatch`，或 `null` |
| `refresh()` | `ModelCatalogRefreshResult`：`updated` 或 `not-modified`，以及之后的状态；刷新进行中时的调用会加入该次刷新 |

Host 插件还可调用 `keepListings(providers)`：在其 disposer 运行之前，把这些 models.dev 提供方的完整模型列表保留在存储副本中，缺少时立即下载；`listings(provider)` 返回这样一份列表。列表只含接受工具、以文本应答且未弃用的模型。[`dsh-llm-pi-ai`](../llm-pi-ai/README.zh.md#sync-models-with-modelsdev) 为用户选择同步的提供方使用这两个方法。

`enabled` 为 `false` 时 `refresh` 以 `model-catalog/refresh-disabled` 拒绝；网络失败、超时、200 与 304 以外的状态或响应体超过 `maxBytes` 时为 `model-catalog/fetch-failed`；响应体不是 JSON、不是提供方映射或没有任何带规范 id 的模型时为 `model-catalog/invalid-document`。任何失败都不改变当前提供的内容。`model-catalog/updated` 事件在当前内容被一次下载或另一进程存储的更新副本替换后携带新状态；`not-modified` 确认不发出事件。Web 应用会把它转发给浏览器，浏览器通过 `ctx.remote.$on('model-catalog/updated')` 接收。

### 条目与层级

`ModelCatalogEntry` 含 `id`、`name`、`familyPath`，以及可选的 `family`、`version` 和 `releaseDate`。下载副本另有 `parameters`：上下文窗口、输出上限、图片输入与推理强度。规范模型还含 `canonicalId`（品牌类型 `CanonicalModelId`，如 `anthropic/claude-sonnet-5-5`）和 `vendor`，即 `/` 之前的部分。models.dev 未关联规范 id 的模型改含 `provider`，可被查找到，但不出现在层级中。

`familyPath` 列出系列本身及其每个以 `-` 分隔的前缀，外层在前，因此 `claude-haiku` 位于 `claude` 之下。`version` 取名称中括号外的第一个数字，如 `Claude Sonnet 5.5` 中的 `5.5`；否则取 id 中的第一个数字，其后的一到两位数字段作为次版本，如 `claude-haiku-4-5-20251001` 中的 `4.5`。`70B` 之类的参数规模、多位日期以及末尾的 `.0` 段都不算版本。

### 路由查找

`lookup({ provider, model })` 依次尝试：提供方在 models.dev 中的精确条目（`provider-model`）；作为规范 id 的模型 id，或 `<provider>/<model>`（`canonical-id`）；以及规范化后的模型 id（`normalized-id`）。规范化会对 id 做大小写折叠、去掉开头的 `vendor/`、把 `.` 视为 `-`，与 [`dsh-llm-pi-ai`](../llm-pi-ai/README.zh.md) 借用推理能力时的 `normalizedModelId` 规则相同。在规范化候选中，路由提供方自身的规范模型优先，其次是任意规范模型，最后是仅属提供方的模型，平局按 id 的码元顺序决定。本包导出 `normalizedModelId`、`familyPath` 与 `modelVersion`，供比较选择器的使用方调用。

<a id="understand-the-implementation"></a>
## 理解实现

### 精简文档

存储副本与随包副本使用格式 2：`models` 把每个规范 id 映射到名称、系列和发布日期；`providers` 映射每个提供方中无法通过规范化从规范 id 恢复的模型 id，值为规范 id 或该模型自身的记录；`parameters` 按规范 id 保存上限与能力，`listings` 保存插件要求保留的模型列表。models.dev 有厂商自身条目时，规范模型取该条目的记录；否则名称取去掉 `Vendor: ` 前缀和末尾括号限定语后多数条目共有的那个。下载文档中格式错误的模型条目会被略去，并在一条警告中计数。随包副本略去仅属提供方的模型、参数与列表以保持体积小；运行 `pnpm run gen-model-catalog-snapshot` 重新生成。

### 刷新与存储

启动时服务读取存储副本；若它有效、从配置的 URL 下载且不早于随包副本，就使用它，否则使用随包副本。定时刷新先重新读取存储文件，采用另一进程写入的更新副本，仅在内容仍然到期时才下载。下载先替换当前内容，再通过 [`dsh-atomic-write`](../../util/atomic-write/README.zh.md) 写入文件；写入失败会记录日志，本进程继续提供新内容，而重启后读到的是之前的文件。定时刷新失败会记录日志，并在一个间隔后重试。释放时会中止进行中的下载并等待其结束。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 服务、配置、调度与存储副本处理 |
| [`src/catalog.ts`](src/catalog.ts) | 精简、文档校验、版本与系列解析、层级与查找 |
| [`src/download.ts`](src/download.ts) | 一次带条件、有上限的下载 |
| [`src/error.ts`](src/error.ts) | `ModelCatalogError` 及其 Remote 转换 |
| [`src/types.ts`](src/types.ts) | 条目、层级、状态、Remote 失败与事件；仅含类型 |
| [`scripts/gen-snapshot.ts`](scripts/gen-snapshot.ts) | 重新生成 `src/snapshot.generated.ts` |

<a id="model-experience"></a>
## 模型体验

无。目录只回答 Host 与浏览器的查找，不贡献任何提示词、工具或 Session 事件。

#### KV Cache 影响

不会直接失效：本包不贡献请求 token。根据查找结果选择提示词文本的使用方负责该文本的影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **层级只含规范模型** —— 没有 models.dev 规范 id 的模型可通过 `lookup` 解析，但不出现在 `hierarchy` 的任何厂商下。
- **版本为启发式解析** —— 名称或 id 中没有数字，或第一个数字不是版本时，`version` 缺失或错误；models.dev 不记录版本字段。
- **失败后等待一个间隔重试** —— 启动时失败的定时刷新（例如离线）要过一个 `refreshIntervalMs` 才会再次尝试，除非调用 `refresh`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作上下文——点击展开</summary>

2026-12-20 时 models.dev 返回弱实体标签、`Cache-Control: public, max-age=0, must-revalidate`、没有 `Last-Modified`，对匹配的 `If-None-Match` 返回空的 304；完整文档解码后约 7.2 MB，涵盖 330 个提供方。

</details>
