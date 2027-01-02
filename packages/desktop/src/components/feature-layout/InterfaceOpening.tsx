import { Component, type RefObject } from "react";

import type { WorkspaceActivity } from "@/components/workspace-pool/workspace-activity";
import { animationsDisabled } from "@/lib/animations/animations-disabled";
import type { LayoutNode } from "@/stores/feature-layout-schema";

import {
  openInterface,
  readClosedInterface,
  type ClosedInterface,
  type OpeningLayout,
} from "./interface-opening";

interface InterfaceOpeningProps extends OpeningLayout {
  shellRef: RefObject<HTMLElement | null>;
  featureId: number;
  /** The interface waits for the conversation's first message. */
  closed: boolean;
  /** The panes on screen: another arrangement ends an opening still playing. */
  splitRoot: LayoutNode;
  /** A conversation kept mounted but hidden keeps its layout: nothing opens there. */
  activity: WorkspaceActivity;
}

/**
 * Plays the opening of the interface when `closed` ends. Draws nothing of its
 * own. A class for `getSnapshotBeforeUpdate`: the tabs' places before the panes
 * open are only known before the commit that opens them. Rendered after the
 * panes, so they are laid out when `componentDidUpdate` runs.
 */
export class InterfaceOpening extends Component<InterfaceOpeningProps> {
  /** Read before the commit that opens, until the opening starts. */
  private pending: ClosedInterface | null = null;
  /** Ends the opening started. */
  private stop: (() => void) | null = null;

  override getSnapshotBeforeUpdate(previous: InterfaceOpeningProps): ClosedInterface | null {
    const { closed, featureId, shellRef, activity } = this.props;
    const opens = previous.closed && !closed && previous.featureId === featureId;
    if (!opens || !shellRef.current || !activity.isActive() || animationsDisabled()) return null;
    return readClosedInterface(shellRef.current);
  }

  override componentDidUpdate(
    previous: InterfaceOpeningProps,
    _state: unknown,
    before: ClosedInterface | null,
  ): void {
    const { closed, splitRoot, nativePaneIds } = this.props;
    // A pane may turn out native once it opens: its project's custom tabs came late.
    const rearranged =
      previous.splitRoot !== splitRoot || previous.nativePaneIds.join() !== nativePaneIds.join();
    if (previous.closed !== closed || (this.stop && rearranged)) this.end();
    if (before) this.openOnceSettled(before);
  }

  /**
   * In a microtask: the panels take their own sizes (a pop pane folds to its
   * header) in renders that follow this commit, still ahead of the next paint.
   */
  private openOnceSettled(before: ClosedInterface): void {
    this.pending = before;
    queueMicrotask(() => {
      const { shellRef, activity } = this.props;
      if (this.pending !== before || !shellRef.current || !activity.isActive()) return;
      this.pending = null;
      const stop = openInterface(shellRef.current, before, this.props);
      const unsubscribe = activity.subscribe(() => this.end());
      this.stop = () => {
        unsubscribe();
        stop();
      };
    });
  }

  override componentWillUnmount(): void {
    this.end();
  }

  private end(): void {
    this.pending = null;
    this.stop?.();
    this.stop = null;
  }

  override render(): null {
    return null;
  }
}
