---
name: keyboard-shortcuts
description: >
  Use whenever adding, modifying, renaming, or fixing a keyboard shortcut in
  the Cadencr desktop frontend. Trigger on phrases like "add a shortcut",
  "bind a hotkey", "rebind", "remap", "record a shortcut", "shortcut doesn't
  work", "Cmd+X / Ctrl+X / hotkey fires the wrong thing", or any change
  touching packages/desktop/src/hooks/useShortcut.ts, useGlobalShortcut.ts,
  useAppHotkeys.ts, packages/desktop/src/lib/shortcuts/, or
  packages/desktop/src/components/shortcuts/. Especially trigger when a
  shortcut misfires on AZERTY, QWERTZ, Dvorak, Colemak, or any non-QWERTY layout.
user-invocable: true
---

# Keyboard shortcuts

Every customizable hotkey in the Cadencr desktop frontend flows through one
registry-backed pipeline, and every key press is matched by
`@tanstack/hotkeys` behind a thin project layer. The rules below keep
matching layout-aware for non-QWERTY users and make sure every binding shows
up in the help modal (⌘⇧?) and the command palette.

## Architecture map

```
entries-*.ts → entries.ts → registry.ts   catalog: ids, default keys, scopes, descriptions
   │
   ▼
resolve.ts           → tokens → engine string ("mod" stays TanStack's platform-aware `Mod`)
   │
   ▼
overrides.ts         → Zustand store of user-customized bindings
   │
   ▼
useShortcut.ts       → id-based hooks (the only way feature code binds a registry shortcut)
   │
   ├─► useAppHotkeys.ts       form-aware path (@tanstack/react-hotkeys)
   └─► useGlobalShortcut.ts   capture-phase path (window keydown, capture)
            │
            ▼
       lib/shortcuts/match.ts → compileHotkeyMatcher: the capture-phase matcher, pure
```

Both paths expand every combo through `lib/shortcuts/character-hotkeys.ts`
(`expandCharacterHotkey`) before TanStack matches it.

| File                                          | What it owns                                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `lib/shortcuts/entries.ts` (+ `entries-*.ts`) | The `SHORTCUTS` entries, split by area. `registry.ts` re-exports them with the scope index.                      |
| `lib/shortcuts/resolve.ts`                    | `tokensToHotkeyString`, `resolveHotkeyTrigger` (expands `1-9` ranges and `altKeys`), `getRegistryShortcut`.      |
| `lib/shortcuts/overrides.ts`                  | User-customized bindings (Zustand), `useResolvedShortcut`.                                                       |
| `lib/shortcuts/character-hotkeys.ts`          | Layout-robust variants for punctuation: optional Shift, `exactKeys` gates on `event.key`, `?` and `+` positions. |
| `lib/shortcuts/hotkey-compat.ts`              | Key-name aliases and input-skipping semantics TanStack dropped in 0.33.                                          |
| `lib/shortcuts/match.ts`                      | `compileHotkeyMatcher(shortcut, platform?)`: what `useGlobalShortcut` fires on, usable outside React.            |
| `lib/shortcuts/combo.ts`                      | Recording a user's combo (`recordKeyPress`) and conflict checks (`findRegistryConflict`).                        |
| `lib/shortcuts/recording.ts`                  | `beginShortcutRecording` / `isRecordingShortcut`: both engines stand down while a recorder listens.              |
| `hooks/useShortcut.ts`                        | The four id-based hooks.                                                                                         |
| `hooks/useScopedHotkeys.ts`                   | Tab-focus-gated wrappers.                                                                                        |
| `hooks/useShortcutLabel.ts`                   | `useShortcutKeys(id)` / `useShortcutLabel(id)`: a binding's display, overrides included.                         |
| `components/shortcuts/ShortcutRecorder.tsx`   | The reusable "press keys…" recorder, with `useRegistryConflictCheck`.                                            |

Paths are relative to `packages/desktop/src/`.

## Rules

### 1. Register before binding

Every customizable shortcut **must** have an entry in one of the
`lib/shortcuts/entries-*.ts` files. Components then bind by `id`, never by
literal combo string. A shortcut missing from the registry is undocumented
(the help modal and the palette won't show it) and not rebindable.

### 2. Bind through the id-based hooks

Pick one of the four in `hooks/useShortcut.ts`:

| Hook                                                | When to use                                                               |
| --------------------------------------------------- | ------------------------------------------------------------------------- |
| `useShortcut(id, cb, opts?)`                        | Default. Form-aware, through `useAppHotkeys`.                             |
| `useScopedShortcut(id, cb, scope, opts?)`           | Form-aware + gated on which feature-workspace tab has focus.              |
| `useGlobalShortcutById(id, cb, opts?)`              | Capture-phase: fires before CodeMirror or the terminal swallow the event. |
| `useScopedGlobalShortcutById(id, cb, scope, opts?)` | Capture-phase + tab-focus gate.                                           |

Do **not** call `useGlobalShortcut(rawString, …)` or `useAppHotkeys` directly
from a feature file. The raw hooks exist for non-customizable bindings
(digit grids, vim chords, bare-escape dismissals) and for combos the user
chose themselves (saved-layout shortcuts), which are not registry entries.

Both engines stand down in a workspace the pool keeps mounted but hidden
(`useWorkspaceActivity`) and while a `ShortcutRecorder` listens. A new
engine or raw listener must check the same two things.

### 3. Use `"mod"` for the platform-correct ⌘/Ctrl

In registry entries write `keys: ["mod", "k"]`. TanStack resolves `Mod` to
Meta on macOS and Control on Linux. Never hardcode `"meta"`; `"ctrl"` means
the literal Control key (⌃ on macOS).

### 4. Let the engine match letters: never `e.code` for a letter

TanStack matches a letter by what the layout types (`event.key`) and falls
back to the key position only when the typed character can't name a
shortcut: a Control character, macOS Option's `¬`, a non-Latin letter. On
macOS with Option it reads the key cap from the legacy `keyCode`. That is
what makes ⌘A work on AZERTY, where the A key sits on `KeyQ`.

Never match a letter on `KeyboardEvent.code` yourself:

```ts
// WRONG — physical position, breaks every letter shortcut on AZERTY/QWERTZ
if (e.code === "KeyQ") quit();
```

Audit:

```bash
grep -rn "e\.code === ['\"]Key" packages/desktop/src
```

Expected result: no hit outside tests.

### 5. Punctuation and digits: extend `character-hotkeys.ts`

What a punctuation key types depends on the layout and on Shift (`/` → `?`,
`[` → `{`, and on AZERTY the digit row types `&é"'`). `expandCharacterHotkey`
turns one registry combo into the variants that type the right character:

- an unshifted single character also fires with Shift, gated on
  `exactKeys` (the `event.key` that must arrive), except `[` and `]`, whose
  Shift variants are chords of their own;
- `?` and `+` are matched on every position that types them;
- on the capture-phase path, an Alt/Option digit chord (⌘⌥1) also matches
  by `DigitN` position (`matchesAltDigitByCode` in `match.ts`), since Option
  and AZERTY change what the digit key types.

A new punctuation shortcut that misfires on some layout gets a variant here,
not an `e.code` check in the feature.

### 6. Recording a user's combo goes through the matcher

`ShortcutRecorder` records a press with `recordKeyPress`, which keeps the
first spelling of the press that `compileHotkeyMatcher` actually fires on.
A key no spelling matches is refused with a message, so a binding never
saves fine and then stays silent. Conflicts are found the same way:
`findRegistryConflict` / `comboCollides` ask whether an existing binding,
as the capture-phase matcher reads it, fires on the recorded press (and on its Shift twin when Shift passes). Don't
compare combo spellings: modifier order, Shift aliasing and digit ranges
make different spellings fire on the same press.

On macOS a recorded app-wide combo needs ⌘ or ⌃: Option alone types
characters (`™`, `~`, `[`). On Linux Alt is accepted.

### 7. Show a binding with the label hooks

`useShortcutKeys(id)` (key glyphs for `ShortcutTooltip`, `KbdChord`) and
`useShortcutLabel(id)` (one compact string) include the user's overrides
and are memoized. Don't assemble `formatCombo(useResolvedShortcut(id).keys)`
by hand.

## Adding a new shortcut — checklist

1. **Register** in the matching `entries-*.ts`:
   ```ts
   {
     id: "my-action",
     keys: ["mod", "shift", "k"],
     scope: "global",
     describe(t) {
       return t("shortcuts.descriptions.my-action", "Do the thing");
     },
   },
   ```
   Add the description key to the six i18n catalogs.
2. **Bind** from the feature via the matching id-based hook:
   ```ts
   useShortcut("my-action", () => doTheThing(), { preventDefault: true });
   ```
3. **Check for clashes.** `registry.test.ts` has `clashesWith(id, scopes)`,
   which presses the chord on macOS and Linux and lists every shortcut that
   fires. Assert the scopes that must stay free.
4. **Test** firing on QWERTY _and_ on a layout where `e.key` and `e.code`
   disagree. The `fireKey` helper in `hooks/useGlobalShortcut.test.ts`
   takes `key` and `code` separately for this reason.
5. **Run**:
   ```bash
   pnpm --filter @cadencr/desktop exec vitest run src/hooks/useGlobalShortcut.test.ts src/lib/shortcuts
   pnpm --filter @cadencr/desktop ts-check
   pnpm lint
   ```

## Debugging "shortcut fires the wrong action"

1. Ask which keyboard layout and OS the user is on (AZERTY, QWERTZ, Dvorak
   and Colemak permute QWERTY positions; macOS Option rewrites letters).
2. In devtools, log `e.key`, `e.code`, `e.keyCode` and the modifiers for the
   offending press, then check it against the combo with
   `compileHotkeyMatcher(trigger, platform)(event)`.
3. Confirm the registry entry uses `"mod"`, not `"meta"`.
4. Confirm the feature binds via an id-based hook (search for the id in
   `packages/desktop/src/`).
5. For punctuation or digits, check which `expandCharacterHotkey` variant
   should match and what `exactKeys` it requires.
6. If another action fires too, run `clashesWith` on the chord: two
   bindings in scopes active at the same time both fire.
