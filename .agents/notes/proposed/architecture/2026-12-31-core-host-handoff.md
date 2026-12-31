# Agent Note: Core Host handoff roadmap

Status: proposed

English | [中文](2026-12-31-core-host-handoff.zh.md)

## Problem

Replacing a Host interrupts its public listener and can strand work owned by the process. Desktop already [keeps background work](../../implemented/architecture/2026-12-24-hot-updates-keep-background-work.md) across runtime updates, but the relay exits with Electron during an application installation. Two full Hosts cannot safely activate the same schedules, sessions and storage migrations at once.

## Proposal

Keep the ingress and live work separate from the generation that writes application state. A candidate may check compatibility before the current Host stops. Only the active generation can dispatch work. A listening socket or a startup notification does not establish that the successor has restored its work.

### Delivery order

1. **Shared handoff.** Reuse the step hold, parked Session records, keeper protocol and job adoption for both Desktop and Web. Stop new writes, drain accepted work, then snapshot. Release writers before activating the successor.
2. **Independent Web.** Keep a stable listener across process replacements. Hand unread connections to the active child. End existing streams for reconnect instead of replaying uncertain writes. Test two consecutive replacements on the same port.
3. **Desktop.** Check the candidate and negotiated work formats before detaching. Reconnect eligible keepers across application replacement only when their lifetime and runtime files are independent of the installation. Wait for incompatible work instead of silently losing it.
4. **Integration.** Verify admission, crash recovery, command output, terminal control and child Agent settlement with real processes. Treat installation on each platform as a separate acceptance criterion.

Web and Desktop can proceed in parallel after agreeing on the shared messages. Keep the old Host active on a failed preflight. Once the old Host releases its state, do not resume it on a timeout. Check ownership and persisted progress first. Never downgrade a migrated store to undo a code change.

## Alternatives considered

**Run both plugin trees until the old one is idle.** A daemon with an isolated channel can start independently, but a scheduler or store may write on startup even without client traffic.

**Move running shells.** Keep the original process responsible for its terminal, subprocess pipes and exit status. Only the authority to send input and manage the work changes hands.

## Acceptance criteria

- A continued Agent sees the completed tool result once, retains queued input in order and reconnects its child tree. No foreground tool call is silently restarted.
- A supported terminal keeps its shell, screen and ID. A background command keeps its output cursor and settles once. A stale generation cannot control either.
- An incompatible candidate cannot claim live work. Closing the application normally reclaims it. A failed handoff reports what was lost or remains uncertain.

## Risks

Connection queues are bounded. Streams may reconnect, and a busy step may delay an update. A process retaining a terminal can keep an older runtime alive. Platforms whose installers cannot replace in-use files must not promise continuity without an independent owner.
