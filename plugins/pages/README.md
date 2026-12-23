# Official pages

The [pages](../../docs/CUSTOM_TABS.md#11-pages) of the CadencR sidebar, each its own
plugin. There is one: **GitHub Issues** (`github-issues`). It lists tickets, shows
one, and prepares a conversation about it. It writes nothing in the tool: no
comment, no status change.

It uses the public contract only (`@cadencr/tab-sdk`, `@cadencr/tab-kit`, the
scopes any author can ask for), so it doubles as an example.

| Page          | Reads                             | Connection                                                       | Permissions                                             |
| ------------- | --------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------- |
| GitHub Issues | The repositories of your projects | The account of **Settings → Git**; the page never sees its token | `projects:read`, `issues:read`, `conversations:prepare` |

## Layout

- `shared/`: the ticket model (`ticket.ts`), the error handling, and the whole
  interface. A page is a `TicketSource` plus the texts that name its tool.
- `github-issues/`: `tab.json`, `icon.svg`, `src/` and the
  compiled `dist/`.
- `package-templates/`: the marketplace metadata of each page.

To add a tool, implement `TicketSource` in a new folder, then add it to `PAGES` in
`scripts/build.mjs`, to `package-templates/` and to `../release-policy.json`.

## Work on it

```sh
pnpm build:plugin:pages   # compiles every dist/, which is tracked
pnpm test:plugin:pages
pnpm check:plugin:pages   # format, lint, types, dist/ up to date, author templates compile
cadencr plugin validate plugins/pages/github-issues --kind page
```

Commit `dist/` with its sources: releases pack the reviewed files and never build.
Then run `pnpm --filter @cadencr/official-pages run update:policy`, which records
the digest of every packed file and listing image in `../release-policy.json`.

To try a page without a real account, see
[Try a page against a local server](../../docs/CUSTOM_TABS_GUIDE.md#try-a-page-against-a-local-server).

## Limits

- GitHub Issues reads GitHub and GitHub Enterprise.
- The interface is in English.
