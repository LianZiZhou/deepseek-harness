---
description: "Host half of the subagent message debugger: settings that choose which messages between agents to hold, and the gate that holds each one until a browser sends, edits, or interrupts it."
kind: "package-reference"
---

# @deepseek-ai/dsh-subagent-message-debugger

English | [中文](README.zh.md)

## Summary

The subagent message debugger stops messages between a main agent and its subagents before delivery, so that you can read, edit, send, or interrupt each one. This package is the Host half: its settings choose which Sessions it is active in and which messages to hold, and its `subagent/before-message` listener holds each selected message until the browser window of [ui-subagent-debugger](../../client/ui-subagent-debugger/README.md) answers. It can also show the other messages in the window read-only without delaying them. With the default settings nothing is held or shown.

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

The Web app bundle mounts the package as the `subagent-message-debugger` entry. Its Plugins page card, stored as entry Config, chooses where the debugger is active, what is held, and what is shown. In a covered Session, a message is held when both its type and its direction are selected:

| Field | Default | Effect |
|---|---|---|
| `initialTasks` | `false` | Holds a new subagent's initial task |
| `agentMessages` | `false` | Holds messages that agents send each other with `send_message` |
| `settlements` | `false` | Holds the notice a creator receives when its subagent ends |
| `mainToSub` | `true` | Holds messages from a creator (Main) to a subagent (Sub) |
| `subToMain` | `true` | Holds messages from a subagent (Sub) to a creator (Main) |
| `showUnheld` | `false` | Shows every message that is not held in the window as a read-only entry |
| `scope` | `all` | `all` covers every Session; `selected` covers only the places chosen by the next three fields |
| `scopeGroupIds` | `[]` | Workspace groups covered by `selected`, with all their Workspaces and Sessions |
| `scopeWorkspaceIds` | `[]` | Workspaces covered by `selected` |
| `scopeOutsideWorkspaces` | `false` | Whether `selected` covers Sessions outside every Workspace |
| `newSessionsSince` | `0` | Covers only Sessions whose first turn starts at or after this Unix time in milliseconds; `0` covers older Sessions too |

The scope is decided by the main Session of the subagent tree. `selected` covers a Session that matches any selected place, and covers none while nothing is selected. `newSessionsSince` applies on top of `scope`. Outside the scope, messages are delivered without delay and `showUnheld` does not show them. Moving a Session or Workspace to another group applies from the next message; a message already held stays held.

A read-only entry is delivered unchanged at once; the window cannot edit or interrupt it.

A held message waits until a browser answers. **Send** delivers the original message or the edited text; edited text replaces every text block, and images and other blocks follow it unchanged. **Interrupt** stops the message:

- An interrupted initial task fails the subagent's start with `MESSAGE_INTERRUPTED`, so the delegating tool call reports an error and no child Session is created.
- An interrupted `send_message` fails that tool call with `MESSAGE_INTERRUPTED`.
- An interrupted response is never delivered; the creator receives no notice that its subagent ended.

The hold ends without an answer when the sender stops waiting, for example when its tool call is cancelled or times out, or when the receiving tree closes; the message then follows the sender's own cancellation.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`apply` configures the settings document without automatic saving and listens on the `subagent/before-message` waterfall of [`ctx.subagents`](../subagent/README.md). For a selected message, `coversSession` checks the tree root's Session: its Workspace from `ctx.workspaceRegistry`, its group from the optional `ctx.workspaceGroups`, and the time of its first `turn/start` event. The first turn counts instead of the Session's creation because a new conversation can reuse a blank Session. A fork counts its own first turn; a rewind child continues its source, so it counts the inherited one. For a covered message the listener dispatches the `subagent-debugger/intercept` waterfall scoped to the tree root Agent, carrying a Host-minted id, the endpoints, the subagent the message concerns (its label, Session id, backend, creator, depth, and, on a settlement notice, its stop reason), the text blocks joined by blank lines, and the count of other blocks. A message that `showUnheld` shows travels on the same waterfall with `readOnly: true`; the listener does not await it and calls `next()` at once, and a failed forward is logged at debug level. [api-remotes](../../api/remotes/README.md) forwards that waterfall to connected browsers, and the first answer settles it. The decision crosses the wire, so `parseDecision` validates it; an invalid decision fails the gate, and `ctx.subagents` then delivers the original message and logs a warning. A pass-through answer calls `next()`; an edit or interrupt claims the message.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [subagent](../subagent/README.md) — the `subagent/before-message` gate and the messages it covers.
- [ui-subagent-debugger](../../client/ui-subagent-debugger/README.md) — the browser window that answers held messages.
- [api-remotes](../../api/remotes/README.md) — the forwarded Host events, including `subagent-debugger/intercept`.

-----

<a id="model-experience"></a>
## Model Experience

### Held message

#### What the model sees

A sent message reaches the receiving model as the subagent runtime delivers it, with the text from the window in place of the original text blocks and the original attachments after it. An interrupted request reaches the sender as a tool error with code `MESSAGE_INTERRUPTED`; an interrupted initial task means the subagent never starts. An interrupted response never reaches the creator.

#### Token effect

An edited message costs the tokens of its new text instead of the original; an interrupted message adds only the tool error to the sender.

#### KV Cache effect

None beyond the message itself: an edited message is new content at the end of the receiver's history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Groups need the grouping plugin** — while [ui-workspace-grouping](../../client/ui-workspace-grouping/README.md) is switched off, selected groups cover no Session.
- **The start time comes from the browser** — the page stores the browser's clock in `newSessionsSince`, so a browser whose clock differs from the Host's shifts the limit by that difference.
- **A hold waits for a browser** — without a connected browser a held message waits until one connects or the sender stops waiting, so turn holding off before running unattended.
- **Policies are captured after the hold** — a held initial task delays child creation, so the child captures the parent's sandbox and approval policies when it is sent, not when it was delegated.
- **A final message is held once** — a child that reports with `end_turn: true` sends no completion notice, so hold `send_message` messages as well to stop its result.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
