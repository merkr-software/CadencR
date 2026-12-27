# Cadencr plugin strategy

What a plugin may be, what stays first-party, and why. Contracts live elsewhere:
[Custom tabs and pages](./CUSTOM_TABS.md),
[Provider packages](./PROVIDER_SPEC/PROVIDER_PACKAGE.md),
[Multi-export plugins](./MULTI_EXPORT_PLUGINS.md) and the
[marketplace](./MARKETPLACE_V1.md).

## 0. Thesis

The model is **control by construction** (Raycast, Figma, Zed), not control by
review (VS Code, Obsidian). An ecosystem that grants ambient authority in its
first version pays for it in every later one: constraints can be widened later,
never added retroactively. In practice:

- Core UX is rendered by first-party code only.
- Third-party UI runs isolated and reaches Cadencr through a deny-by-default
  broker. Third-party processes run apart, after explicit trust.
- Distribution is a curated, signed registry with revocation.
- Plugin routes carry a tier, `proposed` or `stable`, so a mistake does not
  freeze into a compatibility contract.

| Track            | State                                                            | Contract                                                    |
| ---------------- | ---------------------------------------------------------------- | ----------------------------------------------------------- |
| Themes           | Shipped, local and marketplace                                   | §2                                                          |
| Agent providers  | Shipped, local and marketplace                                   | §3, [Provider package](./PROVIDER_SPEC/PROVIDER_PACKAGE.md) |
| Tabs and pages   | Shipped, local and marketplace                                   | §4, [Custom tabs](./CUSTOM_TABS.md)                         |
| Language servers | Shipped through the marketplace                                  | [Marketplace](./MARKETPLACE_V1.md#package-kinds)            |
| Deeper changes   | Editor surface and indicators shipped; the rest is not scheduled | §5                                                          |

One package can combine several of them.

## 1. Goals / non-goals

**Goals**

- Each addition merges on its own and leaves the user better off.
- Installing anything third-party never touches the signed app bundle, the
  renderer CSP or the app's migration chain.
- A malicious or broken entry can be blocked remotely within hours.
- First-party work is never held back by plugin compatibility.

**Non-goals**

- Third-party JavaScript in the Electron renderer.
- Moving Claude Code or Codex onto ACP: their native adapters carry detail ACP
  does not model (thinking blocks, sub-agent trees, compaction, background
  tasks). ACP is the door for every other agent.
- Plugin-authored sqlx migrations: they would break the downgrade protection of
  `version_guard::ensure_database_not_newer`.
- A marketplace backend service.

## 2. Themes

A theme is pure data: values for the closed set of `DESIGN.md` tokens, never
arbitrary CSS. There is no behavior to sandbox; the review is a schema, bounded
raster assets and contrast. Errors surface on the author's machine, since one
malformed token can disable a whole gradient. Code:
`packages/plugins/src/themes/`.

## 3. Bring your own agent (ACP)

A provider is an independently distributed executable that speaks ACP v1 and
owns its provider-native mapping; that code never becomes Cadencr source. The
host asks it for models before a session
(`models --format acp-config-options-v1`), then runs it
(`run --protocol acp-v1`).

- Built-ins register first, so an installed provider cannot shadow one. A
  provider without a verified, non-empty model list stays unavailable.
- Registration changes take effect at the next start of the app.
- No descriptor capability booleans, model lists, permission maps or
  authentication behavior: the executable answers for them.
- Users install and authenticate the native CLI themselves. Cadencr does not
  collect, store or broker provider credentials.
- The process boundary is **not an OS sandbox**: the permission bridge and gate
  registry mediate protocol operations, not the executable's own access.

Code: `packages/acp/`, `packages/acp-runtime/`,
`packages/agents/src/providers/installed/`. Shared-code boundaries:
[BOUNDARIES.md](./PROVIDER_SPEC/BOUNDARIES.md).

## 4. Custom tabs and pages

A declarative UI vocabulary could not host what users asked for: a code graph,
an in-house dashboard, a bridge to their own tools. A tab is therefore arbitrary
web UI, isolated by construction: its own `WebContentsView`, no network of its
own, and an API reached through a first-party broker and a policy table the
service enforces per grant. A page is the same plugin with a sidebar entry, for
the workspace instead of a conversation. The official GitHub page uses this
public contract only.

A tab may also ship a native backend, which runs with the user's rights after
explicit consent. Both are desktop only: the phone and remote views show a
placeholder.

## 5. Deeper behavior changes

The surfaces a plugin can already reach beyond its own view are declared in its
manifest and drawn by first-party code: replacing a built-in tab, an editor, and
indicators on a conversation. Settings sections, commands, sidebar sections and
tool-call renderers have no plugin contract. If they get one, it is declarative:
the plugin describes, first-party React renders. When the vocabulary is too
small, the answer is a first-party component, not raw JavaScript.

A plugin gets no hook into an agent's launch. The permission bridge and the MCP
attachment are the only places where something is added to an agent.

**Rejected:** sandboxed iframes in the renderer (they widen its CSP), module
federation or remote ESM, unsandboxed renderer JavaScript. WASM hosted in the
service is an option only if demand proves it.

## 6. Security invariants

1. Every plugin-reachable HTTP path stays behind `auth_middleware` and the
   Host/DNS-rebinding check; no router bypasses `build_router`'s stack.
2. Renderer CSP never widens (`script-src 'self'` packaged is absolute). No plugin
   JS in the renderer. Guests get their own, stricter CSP (`connect-src 'none'`)
   and partition.
3. A plugin credential is a grant: short-lived, in memory, bound to one plugin
   and, for a tab, its project and feature, checked against the policy table on
   every request. It never reaches the guest, and the plugin socket accepts no
   session-control action.
4. Third-party installs never touch the signed bundle or the sqlx migration chain.
5. Third-party artifacts have their own supply-chain gates, since the workspace's
   dependency policy does not cover them: exact versions, SHA-256 and no
   lifecycle scripts.
6. **Hash host authority and re-prompt on change.** For tabs and pages this is
   what the manifest asks for; for agents, the signed distribution and launch
   policy. Runtime ACP capabilities are compatibility metadata, not a permission
   manifest.
7. **Protecting credential files needs two layers.** Mediated file operations can
   deny them (`~/.claude/.credentials.json`, `~/.codex/auth.json`, SSH keys,
   `.env`), but that cannot constrain an executable with ambient access. Native
   code from the marketplace runs with the user's rights: a workspace-scoped OS
   sandbox is an [open question](#8-open-questions).
8. Scan submitted executable fields, identifiers, keys and code-bearing content as
   **bytes**; reject invisible Unicode used for concealment, without refusing
   legitimate variation selectors in prose.

## 7. Marketplace

GitHub only: public repositories, author pull requests, human approval of every
executable version, a signed catalog and signed revocation policies. No
executable version is published just because its author created a release.
Architecture and trust model: [Marketplace](./MARKETPLACE_V1.md).

Skills and MCP servers appear in the same Marketplace page but are **not**
plugins or registry content. They are provider-portable configuration with their
own ecosystems: Cadencr runs each agent CLI's own commands, so they keep working
outside Cadencr.

## 8. Open questions

- **OS isolation** of marketplace executables: providers, native tab backends and
  language servers.
- **ACP fidelity:** a generic provider can expose less than a built-in adapter,
  such as nested sub-agents or compaction. Show what was negotiated instead of
  hiding the gap.
- **Tabs on mobile:** a remote host would need another isolated runtime, which
  reopens the iframe rejection of §5.
- **API freeze:** when a plugin route moves from `proposed` to `stable`.
