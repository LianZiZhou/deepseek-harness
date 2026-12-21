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

在插件页启用 Bundle 后打开设置。未单独设置的项目使用 `enabledByDefault`，初始值为开启。按目录搜索并选择项目后，可选**开启**、**关闭**或**跟随全局**。选择**跟随全局**只会从 `projectOverrides` 移除该目录。已注册但尚未使用的项目也可设置。关闭项目会停止新增索引和自动替换，不删除已有数据。

点击**保存**会一起提交所有待保存的项目设置和全局设置，包括 `gate`、`executionTools`、`instructions` 和 `replaceTriggerBytes`（不小于 256 的整数）。Host 随后使用保存的配置重启插件。

**全部项目**和单项目都显示累计用量。调用次数统计处理过的工具结果和显式的 Context Mode 工具调用，自动替换次数另计。未进入对话的字节数等于原始大小减去指针大小，比例以汇总后的原始大小为分母。节省的 token 按未进入对话的字节数除以 4 估算，不是实测的模型用量。趋势图按 UTC 日期显示近 30 天、近 90 天或全部记录。缺失的计数和日期不按零处理。

选择已有存储数据的项目后，可以查看统计、诊断或清理数据。确认目录后会永久清除该项目的当前索引、已存储输出和统计记录。没有独立索引或无法确认索引归属时，清理按钮不可用。旧版只读记录计入累计字节数和替换次数，不计入每日趋势和当前索引计数。清理会保留这些记录。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者细节 — 点击展开</summary>

`plugins.bundle.config` 入口通过 `ctx.configForms` 使用同一份 `context-mode` 表单。页面打开、手动刷新和清理成功后都会读取状态。报告和清理确认绑定到选中的目录。切换项目会关闭报告和清理确认，保留尚未保存的设置。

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
