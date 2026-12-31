# Editing this theme

This folder **is** a Cadencr theme. `theme.json` is the whole theme — there is no
build step and no code. Save the file and the running app repaints immediately.

## Check your work — run this after every edit

```sh
./check-theme          # macOS and Linux
check-theme.cmd        # Windows
```

**Do this before you say the theme is done.** A theme that fails validation is
_not applied_: the app keeps painting the last good one, so the window in front
of you looks fine while your change does nothing. The command is the app's own
gate, run on the spot — the same rules, the same wording, the same verdict you
would see in Settings → Appearance. It exits `0` when the theme is applicable
and non-zero when it is not, and prints one line per problem:

```
✗ My Theme — 2 problems. The app will not apply this theme.

  --block-tool-accent: contrast against `--block-tool-bg` is 2.76:1, below the 3.0:1 minimum
  --block-plan-accent: contrast against `--block-plan-bg` is 2.97:1, below the 3.0:1 minimum
```

Each problem names the key that caused it, so it points straight back into
`theme.json`. Fix, re-run, repeat until it says:

```
✓ My Theme — valid. Nothing is holding this theme back.
```

Cadencr maintains five files here: this one, `theme.schema.json`, `check-theme`,
and `AGENTS.md` / `CLAUDE.md`. None is tracked by git and none is part of the
theme; edits to them are overwritten. Everything else in the folder is yours.

## The one hard rule

Everything a theme can change is in this folder. **Never edit Cadencr's own
source** — its stylesheets, its TypeScript, its Rust — even if you can reach
them from here. People who install Cadencr have the app and not its source, so a
change there reaches nobody, and the app's stylesheets are shared, so a change
there rewrites every other theme at once.

The vocabulary below is closed on purpose. When something you were asked for
isn't in it, say so and stop: "that's app layout, not a theme setting" is a
correct and useful answer.

## The loop

1. Edit `theme.json`.
2. Cadencr re-reads it and re-validates it on save.
3. If it is valid, the app repaints — including this window.
4. If it is not, the theme is listed in the theme library with the problems
   spelled out, and **is not applied**. The last good look stays on screen.

Nothing in step 4 is visible from here, which is what `./check-theme` is for.

An invalid file is never destructive: nothing is lost, nothing is half-applied.
This folder is a git repository, so `git diff` shows what changed since the last
commit and `git checkout theme.json` puts back the last committed look.

## `theme.json`

| Key          | Required | What it is                                                                                                                                                                                         |
| ------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$schema`    | no       | Points at `theme.schema.json` beside it. Leave it.                                                                                                                                                 |
| `label`      | yes      | The name in the theme library, 1–64 characters. Changing it also renames this project in the sidebar.                                                                                              |
| `appearance` | yes      | `light` or `dark`. Drives `color-scheme`, the logo variant and editor fallbacks. Set it to what the theme actually _is_ — a dark palette declared `light` gets light scrollbars and form controls. |
| `cssVars`    | yes      | Every design token, as a CSS color.                                                                                                                                                                |
| `xterm`      | yes      | The terminal palette.                                                                                                                                                                              |
| `chrome`     | no       | The theme's shape rather than its palette.                                                                                                                                                         |

### `cssVars`

A closed set: every required token must be present and no unknown key is
allowed. `theme.schema.json` enumerates them, and the file you are editing
already has all of them. A handful more are _optional_ — see "Chrome tokens"
below.

Values are CSS colors — `#rrggbb`, `rgb()`, `hsl()`, `oklch()`, with or without
alpha. A value may also be a single `var(--other-token)` reference to another
token in this theme, which is how the shipped themes avoid repeating themselves.

Two things get rejected:

- **`hsl(var(--x))`** and friends. These tokens hold whole color _values_, not
  HSL channel triples, so wrapping one in a color function produces nothing. It
  is the single most common way to break a theme.
- **Illegible pairs.** Body text against its surface must clear 4.5:1; buttons,
  hover fills and block headers must clear 3:1. The message names both tokens and
  the ratio you achieved.

Translucent surfaces are fine and are measured composited over `--background` —
a glass `--card` is judged as it is actually seen.

#### Chrome tokens

These chrome tokens are optional. They color the shapes a theme opts into through
`chrome`, and each has a fallback derived from the palette, so leave them out
unless the derived one is wrong.

| Token              | Paints                                         | When it applies                                   |
| ------------------ | ---------------------------------------------- | ------------------------------------------------- |
| `--tab-track-bg`   | tab strip background                           | block tabs                                        |
| `--pane-border`    | the page edge or pane hairlines                | rail or terminal chassis, segmented or block tabs |
| `--tab-block-bg`   | selected tab background in the focused pane    | block tabs                                        |
| `--tab-block-fg`   | selected tab text and icon in the focused pane | block tabs                                        |
| `--prompt-marker`  | input caret (block where supported)            | terminal chassis                                  |
| `--prompt-surface` | composer input background                      | terminal chassis                                  |
| `--prompt-border`  | focused composer outline                       | terminal chassis                                  |
| `--section-ink`    | sidebar section headings                       | terminal chassis                                  |
| `--message-stripe` | leading rule on user prompts                   | terminal chassis                                  |

Segmented tabs have no color of their own: their strip is `--sidebar`, the
selected tab is the surface of its pane (`--background`), and its outline is
`--pane-border`, tinted with `--primary` in the pane that has the keyboard. A
terminal's tab is `--terminal-bg`, like its content. To
recolor them, change those — not the app's stylesheet, which would change every
theme at once. `--tab-track-border` and `--tab-active-bg` are still accepted for
themes written before that, and paint nothing.

Block tabs and the terminal chassis work independently. For a terminal-style
workspace, set `"chassis": "terminal"` and `"tabs": "block"` in `chrome`.
The two tab styles keep separate selection colors so you can switch styles
without recoloring the active tab. Check `--tab-block-fg` against `--tab-block-bg` and `--prompt-marker`
against `--prompt-surface` when overriding their defaults. Unfocused panes
use `--accent` and `--accent-foreground` for the selected tab.

The shadow the same chrome uses, `--page-shadow`, is _not_ a theme token: it holds
a `box-shadow` value rather than a color, and a theme's vocabulary is colors. It
stays Cadencr's.

#### Sixth chart color

`--chart-6` is optional as well: the sixth categorical color, after
`--chart-1`…`--chart-5` (the marketplace tints skills with it). Without it
Cadencr mixes `--chart-2` and `--chart-4`. Set it to a hue the other five don't
use, at the same lightness and chroma.

### `chrome`

Optional. A theme that omits it is flat, with underlined tabs and nothing behind
the app — which is the right answer for most themes.

```json
"chrome": {
  "chassis": "rail",
  "tabs": "segmented",
  "texture": {
    "base": "#131416",
    "halos": [],
    "motion": "circular",
    "drift": 12,
    "image": null,
    "grain": null,
    "veil": false,
    "intensity": 1.0
  }
}
```

| Key       | Values                            | Effect                                                                                                                                                                                                                                                                                                             |
| --------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `chassis` | `flat`, `rail`, `terminal`        | `rail` tucks the page into the sidebar as a raised card with a rounded top-left corner, sharing one continuous header band. `flat` sits full-bleed under its own header. Only desktop uses the rail. `terminal` uses the selected monospace font across the UI, square corners, section markers and a block caret. |
| `tabs`    | `underline`, `segmented`, `block` | Choose an underline, a tab that joins its pane or a solid rectangular selection. Block tabs default to `--primary` and `--primary-foreground`.                                                                                                                                                                     |

`segmented` draws the selected tab as part of the pane under it, on a strip in
the sidebar's color, so `--sidebar` and `--background` need to differ enough for
the tab to stand out. With the `rail` chassis, that strip is one surface with the
sidebar and the header: the page then has no edge and no rounded corner.

#### `texture`

What is painted behind the app, composited bottom to top: `base`, then `halos`,
then `image`, then `grain`, then `veil`. Every layer is optional; leaving them
all out costs nothing at all, because nothing is rendered.

**`base`** — a flat color, or `null`. Setting it also hands the page background
to the texture. That matters beyond looks: `backdrop-filter` glass only paints
when the backdrop root is opaque, so a theme with translucent surfaces over a
texture needs a `base`.

**`halos`** — an array of up to 8 drifting fields of blurred color. Each one is a
full-screen layer the compositor repaints, which is why the cap is low.

| Field     | Range        | Meaning                                                                              |
| --------- | ------------ | ------------------------------------------------------------------------------------ |
| `color`   | a CSS color  | Usually carries its own alpha.                                                       |
| `size`    | `1 … 400`    | Diameter, in `vw`.                                                                   |
| `x`       | `-200 … 200` | Center, as a percentage of viewport width. Outside 0–100 anchors it off-screen.      |
| `y`       | `-200 … 200` | Center, as a percentage of viewport height.                                          |
| `blur`    | `0 … 400`    | Blur radius in px. Large is the point — a halo should read as a field, not a circle. |
| `opacity` | `0 … 1`      |                                                                                      |

**`motion`** — optional animation mode shared by all halos. Omit it to let
moving halos drift near their authored anchors. Set it to `circular` to make
moving halos orbit the viewport center. `still` holds halos in place, `lava`
morphs them organically, and `glow` pulses their opacity.

**`drift`** — `0 … 600` seconds. Sets the animation duration for every halo.
A smaller value makes the motion faster. `0` keeps all halos still and
freezes the current positions in `lava` mode. The `still` mode ignores the
duration. Omit the shared `drift` to keep the durations of an older theme.
A legacy halo with a zero or omitted duration stays at its authored anchor.

**`image`** — a file from this folder. Drop it in beside `theme.json` and name
it; Cadencr reads and inlines it, so it travels with the theme.

| Field     | Range                      | Meaning                                                                                                     |
| --------- | -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `asset`   | a file name                | `paper.png` — never a path, never a URL. `png`, `jpg`, `jpeg`, `webp`, `gif`, `svg`, `avif`, up to 512 KiB. |
| `opacity` | `0 … 1`                    |                                                                                                             |
| `blend`   | see below                  |                                                                                                             |
| `fit`     | `tile`, `cover`, `contain` |                                                                                                             |
| `scale`   | `4 … 4096`                 | Tile size in px. Ignored unless `fit` is `tile`.                                                            |

**`grain`** — fine generated noise. The speckle is Cadencr's; the theme picks its
color and strength, so it tints with the palette instead of being baked in.

| Field     | Range       | Meaning                                        |
| --------- | ----------- | ---------------------------------------------- |
| `color`   | a CSS color |                                                |
| `opacity` | `0 … 1`     | Light themes want far less than dark ones.     |
| `blend`   | see below   | `screen` on dark, `multiply` on light.         |
| `scale`   | `4 … 2048`  | Tile size in px. Smaller reads as finer grain. |

**`veil`** — `true` washes the finished field back down with `--background` so
the UI above it stays legible. Worth turning on for anything lively.

**`intensity`** — `0 … 2`, default `1.0`. Multiplier applied to every halo's
opacity at render time. `0` hides all halos; `2` doubles them (capped at 1.0
per halo).

`blend` is one of `normal`, `multiply`, `screen`, `overlay`, `soft-light`,
`hard-light`, `difference`, `luminosity`.

## When something is wrong

Every problem is reported against the key that caused it —
`chrome.texture.halos[1].opacity`, `--foreground`, `xterm.red`. Unknown keys
inside `chrome` are rejected rather than ignored, so a misspelling tells you
instead of quietly doing nothing.

Run `./check-theme` to read them. The same list appears on the theme's card in
Settings → Appearance, for the human.
