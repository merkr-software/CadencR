import { memo, type CSSProperties, type ReactElement } from "react";
import { FAVICON_CUT, ringDots } from "@cadencr/brand";

const DOTS = ringDots();

/**
 * The CadencR mark at work: a comet runs around the ring while the core
 * breathes. The core is its own element because Chromium scales an HTML box on
 * the compositor, but a shape inside an `<svg>` on the main thread.
 */
export const DraftingOrb = memo(function DraftingOrb(): ReactElement {
  return (
    <span className="drafting-orb" aria-hidden>
      <svg viewBox="0 0 48 48">
        {DOTS.map((dot, index) => (
          <circle
            key={`${dot.cx},${dot.cy}`}
            cx={dot.cx}
            cy={dot.cy}
            r={FAVICON_CUT.dotR}
            style={{ "--i": index } as CSSProperties}
          />
        ))}
      </svg>
      <span className="drafting-orb-core" />
    </span>
  );
});
