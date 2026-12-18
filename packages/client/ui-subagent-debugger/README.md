---
description: "Browser window of the subagent message debugger: held messages between agents in arrival order, each one shown for inspection and editing with Send and Interrupt, plus the Plugins page card for its settings."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-subagent-debugger

English | [中文](README.zh.md)

## Summary

The subagent message debugger window shows each message between a main agent and its subagents that the [Host half](../../subagent/subagent-message-debugger/README.md) holds. Messages are listed in arrival order on the left; the selected message shows on the right, where you edit its text and choose **Send** or **Interrupt**. The window opens by itself when a message is held. The plugin's card on the Plugins page chooses which messages are held.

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

The **Subagent message debugger** card on the Plugins page writes the Host entry's settings as soon as a switch changes. **Hold** selects **Requests** (initial tasks and `send_message` follow-ups) and **Responses** (the notice a creator receives when its subagent ends); **Direction** selects **Main → Sub** and **Sub → Main**. A message is held when both its kind and its direction are on. Requests and responses start off, so nothing is held until you turn one on. **Open debugger** opens the window.

### The window

Each row on the left shows an upload icon for a request or a download icon for a response, the sender and receiver names (`lead` is the main agent), and the direction, kind, and state. Held rows show an amber icon. Selecting a row shows the message on the right:

- The header repeats the endpoints and tags the direction, the kind, **Initial task** for a subagent's first message, and the state.
- The text area holds the message text. While the message is held you can edit it; the restore button returns to the original text. Images and other non-text blocks are listed by count and sent unchanged.
- **Send** delivers the original or the edited text. **Interrupt** stops the message: an interrupted initial task makes the subagent fail to start, an interrupted request reaches the sender as an error, and an interrupted response never reaches the creator.

After an answer the row keeps its outcome (**Sent**, **Edited and sent**, **Interrupted**, or **Sender stopped waiting** when the hold ended without an answer) and its text becomes read-only; the selection moves to the next held message. **Clear answered** removes answered rows; the window keeps the latest 200 answered rows. Closing the window keeps held messages waiting; a button in the lower-right corner shows how many are held and reopens it.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`apply` creates one `createDebuggerStore()` handle and answers the forwarded `subagent-debugger/intercept` waterfall with `store.hold`, which appends a pending entry, opens the window, and returns a promise that `store.answer` settles with the decision. When the request's signal aborts, the entry becomes `cancelled` and the hold resolves with a pass-through decision that the Host ignores. The window registers in `shell.overlay` as a headless `Modal`; while closed, the same entry renders the launcher button. The Plugins page card registers in `plugins.item` while the `subagent-message-debugger` configuration form is served and writes fields through `ctx.configForms`.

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

- **The window is an in-page dialog** — it opens over the current page rather than as an operating-system window, so the conversation behind it is hidden while it is open.
- **Only text is editable** — images and other non-text blocks are sent unchanged.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
