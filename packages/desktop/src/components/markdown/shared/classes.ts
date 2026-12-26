/**
 * Looks shared by the app's Markdown and the one custom tabs get
 * (`packages/tab-kit/src/markdown.tsx`). This folder is compiled into the kit:
 * nothing in it may import app code, and the kit's tests check that.
 */

export const MARKDOWN_BODY_CLASS = "wrap-break-word text-sm leading-relaxed text-foreground";

export const MARKDOWN_LINK_CLASS =
  "text-[var(--acc-cyan)] underline underline-offset-2 hover:text-[var(--acc-purple)]";

export const INLINE_CODE_CLASS =
  "rounded bg-[color-mix(in_oklab,var(--acc-pink)_7%,transparent)] px-1 py-0.5 text-xs font-mono text-[color-mix(in_oklab,var(--acc-pink)_45%,var(--acc-purple))]";

/** Inline and middle-aligned: badges share a text line with headings and prose. */
export const MARKDOWN_IMAGE_CLASS = "inline-block h-auto max-w-full rounded align-middle";

/** The inline chip standing in for an image: loading, deferred or failed. */
export const MARKDOWN_IMAGE_NOTICE_CLASS =
  "inline-flex max-w-full items-center gap-1.5 rounded border border-border bg-muted px-2 py-1 align-middle text-xs text-muted-foreground";

/** Turns the chip into the button that loads the image. */
export const MARKDOWN_IMAGE_LOAD_CLASS =
  "hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary";

export const CODE_BLOCK_CLASS =
  "my-1 rounded-md border border-border bg-muted/50 overflow-hidden group/codeblock";

/**
 * Phone layout: a 44px row whose buttons are as tall (DESIGN.md "Hit areas on
 * phone"); the card's `overflow: hidden` would clip a `hit-area`.
 */
export const CODE_BLOCK_HEADER_CLASS =
  "flex items-center gap-1.5 border-b border-border bg-muted px-3 py-1 text-xs text-muted-foreground phone:h-11 phone:py-0 phone:pr-1";

/** A header action; 44px tall and wide on the phone layout. */
export const HEADER_BUTTON_CLASS =
  "flex items-center gap-1 rounded px-1.5 py-0.5 text-foreground/70 hover:bg-accent hover:text-foreground transition-colors phone:h-11 phone:min-w-11 phone:justify-center";

export const CODE_BLOCK_BODY_CLASS = "overflow-x-auto p-3 text-xs leading-relaxed";
