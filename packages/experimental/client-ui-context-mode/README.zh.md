---
description: "在插件页编辑 context-mode 设置，查看或清除它为各工作目录存储的内容，并与其他程序的 context-mode 数据同步。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-context-mode

[English](README.md) | 中文

## 概述

此 Client 插件在插件页绘制 [context-mode Bundle](../context-mode-bundle/README.zh.md) 的设置和状态。设置表单编辑 `context-mode` 行，状态区读取 [`contextMode` Remote](../context-mode/README.zh.md)，列出每个工作目录存储的内容。数据同步区管理 Claude Code、Codex 等程序存放在 `~/.context-mode` 的数据库，并处理这些程序的记录与 DSH 记录之间的冲突。输入框上方有一行提示，建议为当前目录开启同步，答复后不再出现。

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

在插件页启用 Bundle 后打开设置。页面分为用量、项目、数据同步和行为四部分。

**用量**汇总全部项目近 7 天、30 天、90 天或全部时间的数据，所选时间范围同时作用于下方的项目列表。最醒目的数字是未进入对话的字节数，等于原始大小减去检索指针大小。token 按该字节数除以 4 估算，不是实测的模型用量。调用次数统计处理过的工具结果和显式的 Context Mode 工具调用，自动替换次数另列。将指针移到柱上，或聚焦图表后使用方向键、Home 和 End，可以查看某一天的数据。日期按 UTC 计算。缺失的计数显示为短横线，没有记录的日期会注明，不按零处理。

**项目**的第一行是 `enabledByDefault`，作用于所有未单独设置的项目。每个项目都有开关，拨动后其目录会加入 `projectOverrides`；展开该行后点击**跟随默认**可移除。关闭项目会停止新增索引和自动替换，不删除已有数据。项目按所选时间范围内未进入对话的字节数排序。有调用但未节省字节时，项目行显示调用次数。请求失败后，项目行标明故障，后续请求成功后显示“已恢复”。展开可查看本次运行的失败次数和最近一次成功时间，两项均不受所选时间范围影响。已注册但既无用量也无故障记录的项目折叠在列表末尾，项目超过五个时会出现筛选框。展开一行可以查看该项目的图表和计数，生成统计与诊断报告，以及清除数据。

**数据同步**让一个目录与 `~/.context-mode` 交换记录，Claude Code、Codex 等运行 context-mode 的程序把记录存放在那里。开启同步的目录会把 DSH 的记录写入其中，这些程序可以搜索到，同时接收它们的记录。只交换目录当前工作树的记录，合并规则见[服务](../context-mode/README.zh.md)。`syncByDefault` 作用于所有未单独设置的目录。拨动目录的开关会把它加入 `syncOverrides`，点击**跟随默认**可移除。目录只有在 context-mode 本身开启时才同步，开关的改动在**保存**后生效。Host 在 Agent 收到第一条消息前同步；对已保存为同步的目录，点击**立即同步**可以马上同步。

**共享数据库**列出 `~/.context-mode` 中的每个数据库、它的大小，以及与它同步的 DSH 目录。一个数据库对应整个 Git 仓库，所以可以包含多个工作树。展开一行可以查看计数、最近改动、写入过的程序和工作树，也可以点击**删除数据库**。删除无法撤销，其他程序也会失去这些记录，DSH 中的记录保留。仍有目录与数据库同步，或其他程序正打开它时，不能删除。没有共享数据库的目录折叠在列表下方。

冲突是指一个文件或 URL 的已存储正文在两侧都有改动，其余内容自动合并。`syncConflicts` 为**由我选择**时，目录行显示等待选择的冲突数，点击**处理冲突**可以比较两侧正文。可以逐个或一次全部选择保留 **DSH** 或**共享**的正文，保留的正文会替换另一侧的正文。超过 64 KiB 的正文只比较开头部分，保留时仍保留全文。选择**交给 Agent** 后，模型在下一个 Session 开始时处理冲突。

Session 的本地工作目录启用了上下文模式、没有开启同步，且 `~/.context-mode` 中已有该工作树的记录时，输入框上方会出现一行开启数据同步的提示。点击链接会打开此页，滚动到这个目录并闪烁它所在的行，方便找到同步开关。点击链接或关闭提示都算答复，之后这个目录不再提示。

**行为**包含 `gate`、`executionTools`、`instructions` 和 `replaceTriggerBytes`（不小于 256 的整数）。有待保存的更改时会出现带**保存**和**放弃**的保存条。点击**保存**会一起提交所有更改，Host 随后使用保存的配置重启插件。

清除数据需要确认，之后会永久清除该项目的当前索引、已存储输出和统计记录。没有独立索引或无法确认索引归属时，清除按钮不可用。旧版只读记录计入全部时间的字节数和替换次数，不计入较短的时间范围、图表和当前索引计数。清除会保留这些记录。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者细节 — 点击展开</summary>

`plugins.bundle.config` 入口通过 `ctx.configForms` 使用同一份 `context-mode` 表单。页面打开、手动刷新和清除成功后都会读取状态。刷新失败时保留之前的数据并注明是旧数据；只有首次读取失败才没有数据可显示。所有合计和柱形都由 `src/client/usage.ts` 从每日记录计算，因此同一时间范围内的总数、项目行和图表一致。同一时间只展开一个项目，收起时会关闭其报告和清除确认，保留尚未保存的设置。

数据同步区在页面打开、手动刷新、保存的开关生效，以及同步、选择冲突或删除之后读取 `syncOverview`。刷新失败时保留之前的列表。目录开关把 `syncOverrides` 的草稿放进同一份表单，和其他设置一起保存。**立即同步**、选择冲突和删除会立即调用 Remote，并按已保存的设置执行，所以前两项只对已保存为同步的目录出现。在对话框中把冲突交给 Agent，只修改 `syncConflicts` 的草稿。提示是一个 `conversation.input.dock` 入口，只在 Remote 挂载期间注册。在目录的提示得到答复之前，每次打开对话都会调用 `syncOffer`；插件页无法打开时不显示，点击后通过 `pluginNavigation` 打开 Bundle 的页面。页面随后滚动到这个目录所在的行；即使 Host 还没有把目录和数据库对应起来，这一行也会列在 `syncOffer` 给出的数据库下。读不到列表时，页面滚动到区块标题。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

[context-mode 服务](../context-mode/README.zh.md)

-----

<a id="model-experience"></a>
## 模型体验

无，因为设置表单和统计视图只在浏览器中编辑配置、读取存储，不增加模型输入。

#### KV Cache 影响

无影响；保存的设置只通过重启后的服务进入模型请求。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- `tools` 列表和 `timeoutMs` 没有输入框；它们在 profile 的 `cordis.yml` 中编辑。
- 目录的同步开关只显示它自己的 `syncOverrides` 条目。Host 还会把条目应用到子目录，直到遇到另一个已注册的工作区，页面不显示这一点。
- 不能只把一个目录的冲突交给 Agent；交给 Agent 会修改所有目录的 `syncConflicts`。
- 共享数据库列表没有筛选框。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者细节 — 点击展开</summary>

`tests/mount.client.spec.ts` 覆盖注册和 Remote 调用。`tests/status.client.spec.tsx` 使用共享表单模型渲染设置页。`tests/sync.client.spec.tsx` 渲染数据同步区和冲突对话框，`tests/offer.client.spec.tsx` 渲染提示。

</details>
