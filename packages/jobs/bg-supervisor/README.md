---
description: "Runs dsh Sessions in the background and manages them from the command line, for CLI users and maintainers."
kind: "package-reference"
---

# @deepseek-ai/dsh-bg-supervisor

English | [中文](README.zh.md)

## Summary

`dsh-bg-supervisor` keeps dsh Sessions running after the terminal closes. A daemon owns the processes, and the `dsh` command lists, follows, attaches to, stops, and removes them.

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

The `dsh` command loads this package; no composition is needed.

| Command | Effect |
|---|---|
| `dsh <profile> --bg "task"` | Starts a Session in the background |
| `dsh agents` | Lists background Sessions |
| `dsh logs <id> [--lines N] [--follow]` | Prints the output |
| `dsh attach <id>` | Connects the terminal to a running Session |
| `dsh stop <id>`, `dsh kill <id>` | Asks a Session to end, or ends it at once |
| `dsh respawn <id>` | Starts an ended Session again |
| `dsh rm <id>` | Removes the Session and its worktree |

`dsh rm` refuses to delete a worktree with uncommitted changes or unpushed commits. Pass `--force-remove-worktree` or `--discard-unpushed` to delete it anyway.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The first command starts the daemon. Commands talk to it over a local socket in `<DSH home>/bg-sessions`, which also holds the state and output of each Session. A path that is too long for a socket moves the socket to the temporary directory.

### Source map

| File | Role |
|---|---|
| [`src/cli.ts`](src/cli.ts) | Commands and their output |
| [`src/client.ts`](src/client.ts) | Requests to the daemon and terminal attachment |
| [`src/daemon.ts`](src/daemon.ts) | Child processes and their lifetime |
| [`src/store.ts`](src/store.ts) | State and output files |
| [`src/worktree-guard.ts`](src/worktree-guard.ts) | Checks before a worktree is deleted |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Jobs package](../jobs/README.md) — background jobs inside one running Session.

-----

<a id="model-experience"></a>
## Model Experience

### Background Session

#### What the model sees

The supervisor sets `DSH_BG_SESSION_ID` in the child process environment without appending it to model requests. The session uses the prompts and tools of its selected profile.

#### Token effect

Running in the background adds no request tokens.

#### KV Cache effect

The supervisor leaves the session’s request prefix unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **One machine** — the daemon manages Sessions of the local DSH home only.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative; shipped behavior lives in the sections above and the package code.

- A Session cannot attach to itself; the client rejects the request.

</details>
