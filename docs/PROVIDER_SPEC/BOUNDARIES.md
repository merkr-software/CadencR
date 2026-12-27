# Provider boundary

What is public, what is private, and where provider-specific behavior may live.

- [INSTALLED_ACP_PROVIDERS.md](./INSTALLED_ACP_PROVIDERS.md): descriptor format, host conventions and refusal codes.
- [PROVIDER_PACKAGE.md](./PROVIDER_PACKAGE.md): the executable contract and the managed install backend.
- [MARKETPLACE_V1.md](../MARKETPLACE_V1.md): registry, publication and in-app installation.
- [PLUGIN_STRATEGY.md](../PLUGIN_STRATEGY.md): how providers fit with the other kinds of plugins.
- [provider-boundaries rule](../../.claude/rules/provider-boundaries.md): the crates, and what each may depend on.

## Decision

The public behavioral contract for installable providers is the
[Agent Client Protocol (ACP)](https://agentclientprotocol.com/), not the Rust
`AgentRuntimeAdapter` trait, the WebSocket event format, or a protocol of our own.

- **ACP v1 is the contract.** The version is negotiated during `initialize`, never
  inferred from an executable, package or marketplace version. ACP v2 is a draft
  and is not implemented; see [ACP v2](#acp-v2).
- **Marketplace entries use the ACP Registry agent format** for their portable part.
  The multi-content envelope and the host policy around it stay separate from that
  payload. Installation metadata is separate from the negotiated runtime protocol.
- **Claude Code, Codex and OpenCode are built in.** Their adapters keep detail that
  ACP v1 cannot carry. Cursor and Antigravity are external connectors
  (`plugins/providers/`) and get no special treatment in the host.
- **Capabilities drive the application.** An unsupported feature is hidden or
  explained. It is not simulated, guessed from a provider id, or required for
  admission.
- **Provider accounts stay outside.** Users authenticate each provider's own CLI.
  Cadencr does not collect, store, broker or render provider credentials, nor ACP
  authentication methods, for installed connectors. Host API authentication and
  package signatures are separate mechanisms and remain required.

Admission never depends on Cadencr-specific JSON-RPC methods. The optional
`_meta.cadencr` conventions documented in the two references above only add to
what a connector can offer: a connector that ignores them still loads and runs.

## Normative references

| Reference                                                                                               | Status                      | How Cadencr uses it                                                   |
| ------------------------------------------------------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------- |
| [ACP repository and protocol versioning](https://github.com/agentclientprotocol/agent-client-protocol)  | ACP v1 stable; ACP v2 draft | Version negotiation and schemas                                       |
| [ACP v1 initialization](https://agentclientprotocol.com/protocol/v1/initialization)                     | Stable                      | Baseline lifecycle and capability negotiation                         |
| [ACP v1 session configuration](https://agentclientprotocol.com/protocol/v1/session-config-options)      | Stable                      | Models, modes, thought level, and generic controls                    |
| [ACP v1 prompt turns](https://agentclientprotocol.com/protocol/v1/prompt-turn)                          | Stable                      | Prompt lifecycle, streaming, and usage                                |
| [ACP v1 tool calls](https://agentclientprotocol.com/protocol/v1/tool-calls)                             | Stable                      | Tools, execution, edits, locations, raw input/output, and permissions |
| [ACP v1 agent plans](https://agentclientprotocol.com/protocol/v1/agent-plan)                            | Stable                      | Plan and todo projection                                              |
| [ACP v1 session resume](https://agentclientprotocol.com/announcements/session-resume-stabilized)        | Stable                      | Resume without transcript replay; legacy `session/load` fallback      |
| [ACP v2 draft announcement](https://agentclientprotocol.com/announcements/acp-v2-draft)                 | Draft                       | Rollout constraints and design direction                              |
| [ACP v2 migration guide](https://agentclientprotocol.com/protocol/v2/migration)                         | Draft                       | v1/v2 translation and forward-compatible data modeling                |
| [ACP Registry entry format](https://github.com/agentclientprotocol/registry/blob/main/FORMAT.md)        | Stable v1 registry format   | Marketplace identity and distribution                                 |
| [ACP Registry JSON Schema](https://github.com/agentclientprotocol/registry/blob/main/agent.schema.json) | Stable v1 registry schema   | Manifest validation                                                   |

ACP documents are the authority if this document and the protocol disagree.

## Contract boundaries

### Four separate contracts

Four concepts stay separate:

| Layer                       | Owner                                                             | Contract                                                                                                                              | Stability                           |
| --------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Marketplace distribution    | Cadencr registry, ACP agent-entry schema, and Cadencr host policy | Registry entry: identity, version, authors, repository, icon, license, executable distribution, arguments, and non-secret environment | Validated at install time           |
| Provider runtime            | Provider process and Cadencr ACP client                           | ACP v1 over JSON-RPC                                                                                                                  | Public provider contract            |
| Canonical application state | Cadencr service                                                   | Version-neutral, lossless projection of ACP sessions and built-in provider events                                                     | Private, versioned Cadencr contract |
| Desktop API                 | Cadencr service and desktop                                       | Provider-neutral snapshots and operations derived from canonical state                                                                | Private, versioned Cadencr contract |

The internal Rust adapter API is an implementation detail. A marketplace author
must never compile against Cadencr, import a Cadencr crate, or emit Cadencr's
internal WebSocket events.

### Executable boundary

Marketplace providers run as external ACP processes. Cadencr must not load
third-party dynamic libraries or execute third-party code in the service process.

The host owns:

- installation, executable resolution, checksums, and updates;
- process launch, termination, environment policy, and log redaction;
- protocol negotiation and conformance checks;
- persistence of installation state and user consent;
- supply-chain trust for the package and registry, never provider-account login.

The provider owns:

- truthful ACP capabilities;
- sessions and prompt execution;
- native account configuration and authentication outside Cadencr;
- provider-native model, mode, tool, permission, and usage semantics translated
  into ACP.

### Minimum ACP v1 admission contract

A third-party provider is loadable when it can:

1. return a verified, non-empty model selector through the pre-session
   `models --format acp-config-options-v1` executable contract;
2. start as a configured executable and speak ACP JSON-RPC over its standard
   I/O transport;
3. complete `initialize` with ACP protocol version `1`;
4. advertise capabilities without claiming unsupported operations;
5. implement the v1 baseline session flow: `session/new`, `session/prompt`,
   `session/cancel`, and `session/update`;
6. advertise the same model selector in `session/new`, accept the selected
   value through `session/set_config_option`, and confirm it before prompting;
7. accept `text` and `resource_link` prompt content, with other content types
   enabled only when advertised;
8. return standard ACP errors rather than terminating or changing message shape;
9. tolerate unknown extension fields and preserve `_meta` where the protocol
   requires forwarding.

Optional capabilities increase feature coverage but are not installation gates.
**Installable**, **currently available** and **feature-complete for a given
workflow** are three different statements.

Provider-account authentication is not a Cadencr admission rule. The user must
preconfigure the provider's native CLI, and a connector whose native
configuration is missing must fail with an actionable diagnostic. Marketplace
descriptors and packages cannot contain credentials or declare authentication
behavior. Cadencr does not call or expose ACP authentication methods for generic
marketplace connectors. This does not weaken Cadencr's loopback API
authentication or its package, checksum, signature, and blocklist policy.

### Stable ACP v1 lifecycle

Durable restore and graceful close also work with legacy agents:

1. when `RuntimeSpawnConfig.resume_session_id` is present and
   `sessionCapabilities.resume` is advertised, call `session/resume`;
2. otherwise, when legacy `loadSession` is true, call `session/load`;
3. otherwise fail visibly — never replace an explicit resume with `session/new`;
4. treat either response's complete configuration options as authoritative and
   reconcile the selected model before prompting;
5. when `sessionCapabilities.close` is advertised, send a bounded
   `session/close` before draining and terminating the process; a close error or
   timeout is reported but cannot leave the child unowned.

`session/resume` is preferred because it restores provider context without
requiring transcript replay; Cadencr already owns the visible transcript.
`session/load` remains a compatibility fallback, not a second persistence model.
These capabilities remain handshake-owned and never appear in the package or
descriptor.

### ACP v2

ACP v2 is a draft and Cadencr does not negotiate it. If support is added, it needs
both a negotiated version and a feature flag, a lifecycle of its own rather than v1
assumptions mixed into v2 messages, and a translation into Cadencr's own data:
draft shapes are never persisted.

## What a capability maps to

The public contract is capability-based, while the internal projection keeps the
detail Claude Code and Codex expose. The ACP column names the v1 shape;
[FEATURES.md](./FEATURES.md) says which provider delivers what.

| User-visible capability                                     | ACP representation                                                                              | Built-in parity requirement                                                                              | If unavailable                                                                   |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Identity and installation                                   | Registry metadata plus agent information from `initialize`                                      | Preserve built-in names, versions, icons, and binary resolution                                          | Show unavailable state and actionable diagnostics                                |
| Models, modes, thought level, fast mode, and other controls | Session configuration options and their categories                                              | Native adapters translate provider settings to generic options and return the authoritative updated list | Do not render unsupported controls                                               |
| Access and sandbox policy                                   | Standard configuration or permission semantics when advertised                                  | Keep Claude Code and Codex launch/access policy inside their adapters or host launch policy              | Explain that the provider does not expose the control                            |
| Text, images, audio, embedded resources, and links          | ACP content blocks gated by prompt capabilities                                                 | Preserve existing Claude/Codex attachment fidelity                                                       | Reject before sending with a clear capability error                              |
| Assistant text and thinking                                 | Message chunks                                                                                  | Preserve summarized and detailed thinking distinctions where the source provides them                    | Render the available message content only                                        |
| Tool calls                                                  | ID, title, kind, status, content, locations, raw input, and raw output                          | Preserve Bash, search, fetch, edit, task, and provider-native details                                    | Use generic rendering based on ACP kind, never a provider-name guess             |
| Shell output                                                | Tool-call content                                                                               | Preserve Codex command streams and Claude execution details                                              | Render standard tool content                                                     |
| File edits and diffs                                        | Diff content                                                                                    | Preserve incremental patches, paths, moves, and final results                                            | Render supported change fields without reconstructing missing data               |
| Plans and todos                                             | Agent plan updates                                                                              | Preserve Claude todos and Codex plan progress                                                            | Hide the plan panel until a plan arrives                                         |
| Permissions                                                 | ACP permission requests and options                                                             | Preserve once/session/future choices and provider-native scope where safely representable                | Pause the session and render the standard choices                                |
| Questions and elicitation                                   | ACP elicitation when negotiated                                                                 | Translate built-in question mechanisms in their own adapters                                             | Do not invent a tool-call name protocol                                          |
| MCP servers                                                 | ACP session setup and MCP capabilities                                                          | Preserve built-in hot-swap and status behavior where supported                                           | Mark restart requirements explicitly                                             |
| Usage, context, and cost                                    | `usage_update` used/size and optional cost                                                      | Preserve authoritative context and cost fields from rich providers                                       | Label estimates as estimates; omit unknown values                                |
| Available commands                                          | `available_commands_update`                                                                     | Preserve native command discovery                                                                        | Do not maintain provider command tables in shared code                           |
| Cancellation and status                                     | Prompt completion and cancel                                                                    | Preserve receipts, interruption, and idle transitions                                                    | Use only negotiated lifecycle semantics                                          |
| Session list, resume, and close                             | Optional session capabilities                                                                   | Preserve Claude/Codex resume fidelity                                                                    | Disable unsupported history operations without deleting local transcripts        |
| Subagents and background work                               | Standard tool calls and out-of-turn updates where supported                                     | Preserve built-in subagent trees through contained translation                                           | Render flat tool calls and explain that nested subagent detail was not available |
| Compaction                                                  | No dedicated ACP method; a connector names its command in `host-integration` (`compactCommand`) | Keep built-in compaction contained; existing ACP command paths keep working                              | Offer only an advertised command; never fake support                             |
| Plan approval workflows                                     | Permissions, elicitation, configuration, and standard updates                                   | Preserve Claude exit-plan and Codex collaboration workflows through adapters                             | Use the provider's standard interaction model                                    |
| Fork, rewind, and provider CLI import                       | Not part of the stable ACP baseline                                                             | Keep as explicitly internal built-in capabilities                                                        | Do not expose for generic providers until standardized                           |

## Canonical session state

A provider's events reach the desktop through a provider-neutral projection:

- stable identities for sessions, messages, tool calls and blocks;
- a typed kind for shell, edit, todo and sub-agent views, derived by the adapter from
  native detail or from standard ACP fields. Tool names are display data, not a
  condition in shared code;
- the provider's identity stored as data, never used to choose a branch;
- unknown variants and `_meta` kept without a crash;
- tolerance for a service and a renderer of different versions, which remote access
  makes routine.

`packages/agents/src/canonical.rs` gives streamed content stable message and block
ids. Other event families, persistence and the desktop wire still use the normalized
`RuntimeEvent` (`packages/agent-api/src/adapter/event_types.rs`).

```text
descriptor or package ──► executable resolved by the host
                              │
                              ▼
                     external ACP process        native CLI protocols
                              │ ACP v1                    │
                              ▼                           ▼
                     GenericAcpAdapter         built-in adapters
                  (Cursor, Antigravity, …)   (Claude Code, Codex, OpenCode)
                              └────────────┬──────────────┘
                                           ▼
                          normalized events, persistence
                                           │
                                           ▼
                              provider-neutral desktop API
```

## Host policy for installed providers

Conformance is not trust: a protocol-compliant package is not thereby safe.

- **Launch.** The executable and its argument vector are run directly. Descriptor data
  never goes through a shell, and a relative command is refused rather than resolved
  through `PATH`. The built-in ACP adapters differ on purpose: they launch through the
  login shell.
- **Models first.** The `models` command answers within 10 seconds with bounded output.
  A provider without a verified model and default is unavailable and gets no prompt.
- **Integrity.** Managed packages are checked against the signed index, their SHA-256
  and the full payload manifest at install, update and rollback and before every launch.
  A signed blocklist refuses revoked packages.
- **Extraction.** Path traversal, escaping symlinks, duplicate and oversized entries are
  refused. A version becomes active by an atomic rename after every check has passed.
- **Conformance.** Bounded, prompt-free probes run before activation and on rollback.
- **Processes.** Sanitized environment, bounded output and time, termination of the whole
  process tree, CPU and memory limits where the system has them. This is not a
  filesystem or network sandbox.
- **Failures stay visible.** A descriptor whose identity or schema cannot be trusted is
  rejected; a valid one that cannot run here is quarantined and shown as unavailable.
  Both carry a stable code on `GET /api/agents/installed-providers`.
- **Data.** Disabling or removing a provider never touches conversations or transcripts.

[PROVIDER_PACKAGE.md](./PROVIDER_PACKAGE.md#managed-packageindex-contract) has the details.

## Where provider-specific code may live

- the provider's adapter crate and its host integration in `packages/agents/src/<provider>/`;
- its transport SDK crate, which knows the protocol only;
- built-in registration in `packages/service/src/assembly/` and its metadata;
- history importers, tests, fixtures, documentation and migrations;
- an external connector's own repository or `plugins/providers/<id>/`.

Third-party interface code never runs in the application renderer.

Shared code may branch on the negotiated protocol version, a declared capability, a
standard event kind or a registered implementation, never on a provider's identity:

```text
if provider == "claude_code" { ... }
switch (providerId) { case "codex_cli": ... }
const PROVIDERS = ["claude_code", "codex_cli", ...]
toolName === "some-provider-native-name"
settingKey = `${provider}_permission_mode`
```

`pnpm check:provider-boundaries` (part of `pnpm lint`, and a pre-commit check) fails on a
provider id or a named provider dependency outside the approved places, and on an SDK
or shared crate that depends on the service. Provider modules and ids come from
`BUILTIN_PROVIDERS`, SDK crates from the workspace manifests.

### Remaining exceptions

The scanner lists them by file, and a new file cannot join them unnoticed:

- `LEGACY_NAMED_DEPENDENCY_FILES` in
  [`check-provider-boundaries.mjs`](../../scripts/check-provider-boundaries.mjs): the
  service files allowed to import a named provider module, such as
  `packages/agents/src/permission_modes.rs` for OpenCode's agent modes;
- `packages/desktop/src/lib/providers.ts` and
  `packages/desktop/src/components/settings/ProvidersSection.tsx`: the desktop's table of
  built-in providers and their settings.

A few persisted or wire names also keep a provider in them (`claude_profile`,
`codex_permission_mode`). Do not add others.

## Rules

1. Do not delete rich behavior before its replacement is tested.
2. Do not widen the public contract to match an implementation shortcut.
3. Do not add provider-specific fields to shared APIs or persistence.
4. Do not guess capabilities from executable names, versions, tool names, or
   provider IDs.
5. Do not silently downgrade data: preserve unknown values, and return a visible
   error for an unsupported operation.
6. Do not require every provider to implement every feature. Require protocol
   correctness and describe coverage accurately.
7. Do not make a private extension necessary to load or run a connector.

## Non-goals

- A Cadencr-specific replacement for ACP.
- Managing provider accounts, credentials or login.
- Asking connector authors to change Cadencr's source. A connector does need executable
  mapping code; Rust is the reference SDK, not a required language.
- Rewriting the built-in providers to speak ACP.
- Presenting compaction, fork, rewind, profiles or CLI import as standard when they are not.
