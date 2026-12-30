---
description: "Sidebar page that lists every running agent, subagent, command, and terminal across Sessions."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-running

English | [中文](README.zh.md)

## Summary

The Running sidebar entry shows how much is running in the whole app, and its page lists every running agent, subagent, command, and terminal of all Sessions. Each row opens where the work happens and can stop it.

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

The shipped Web composition mounts `ui-running`. The sidebar entry shows the number of running items, at most `99+`, and no number when nothing runs. The page groups the items under Agents, Subagents, Commands, and Terminals and leaves out empty groups.

| Group | Listed while | Row press | Stop |
|---|---|---|---|
| Agents | a Session's agent runs a turn | opens the Session | cancels the turn |
| Subagents | a subagent runs a turn | opens the subagent's conversation | interrupts the subagent |
| Commands | a background command is unsettled, or a tool call has awaited it for `runningForegroundAfterMs` | opens the owning Session | kills the command |
| Terminals | the shell of a user or Agent terminal is alive, also while it waits at the prompt | opens the Session and shows the terminal in the right Sidebar | closes the terminal and any tab that shows it in this window |

A row names the Session an item belongs to and, where the start is known, counts the elapsed time. Tags mark an agent that waits for the user's answer, a command that a tool call awaits, and a terminal that an Agent opened. A command that no Session owns has neither a press action nor a stop control.

Stopping takes two presses, as in the Session panel: the first press turns the control into a red Stop label, which leaves again when the pointer or focus leaves or after four seconds. A refused request shows Could not stop.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation details — click to expand</summary>

Agents and subagents come from the Client's own state: `uiSession.sessionStatus` names the running Sessions, and the Session list supplies titles, lineage, and subagent timing. Commands and terminals come from two Host streams of whole sets, [`job.watchRunning`](../../api/job-controller/README.md) and [`terminal.watchRunning`](../../api/terminal-controller/README.md). Both endpoints are owner-only, so `remoteAccess.whenAccess` keeps the entry, the page, and the streams away from LiveShare viewers.

`followRunningItems` joins the four sources and publishes a new list only when an item changed, because the Session list republishes many times per second while Turns run. Each row counts its own seconds, so the page itself does not render every second. A set stays shown while its carrier reconnects and empties when its stream fails for good.

The terminal services are optional: without them the page lists the other groups. The right Sidebar accepts tabs only after the Session is on screen, so opening a terminal records a request that an invisible Session header entry fulfills. It focuses the tab that already shows the terminal, or opens one and binds it before its body mounts.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Job Controller](../../api/job-controller/README.md) owns the running-command set and its foreground age.
- [Terminal Controller](../../api/terminal-controller/README.md) owns terminals and their closing.
- [Session status](../ui-session-status/README.md) owns running and waiting states.

<a id="model-experience"></a>
## Model Experience

### Monitoring and stopping work

#### What the model sees

The page uses `followRunningItems` to display activity without adding tools, prompts, or Session events. Its stop controls act on the user’s behalf, just like the controls in the conversation, Session panel, and terminal tab.

#### Token effect

Displaying activity adds no request tokens.

#### KV Cache effect

The page neither assembles model requests nor changes their prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **External subagents** — an external execution has no local Session status, so the page does not list it.
- **Agent start time** — the Client does not know when the turn of an agent that is not a subagent started, so its row shows no elapsed time.
- **One Host** — the page lists the work of the connected Host only.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
