/**
 * The header's split buttons (Git, custom actions): an action and the menu of
 * the others, one outline around both and one hairline between them.
 */
export const SPLIT_BUTTON_CLASS = "inline-flex items-center";

const SPLIT_HALF_CLASS =
  "border-border/80 bg-muted/20 text-xs text-foreground shadow-none hover:bg-muted/35 focus-visible:z-10 disabled:opacity-100 disabled:bg-muted/20 disabled:text-muted-foreground";

// Important: the themeable `border` utility (`theme.css`) is emitted after `border-r-0`.
export const SPLIT_PRIMARY_CLASS = `${SPLIT_HALF_CLASS} rounded-r-none border-r-0!`;
export const SPLIT_MENU_CLASS = `${SPLIT_HALF_CLASS} relative rounded-l-none px-1.5`;
