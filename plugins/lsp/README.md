# Marketplace language servers

The 25 official language servers of the marketplace. They need Cadencr
**0.16.1 or newer**. Recipes and qualification artifacts are inputs of a release,
not publication authority.

## Coverage

| Package | Coverage | Runtime |
| --- | --- | --- |
| `typescript-language-server` | TypeScript, JavaScript | Node |
| `tsgo` | TypeScript, JavaScript | Native (Cadencr source build) |
| `biome` | JavaScript, TypeScript, JSON, CSS | Native |
| `eslint` | Project-configured JavaScript and TypeScript linting | Node |
| `oxlint` | JavaScript, TypeScript linting | Native |
| `json-language-server` | JSON, JSONC | Node |
| `yaml-language-server` | YAML | Node |
| `html-language-server` | HTML | Node |
| `css-language-server` | CSS, SCSS, Less | Node |
| `svelte-language-server` | Svelte | Node |
| `vue-language-server` | Vue | Node |
| `astro-ls` | Astro | Node |
| `bash-language-server` | Shell scripts | Node |
| `docker-langserver` | Dockerfiles | Node |
| `rust-analyzer` | Rust | Native |
| `gopls` | Go | Native |
| `pyright` | Python | Node |
| `clangd` | C, C++ | Native |
| `ruff` | Python linting | Native |
| `lua-language-server` | Lua | Native |
| `tailwindcss-language-server` | Tailwind CSS in supported project templates | Node |
| `graphql-language-server` | GraphQL | Node |
| `terraform-ls` | Terraform | Native |
| `taplo` | TOML | Native |
| `marksman` | Markdown | Native |

Exact language associations, root markers, arguments, versions, upstream hashes
and required project configuration live in each recipe. Native recipes are in
[`native-recipes`](native-recipes); Node recipes live under their package IDs.

## Runtime requirements

- Node is discovered on the user's machine; installation never invokes npm or
  resolves dependencies. Archives retain the complete selected dependency trees.
  Node **22.19.0** is the common qualification runtime. A signed `node_min_version`
  specifies the lower bound; upstream supported-major restrictions still apply.
- ESLint and Tailwind require the corresponding project dependencies and
  configuration. An installed language server does not install them into a project.
- Rust, Go, C/C++ and Terraform intelligence may require the project's toolchain,
  SDK or CLI. Those toolchains are not bundled into the language-server package.
- Package entrypoints use real upstream `.js` modules or reviewed `.mjs` adapters.
  YAML and Tailwind adapters preserve their original extensionless command wrappers.
- Vue includes a reviewed TypeScript bridge. ESLint and framework adapters supply
  package-owned configuration defaults and bundled SDK paths through standard LSP.
  The application has no server-ID-specific dispatch.
- Native bundles retain required standard libraries, data and redistribution
  notices. They contain one executable entry; other retained files are data.
- The host provides `CADENCR_LSP_CACHE_ROOT`, a writable cache directory isolated
  by server ID. LuaLS expands this variable in its `--logpath` and `--metapath`
  arguments so generated metadata, logs and caches stay outside its installed
  runtime. Installed payloads must retain their reviewed inventory after use.

### Native macOS deployment floors

These are the signed floors declared by the retained Mach-O executables, not
certification that Cadencr runs on each listed OS. Application requirements and
actual runtime qualification are separate. The released-catalog matrix tested
macOS **15.8.2 ARM64** and **15.7.9 Intel**; older OS runtime certification remains
outside that evidence.

| Package | macOS ARM64 binary floor | macOS Intel binary floor |
| --- | --- | --- |
| `biome` | `11.0.0` | `10.12.0` |
| `clangd` | `11.0.0` | `10.13.0` |
| `gopls` | `12.0.0` | `12.0.0` |
| `lua-language-server` | `11.0.0` | `10.12.0` |
| `marksman` | `12.0.0` | `12.0.0` |
| `oxlint` | `11.0.0` | `10.12.0` |
| `ruff` | `11.0.0` | `10.12.0` |
| `rust-analyzer` | `15.0.0` | `15.0.0` |
| `taplo` | `11.0.0` | `10.12.0` |
| `terraform-ls` | `12.0.0` | `12.0.0` |
| `tsgo` | `12.0.0` | `12.0.0` |

Linux and Node targets do not declare a macOS deployment floor. Every promoted
target retains its exact signed runtime requirements in `package-template.json`.

## Qualification and promotion

1. Acquire upstream distributions from locked URLs and verify their hashes and
   complete retained-file inventories. Bind first-party adapters to an immutable
   reviewed Git commit; preserve supplemental license provenance.
2. Pack each target twice with the pinned released CLI, compare the bytes and validate the
   package descriptor. Source-built CLI evidence is preparation evidence only;
   final reproduction uses the verified published Linux CLI.
3. Run semantic probes on the exact same bound archives on Linux x86_64, macOS
   ARM64 and macOS Intel. Check the Ubuntu 22.04 runtime baseline separately.
   A successful initialize response alone is insufficient.
4. Verify app installation, editor suggestions, diagnostics after edits, update,
   removal and revocation in an isolated QA setup. Record app-build differences
   and distinguish direct server probes from app-level checks.
5. Promote only qualified manifests, source locks and policy entries through the
   protected official publication pipeline. The archives are not tracked: the
   release tag's build supplies them and the policy reviews their digests, so a
   workflow artifact never grants publication authority. See
   [Built payloads](../RELEASING.md#built-payloads).

The [released CLI `0.15.6`](https://github.com/merkr-software/CadencR/releases/tag/cli/v0.15.6) qualification binds canonical packaging and all **25 packages on four real hosts** to
[run 42215738947](https://github.com/merkr-software/CadencR/actions/runs/42215738947).
Ubuntu 22.04 and 24.04 x86_64, macOS ARM64 and macOS Intel each pass 25 real
semantic probes using the same canonical archives.

`tsgo` 0.1.1 is a Cadencr source build that backports an upstream fix for the
exit status after shutdown; see the
[native preparation notes](../../scripts/lsp-native-prepare/README.md#typescript-native-preview-rebuild).
Its archives are bound to the [released CLI `0.15.7`](https://github.com/merkr-software/CadencR/releases/tag/cli/v0.15.7)
qualification [run 42616915442](https://github.com/merkr-software/CadencR/actions/runs/42616915442),
where all 25 packages pass on the same four hosts and tsgo exits with status 0.

## Release

Publishing a package release does not list it in the marketplace: the registry
reviews, mirrors and signs it separately. Installing or starting a server also
needs the signed language server revocation policy; see
[Language server channel](../../docs/MARKETPLACE_RELEASE_CONFIG.md#language-server-channel).
