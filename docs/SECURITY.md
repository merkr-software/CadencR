# Desktop and service security boundaries

## Renderer, main process, and embedded browser

| Surface                                  | Authority                                                                                                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Electron main process                    | Holds the per-launch service token and brokers authenticated service transport.                                                                                                                              |
| Main application renderer                | Receives no raw launch token through runtime configuration or preload. Main injects the token only into service HTTP/WebSocket requests from the configured main renderer frame to the exact service origin. |
| Embedded browser pages and plugin guests | Use separate sessions and receive no main-renderer credential injection or privileged IPC authority.                                                                                                         |

Privileged IPC checks the current main window's frame identity and configured
renderer target: the exact development origin or packaged renderer file. An
arbitrary loopback page, another file, or a subframe does not inherit that trust.
The renderer build exposes an explicit environment-variable allowlist that
excludes the development API token. Desktop WebSockets use the main-injected
header without returning that bearer through a selected subprotocol.

The trusted renderer can still issue authenticated API operations. Keeping the
raw token in main narrows credential exposure; it does not isolate service data
from compromised application-renderer code.

MCP/agent navigation and automation in shared browser tabs reject Cadencr's own
application and service surfaces, including configured remote origins. Human-only
tabs may browse these surfaces; that does not grant agents automation access.
Request interception provides a backstop for agent/shared browser surfaces, and
MCP dispatch refreshes the current host-surface policy through a lightweight,
authenticated listener-metadata endpoint before execution. Its origins come
from the effective running listener, so a settings edit or read failure cannot
hide an active tunnel. This avoids loading settings, devices and audit history
for every browser action. Browser operations check document identity around
asynchronous work; opaque/replaced frames fail closed. JavaScript evaluation is
excluded from Cadencr's automatic tool-approval allowlist across provider
namespaces. Approval to evaluate does not remove the browser surface checks.

TLS certificate verification remains enabled. Cadencr does not install a global
certificate-error bypass for the embedded browser. The remote listener's
self-signed certificate does not grant unrelated embedded pages a TLS exception.
Remote application responses also prevent framing through CSP `frame-ancestors
'none'` and `X-Frame-Options: DENY`.

## Diagrams and file previews

Both diagram renderers sanitize their final SVG output immediately before DOM
insertion. DOMPurify's SVG profile is combined with restrictions on active
markup, event handlers, external references and CSS. Styles are scoped to the
individual diagram; local fragment references remain available for markers and
filters. This is an output boundary, not a claim that renderer input can never
exercise parser bugs.

HTML and SVG file previews use an opaque-origin iframe with
`sandbox="allow-scripts"`. Their restrictive CSP is inserted before untrusted
content: network connections, external subresources, child frames, workers,
objects, base URLs and form submissions are denied. Inline scripts and styles
remain enabled for interactive local previews. The sandbox isolates application
storage and parent DOM access; it is not a script-free preview or a universal
navigation/resource-exhaustion sandbox. CSP connection/subresource restrictions
do not establish complete network isolation for every navigation path.

Agent-generated `cadencr-html` visuals run in a separate, credential-free
`/visual-frame` shell. Its response enforces an opaque sandbox and limits
embedding to the same origin. On loopback it also allows the packaged desktop's
`file:` pages and, in debug builds, the configured local Vite origin. The shell
creates a one-use message port for the parent to send the document. It ignores
render requests on the global window message channel. The parent sends the
document once per window of the frame: a visual that navigates its frame gets no
second one, while a frame moved in the page, which the browser reloads in a new
window, does.

The renderer build writes its page twice. `index.html` carries the desktop's
policy in a CSP `<meta>` tag, since Electron loads it from `file:`.
`remote.html` is the same page without that tag: the remote listener serves it
for `/` and the app's routes under its own response policy, which allows its
own `/visual-frame` and the paired machines. A browser enforces both policies
when both are present, so the desktop tag would block them there.

## Local credentials and filesystem access

Forge credentials are stored as plaintext in `forge/tokens.json` in the data
directory: `~/.cadencr/` on macOS, `$XDG_DATA_HOME/cadencr/` on Linux.
Settings documents can also contain provider credentials. On Unix, Cadencr creates
private directories with mode `0700` and credential/settings/database files with
mode `0600`; startup tightens existing settings and SQLite database/WAL/SHM files
in place. Existing database contents and inodes are preserved. Permission checks
avoid rewriting already-private modes, so file watchers do not observe startup
chmod loops. Existing custom parent directories are not chmodded. Final secret-file symlinks and hard links
are rejected rather than followed; permission failures are surfaced.

These permissions separate operating-system accounts. They do **not** isolate
credentials from programs running as the same account, including coding agents
with filesystem tools. A forge token entered into Cadencr remains readable by
that account. Use narrowly scoped tokens and revoke them at the forge when no
longer needed. Cadencr does not currently store these tokens in an OS credential
vault. Forge authentication command output is treated as secret even on failure;
user-facing errors contain the exit status and login instructions, not stderr.

Generated development `.env` files are created privately and tightened when the
setup/worktree/doctor helpers read them; the service also tightens its `.env`
before loading it. Worktree database cloning tightens the checked source inode to
`0600` before reflink/copy creation, so the destination inherits private modes.
The APFS path retains reflink cloning through `fclonefileat` on the checked
source descriptor, called through macOS's bundled JavaScript bridge; replacing
the source pathname cannot change the cloned inode. The fallback uses a bounded full copy
through an exclusive `0600` descriptor so even write failures preserve partial
files. Both copy paths refuse existing destinations; failed partial copies are
retained for inspection rather than overwritten or removed. Permission changes do not
encrypt files or their backups.

## Remote authentication

Pairing links carry their short-lived code in the URL fragment (`/#code=...`),
which is not sent in the HTTP request target. The app removes the code from the
address before it sends it, both when a page loads with one and when a new link
only changes the hash of a tab already on the pairing screen, so a used code never
stays in the tab's history. Codes remain single-use and expire after two minutes. Treat the entire pairing link as a credential until used or
expired.

The host shows the QR code and the link as soon as a pairing code is minted. For
a LAN address, the steps beside them quote the first eight bytes of the
certificate's SHA-256 fingerprint, and the LAN section shows the whole value, so
that the user can compare it with the certificate the other device displays
before accepting the browser's warning. The comparison is manual: Cadencr cannot
read the other device's certificate viewer and does not pin the certificate
there. While the dialog stays open, an expired code is replaced up to four times;
renewal stops if the address or the host certificate changes. Tunnel addresses
rely on ordinary browser certificate trust and show no fingerprint.
A private Tailscale connection with a browser-trusted certificate is recommended;
a tunnel removes both the warning and the comparison.

New remote-browser pairings default to `sessionStorage`, so the device token is
not retained after the tab session closes. Explicit **Trust this device** consent
stores it in `localStorage` instead. The token also lives in memory for the
active session; storage is a mirror, not protection from same-origin scripts.

Pair attempts are limited to five per source IP per minute. Failed HTTP and
WebSocket authentication share a separate budget of twenty failures per source
IP per minute. Once it is exhausted, anonymous requests and tokens already
refused are rejected before authentication until the window expires. A device
that authenticated before keeps its own budget, keyed by a fingerprint of its
token, so one failing client cannot lock out the others behind the same IP; a
token not seen yet gets up to ten verifications per minute during the lockout.
Authenticated loopback and plugin traffic have isolated buckets.
The broad request ceiling remains an additional backstop.

## Mesh authentication

Machines pair with a one-time code (10 minutes, single use, rate-limited
like phone pairing) that carries the code machine's URLs and certificate
fingerprint. Calls to an IP URL are pinned to that fingerprint, as they are
to the fingerprints relayed for machines a machine is introduced to; a URL
with a DNS name (a tunnel, which terminates TLS with its own certificate)
falls back to the system trust store when the pin fails (`docs/MESH.md`).
Each machine mints its peers node tokens: 256-bit randoms stored as
`sha256(pepper || token)` in `mesh_node_tokens` (a peer keeps its two latest),
sent as `X-Cadencr-Node-Token`, accepted on the remote listener only and only
on the routes their scopes name (`cadencr_mesh::scopes`); a node token never
reaches the device API, and an unpaired machine's token is refused. The
tokens a machine must present (to call a peer, and the device tokens peers
provisioned through it) are stored sealed (ChaCha20-Poly1305) with a key
derived from the pepper, so a database copy alone yields none.

Paired machines form one trust domain: any of them can introduce a new
machine and provision device tokens on the others. Revoking a device or
unpairing a machine anywhere reaches every machine through sync. Received
revocations are validated and clamped to the time of receipt, and a machine
cannot lift its own unpairing. After a restart, a machine enforces every
stored revocation again and serves mesh devices and node tokens (other than
sync) only once each linked peer has synced, proved unreachable, or can no
longer be called. Pages served by
paired machines are the only cross-origin clients the remote listener admits
(CORS, WebSocket `Origin`, CSP `connect-src`).

## Dependency advisories

`pnpm rust -- deny check advisories licenses` checks every Rust crate against the
RustSec database and the license list. [`deny.toml`](../deny.toml) names each
accepted advisory with the reason it does not apply and what would remove it; add
an entry there rather than suppressing one on the command line. CI does not run
this check: run it when `Cargo.lock` changes. The
[dependency audit workflow](../.github/workflows/dependency-audit.yml) runs
`pnpm audit` on the JavaScript lockfile every day.

Provider package extraction validates paths, entry types, permissions and size
budgets itself instead of using `ZipArchive::extract()`. Legacy ZIP decoding and
AES encryption are disabled on the direct `zip` dependency.
