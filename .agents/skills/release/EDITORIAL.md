# The words of a release

What the developer validates at [step 4](SKILL.md#4-have-the-words-validated) of an app release. Bring finished drafts, not questions about what to write.

## Changelog

Add the section of the tag to `CHANGELOG.md`. The release workflow publishes that exact section as the GitHub release page, and the app shows it after an update.

- Include the previous tag version and the release date; do not include the previous tag commit hash.
- Write around user impact: what changed for users, what got better, and what was fixed. Stay factual and concise.
- Use emoji-prefixed section headings for the standard groups, such as `### ✨ Added`, `### 🔧 Changed`, and `### 🐛 Fixed`.
- Inspect the relevant commit diffs, linked GitHub issues, and linked PRs before wording each line; avoid vague summaries that hide the actual user-facing issue.
- Use one bullet per new user-facing feature, even if that feature was merged, fixed, polished, or refactored multiple times before the release. Fold those pre-release fixes into the feature bullet instead of listing them again as `Fixed` bullets.
- A new feature may take a longer description when that explains it better. Prefer one rich, publish-ready line over several short bullets for the same feature.
- Reserve `Fixed` bullets for independent bug fixes or regressions that are not merely follow-up work for a newly added feature.
- Prefix every bullet with one existing GitHub label scope in bold square-bracket form, for example `[**Desktop**]`, `[**Backend**]`, `[**provider:codex**]`, or `[**provider:claude**]`. Prefer the label of the linked issue or PR, and the most user-relevant area or provider when there are several. Without one, use `gh label list` and the affected files to choose an existing label; do not invent scope names.
- End each bullet with `— [@handle](https://github.com/handle).` for every human contributor who materially authored the item, across all the PRs and commits it folds together. Do not add wording such as `contributed by`. Credit each contributor once per line; exclude bots, merge-only identities, and the release-preparation commit author.
- Describe a plugin as available in the marketplace only after its signed catalog entry is verified. The plugins of this release come later: leave their news out.
- Images are optional. Add one when it helps explain a user-facing change, and follow [Changelog images](#changelog-images-optional).

## Guides

Decide whether each major new concept of the release deserves an in-app guide, and add the ones it does.

- A new guide goes in the file of its group in `packages/desktop/src/lib/guides/catalog/`, then at its place in the learning order of `guide-catalog.ts`, with `introducedIn` set to the released version, the `place` that shows it (`useOpenGuide.ts` takes the user there), its anchors, its illustration and its copy in the six catalogs. The feature's screen calls `useGuideMoment` so the guide opens there. Several guides in one release play as a tour, newest first in the catalog's order.
- Check that the `introducedIn` of every guide added since the previous tag matches the version being released.

## News post

A minor or major version gets a post, with visuals. A patch does not, unless the developer's notes ask for one.

- Choose the angle yourself from the feature that matters most to users, or from the developer's notes when they give one. State it in one sentence at step 4, so that it can be corrected.
- Create the post under `packages/landing/src/content/news/`, with the release version in its name, for example `cadencr-v0-2-0.mdx`. Read the latest one for tone and structure: a section per major feature, and one that groups the others.
- Sell the release clearly while remaining accurate.
- Write as if the release had already shipped: `is available now`, with a direct link to the release. Never use staging language such as `once the release is live`, `will be available`, or `once publication finishes`.
- Open with an abstract announcement graphic, and illustrate the features with authentic app screenshots: see [Landing news visuals](#landing-news-visuals).
- Read the post on the local landing site, desktop and mobile, before showing it: `pnpm --filter @cadencr/landing dev`. Keep that server running for the developer.

## Landing news visuals

Use this preferred Cadencr direction unless the developer gives a different brief. The [v0.14.0 announcement](../../../docs/changelog/v0.14.0/everyday-improvements.png) is the approved reference for tone and restraint, not a template to repeat literally.

### Announcement image

- Aim for a premium, abstract, minimal composition: generous negative space, a clear focal point, and very few elements. Use the graphite/emerald palette from `packages/brand/` and `DESIGN.md`. Keep the brand signature optional; when included, use the official Cadencr symbol alone, without the `CADENCR` wordmark.
- Choose one simple visual metaphor for the release's main feature. For custom tabs, a large emerald **+** with a few quiet, overlapping tab shapes conveys adding your own tools. Adapt the metaphor to later releases; do not reuse the plus by default.
- Keep copy sparse: a short feature title, an optional one-line tagline, and the release version. Keep the main feature motif prominent, and check that the title and any included symbol remain legible when reduced inside the changelog modal or news article; judge their size there, not only on the full-resolution export.
- Keep full application windows, detailed graphs, code, controls, and feature inventories out of the announcement composition. Avoid technical diagrams, explanatory arrows, numbered callouts, and classroom-style infographics.
- Do not add labels such as “Interface preview” or “sample data” to the artwork. Keep the image clean and ensure the surrounding article accurately describes what it represents.
- Prefer simple vector/CSS geometry for brand-led artwork when it gives a more faithful result; use image generation when the concept benefits from an illustration. Do not fabricate a detailed product interface for the hero.

### Feature screenshots in the article

- Use authentic captures of the running Cadencr interface to demonstrate the features discussed in the corresponding sections. For custom tabs, show a useful tab actually open in the workspace, such as Files graph with its treemap of changed files.
- Frame the feature clearly while retaining enough app context to show where it lives. A focused crop is useful; a reconstructed window or an AI-generated interface is not a product screenshot.
- Capture a window large enough to show the feature at work, with text that stays readable at the article's width.
- Add a short caption explaining the practical benefit and alt text describing the visible feature. Keep screenshots separate from the abstract announcement image.

### Assets and verification

- A landscape announcement image around 1600 × 900 is a useful starting point. Check that the motif and short title remain readable at article and in-app changelog sizes.
- When sharing the announcement image with the changelog, commit one source asset under `docs/changelog/vX.Y.Z/`, import it into the news MDX, and reference its tag-pinned raw URL in the changelog. A release-wide announcement image can sit directly below the release heading.
- Store article-only screenshots under `packages/landing/src/assets/news/vX.Y.Z/` and use the existing `DocScreenshot.astro` component. Compress assets, preserve sharp UI text, and verify the article on desktop and mobile.

## Changelog images (optional)

For an abstract announcement graphic or a screenshot of a new feature, use this technique so it renders in the in-app changelog dialogs:

1. **Commit the image to the repository** under `docs/changelog/vX.Y.Z/`, in the release preparation commit, with a descriptive kebab-case name (`docs/changelog/v0.14.0/sidebar-presets.png`).
   - Formats: PNG, JPEG, GIF, WebP, AVIF, or SVG. Hard limit 10 MB; compress screenshots and aim for well under 1 MB.
2. **Reference it by its raw GitHub URL pinned to the release tag**, on its own line indented under the bullet it illustrates, with alt text describing what it shows:

   ```md
   - [**Desktop**] Added sidebar presets … — [@handle](https://github.com/handle).

     ![Sidebar with the Supervise preset applied](https://raw.githubusercontent.com/merkr-software/cadencr/vX.Y.Z/docs/changelog/vX.Y.Z/sidebar-presets.png)
   ```

   - To constrain the size, use HTML instead: `<img src="https://raw.githubusercontent.com/…" alt="…" width="720">`.
   - `https://github.com/merkr-software/cadencr/blob/<ref>/<path>?raw=true` and `…/raw/<ref>/<path>` also work, but prefer the `raw.githubusercontent.com` form.

3. **Do not use** relative paths (`docs/changelog/…`), images hosted on any other site, or GitHub drag-and-drop uploads (`github.com/user-attachments/…`). The desktop app only loads files committed to `merkr-software/cadencr` (its CSP blocks remote images, so the main process fetches them from that repository only); anything else shows as an "image unavailable" chip.
4. **Verify after pushing the tag.** The tag-pinned URL returns 404 until `git push origin vX.Y.Z`, so check it once the release exists:

   ```bash
   curl -sI "https://raw.githubusercontent.com/merkr-software/cadencr/$TAG/docs/changelog/$TAG/<name>.png" | head -1
   ```

   Pinning to the tag (not `main`) keeps old release notes intact if the image is later moved or deleted.
