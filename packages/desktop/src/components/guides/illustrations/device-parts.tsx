import type { ReactElement, ReactNode } from "react";

/** A computer, the same one in every guide about devices: a screen on its keyboard. */
export function Laptop({
  x,
  y,
  width,
  height,
  children,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  children?: ReactNode;
}): ReactElement {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect className="guide-device" width={width} height={height} rx={7} />
      <path
        className="guide-device-base"
        d={`M-8 ${height + 2}H${width + 8}q0 6-6 6H-2q-6 0-6-6Z`}
      />
      {children}
    </g>
  );
}

export const PHONE = { width: 66, height: 116 };

/** A phone held upright. */
export function Phone({
  x,
  y,
  children,
}: {
  x: number;
  y: number;
  children?: ReactNode;
}): ReactElement {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect className="guide-device" {...PHONE} rx={12} />
      <rect className="guide-device-base" x={24} y={6} width={18} height={4} rx={2} />
      {children}
    </g>
  );
}
