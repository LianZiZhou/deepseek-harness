---
description: "Built-in Workspace grouping plugin for the dsh web client: user-named sidebar groups of Workspaces and Ungrouped Sessions, drag to group, sectioned search, and a batch-management page."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-workspace-grouping

English | [中文](README.zh.md)

## Summary

This plugin adds user-named groups to the sidebar Workspace browser. A group holds Workspaces and Sessions outside every Workspace. Groups are stored in the plugin's own configuration, so turning the plugin off hides them and turning it on again restores them unchanged.

## Table of Contents

- [Use the plugin](#use-the-plugin)
- [Manage groups in settings](#manage-groups-in-settings)
- [Storage](#storage)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-the-plugin"></a>
## Use the plugin

The default Web app ships the plugin turned on as the `ui-workspace-grouping` row; turn it off or on from **Plugins**. While it runs, the Workspace browser shows each group above the other Workspaces and Ungrouped, as described in [Workspace groups](../ui-workspace/README.md#workspace-groups). Drag a top-level Workspace or an Ungrouped Session onto a group to add it, and drag a member out of every group to remove it. A Workspace row menu offers **Move to group** with the existing groups and **New group**, plus **Remove from group** for a member; an Ungrouped Session row menu offers the same. A group row menu offers **Rename group** and **Delete group**; deletion asks for confirmation first and returns the members to the list. Sidebar search lists matching groups, Workspaces, and Sessions under separate headings.

<a id="manage-groups-in-settings"></a>
## Manage groups in settings

The plugin's **Workspace grouping** page under **Plugins** lists every group in sidebar order. Create a group, select several groups to move them up or down or delete them together, and rename or delete one group from its row. Every deletion asks for confirmation first, and the dialog stays open with the reason when the Host refuses it. Expand a group to check members, then remove them, move them to another group, or clear members whose Workspace or Session no longer exists. **Add members** opens a searchable list of Workspaces and Ungrouped Sessions; choosing a member of another group moves it.

Expand a group and turn on collaboration to let the model see other available Workspaces in the group. Collaboration is off by default, including for saved groups without `collaboration`. A Session added on its own is not a Workspace and cannot delegate through the group. Enabling collaboration does not approve a task.

<a id="storage"></a>
## Storage

Groups are the volatile `groups` field of the plugin's Host configuration, written to the profile's Cordis patch through the settings form. A plugin toggle changes only the row's `disabled` flag, so the stored groups survive turning the plugin off. Each group records an opaque `id`, a `title`, `workspaceIds`, `sessionIds`, and `collaboration`. A member listed by several groups belongs to the first, and the browser drops later listings on its next write. Members are kept when their Workspace or Session is deleted, archived, or joins a Workspace; the sidebar skips them and the settings page marks them missing.

<a id="model-experience"></a>
## Model Experience

### Workspace collaboration

#### What the model sees

With `collaboration` enabled, the runtime context lists the IDs and titles of other available Workspaces in the same group. It includes titles and statuses only for delegations this Session sent or received whose two Workspaces still belong to that group. It omits directory paths, other Session IDs, and message bodies.

#### Token effect

The Session log records runtime context updates when the list or a task changes, including when this contribution disappears. With collaboration off, the plugin contributes no new group details.

#### KV Cache effect

The list is runtime context, not a change to the cached system prompt.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Only top-level Workspaces in the Workspace Tree view join groups; a nested Workspace follows its parent. The single-list view stays flat.
- Groups do not nest, and a member belongs to one group at a time.
- Every browser connected to the same Host profile shares the groups; there is no per-browser grouping.

### Dev Note

The [Host face](src/index.ts) declares the stored configuration. [Group operations](src/client/operations.ts) are pure edits of the list, and the [group model](src/client/model.ts) serializes writes through the settings form. The [client entry](src/client/index.ts) registers the provider through `uiWorkspace.provideGrouping`, the context-menu contributions, the rename and delete dialogs, and the [settings page](src/client/GroupsPage.tsx).
