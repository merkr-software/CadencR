import { memo, type ReactElement } from "react";
import { ringDots, STANDARD_CUT } from "@cadencr/brand";
import { useTheme } from "@/hooks/useTheme";

const DOTS = ringDots();

interface CadencrLogoProps {
  className?: string;
}

/**
 * The "Index Dots" mark (root DESIGN.md "Brand identity"), drawn inline so its
 * core can follow the theme's `--primary`, which an `<img>` cannot read.
 */
function CadencrLogoComponent({ className }: CadencrLogoProps): ReactElement {
  const { theme } = useTheme();

  return (
    <svg
      viewBox="0 0 48 48"
      role="img"
      aria-label={theme.logo.alt}
      className={className}
      style={{ transform: `scale(${theme.logo.displayScale})` }}
    >
      <g fill={theme.logo.ink}>
        {DOTS.map((dot) => (
          <circle key={`${dot.cx},${dot.cy}`} cx={dot.cx} cy={dot.cy} r={STANDARD_CUT.dotR} />
        ))}
      </g>
      <circle cx={24} cy={24} r={STANDARD_CUT.coreR} className="fill-primary" />
    </svg>
  );
}

export const CadencrLogo = memo(CadencrLogoComponent);
