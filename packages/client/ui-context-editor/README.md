---
description: "Context editor for the dsh web client: the Context view of the model context, Chat editing, and their Plugins page entry; edits, inserts, moves, and deletions stage locally and rewrite the Session log in one request."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-context-editor

English | [中文](README.zh.md)

## Summary

The context editor shows the model context the agent loop sends and lets you change it. Open the **Context editor** tab of a Session to inspect the derived history, or choose **Edit conversation** in the Session header menu to edit the same messages in the Chat view. In either view, edit message content, insert system, user, assistant, tool-call, or tool-result messages, move or delete one message or a selection, and apply the staged changes as one rewrite of the Session log. Both views of one Session share the staged changes.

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

### Context view

The **Context editor** tab registers as `trajectory-context-editor` in `conversation.view`, the id it had in the Trajectory plugin, so a remembered view choice still opens it. It reads `session.context` and lists the derived model history in request order, each message with its role, producing event seq and time, and content; projected messages are marked, and messages whose author has a different origin from the read Session carry an origin tag. A long message folds to its first lines behind **Show more**. Collapsible sections show the latest logged request header and the system prompt and tools the next step assembles, with a badge when the system prompt changes next step. The view rereads the context shortly after the Session's event window changes. Every message offers **Fork from here** when the Peer may fork; the Host moves that cut so the child inherits no unanswered tool call.

The toolbar arranges the shown rows without changing the Session or staged changes. The order button shows messages in model order or in exactly the reverse order. **Filter** selects any combination of message types (System, Context, User, Assistant, Tool) and origins (Main agent, Subagent); an empty facet shows every value. Each message's chevron folds it to a one-line preview; **Fold** folds or unfolds all messages, every message of one type, or only thinking blocks. A turn starts at each human prompt or staged user insert, and a human prompt's **Fold turn** hides the rest of its turn. An assistant message's header links each answered tool call to its result, and a tool message links back to its call; a link unfolds, unfilters, scrolls to, and briefly highlights the linked message. An applied rewrite renumbers later events, so it clears message and turn folds.

### Editing

With `session/rewrite` access, **Edit mode** in the Context view toolbar, or **Edit conversation** in the Session header menu of the Chat view, turns editing on for the Session. The [Plugins page](#settings) can hide the header entry. Changes stage locally and apply only after confirmation:

- **Edit** opens one text area per block: text, reasoning, and tool-call arguments. Images and other blocks are kept unchanged. Blocks of one message can be reordered.
- **Insert after** (the plus button) opens a form for a **System message**, a **User message**, an **Assistant message** with optional thinking, a **Tool call with result**, which inserts an assistant message with one call and its result, or a **Tool result** that answers a chosen call; calls without a result are listed first. An inserted system message holds text only and adds no system-prompt section. An inserted assistant message starts a new model step. Staged inserts show after their anchor message and can be removed.
- **Move up** and **Move down** move a message past the nearest movable message. An assistant message or tool result stays among the assistant and tool messages of its step; a user, context, or system message may cross turns. The first system message, which carries the system prompt, cannot move or be deleted. The Context view previews moves in place; Chat rows show a **Moved** tag.
- **Delete** removes a message. When the message has tool calls with logged results, the button offers **Also delete N tool results** or **Delete only the message and keep tool results**. In the Chat view, a tool row's delete removes its call from the assistant message, with the same choice for its result, and deletes the assistant message when nothing else remains. The setting **When deleting a tool call** can delete results without asking.
- **Select message** checkboxes build a selection. The Context view toolbar and the Chat edit bar then show the count with **Move up**, **Move down**, **Delete selected messages**, and **Clear selection**, and every other movable message offers **Move selected before** and **Move selected after**; the selected messages keep their order.
- **Undo changes** drops a row's staged changes; **Discard changes** drops all of them.

While changes, a selection, or an open editor exist, the view stops rereading the context, because they address the loaded snapshot's seqs. **Apply** asks for an explicit acknowledgement, interrupts a running turn, and sends one `session.rewrite` request with `expectedCursor` and `throughSeq` set to the loaded cursor. **Restart from here**, in the Context view, also discards every event after the message and resumes the agent loop there. The Host overwrites the Session log in place and keeps a backup; a stale cursor or an invalid result is refused, and the staged changes stay with the error shown. The [rewrite decision](../../../.agents/notes/implemented/architecture/2026-10-17-in-place-session-rewrite.md) records the storage behavior, and [session rewrite](../../core/session/README.md) the edit rules.

In the Chat view, a bar pinned above the composer shows the staged-change count, the selection actions, **Discard**, **Apply**, and **Exit editing**. Each Chat row that presents a model-history message (user, steering, injected context, assistant, and tool rows) gains an action bar; notices, commands, and turn chrome stay read-only.

<a id="settings"></a>
### Settings

The **Context editor** card in the Official group of the Plugins page holds two preferences in the `ui-context-editor` namespace, written as soon as they change:

- **Edit in the chat** (`chatEditing`, default on) offers **Edit conversation** in the Session header menu.
- **When deleting a tool call** (`toolResults`): **Ask** (`ask`, default) offers both choices; **Delete too** (`always`) deletes the results with the call.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host half declares the `ui-context-editor` Config with both preferences as `Volatile` fields and configures the settings document without automatic saving, so the browser half reads them through `ctx.configForms`. The browser half creates one `createContextEditorStore()` handle in `apply` and passes it to three session-scoped registrations: the `conversation.view` entry (`ContextView`), the `conversation.chat.overlay` entry (`ChatOverlay`, the edit bar), and the `conversation.chat.node.frame` layer (`ChatFrame`), so the renderer mounts one store per Session that all three read. The store holds edit mode, the loaded snapshot, the staged draft, the selection, the open block editor and insert form, the apply confirmation, and the in-flight flag.

`model.ts` is pure: it parses `session.context` messages into blocks, indexes tool calls by their requesting and answering messages, and turns a draft into `session.rewrite` edits in the order replace, insert, move, delete, so an insert after a deleted message still finds its anchor. Moves are stored in staging order and replayed the way the Host applies `move` edits, which lets a selection move as a chain. The views read the context through `useContextLoader`, which rereads 500ms after the injected `revision` of the Session's event window changes while the store is not frozen, and apply through `applyDraft`. `chatEditTarget` resolves a Chat row to the messages it presents: user, steering, and context rows to their `seq`, an assistant step to its final message, and a tool row to the call's owner and result message. The Session header entry bumps a per-Session request count; a mounted edit bar turns edit mode on when the count changes. Context view toolbar and role tag styles copy the Trajectory view's, so both views look alike.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [session](../../core/session/README.md) — the rewrite edits, including inserts, and the events a rewrite renumbers.
- [session-controller](../../api/session-controller/README.md) — the `session.context` and `session.rewrite` Remote methods.
- [ui-chat](../ui-chat/README.md#row-frames-and-overlays) — the row frame and overlay slots Chat editing registers into.
- [ui-trajectory](../ui-trajectory/README.md) — the Trajectory view the Context view sits beside.
- [ui-plugin-manager](../ui-plugin-manager/README.md) — the Plugins page and the `plugins.item` slot.

-----

<a id="model-experience"></a>
## Model Experience

None directly: the package registers no model surface. An applied rewrite changes the logged history that later model requests send, which is the purpose of the edit.

#### KV Cache effect

An applied rewrite changes the request prefix from the first edited message on, so the next request misses the provider's prefix cache from that point.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Chat rows cannot show staged moves or inserted messages as rows** — Chat rows come from the logged events, so a staged move shows as a tag and a staged insert as a preview under its anchor row until the rewrite applies.
- **Tool rows are not selectable in the Chat view** — a tool row presents part of an assistant message and its result, so selection covers whole messages only; the Context view can select tool messages.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
