/**
 * Whether a limit is being used faster than its time goes by. The projection
 * is an estimate: it assumes the period goes on as it has gone so far.
 */
import type { AccountQuotaView } from "@/hooks/useAccountQuota";
import { isQuotaStale, type QuotaWindowView } from "./quota-model";

/** Points between the share used and the time gone that still count as steady. */
const TOLERANCE_POINTS = 5;
/** Before this share of the period, one busy moment would read as a trend. */
const TOO_EARLY_PERCENT = 5;
/** From this far off, a projection is only good to the hour. */
const FAR_SECONDS = 6 * 60 * 60;

/**
 * Going on like this, `fast` runs out before the reset and `slow` leaves some
 * unused at it. `steady` tells neither: it is only close to an even use, and
 * can still run out before the reset.
 */
type PaceState = "fast" | "steady" | "slow";

export interface QuotaPace {
  state: PaceState;
  /** What using the limit evenly would leave by now, 0 to 100. */
  steadyLeftPercent: number;
  /** Whole points between that and what is left. */
  gapPoints: number;
  /**
   * When a limit used too fast would run out, in Unix seconds, no more precise
   * than the estimate is. Null for the other states, or when that rounded moment
   * is past or not before the reset.
   */
  emptyAt: number | null;
}

/** Null whenever comparing the two would mean nothing, or mislead. */
export function quotaPace(
  { window, leftPercent }: QuotaWindowView,
  { quota, error, now }: Pick<AccountQuotaView, "quota" | "error" | "now">,
): QuotaPace | null {
  const { duration_minutes: minutes, resets_at: resetsAt } = window;
  // The share used is that of the reading, so the time gone has to be too. A
  // live update of one window dates them all: another's share can be older.
  const readAt = quota?.read_at;
  if (!quota || readAt == null || error != null || isQuotaStale(quota, now)) return null;
  if (leftPercent == null || leftPercent === 0) return null;
  if (!minutes || resetsAt == null) return null;

  const duration = minutes * 60;
  const elapsed = duration - (resetsAt - readAt);
  const elapsedPercent = (elapsed / duration) * 100;
  // Past 100, the figures are from before the reset; below 0, the reset isn't that of this period.
  if (elapsedPercent < TOO_EARLY_PERCENT || elapsedPercent >= 100) return null;

  const usedPercent = 100 - leftPercent;
  const ahead = usedPercent - elapsedPercent;
  const state = paceState(ahead);
  return {
    state,
    steadyLeftPercent: 100 - elapsedPercent,
    gapPoints: Math.round(Math.abs(ahead)),
    emptyAt:
      state === "fast"
        ? projection(readAt + (elapsed * leftPercent) / usedPercent, now, resetsAt)
        : null,
  };
}

function paceState(ahead: number): PaceState {
  if (Math.abs(ahead) <= TOLERANCE_POINTS) return "steady";
  return ahead > 0 ? "fast" : "slow";
}

/** To the hour when far off, else to five minutes; never past, nor at the reset or after it. */
function projection(at: number, now: number, resetsAt: number): number | null {
  const step = at - now >= FAR_SECONDS ? 3600 : 300;
  const rounded = Math.round(at / step) * step;
  return rounded > now && rounded < resetsAt ? rounded : null;
}
