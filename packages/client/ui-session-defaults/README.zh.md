---
description: "dsh Web 客户端资源库的“新会话默认”页面、它在设置里的精简版，以及为空白会话填入的开场文字。面向预设新会话的用户和页面的维护者。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-session-defaults

[English](README.md) | 中文

## 概述

打开 **资源库 → 新会话默认**，选择新会话以什么开始：会话模式、权限、模型、推理强度、开场文字、套装、提示词预设、技能和 MCP 服务器。每个值都为某一层设置：全部会话、工作区分组、工作区、供应商或模型。**设置 → 聊天框预设**编辑全部会话这一层。本包还把合并出的开场文字填入空白会话，并为套装和提示词预设的编辑器提供**默认用于**列表和**最终结果**。各层由 [`dsh-session-defaults`](../../preset/session-defaults/README.zh.md) 保存。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

Web 和桌面端以 `ui-session-defaults` 装配本包。在页面顶部选择要编辑的层，再点下方聊天框里的控件。值旁边的图标表示它来自哪一层：蓝色是正在编辑的层，灰色是其他层，橙色圆点表示这个值盖住了较低层里不同的值。点图标可转到那一层。聊天框上方的工作区和眼睛按钮决定在哪里预览，不会保存。

聊天框下方的表格从最高优先到最低列出各层，每一种值占一列。短横表示这一层不能设这个值，带删除线的值被另一层盖住，套装图标标出由这一层的套装提供的内容。点一层可编辑它。拖动一行的手柄，或在手柄上按上、下方向键，可以改变次序；拖动时，整个页面已经显示落在该处的结果。**默认**层的值来自通用设置、会话模式设置和上次使用的模型，可以移动，但不在这里编辑。表格上方的一行提示说明，哪些层让正在编辑的层的值没有用上；其中的按钮把正在编辑的层移到最上面。

底部几行按运行的次序列出提示词预设；编辑分组或工作区时，还列出它的技能和 MCP 服务器。点一个技能或服务器，可为这一层打开或关闭它；点它的 × 恢复沿用其他层。每一项上的图标写明由哪一层或哪个套装决定。还没有信任、或者名称已被占用的项目 MCP 服务器不能在这里打开，提示里写有原因。

点**保存**之前不会写入任何内容。离开页面或关闭设置后，未保存的改动仍在，浏览器重新载入页面后会丢失；资源库页面和设置页面共用这些改动。技能和 MCP 服务器的开关在其他值之后保存，所以可能单独失败：页面会写明，并把它们留作未保存的改动。在聊天框里需要确认的权限，在这里也要先确认才会成为改动。如果内容已在别处改变，保存会被拒绝，改动保留，点**重新载入**会换成已保存的内容。部署没有设置服务时，页面只能查看。

没有安装保存套装、提示词预设，或者技能和 MCP 服务器的插件时，页面不显示相应的部分。没有安装资源库时，**设置 → 聊天框预设**显示完整的编辑器。

一层的开场文字接在较低层的文字之后，或者替换它们。某一层使用的套装也会提供值，图标会写明套装和层。

浏览器中打开的空白会话，会在空的输入框里得到合并后的文字。用户修改之前，这段文字随各层和所选模型变化。用户改过或删掉的文字不会再回到该会话，重新载入后也一样。

### 套装或提示词预设的默认位置

资源库中[套装](../ui-agent-preset/README.zh.md#scenario-kits)和[提示词预设](../ui-prompt-preset/README.zh.md)的编辑器显示**默认用于**，列出哪些层的新会话会使用它。每一层只有一个套装，所以添加已使用其他套装的层时，会写明保存后替换掉哪一个。一层可以有多个提示词预设，层的菜单决定它们接在较低层的预设之后，还是替换它们。多于十层的菜单可以按层、供应商或模型搜索。套装和提示词预设的列表在每一行显示使用它的层。

**最终结果**显示各层、套装和提示词预设全部应用之后，新会话得到什么，包括未保存的改动：聊天框、提示词预设、技能和 MCP 服务器，以及决定每一项的层。换一个工作区或模型可查看那里的结果。跳过或没有用上的值会连同原因列出。

### 在其他插件中使用共享部件

`ctx.defaultTargets` 编辑使用某一项的各层。`edit(kind, id)` 返回一个编辑器，它的 `store` 持有草稿；`change` 修改草稿，`revert` 重新读取，`save(id)` 写入并返回是否成功，`close` 释放编辑器。尚未保存的内容省略 `id`，保存时把新 id 传给 `save`。`forget({ kind, id })` 在删除之前把它从所有层中去掉，成功时返回 `undefined`。这个服务是可选的，请用 `ctx.get('defaultTargets')` 读取。

| 工厂插槽 | 显示 | 属性 |
|---|---|---|
| `sessionDefaults.targets` | **默认用于** | `targets`、`disabled`、`onChange`、`onReload`，以及可以去掉部署默认值时的 `builtin` |
| `sessionDefaults.result` | **最终结果** | `draft`（`kind`、`id`、`document`）和 `targets` |
| `sessionDefaults.usedBy` | 已保存的层中，哪些使用列表这一行的内容 | `item`（`kind`、`id`） |
| `sessionDefaults.kitComposer` | 编辑套装的模式、权限、模型、推理强度和开场文字的聊天框 | `values`、`inherited`、`disabled`、`onChange` |

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

Host 一半是空的 `apply`，存在只是为了让本包持有一个 Loader 条目。浏览器一半把 `LibraryDefaultsPage` 以 `session-defaults` 注册到 `library.page`，把 `SessionDefaultsPage` 以顺序 20.5 注册到 `settings.section`，位于会话模式之后。设置页面通过 `ctx.libraryPages` 打开资源库页面；那个页面没有注册时，设置页面显示完整的编辑器。

`SessionDefaultsController` 持有已保存的内容和改动，通过 `ctx.remote.sessionDefaults` 读取和保存。[`preview.ts`](src/client/preview.ts) 用 Host 使用的解析函数 `@deepseek-ai/dsh-session-defaults/resolve` 算出所有显示的内容；拖动时，传入的是松手后的次序。名称和选项来自聊天框使用的服务：`ctx.sessionModes`、`ctx.permissionDefaults` 和 `ctx.modelDirectories`。[`fields.ts`](src/client/fields.ts) 和 [`layers.ts`](src/client/layers.ts) 以表的形式列出字段和层。

[`capability-store.ts`](src/client/capability-store.ts) 持有技能和 MCP 服务器开关的改动，它们有自己的修订号，通过 `ctx.remote.capabilityLibrary.saveLayers` 写入。[`editor-store.ts`](src/client/editor-store.ts) 持有正在编辑的层和预览的位置，所以离开页面后两者仍在。会话得到哪些提示词预设、技能和 MCP 服务器，由 Host 的 `sessionDefaults.preview` 对全部未保存改动的答复决定，浏览器不自行判断。

[`targets-store.ts`](src/client/targets-store.ts) 在同一个控制器上实现 `ctx.defaultTargets`。**最终结果**显示 Host 的 `sessionDefaults.preview` 对草稿和各层改动给出的结果；浏览器不自行合并套装或提示词预设。修改有防抖，只显示最新的结果；设置、套装、提示词预设或连接改变时会重新请求。

[`opening-text.ts`](src/client/opening-text.ts) 跟随每个空白会话的 `sessionDefaults` 投影，并初始化它的输入框。放进去的文字和用户不要的文字按会话保存在本地存储的 `dsh.session-defaults.opening-text.<sessionId>` 中，直到会话开始。它向对话登记放进去的文字，所以没有碰过的开场文字不算[用户的草稿](../ui-conversation/README.zh.md#unsent-drafts)。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [session-defaults](../../preset/session-defaults/README.zh.md)——各层如何合并，以及会话何时不再跟随它们。
- [ui-plugin-manager](../ui-plugin-manager/README.zh.md)——资源库、它的 `library.page` 槽和 `ctx.libraryPages`。
- [ui-settings](../ui-settings/README.zh.md)——设置外壳和 `settings.section` 槽。
- [ui-conversation](../ui-conversation/README.zh.md)——接收开场文字的聊天框及其草稿。

-----

<a id="model-experience"></a>
## 模型体验

间接地，通过 session-defaults 插件，它应用保存的模式、权限、模型和推理强度；开场文字只作为用户发送的消息的一部分到达模型。

#### KV Cache 影响

没有影响。本页面不改变已经开始的会话。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **开场文字需要打开的浏览器页面**——通过其他客户端或命令行创建的会话没有开场文字。
- **正在取消的部署默认预设仍计入最终结果**——保存之后才会从结果中去掉。
- **不要的文字只记在一个浏览器里**——另一个浏览器或设备可能把删掉的文字再次放进同一个空白会话。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
