# Agent Note: Hot updates keep background commands, sidebar terminals and subagents

Status: implemented

English | [中文](2026-12-24-hot-updates-keep-background-work.zh.md)

## Problem

A Desktop hot update replaces the Host process, which used to end every command and terminal below it. Automatic updates therefore waited until nothing was running. With a development server or an open shell, that moment never came, and applying the update by hand interrupted the work. Subagents had a second problem: only root agents could pause between two steps, so an update also waited for whole subagent trees.

## Decision

The Host process that started a command keeps it. For a hot update, and for a `/restart` that only restarts the Host, the Host takes the jobs and terminals that can continue out of its registries, disposes its Cordis tree, and stays as a process that only holds this work. The next Host lists the same units under their ids and follows them over the child-process IPC that both already have with Electron. Electron relays the frames without reading them. [The Desktop README](../../../../apps/desktop/README.md#work-kept-by-hot-updates) states what continues and what does not.

Each capability offers the hand-over itself, so that no consumer has to know process details: `outliveProvider` on subprocess, shell and job handles excludes work from the disposal of its provider, `ConfinedArgv.retain` keeps sandbox resources, and `JobRegistry` and `TerminalController` have `handOver()` and `adopt()`. The [Host handoff roadmap](../../proposed/architecture/2026-12-31-core-host-handoff.md) extends this mechanism to supervised Web Hosts and to application updates with an independent keeper.

Subagents need no kept process, because an agent between two steps exists completely in its Session log. The Host pauses every agent that the next Host can continue, records its position in the subagent tree, and `continueChild()` restores it below its live root. `agent/step-end-requested` ends waits such as `wait_agent`, which would otherwise hold a step open for up to an hour.

`safe-point` is the default idle condition, because it no longer waits for work that continues.

## Ownership and failure rules

- **Work has one holder.** A unit returned at the next hot update goes back to the process that started it. No process relays for another, so the number of updates does not lengthen the path of a keystroke or an output line.
- **A Host refuses reports for a job it does not follow.** The keeping process forgets a job once a Host has acknowledged its end. A Host that has already returned the job would otherwise acknowledge an end that it cannot record, and the job would stay listed as running.
- **The two sides run different releases.** Every message is validated, and `KEPT_WORK_VERSION` names the message set. A Host that cannot read the list asks the process to end the work and reports the jobs as failed. It never guesses. A change to a job record, a terminal's metadata or a message needs a new version unless older releases accept it, and raising the version makes the update from the previous release interrupt this work once.
- **Electron owns the lifetime.** Quitting ends the kept work. A keeper ends its work on IPC disconnect unless an eligible application update has explicitly arranged a bounded reconnection. See [Desktop updates](../../../../apps/desktop/README.md#work-kept-by-hot-updates).
- **Lost work is reported.** Electron stores what each process keeps. If that process ends unexpectedly, the current or the next Host settles its jobs as failed, and their agents are told.

## Alternatives considered

**Pass the processes to the new Host.** Node cannot transfer the pipes or pseudoterminals of a child process, only the parent can wait for its exit status, and a Windows pseudoconsole belongs to the process that created it. The Linux and Windows managed ranges are held by their creator as well.

**Run every command in a permanent service process.** The service would have to exist before the first command, so every command and terminal would pay for the extra process and hop, whether or not an update ever comes. The service itself could not be hot-updated while anything runs in it, so its code would become a second long-lived release with the same compatibility rules.

**Let Electron's main process own the commands.** Hot updates do not replace Electron's main process, so this would need no kept process. It would move the subprocess, shell and sandbox providers out of the plugin composition into the part of the application that only core updates can fix, and a fault there would end the window.

**Keep both Hosts fully running until the old one is idle.** Two processes would write the same Session logs and settings, and the agents of the old one would continue on the old release for as long as they work.

**Reload the plugins without replacing the process.** Node does not unload ES modules or native addons, so each update would keep the memory of the previous release, and native code would not change at all.

## Consequences

- A kept process holds 120 to 130 MB on Linux after a full garbage collection, measured with one command and one terminal. It ends once its commands have ended and the tabs of its terminals are closed. A shell that exited does not end it, because processes that the shell left behind run until the tab is closed, as they do in a terminal that was never handed over.
- A terminal that an agent controls, an external subagent and a foreground command do not continue. Agent terminals belong to a tool that keeps its read state in memory; an external subagent's protocol client lives in the Host; a foreground command has a tool call that waits for it.
- A continued subagent starts a new activation, so its displayed running time restarts.
- Session logs show one uninterrupted job: neither the hand-over nor the adoption writes a record.
- Installed applications receive this behavior with the core update that contains it, because Electron's main process takes part.
