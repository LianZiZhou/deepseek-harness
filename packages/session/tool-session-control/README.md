---
description: "Delegate approved tasks between workspaces in a Web group, or separately enable direct messages to ordinary sessions."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-session-control

English | [中文](README.zh.md)

## Summary

Web profiles can delegate a task to a new independent Session in a different Workspace in the same group. The group must enable collaboration, and the user must approve each new task. The separate direct messaging tool is off by default.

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

For delegation, enable collaboration in the Workspace group. Leave `tool-session-control` disabled unless you also want direct messages outside delegations. The [user guide](../../../docs/user/session-control.md) shows how to enable that row with a profile patch.

### When to choose it

Choose `workspace-delegation` to work across two projects without granting arbitrary Session access. Choose `session-message` only when Agents, including subagents, need to message other ordinary Sessions across directories. Members of one subagent tree use `send_message` from [subagent control](../../subagent/tool-subagent-control/README.md) instead.

### Minimal configuration

```yaml
- id: tool-session-control
  disabled: false
```

The example enables direct messaging (`mode: session-message`, the default). The Web bundle loads another row, `workspace-delegation`, with `mode: workspace-delegation`. Both modes use `ctx.tools`, the [Session controller](../../api/session-controller/README.md) and [Workspace registry](../../workspace/workspace/README.md). The delegation row offers no tools without an eligible group.

### Delegate a task

Call `workspace_delegate` with `workspace_id`, `title`, `task`, a unique `request_id` and optionally `agent_preset`. The approval shows the target, resolved preset and instructions. After approval, the Host rechecks the group and directories, creates a main Session, verifies attachment and only then sends the task. A missing answerer, refusal or cancellation during approval creates nothing. Failed attachment can leave a blank Session but sends nothing.

`accepted` confirms inbox insertion. The first turn ends in `completed` or `failed`. The target sends one status report with the final text on success, never reasoning or error details. If a user or a third Session also contributed to that turn, only the status returns. Use `workspace_message` with the other `session_id`, `message` and a fresh `request_id` for follow-ups or progress. These messages do not trigger another automatic report. A move, archive, removal or revoked collaboration prevents further delivery.

Retry with the same key and unchanged arguments. Once the Host reserves a target, retries only check that Session after verifying access. They never approve, create or dispatch again. If the target has no receipt, delivery remains unconfirmed. Check the target before starting another task. If a final report was missed, a retry can recover the status but not the reply. Concurrent dispatches with the same key are rejected.

### Direct delivery and failures

Call `session_send_message({ session_id: "target-id", message: "Please review the result." })` to obtain `{ "message_id": "accepted-message-id" }`. The receipt confirms that the target inbox accepted the message as steering input; it does not mean that the recipient ran or replied. The tool resolves the target with `ctx.sessionController.resolveAgent()`: a live Agent is reused, concurrent callers share one cold restoration, and the Session controller keeps a restored Agent resident like a Session opened in the GUI.

| Condition | Result |
|---|---|
| No calling Agent | `ToolContextUnavailableError` (`TOOL_CONTEXT_UNAVAILABLE`) |
| Whitespace-only message | `ToolArgsError` (`INVALID_ARGS`), before activation |
| Target is the caller's own Session | `SESSION_MESSAGE_SELF` |
| Target is archived before or after activation | `SESSION_MESSAGE_ARCHIVED`; the target stays archived |
| Subagent routing owns the target | `SESSION_MESSAGE_SUBAGENT_OWNED`; the target is unavailable to this tool |
| The Sessions are delegation partners or the Host cannot verify their relationship | `SESSION_MESSAGE_DELEGATION_REQUIRED`; verify access before using `workspace_message` |
| Other Session controller failure, including an unknown Session or one without a working directory | The controller's `RemoteError` code, such as `session/not-found` or `session/writer-held` |

`SESSION_MESSAGE_*` failures are `SessionMessageError` instances raised before the target inbox accepted the message. Cancellation before acceptance fails the call and stops waiting immediately; a restoration already in progress continues under the Session controller, and the tool delivers nothing after cancellation. Cancellation after acceptance can return `ABORTED` even though the message was delivered. Cancellation does not retract accepted input or prove that nothing was delivered. The tool never retries automatically.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The tool takes the sender from the runtime's calling Agent, so the model cannot choose a sender identity. It checks the Workspace registry's archive list, waits for the Session controller's activation while racing the caller's signal, then rechecks cancellation and the archive list. It builds the message with the `agent-message` source that `@deepseek-ai/dsh-subagent` declares, records the caller's `senderSessionId`, prefixes the text with `Session <caller session id> sent a message: `, and calls `steer()` on the target. The prefix differs from the `Agent <name> sent a message: ` prefix of `send_message`, whose names resolve only inside one subagent tree. Inbox failures propagate unchanged. The [tool pipeline](../../core/tools/README.md) applies its ordinary cancellation behavior. The Host presenter shows the target id and message text; the [Web tool card](../../client/ui-tool/README.md) derives the accepted state and message ID from the recorded result.

Before creating a Session, the Host records its reserved ID in the caller’s inbox and waits for a storage checkpoint. The notice says delivery is unconfirmed until the target accepts the task. The `workspaceDelegations` projection publishes only confirmed tasks: group, Workspace and Session IDs, title and status. Directory and retry comparisons use opaque digests. Each `workspace_message` inbox insertion also records its retry key and message ID. Replay sends nothing.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Mode selection and direct delivery |
| [`src/delegation.ts`](src/delegation.ts) | Approval, authorization, dispatch and reports |
| [`src/projection.ts`](src/projection.ts) | Receipts, turn settlement and summary |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Send a message to another Session](../../../docs/user/session-control.md) — enable the tool in a Web profile.
- [API Session Controller](../../api/session-controller/README.md) — Session activation, restoration, and ownership.
- [Subagent control](../../subagent/tool-subagent-control/README.md) — `send_message` within a subagent tree.
- [Tools](../../core/tools/README.md) — invocation, cancellation, and result recording.

-----

<a id="model-experience"></a>
## Model Experience

### Tool schema and result

#### What the model sees

The [tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-session-control) defines the exact schema. The description instructs the model: "Use this tool only when the user explicitly asks you to send a message to another session." The schema exposes neither sender identity nor permission overrides. A successful call returns one JSON text block, `{"message_id":"..."}`, that confirms inbox insertion, not completion or a reply. Target cancellation or disposal can leave the message unprocessed. A rejected call returns `Error: <message>`; a subagent target reads `session "<id>" is not available to session_send_message`.

#### Token effect

Schemas cost prompt tokens only while visible. Each call appends its arguments and receipt. The two group tools appear only for eligible main Sessions.

#### KV Cache effect

Enabling or disabling the row changes the tool schema list and may invalidate reuse from the first changed schema token. Calls and receipts append to ordinary history without rewriting earlier messages.

### Delivered message

#### What the model sees

Direct messages carry `Session <caller session id> sent a message: ` followed by the original text. Delegations identify the sending Session in the task, receipt, progress messages and final report. `workspace_delegate` returns `session_id` and `status`; `workspace_message` returns `message_id`.

#### Token effect

The recipient's history gains the prefix and the message text.

#### KV Cache effect

Append-only in the recipient; the message joins at its next input boundary without rewriting earlier messages.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Web compositions only** — only the dsh-web-app bundle declares the row; the `headless`, `sdk`, `sdk-minimal`, and `acp` profiles mount no Session controller and offer no `session_send_message`.
- **Subagent targets are unavailable** — a subagent can send to an ordinary Session, but that Session cannot reply to it with this tool. The separate `send_message` tool can address only members of the caller's own subagent tree.
- **Direct message loops** — `session_send_message` does not limit automatic exchanges. The one-report rule applies only to delegations.
- **Text only, no reply wait** — messages carry text only; the tool attaches no files and does not wait for the recipient's turn or answer.
- **Restored Agents stay resident** — a cold target restored for a message stays loaded under the Session controller, like a Session opened in the GUI.
- **Storage and retries** — delegation requires a Session storage checkpoint. An interruption can leave a reservation without a Session or a blank Session without a task. Message deduplication requires the recipient’s original inbox log. `session_send_message` has no retry key.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
