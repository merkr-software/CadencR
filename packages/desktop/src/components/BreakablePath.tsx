import { Fragment, type ReactElement } from "react";

/**
 * A path that wraps after a `/` rather than mid-segment on narrow screens;
 * `wrap-anywhere` on a container still splits a single over-long segment.
 */
export function BreakablePath({ path }: { path: string }): ReactElement {
  const segments = path.split("/");
  return (
    <>
      {segments.map((segment, index) => (
        // Segments repeat (`a/a`) and never reorder: the index is their identity.
        <Fragment key={index}>
          {segment}
          {index < segments.length - 1 && (
            <>
              /<wbr />
            </>
          )}
        </Fragment>
      ))}
    </>
  );
}
