/** Continuing a user terminal in another Host process: the state one controller hands over and another adopts. */
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubprocessTerminalHandle } from '@deepseek-ai/dsh-subprocess'
import type { WebTerminalId, WebTerminalInfo } from './types.ts'

/** Terminal state between two processes; plain data, so it can cross their boundary. */
export interface TerminalTransferRecord {
  /** Metadata the windows show, with the current dimensions; `state` tells an ended terminal from a running one. */
  readonly info: WebTerminalInfo
  /** Serialized screen and scrollback, including every output byte received before the capture. */
  readonly screen: string
}

/** Receives what a handed-over terminal does after its captured state; calls arrive in order and must not throw. */
export interface TerminalTransferSink {
  /**
   * Take one output chunk, which never splits a code point.
   * @param data - decoded terminal output.
   * @returns nothing, or a promise that delays the terminal's next output until it settles; it must not reject.
   */
  output(data: string): Promise<void> | undefined
  /**
   * The shell ended or its output failed; no output follows.
   * @param info - final metadata with the exit state.
   */
  ended(info: WebTerminalInfo): void
}

/**
 * A user terminal after {@link TerminalController.handOver}: its shell and screen continue here, no Session lists it,
 * and it is no longer reclaimed when idle. The holder must {@link terminate} it.
 */
export interface HandedOverTerminal extends Pick<
  SubprocessTerminalHandle, 'pid' | 'write' | 'resize' | 'inspectForeground' | 'inspectActivity' | 'signalForeground'
> {
  /** Session whose windows show the terminal. */
  readonly sessionId: SessionId
  readonly id: WebTerminalId
  /**
   * Capture the state and send everything that happens afterwards to one receiver, replacing an earlier one. An ended
   * terminal reports nothing further.
   * @param sink - receives later output and the end of the shell.
   * @returns the captured state, which the first forwarded chunk continues without a gap or overlap.
   */
  follow(sink: TerminalTransferSink): Promise<TerminalTransferRecord>
  /** Stop forwarding; a later {@link follow} captures the then current state. */
  unfollow(): void
  /**
   * Take over the metadata that the following process changed; dimensions follow {@link resize}.
   * @param info - title and input control as shown there.
   */
  update(info: Pick<WebTerminalInfo, 'title' | 'control' | 'agentReleased'>): void
  /**
   * End the shell and everything it started, then release the screen; a failure can be retried.
   * @returns after the process range is gone.
   */
  terminate(): Promise<void>
}
