# Marketplace listing media of the official plugins

This tree holds the **listing media** of the official plugins kept in this
repository: the main visual (`icon`) and the screenshot gallery shown on their
marketplace detail page. It is publication input only. Nothing here belongs to
any distribution archive: a theme archive still contains only `theme.json`, and
provider and language-server packages never include these files.

## Layout

```text
plugins/media/
├── README.md
└── <kind>-<id>/          kind: provider | theme | lsp | page
    ├── media.json
    ├── icon.png          512 × 512
    └── gallery-<n>.webp  2880 × 1800 (1440 × 900 CSS px at 2×)
```

| Folder                           | Plugin                                                                |
| -------------------------------- | --------------------------------------------------------------------- |
| `provider-cursor`                | [`providers/cursor`](../providers/cursor)                             |
| `provider-antigravity`           | [`providers/antigravity`](../providers/antigravity)                   |
| `theme-<id>` (11 folders)        | [`themes/<id>`](../themes)                                            |
| `page-<id>` (1 folder)           | [`pages/<id>`](../pages)                                              |
| `lsp-typescript-language-server` | [`lsp/typescript-language-server`](../lsp/typescript-language-server) |

Each `<kind>-<id>/` folder is closed: it contains `media.json` and exactly the
images that file names, with lowercase extensions. Keep notes and source art
out of these folders. `media.json`:

```json
{
  "schema_version": 1,
  "target": { "kind": "theme", "id": "ember" },
  "icon": { "path": "icon.png" },
  "gallery": [{ "path": "gallery-1.webp", "caption": "What the image shows" }]
}
```

## Limits

| Image   | Formats         | Size                           | Pixels                      | Caption                              |
| ------- | --------------- | ------------------------------ | --------------------------- | ------------------------------------ |
| Icon    | PNG, JPEG, WebP | ≤ 1 MiB                        | square, 64–2048 per side    | none                                 |
| Gallery | PNG, JPEG, WebP | ≤ 8 MiB each (aim for ≤ 2 MiB) | ≤ 8192 per side, 1–8 images | optional, 1–160 printable characters |

SVG is never accepted. The app verifies each downloaded image (size, SHA-256,
sniffed type and header dimensions) against its signed catalog entry, so the
declared values must match the bytes.

## Icons

- **Providers.** Each provider's listing icon rasterizes its package's
  official mark (`providers/<id>/icon.svg`, see each README's "Connector
  artwork") without altering the mark itself. The marks belong to their owners
  (Cursor: Anysphere; Antigravity: Google); the connectors' Apache-2.0 license
  does not cover them.
  - `provider-cursor/icon.png` is the Cursor app icon drawn full bleed.
  - `provider-antigravity/icon.png` is the Antigravity mark drawn at 368 px
    (72 %, the inset installed provider icons use) and centered on a
    transparent canvas. The app shows a transparent icon over the mark's tile,
    never over its initials.
- **Themes.** Each icon is a miniature of the app layout drawn only from that
  theme's `theme.json` tokens, identical in geometry for the eleven themes so
  they compare at a glance and stay legible at 32 px (SVG, 512-unit canvas):

  | Shape                                                                                            | Token                                                                                          |
  | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
  | Tile `4,4 504×504 rx112`, 6-unit edge                                                            | `--background`, edge `--border` (55 % light, 35 % dark)                                        |
  | Rail `60,64 116×384 rx36`                                                                        | `--sidebar`                                                                                    |
  | Rail items `84,96/146/196/246 68×30 rx15`                                                        | first `--primary`, others `--muted-foreground` at 30 %                                         |
  | Panel `196,64 256×384 rx36`                                                                      | `--card`                                                                                       |
  | Title `224,96 150×28 rx14`                                                                       | `--foreground`                                                                                 |
  | Lines `224,142 200×18` and `224,174 160×18`, rx9                                                 | `--muted-foreground` at 80 %                                                                   |
  | Code block `224,214 200×132 rx22`                                                                | `--code-bg`                                                                                    |
  | Tokens `246,238 56×16`, `312,238 88×16`, `266,272 72×16`, `348,272 40×16`, `246,306 96×16` (rx8) | `--editor-purple`, `--editor-cyan`, `--editor-green`, `--editor-orange`, `--editor-fg` at 70 % |
  | Action `224,370 200×50 rx25` with label `290,389 68×12 rx6`                                      | `--primary`, `--primary-foreground`                                                            |

- **TypeScript language server.** The official TypeScript logo,
  [`ts-logo-512.svg`](https://github.com/microsoft/TypeScript-Website/blob/v2/packages/typescriptlang-org/static/branding/ts-logo-512.svg)
  from the TypeScript website's branding assets, drawn full bleed. Microsoft
  owns the logo.

- **Pages.** The official mark of the tool, the same as the page's sidebar icon
  (`pages/<id>/icon.svg`), in white at 320 px on the `#111213` tile
  `4,4 504×504 rx112` with a 6-unit `#2a2c2e` edge. The tool's owner owns the mark,
  and the Apache-2.0 license does not cover it.
  - `github-issues`: `mark-github-24.svg` of
    [Octicons](https://github.com/primer/octicons), used to say which service the page
    reads ([GitHub's rules](https://github.com/logos)).

SVGs are rasterized with headless Chrome at 4× (`--force-device-scale-factor=4`,
transparent background) and downsampled to 512 × 512 with ImageMagick
(`-filter Lanczos`, `PNG32`). ImageMagick's own SVG renderer drops stroked
paths, so do not use it directly.

## Screenshots

Every gallery image is a real capture of the running app: no mockups and no
retouching. Captures come from an isolated QA run (`.agents/skills/qa/SKILL.md`)
of the Electron dev app, so the sidebar shows the `DEV` badge.

### Capture settings

- Viewport: CDP `Emulation.setDeviceMetricsOverride` with `width: 1440`,
  `height: 900`, `deviceScaleFactor: 2`, `mobile: false`, applied in the same
  CDP session as the interactions (the override ends with the session).
- Image: `Page.captureScreenshot` (PNG) → `cwebp -q 90 -m 6 -metadata none`.
  Keep whichever of the WebP and the optimized PNG is smaller (WebP so far,
  150–215 KB per image).
- Pointer parked on the empty title bar, overlay scrollbars faded, no toasts.

### Environment

1. `pnpm qa:build --marketplace` then `pnpm qa:up --marketplace`: the
   marketplace build carries the signed catalog pins needed to install the
   providers and the language server.
2. A neutral demo Git project, `acme-web`: `src/cart.ts`, `src/catalog.ts`,
   `src/money.ts`, `src/index.ts`, `package.json`, `tsconfig.json`, a README,
   `CLAUDE.md` and `AGENTS.md` (reply in English, TypeScript conventions, no
   scratch files) and `.claude/settings.json` with `{"language": "English"}`,
   which overrides a non-English Claude Code user setting. Register it as the
   only project. Commit as a neutral author.
3. Keep the default transcript verbosity (**Compact flow**). Collapsed or
   maximal tool rows and the integrated terminal show absolute paths and the
   operator's shell prompt; never capture them.
4. Agent turns run in a **New worktree** feature, one feature per item.

### Themes

Copy each `plugins/themes/<id>/theme.json` to
`<run>/app/plugins/themes/<id>/theme.json` (the user-theme folder next to the
run's settings directory; `GET /api/themes` must list it without issues). Select
it with the workspace settings `theme_follow_system = "false"` and
`theme_current = "user:<id>"`; the app repaints live. The same feature is
captured for all eleven themes:

1. **Agent tab**, transcript scrolled to the top, after a Claude Code turn with
   Haiku 5.5. Prompt: _Add an applyDiscount(cart, percent) helper to
   src/cart.ts that returns the discounted subtotal in cents (round down, clamp
   percent to 0–100) and export it from src/index.ts. Reply with a one-line
   summary and a short usage example._
2. **Git tab**, Changes view, unified diff of that turn.
3. **Editor tab** with `src/cart.ts` open and `src` expanded in the file tree.

### Providers

Install the provider from **Marketplace → Providers → Install**, then restart
the service: installed providers register at service start. The provider CLI
must be installed and signed in on the host (`agent` for Cursor, `agy` for
Antigravity). Never use the provider's **Update** prompt during a capture: it
updates the host's real CLI.

1. The conversation, a real turn of that provider in its own feature.
   - Cursor, model **Auto**, mode **Agent**, access **Default**: _Add a
     searchProducts(products, query) helper to src/catalog.ts that matches the
     query case-insensitively against product names and tags, and export it
     from src/index.ts. Reply with a one-line summary and a short usage
     example._ then _Show me the new function and the updated export line._
   - Antigravity, model **Gemini 3.8 Flash**, mode **Accept edits**: _In
     src/catalog.ts, add `export function priceRange(products: Product[]): { min:
     Cents; max: Cents } | null` (null for an empty list), and add it to the
     catalog export line in src/index.ts. Edit only those two files, then reply
     with a one-line summary and the function in a TypeScript code block._
     Approve only read-only requests such as `git status` and `git diff`.
2. The model picker open on the provider's models.
3. The mode (autonomy) picker open.

### Pages

A page is a native view above the window, so `Page.captureScreenshot` on the
window leaves its place empty. Capture both targets in the same state (the window,
then `cadencr-tab://<id>/`) and place the second at the bounds of the
`data-plugin-page` element; nothing else is composed. The pull requests come from a
local server standing in for the tool ([dev hosts](../../docs/CUSTOM_TABS_GUIDE.md#try-a-page-against-a-local-server)),
never from a real account.

1. The changes of a pull request, on what a real agent turn found in it.
2. The list of pull requests of one repository.
3. The overview of the same pull request.

### TypeScript language server

Open a `.ts` file in the Editor tab: the editor offers **Add language tools for
typescript?**; choose `typescript-language-server` and **Install** (it lands in
the run's data directory). Then, in the Claude Code feature's `src/cart.ts`:

1. Completions: append `export function itemCount(cart: Cart): number {` and
   `return cart.items.`, then press `Ctrl+Space`.
2. Hover: point at the `applyDiscount` declaration (signature and doc comment).
3. Diagnostics: finish the line as `return cart.items.length.toFixed(0);` and
   `}`, then point at the underlined `return`.

## Regenerating

Regenerate after a visual change to the app, a theme palette, a provider's
models or modes, or the editor. Keep the folder names, file names and scene
order so listings stay comparable, update captions in `media.json` when a scene
changes, and verify every file against the limits above.
