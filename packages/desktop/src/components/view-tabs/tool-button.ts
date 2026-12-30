/**
 * An option of a pane or of a view: a 26px icon button, muted at rest. Pressed,
 * it stays neutral: in the pane strips and view rows, the theme's primary only
 * says which pane has the keyboard. Goes on a ghost `Button`, whose glyph is
 * `size-3.5`.
 */
export const TOOL_BUTTON_CLASS =
  "size-[26px] rounded-[6px] text-muted-foreground hover:bg-foreground/[0.07] hover:text-foreground aria-pressed:bg-foreground/[0.07] aria-pressed:text-foreground";
