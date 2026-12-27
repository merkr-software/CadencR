# Official pages

The [pages](../../docs/CUSTOM_TABS.md#11-pages) of the CadencR sidebar, each its own
plugin. There is one: **GitHub** (`github-issues`). It lists the pull requests and
issues of your projects, shows a pull request with its changes, and lets you review,
answer and merge it, or have an agent work on it.

It uses the public contract only (`@cadencr/tab-sdk`, `@cadencr/tab-kit`, the
scopes any author can ask for), so it doubles as an example.

- **Connection.** The account of **Settings → Git**. The page never sees its token.
- **Permissions.** `projects:read`, `issues:read`, `issues:write`, `pulls:read`,
  `pulls:write`, `pulls:merge`, `conversations:prepare`.
- **What it writes.** Only what the user sends: a comment, a review, a state, a
  merge. It waits for GitHub's answer, then reads again, and never shows a change
  that was not accepted.
- **Agents.** It opens a draft the user reads before sending. What people wrote on
  GitHub travels in the attached ticket, marked as external, never in the draft
  (`src/agents/start.ts`). An agent's review comes back as findings that only the
  user sees, and that they add to their own review or dismiss.

## Layout

`github-issues/` holds `tab.json`, `icon.svg` and `src/`:

| Folder        | Holds                                                                        |
| ------------- | ---------------------------------------------------------------------------- |
| `pulls/`      | The list, the page of one pull request, its merge box, what each status says |
| `diff/`       | A file of the pull request over the kit's diff, and the lines picked in it   |
| `review/`     | The files to read, threads, findings, and the review not sent yet            |
| `discussion/` | Comments, the timeline and the composer                                      |
| `issues/`     | The list and the page of one issue                                           |
| `agents/`     | The drafts and tickets for an agent, and the conversations started           |
| `lib/`, `ui/` | What they share                                                              |
| `testing/`    | The page over the SDK's test host, for the tests                             |

`package-templates/` holds the marketplace metadata. To add a page, make a folder and
add it to `PAGES` in `scripts/pages.mjs`, to `package-templates/` and to
`../release-policy.json`.

## Work on it

```sh
pnpm build:plugin:pages   # compiles every dist/, which Git ignores
pnpm test:plugin:pages
pnpm check:plugin:pages   # format, lint, types, unused code, reviewed digests, author templates compile
pnpm update:plugin:pages  # builds, then records the digests of a release
cadencr plugin validate plugins/pages/github-issues --kind page
```

A release packs the `dist/` CI builds, and only with the digests recorded in
`../release-policy.json` ([Built payloads](../RELEASING.md#built-payloads)). They change
with this folder, the kit, the SDK and the desktop components they share: run
`pnpm update:plugin:pages` and commit the policy, or CI refuses the change. It also
records the digest of every other packed file and listing image.

To try a page without a real account, and without writing on a real repository, see
[Try a page against a local server](../../docs/CUSTOM_TABS_GUIDE.md#try-a-page-against-a-local-server).

## Limits

- It reads GitHub and GitHub Enterprise.
- The interface is in English.
- A review not sent yet and the files marked as viewed stay on this computer.
