import { STREAM_BOTTOM_GAP_PX } from "@/components/agent-session/stream-fade";

/** Moving by less is a finger settling: neither leaving the end nor coming back to it. */
const MEANT_PX = 4;
const LAYOUT_NOISE_PX = 0.1;
/** This close to the last row, the view counts as back at the end. */
const NEAR_END_PX = 16;

interface View {
  readonly distanceToEnd: number;
  /** How much taller than the view the transcript is. */
  readonly overflow: number;
}

/**
 * Whether the view follows the transcript's end, told by its distance from it
 * and which way the reader moves it. Not by the scroll offset, which also moves
 * when nobody scrolled (what `ViewHold` owes becoming offset once at rest).
 */
export class EndFollow {
  following = true;
  /** The blank room under the last row, which counts as the end. */
  gap = STREAM_BOTTOM_GAP_PX;
  private distance = 0;
  /** While following, the nearest to the end the view has been; else the farthest. */
  private turn = 0;
  /** Follows the end again, but the reader stopped short of it. */
  returning = false;

  /** The view may have moved: whether it follows the end now. */
  judge({ distanceToEnd: distance, overflow }: View): boolean {
    const toward = distance < this.distance - LAYOUT_NOISE_PX;
    this.distance = distance;
    if (distance < 1) {
      this.turn = 0;
      this.returning = false;
      return true;
    }
    if (this.following) {
      // A transcript that overflows by its blank end alone is not worth leaving it.
      const blank = overflow <= this.gap;
      this.turn = blank ? distance : Math.min(this.turn, distance);
      if (distance <= this.turn + MEANT_PX) return true;
      this.turn = distance;
      this.returning = false;
      return false;
    }
    this.turn = Math.max(this.turn, distance);
    const back = toward && distance < this.turn - MEANT_PX;
    if (!back || distance > this.gap + NEAR_END_PX) return false;
    this.turn = distance;
    this.returning = true;
    return true;
  }

  /**
   * The rows between the view and the end changed height by `delta` px, the
   * reader's line staying where it was: nobody came closer to the end.
   */
  changed(delta: number): void {
    if (this.following) return;
    this.distance += delta;
    this.turn += delta;
  }
}
