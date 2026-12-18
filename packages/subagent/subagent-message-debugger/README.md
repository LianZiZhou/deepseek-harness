---
description: "Host half of the subagent message debugger: settings that choose which messages between agents to hold, and the gate that holds each one until a browser sends, edits, or interrupts it."
kind: "package-reference"
---

# @deepseek-ai/dsh-subagent-message-debugger

English | [中文](README.zh.md)

## Summary

The subagent message debugger stops messages between a main agent and its subagents before delivery, so that you can read, edit, send, or interrupt each one. This package is the Host half: its settings choose which messages to hold, and its `subagent/before-message` listener holds each selected message until the browser window of [ui-subagent-debugger](../../client/ui-subagent-debugger/README.md) answers. With the default settings nothing is held.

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

The Web app bundle mounts the package as the `subagent-message-debugger` entry. Four switches on its Plugins page card, stored as entry Config, choose what is held. A message is held when both its kind and its direction are selected:

| Field | Default | Holds |
|---|---|---|
| `requests` | `false` | Requests: a subagent's initial task and `send_message` follow-ups |
| `responses` | `false` | Responses: the notice a creator receives when its subagent ends |
| `mainToSub` | `true` | Messages from a creator (Main) to a subagent (Sub) |
| `subToMain` | `true` | Messages from a subagent (Sub) to a creator (Main) |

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

`apply` configures the settings document without automatic saving and listens on the `subagent/before-message` waterfall of [`ctx.subagents`](../subagent/README.md). For a selected message it dispatches the `subagent-debugger/intercept` waterfall scoped to the tree root Agent, carrying a Host-minted id, the endpoints, the text blocks joined by blank lines, and the count of other blocks. [api-remotes](../../api/remotes/README.md) forwards that waterfall to connected browsers, and the first answer settles it. The decision crosses the wire, so `parseDecision` validates it; an invalid decision fails the gate, and `ctx.subagents` then delivers the original message and logs a warning. A pass-through answer calls `next()`; an edit or interrupt claims the message.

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

- **A hold waits for a browser** — without a connected browser a held message waits until one connects or the sender stops waiting, so turn holding off before running unattended.
- **Policies are captured after the hold** — a held initial task delays child creation, so the child captures the parent's sandbox and approval policies when it is sent, not when it was delegated.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
