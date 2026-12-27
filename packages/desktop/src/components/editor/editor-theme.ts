import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { Extension } from "@codemirror/state";
import type { TagStyle } from "@codemirror/language";
import { createTheme } from "@uiw/codemirror-themes";

/**
 * CodeMirror theme. Driven entirely by CSS variables defined in `index.css`
 * under `:root[data-theme="<id>"]` blocks — switching the document's
 * `data-theme` attribute live re-skins every mounted editor without a
 * remount or compartment reconfigure.
 *
 * All Cadencr themes ship a dark code surface (Aurora keeps it dark on
 * purpose for legibility), so the CodeMirror `dark` flag is fixed to `true`.
 * If a future theme inverts that, replace this static extension with a
 * hook + compartment.
 */

export const editorHighlightStyles: TagStyle[] = [
  { tag: t.keyword, color: "var(--editor-pink)" },
  {
    tag: [t.name, t.deleted, t.character, t.macroName],
    color: "var(--editor-fg)",
  },
  { tag: t.propertyName, color: "var(--editor-cyan)" },
  { tag: [t.function(t.variableName), t.labelName], color: "var(--editor-green)" },
  { tag: [t.color, t.constant(t.name), t.standard(t.name)], color: "var(--editor-purple)" },
  { tag: [t.definition(t.name), t.separator], color: "var(--editor-fg)" },
  {
    tag: [
      t.typeName,
      t.className,
      t.number,
      t.changed,
      t.annotation,
      t.modifier,
      t.self,
      t.namespace,
    ],
    color: "var(--editor-cyan)",
  },
  {
    tag: [t.operator, t.operatorKeyword, t.url, t.escape, t.regexp, t.link, t.special(t.string)],
    color: "var(--editor-pink)",
  },
  {
    tag: [t.meta, t.comment],
    color: "var(--editor-comment)",
    fontStyle: "italic",
  },
  { tag: t.strong, fontWeight: "bold" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.link, color: "var(--editor-cyan)", textDecoration: "underline" },
  { tag: t.heading, fontWeight: "bold", color: "var(--editor-purple)" },
  { tag: [t.atom, t.bool, t.special(t.variableName)], color: "var(--editor-orange)" },
  { tag: [t.processingInstruction, t.string, t.inserted], color: "var(--editor-yellow)" },
  { tag: t.invalid, color: "var(--editor-red)" },
];

const cadencrTheme = createTheme({
  theme: "dark",
  settings: {
    background: "var(--editor-bg)",
    foreground: "var(--editor-fg)",
    caret: "var(--editor-cursor)",
    selection: "var(--editor-selection-bg)",
    selectionMatch: "var(--editor-selection-bg-soft)",
    lineHighlight: "var(--editor-line-highlight)",
    gutterBackground: "var(--editor-gutter-bg)",
    gutterForeground: "var(--editor-gutter-fg)",
    gutterBorder: "var(--editor-border)",
    // Shared with the git-diff so both code surfaces render identically — see
    // `--font-mono` / `--code-font-size` in index.css. rem-based size scales with
    // the mobile UI-zoom; neutral on desktop, where Electron's native zoom scales
    // the whole webview anyway.
    fontFamily: "var(--font-mono)",
    fontSize: "var(--code-font-size)",
  },
  styles: editorHighlightStyles,
});

/** Editor chrome that createTheme doesn't cover — height, panels, tooltip,
 *  autocomplete, matching brackets. CSS-var-driven so it tracks the theme. */
const cadencrChromeTheme = EditorView.theme(
  {
    "&": {
      height: "100%",
    },
    ".cm-panels": {
      backgroundColor: "var(--editor-bg)",
      color: "var(--editor-fg)",
    },
    ".cm-foldPlaceholder": {
      backgroundColor: "transparent",
      border: "none",
      color: "var(--editor-comment)",
    },
    ".cm-tooltip": {
      // `color` matters on light themes (Aurora): without it, the base
      // `createTheme({ theme: "dark" })` setting leaks a white text color
      // into descendants, leaving lint diagnostic tooltips white-on-white.
      border: "1px solid var(--editor-border)",
      backgroundColor: "var(--editor-bg)",
      color: "var(--editor-fg)",
    },
    ".cm-tooltip .cm-tooltip-arrow:before": { borderTopColor: "var(--editor-border)" },
    ".cm-tooltip .cm-tooltip-arrow:after": { borderTopColor: "var(--editor-bg)" },
    ".cm-tooltip-autocomplete": {
      "& > ul > li[aria-selected]": {
        backgroundColor: "var(--editor-selection-bg)",
        color: "var(--editor-fg)",
      },
    },
    ".cm-matchingBracket": { color: "var(--editor-green)", fontWeight: "bold" },
    ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 4px" },
    ".cm-buffer-search-match": {
      backgroundColor:
        "var(--editor-search-match-bg, color-mix(in srgb, var(--editor-yellow) 28%, transparent))",
      borderRadius: "2px",
      boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--editor-yellow) 55%, transparent)",
    },
    ".cm-buffer-search-match-active": {
      backgroundColor:
        "var(--editor-search-match-active-bg, color-mix(in srgb, var(--editor-orange) 60%, transparent))",
      boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--editor-orange) 100%, transparent)",
    },
  },
  { dark: true },
);

export const cadencrEditorTheme: Extension[] = [cadencrTheme, cadencrChromeTheme];
