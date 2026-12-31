---
description: "dsh Web 客户端设置中的“聊天框预设”页面，以及它为空白会话填入的开场文字。面向预设新会话聊天框的用户和页面的维护者。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-session-defaults

[English](README.md) | 中文

## 概述

打开 **设置 → 聊天框预设**，选择新会话的聊天框以什么开始：会话模式、权限、模型、推理强度和开场文字。页面画出这个聊天框，点其中的控件就为某一层设置它：全部会话、工作区分组、工作区、供应商或模型。本包还把合并出的开场文字填入空白会话。[`dsh-session-defaults`](../../preset/session-defaults/README.zh.md) 保存各层，并应用其余的值。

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

Web 和桌面端以 `ui-session-defaults` 装配本包。在页面顶部选择要编辑的层，再点下方聊天框里的控件。值旁边的图标表示它来自哪一层：蓝色是正在编辑的层，灰色是其他层，橙色圆点表示这个值盖住了较低层里不同的值。点图标可转到那一层。眼睛按钮只为预览换一个模型。

聊天框下方的列表从最高优先到最低列出各层。拖动一行的手柄，或在手柄上按上、下方向键，可以改变次序；拖动时，聊天框和列表已经显示落在该处的结果。**默认**层的值来自通用设置、会话模式设置和上次使用的模型，可以移动，但不在这里编辑。列表上方的一行提示说明，哪些层让正在编辑的层的值没有用上；其中的按钮把正在编辑的层移到最上面。

点**保存**之前不会写入任何内容。关闭设置后，未保存的改动仍在；重新载入页面后会丢失。在聊天框里需要确认的权限，在这里也要先确认才会成为改动。如果设置已在别处改变，保存会被拒绝，改动保留，点**重新载入**会换成已保存的设置。部署没有设置服务时，页面只能查看。

一层的开场文字接在较低层的文字之后，或者替换它们。浏览器中打开的空白会话，会在空的输入框里得到合并后的文字。用户修改之前，这段文字随各层和所选模型变化。用户改过或删掉的文字不会再回到该会话，重新载入后也一样。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节——点击展开</summary>

Host 一半是空的 `apply`，存在只是为了让本包持有一个 Loader 条目。浏览器一半把 `SessionDefaultsPage` 以顺序 20.5 注册到 `settings.section`，位于会话模式之后，并注册图标和 `settings.sessionDefaults` 词典。

`SessionDefaultsController` 持有已保存的内容和改动，通过 `ctx.remote.sessionDefaults` 读取和保存。[`preview.ts`](src/client/preview.ts) 用 Host 使用的解析函数 `@deepseek-ai/dsh-session-defaults/resolve` 算出所有显示的内容；拖动时，传入的是松手后的次序。名称和选项来自聊天框使用的服务：`ctx.sessionModes`、`ctx.permissionDefaults` 和 `ctx.modelDirectories`。[`fields.ts`](src/client/fields.ts) 和 [`layers.ts`](src/client/layers.ts) 以表的形式列出字段和层。

[`opening-text.ts`](src/client/opening-text.ts) 跟随每个空白会话的 `sessionDefaults` 投影，并初始化它的输入框。放进去的文字和用户不要的文字按会话保存在本地存储的 `dsh.session-defaults.opening-text.<sessionId>` 中，直到会话开始。它向对话登记放进去的文字，所以没有碰过的开场文字不算[用户的草稿](../ui-conversation/README.zh.md#unsent-drafts)。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [session-defaults](../../preset/session-defaults/README.zh.md)——各层如何合并，以及会话何时不再跟随它们。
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
- **不要的文字只记在一个浏览器里**——另一个浏览器或设备可能把删掉的文字再次放进同一个空白会话。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
