---
description: "dsh Web 客户端的内置工作区分组插件：在侧边栏中由用户命名的分组收纳 Workspace 与未分组会话，支持拖动分组、分段搜索和批量管理页面。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-workspace-grouping

[English](README.md) | 中文

## 概述

本插件为侧边栏的 Workspace 浏览器加入由用户命名的分组。一个分组可以包含多个 Workspace，以及不属于任何 Workspace 的 Session。分组保存在插件自身的配置中，因此关闭插件只会隐藏分组，再次开启时会原样恢复。

## 目录

- [使用插件](#use-the-plugin)
- [在设置中管理分组](#manage-groups-in-settings)
- [存储](#storage)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

<a id="use-the-plugin"></a>
## 使用插件

默认 Web 应用以 `ui-workspace-grouping` 行附带本插件并默认开启；可在**插件**中关闭或开启。插件运行时，Workspace 浏览器会把每个分组显示在其他 Workspace 和“未分组”上方，详见 [Workspace 分组](../ui-workspace/README.zh.md#workspace-groups)。把顶层 Workspace 或“未分组”中的 Session 拖到分组上即可加入，把成员拖出所有分组即可移出。Workspace 行菜单提供**移到分组**（列出现有分组和**新建分组**），成员还会多出**移出分组**；“未分组”中的 Session 行菜单提供相同操作。分组行菜单提供**重命名分组**和**删除分组**；删除前会先确认，删除后其成员回到列表中。侧边栏搜索会把匹配的分组、Workspace 和 Session 分别列在各自的标题下。

<a id="manage-groups-in-settings"></a>
## 在设置中管理分组

**插件**中的**工作区分组**页面按侧边栏顺序列出所有分组。可以新建分组，选择多个分组一起上移、下移或删除，也可以在单个分组行上重命名或删除。每次删除都会先确认，Host 拒绝时对话框保持打开并显示原因。展开分组后勾选成员，可以移出、移到其他分组，或清除其 Workspace 或 Session 已不存在的成员。**添加成员**会打开可搜索的 Workspace 与未分组 Session 列表；选择其他分组的成员会把它移过来。

展开分组并打开协作开关，模型就能看到同组其他可用的工作区。协作默认关闭，未设置 `collaboration` 的已有分组也一样。单独加入分组的会话不是工作区，不能通过分组发起委派。打开协作不代表批准任务。

<a id="storage"></a>
## 存储

分组是插件 Host 配置中的 volatile 字段 `groups`，经设置表单写入 profile 的 Cordis patch。插件开关只改变该行的 `disabled` 标志，因此关闭插件后已保存的分组仍然保留。每个分组记录不透明的 `id`、`title`、`workspaceIds`、`sessionIds` 和 `collaboration`。被多个分组列出的成员属于第一个分组，浏览器会在下次写入时去掉之后的重复项。Workspace 或 Session 被删除、归档或加入某个 Workspace 后，成员记录仍会保留；侧边栏会跳过它们，设置页会将其标为已不存在。

<a id="model-experience"></a>
## 模型体验

### 工作区协作

#### 模型看到什么

启用 `collaboration` 后，运行时上下文列出同组其他可用工作区的 ID 和名称。只有当前会话直接发起或接收、且双方工作区仍在该组的委派，才会显示任务标题和状态。列表不含目录路径、其他会话 ID 或消息正文。

#### Token 影响

列表或任务发生变化时，会话日志会记录运行时上下文的更新，包括移除这段内容。关闭协作后，插件不再添加分组详情。

#### KV Cache 影响

列表属于运行时上下文，不改变已缓存的系统提示词。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 在 Workspace 树视图中只有顶层 Workspace 能加入分组；嵌套 Workspace 跟随其上级。单列表视图保持扁平。
- 分组不能嵌套，一个成员同一时间只属于一个分组。
- 连接到同一 Host profile 的所有浏览器共享这些分组；没有按浏览器区分的分组。

### 开发备注

[Host 入口](src/index.ts)声明已保存的配置。[分组操作](src/client/operations.ts)是对列表的纯函数编辑，[分组模型](src/client/model.ts)经设置表单串行写入。[客户端入口](src/client/index.ts)通过 `uiWorkspace.provideGrouping` 注册 provider，并注册右键菜单项、重命名与删除对话框，以及[设置页面](src/client/GroupsPage.tsx)。
