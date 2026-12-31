/**
 * A row of Home that does something. Its glyph keeps the rail the section's
 * icon starts, its text the edge of the section's name; the wash under the
 * pointer reaches past both, and holds a chevron left of the glyph.
 */
export const HOME_ROW_CLASS =
  "-mr-2 -ml-3 flex min-h-7 w-[calc(100%+1.25rem)] min-w-0 items-center gap-2 rounded-md pr-2 pl-3 text-left outline-none transition-colors duration-150 hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-ring phone:min-h-11";

/** What has no glyph of its own: on the text's edge, past the rail. */
export const HOME_INDENT_CLASS = "pl-6";

/** The same, for a row, whose own padding counts. */
export const HOME_ROW_INDENT_CLASS = "pl-9";

/** The second line of a row, and the figures at its end. */
export const HOME_META_CLASS = "text-[11.5px] text-muted-foreground tabular-nums";

/** Between two sections, from one edge of the tab to the other. */
export const HOME_DIVIDER_CLASS = "divide-y divide-border/60";
