---
description: "在插件页编辑 context-mode 设置，查看或清除它为各工作目录存储的内容。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-context-mode

[English](README.md) | 中文

## 概述

此 Client 插件在插件页绘制 [context-mode Bundle](../context-mode-bundle/README.zh.md) 的设置和状态。设置表单编辑 `context-mode` 行，状态区读取 [`contextMode` Remote](../context-mode/README.zh.md)，列出每个工作目录存储的内容。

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

在插件页启用 Bundle 后打开设置。页面分为用量、项目和行为三部分。

**用量**汇总全部项目近 7 天、30 天、90 天或全部时间的数据，所选时间范围同时作用于下方的项目列表。最醒目的数字是未进入对话的字节数，等于原始大小减去检索指针大小。token 按该字节数除以 4 估算，不是实测的模型用量。调用次数统计处理过的工具结果和显式的 Context Mode 工具调用，自动替换次数另列。将指针移到柱上，或聚焦图表后使用方向键、Home 和 End，可以查看某一天的数据。日期按 UTC 计算。缺失的计数显示为短横线，没有记录的日期会注明，不按零处理。

**项目**的第一行是 `enabledByDefault`，作用于所有未单独设置的项目。每个项目都有开关，拨动后其目录会加入 `projectOverrides`；展开该行后点击**跟随默认**可移除。关闭项目会停止新增索引和自动替换，不删除已有数据。项目按所选时间范围内未进入对话的字节数排序。有调用但未节省字节时，项目行显示调用次数。请求失败后，项目行标明故障，后续请求成功后显示“已恢复”。展开可查看本次运行的失败次数和最近一次成功时间，两项均不受所选时间范围影响。已注册但既无用量也无故障记录的项目折叠在列表末尾，项目超过五个时会出现筛选框。展开一行可以查看该项目的图表和计数，生成统计与诊断报告，以及清除数据。

**行为**包含 `gate`、`executionTools`、`instructions` 和 `replaceTriggerBytes`（不小于 256 的整数）。有待保存的更改时会出现带**保存**和**放弃**的保存条。点击**保存**会一起提交所有更改，Host 随后使用保存的配置重启插件。

清除数据需要确认，之后会永久清除该项目的当前索引、已存储输出和统计记录。没有独立索引或无法确认索引归属时，清除按钮不可用。旧版只读记录计入全部时间的字节数和替换次数，不计入较短的时间范围、图表和当前索引计数。清除会保留这些记录。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者细节 — 点击展开</summary>

`plugins.bundle.config` 入口通过 `ctx.configForms` 使用同一份 `context-mode` 表单。页面打开、手动刷新和清除成功后都会读取状态。刷新失败时保留之前的数据并注明是旧数据；只有首次读取失败才没有数据可显示。所有合计和柱形都由 `src/client/usage.ts` 从每日记录计算，因此同一时间范围内的总数、项目行和图表一致。同一时间只展开一个项目，收起时会关闭其报告和清除确认，保留尚未保存的设置。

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

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者细节 — 点击展开</summary>

`tests/mount.client.spec.ts` 覆盖注册和 Remote 调用。`tests/status.client.spec.tsx` 使用共享表单模型渲染设置页。

</details>
