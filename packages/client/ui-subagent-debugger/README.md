---
description: "Browser window of the subagent message debugger: a popup window that lists held messages between agents in arrival order, each one shown for inspection, editing with search and replace, and Send or Interrupt, plus the Plugins page card for its settings."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-subagent-debugger

English | [中文](README.zh.md)

## Summary

The subagent message debugger window shows each message between a main agent and its subagents that the [Host half](../../subagent/subagent-message-debugger/README.md) holds. It opens as a popup window separate from the main dsh page. Messages are listed in arrival order on the left; the selected message shows on the right, where you edit its text and choose **Send** or **Interrupt**. The window opens by itself when a message is held and the browser allows it. The plugin's card on the Plugins page chooses the sessions it is active in and which messages are held.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### Settings

The **Subagent message debugger** card on the Plugins page writes the Host entry's settings as soon as a control changes; a refused write puts the control back and says so in a toast.

- **Hold** selects each message type: **Initial task** (a new subagent's first task), **Agent message** (`send_message` between agents), and **Settlement notice** (the notice a creator receives when its subagent ends). The three types start off, so nothing is held until you turn one on.
- **Direction** selects **Main → Sub** and **Sub → Main**. In a covered session, a message is held when both its type and its direction are on.
- **Display** holds **Show unheld messages read-only**, which lists every other message of the covered sessions in the window as a read-only entry; such a message is delivered at once, and listing it neither opens the window nor changes the selection. The **Open** button of **Debugger window** opens the window.
- **Scope** chooses the sessions the debugger is active in. **New sessions only** covers sessions that start after you turn it on; turning it off and on again moves that moment to now. **Only in chosen groups and workspaces** covers the sessions selected in the list below it, and no session while nothing is selected; turning it off keeps the selection for later. Both apply together.

The scope list shows the workspace groups with their workspaces, the ungrouped workspaces, and **Sessions outside every workspace**, each with the time it was last used or **Running**. A row's checkbox is the setting itself.

- **Groups.** Selecting a group's header selects the group itself: its own sessions, its workspaces, and those added to it later. Clearing one workspace of a selected group leaves the others selected one by one. While a search or filter hides some workspaces of a group, its header selects only those shown. In a list above 24 entries the groups start folded.
- **Search and filters.** The search covers names, group names, and paths. The filters are **Used in the last 7 days**, **Has a running session**, and **Ungrouped workspaces**; **Selected** leaves only the selected entries. The list follows the sidebar's order, the last use, or the names. The result and the order are computed when a condition changes, so a row stays in place after its checkbox is cleared.
- **Bulk steps and keys** are those of the [subagent page's model list](../ui-settings-subagent/README.md#use-this-package): **Select all**, **Invert**, **Clear**, Shift+click ranges, and undo with Ctrl or ⌘ and Z.
- **Unavailable entries.** A selected group or workspace that no longer exists comes last under **Saved but currently unavailable**, and so does every selected group while workspace grouping is off. Clear it to remove it; bulk steps never add it back beside an entry that exists.

### The window

Each row on the left shows the message type as an icon and a colored label: **Initial task** (play icon) for a subagent's first message, **Agent message** (send icon) for a later `send_message`, and **Settlement notice** (check icon) for the notice a creator receives when its subagent ends. The row also shows the subagent's title (the short task label given when it was created, or its name when the Host knows no label), the sender and receiver names (`lead` is the main agent), the direction, and the state. Selecting a row shows the message on the right:

- The header shows the subagent's title and the endpoints, and tags the message type, the direction, the kind, and the state.
- **Subagent details** lists the subagent's title, name, Session ID (**Not started yet** for an initial task), creator, depth below the main agent, backend and whether it runs locally, the reason it ended on a settlement notice, and the sender and receiver Session IDs. The creator, depth, and backend are missing while the subagent is not running, for example for a message that restarts a stopped subagent.
- The editor holds the message text. While the message is held you can edit it; the search button, or Ctrl+F (Command+F on macOS) in the editor, opens a search and replace bar with case, regular-expression, and whole-word options, and **Replace all**. The restore button returns to the original text. Images and other non-text blocks are listed by count and sent unchanged.
- **Send** delivers the original or the edited text. **Interrupt** stops the message: an interrupted initial task makes the subagent fail to start, an interrupted request reaches the sender as an error, and an interrupted response never reaches the creator.

After an answer the row keeps its outcome (**Sent**, **Edited and sent**, **Interrupted**, or **Sender stopped waiting** when the hold ended without an answer) and its text becomes read-only; read-only entries show **Read-only**; the selection moves to the next held message. **Clear answered** removes answered and read-only rows; the window keeps the latest 200 of them. Closing the popup keeps held messages waiting; the launcher in the main page shows how many are held and reopens it. In a started Session the launcher is a row above the composer, also while a question or an approval takes the composer's place; on every other page it is a button in the lower-right corner. When the browser blocks an automatic popup, the launcher asks for a click to open it. Reloading or closing the main page closes the popup.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`apply` creates one `createDebuggerStore()` handle and answers the forwarded `subagent-debugger/intercept` waterfall with `store.hold`, which appends a pending entry, requests the window, and returns a promise that `store.answer` settles with the decision. A request with `readOnly: true` becomes an `observed` entry and resolves at once with a pass-through decision. When the request's signal aborts, the entry becomes `cancelled` and the hold resolves with a pass-through decision that the Host ignores. A popup controller follows the store's `open` flag: it calls `window.open('', 'dsh-popup:subagent-debugger')`, copies the main page's stylesheets and root attributes into the blank popup and keeps them in step, and the `shell.overlay` entry renders the window into the popup through a React portal, so the state stays in the main page. A blocked `window.open` returns no window, which the controller records for the launcher. The launcher has two forms with one label: `ComposerLauncher`, a `conversation.input.dock` entry that renders its row through a portal into the composer area of the main Conversation, and the floating button of the `shell.overlay` entry, which stays out while the first one reports itself docked. A new Session without messages and a Conversation embedded in the right sidebar do not dock it. Desktop opens `dsh-popup:` requests for `about:blank` as application windows ([Desktop README](../../../apps/desktop/README.md#application-overview)). The editor is CodeMirror with its search panel. The Plugins page card registers in `plugins.item` while the `subagent-message-debugger` configuration form is served and writes fields through `ctx.configForms`, several of them as one `mutate`; a change shows at once and stays until the Host answers. `scope-list.ts` computes the entries, groups, and selection rules of the scope list without React from `ctx.workspaces.list`, `ctx.uiWorkspace.grouping`, and `ctx.sessions.list`, and `ScopeList` renders them in the shared `SelectionList` of `ui-primitives`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [subagent-message-debugger](../../subagent/subagent-message-debugger/README.md) — the Host half, its settings, and what Send and Interrupt do.
- [ui-plugin-manager](../ui-plugin-manager/README.md) — the Plugins page and the `plugins.item` slot.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the [Host half](../../subagent/subagent-message-debugger/README.md#model-experience), which delivers the text sent from this window to the receiving model or stops an interrupted message.

#### KV Cache effect

This package itself sends no model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Browsers can block the automatic popup** — a popup opened without a click is usually blocked, so the first held message may need a click on the launcher; once the popup is open, later messages appear in it.
- **Only text is editable** — images and other non-text blocks are sent unchanged.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
