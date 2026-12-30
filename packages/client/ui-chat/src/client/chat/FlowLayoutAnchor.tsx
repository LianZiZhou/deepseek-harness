/** Holds the reader's place while a display choice adds or removes many flow rows at once. */
import { Component } from 'react'
import type { ChatPresentationPolicy } from '../presentation-policy.ts'
import type { RowPositions } from './use-chat-viewport.ts'

/** The display choices whose change adds or removes rows, and the viewport operations around that commit. */
export interface FlowLayoutAnchorProps extends Pick<ChatPresentationPolicy, 'foldedContent' | 'stepGrouping'> {
  /** Measure the rows from the reading position on; null keeps the tail policy in charge. */
  readonly capture: () => RowPositions | null
  /** Return the first measured row that is still shown to its place. */
  readonly restore: (positions: RowPositions) => void
}

/**
 * Renders nothing. A class, because only `getSnapshotBeforeUpdate` reads the old layout after React has the new
 * rows and before it commits them. It follows the flow in its parent, so the rows' own layout effects run first.
 */
export class FlowLayoutAnchor extends Component<FlowLayoutAnchorProps> {
  override getSnapshotBeforeUpdate(previous: FlowLayoutAnchorProps): RowPositions | null {
    const { foldedContent, stepGrouping, capture } = this.props
    return previous.foldedContent === foldedContent && previous.stepGrouping === stepGrouping ? null : capture()
  }

  override componentDidUpdate(_previous: FlowLayoutAnchorProps, _state: unknown, positions: RowPositions | null): void {
    if (positions !== null) this.props.restore(positions)
  }

  override render(): null {
    return null
  }
}
