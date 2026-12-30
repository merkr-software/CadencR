# Changelog

## v0.18.1 - 2026-12-30

Previous release: v0.18.0 - 2026-12-28

### ✨ Added

- [**Desktop**] Import the conversations your agents already had, and continue them in CadencR. **Project Settings → Conversations** shows every agent on one screen and groups their conversations by project folder and Git worktree, with search, filters and multi-selection. The import runs in the background, so you can close the settings, and it says why any conversation was left out. Onboarding and the setup of a new project also offer the conversations they find, and import nothing until you ask. It covers Claude Code, Codex and OpenCode, and any provider plugin that supports importing. It replaces the import dialog of the sidebar menus — [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**Desktop**] The conversation list is now the home screen on phones. CadencR opens on it, full screen, and returns to it when you archive or delete the open conversation; it replaces the separate **Agents** screen. A **New conversation** button sits at the top, a short tip teaches the swipe that pins or archives a conversation, and the header's **…** menu can now pin, archive, unarchive and delete. Notifications no longer cover the header's buttons — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Agent replies stream more smoothly and use less CPU. Text now glides and fades in without redrawing the whole transcript, and a long reply no longer stutters while another prompt waits under it. With the lighter working indicators, showing a streaming reply went from 93% to 52% of one CPU core in our measurements — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] CadencR uses less CPU while an agent works without writing: from 65% to 29% of one core in our measurements. The macOS notch island also pauses its animations when the screen is locked or asleep, or when a window covers it — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Archiving a conversation now keeps its worktree and branch when another conversation still works there, and CadencR asks before removing a worktree you created outside the app — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] The core of the CadencR logo now takes your theme's primary color inside the app instead of always being green — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**Desktop**] The right-click menus of conversations, projects and the conversation title now show in full over the built-in browser and custom tabs, instead of being cut at their edge — [@NakileSolutions](https://github.com/NakileSolutions), [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] On phones, the composer now shows up to six lines of your prompt above the keyboard, even with files attached; it used to scroll after three — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] On phones, the worktree setup line at the start of a conversation no longer runs over its arrow or toward the edge of the screen — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Turning animations off now really stops the looping ones. They used to keep running, as fast as the display allowed — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] In the pull request pane, the initials of reviewers without a picture are readable again in CadencR Dark, and the approvers' pictures no longer overlap — [@rle-mino](https://github.com/rle-mino).

### 🔒 Security

- [**dependencies**] Updated `tar` to `8.2.3` (GHSA-h4px-73qx-fmc4, GHSA-qxp6-2fh7-hvwj, GHSA-q6pp-gp3x-fc7h and related) and `minimatch` to `11.0.25` (GHSA-p9q2-3w37-w9wr). Only the tools that package the app use them — [@rle-mino](https://github.com/rle-mino).

## v0.18.0 - 2026-12-28

Previous release: v0.17.3 - 2026-12-22

![CadencR v0.18.0 announcement showing three minimal machine tiles linked by glowing emerald mesh lines on dark graphite](https://raw.githubusercontent.com/merkr-software/cadencr/v0.18.0/docs/changelog/v0.18.0/across-your-machines.png)

### ✨ Added

- [**Backend**] Work across paired machines without a central server: pair desktop apps or headless `cadencr serve` hosts with one-time codes in **Settings → Machines** (or `cadencr pair --machine` / `cadencr pair --join`), with automatic transitive sync and global machine and device revocation. Projects match across machines by normalized Git remote and clone on demand (you can also clone any repository from **Add Project → Clone from a URL…**). View and group every machine's conversations in one sidebar, pilot remote conversations with full composer and gate parity, choose **Runs on** (or **Auto** placement ranked by per-project preferred machine, repository availability, load, and AC power), queue launches for offline machines, run schedules on another machine, and hand off or follow sessions across machines from `/cadencr:handoff`, `/cadencr:review`, `/cadencr:rescue`, and `/cadencr:parallelize` — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Rebuilt the **Agents** page as a split-view multi-agent workspace with stable, resizable panes (**Grid**, **Columns**, and **One large, the others beside it** layouts), a **For me** filter, an attention minimap, chip-based search, and a non-jumping overlaid composer per pane. Create named custom grids mixing picked agents with live followed groups (a mission, project, state, provider, or search), compose them beside a live grid plan, populate grids via drag-and-drop or **Open in a grid**, tidy up finished agents with Undo, and navigate with dedicated `⌘⌥` / `Ctrl+Alt` shortcuts (with a responsive list layout on phones) — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added provider usage limits (**Plan limits**) in the sidebar above **Settings** for Claude Code, Codex, and compatible provider connectors, with a hover panel showing every quota window, reset countdown, a **Shown in the sidebar** picker (with a red warning dot when another limit on the same models is reached), and per-account visibility toggles in **Settings → Usage → Plan limits**. When a usage limit stops a turn, an opt-in **Usage limit reached** card above the composer offers **Resume after the reset** as a one-time schedule that cancels automatically if you reply first — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Displayed active agent **Goals** (`Running`, `Waiting`, `Paused`, `Blocked`, `Usage limit reached`, `Budget used up`, `Reached`) with token/budget usage and elapsed time directly above the composer, alongside provider-supported **Pause**, **Resume**, and **Stop** actions (`⌘⌥G` / `Ctrl+Alt+G` and `⌘⌥⇧G` / `Ctrl+Alt+Shift+G`). Supports Codex goals in full, Claude Code goals (including the new `project_set_goal` MCP tool so Claude can set a conversation's goal on request), and a provider-neutral ACP goal contract — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Added multi-model `/cadencr:council` and `/cadencr:race` skills. `/cadencr:council` gathers independent answers from multiple models, runs anonymized critique rounds, and synthesizes a final recommendation; `/cadencr:race` implements the same task across isolated Git worktrees with anonymous peer review and shared checks before you pick a winner. Configure unlimited members (provider, model, thinking level) and rounds in the composer wizard with saved per-skill defaults and a turn-count preview, backed by new read-only child spawning (`read_only`) and stopped-child reporting (`follow.stop`) in `project_spawn_session` — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added support for custom plugin **pages** (`contributes.page`), multi-part plugins, and tab status indicators. Plugin pages get their own persistent sidebar entry, user-chosen origins with origin-bound secrets, safe conversation preparation with external tickets, private agent PR review findings (`project_report_review_findings`), and supervised long-running commands or tunnels with live output and Stop controls. **Settings → Plugins** unifies management into one card per plugin and scaffolds multi-part plugins combining tabs, pages, providers, and themes; permissions are shared across a plugin's tabs and pages, marketplace pages prompt for consent and enable immediately on install, and custom tabs can publish status indicators shown on both their tab button and sidebar rows — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added a unified **conversation details** popover beside sidebar rows on hover or focus (or on long press on phones), bringing together live status, pending gates, todo progress and upcoming tasks, the agent's and your latest messages, Git diff and open PR checks (configurable under **Settings → Sidebar → Conversation details**), active ports/sub-agents/shells/browser tabs, plugin indicators, and provider/model info — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added per-conversation **CPU and memory monitoring** across each conversation's agent, child processes, terminals, and detached worktree processes (including archived conversations, with CLI arguments stripped for privacy). Inspect live totals and expandable process groups in the sidebar details popover or compare every process in **Settings → Processes** (grouped by conversation or flat, sortable by CPU or memory, with filtering by project, conversation, process, or PID and dedicated **Expand all** and **Collapse all** buttons) — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added a live branch-style **launch timeline** in the transcript (synced with the header worktree badge) when starting a conversation, tracking worktree creation, each project setup command with live output, and agent startup stages before folding into a compact expandable summary once the agent replies. Setup runs persist across reloads and devices, and forked conversations no longer re-run the source conversation's setup commands — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Displayed official MCP Registry icons (light/dark aware and cached on disk) for matched external MCP servers in the Marketplace and inside conversation tool calls, sub-agent rows, and MCP server lists — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Expanded built-in MCP capabilities for agents: added `workspace_list_conversations`, `workspace_update_session`, `workspace_archive_session`, and `workspace_unarchive_session` to inspect, rename, label, archive, and unarchive conversations across projects; added bulk `project_read_session_outcomes` and `workspace_read_session_outcomes` (up to 20 sessions) plus per-session changed files in `project_get_worktree_status`; enriched `project_get_settings` and `workspace_get_settings` with plain-language descriptions, group filters, and a sidebar guide; audited visual tool calls; and passed `$SESSION_ID` in orchestration virtual-skill briefs so spawned workers can read their parent session — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added illustrated in-app **Guides** that appear on the element they explain without stealing focus the first time you meet a new feature (covering paired machines, Agents grids, `/cadencr:council` and `/cadencr:race`, plan limits, and conversation details for v0.18.0, plus 9 guides for core existing features). After an update, the **What's new** dialog links to the new guides as a tour; newcomers see at most one guide per day, and **Settings → Guides** lets you search, replay, or turn them off — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added `⌘⇧D` (`Ctrl+Shift+D` on Linux) to open and search the starting branch picker before sending the first prompt, returning focus to the composer on select or close — [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**Desktop**] Redesigned prompt references, live Markdown, and pickers in the composer: `@file`, `@@conversation`, and `/command` (`$skill`) render as consistent compact tokens across drafts, sent messages, queues, history, and sticky prompts (quoting paths with spaces and dating `@@` conversation candidates); Markdown styles live with dimmed syntax marks and `Shift+Enter` list continuation; copying sent prompts restores their exact Markdown source; and `@`/`@@`/`/` pickers highlight matched characters, group empty `/` menus into **Recent**, **Cadencr**, **Skills**, and **Commands** with a wide detail pane, and show active shortcuts in consistent tooltips on every composer control — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Rebuilt **Project Settings** with the same navigation rail and page layout as App Settings (**General**, **Git & Automation**, **Worktrees**, **Custom actions**, **Editor Tooling**, and **Publication**), flushing pending edits on close, grouping worktrees into active, archived, and unlinked conversations, and surfacing per-row removal failures and JSON configuration errors clearly — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Unified todo progress across providers and turned sidebar todo counts on by default across presets except **Focus**: re-enabled Claude Code todo tools by default, enabled Codex `update_plan` (without letting subagent plans overwrite the parent list), and rendered live ACP `plan` updates during turns (ready for compatible connectors). Composer and sidebar counts now stay in sync across loaded history and rewinds, and the composer task list caps its height with auto-following scroll — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Major speedups across search, Git, database queries, and modal interactions: switched file content search to the full `regex` engine (2–5× faster with Unicode case-folding and word boundaries), parallelized project tree walks and Quick Open across up to 4 threads, bypassed Apple's `/usr/bin/git` launcher for background Git reads on macOS, cached and parallelized commit graph sizing, hashed only modified files on Git refreshes, fetched Git stats once per opened conversation, deferred off-screen diff files, opened modals and the command palette via a shield layer without restyling the DOM, disabled SQLite global memory stats, and indexed managed shell lookups, prompt lists, scoped message searches, and MCP activity/search queries — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Eliminated transcript scroll jumps and polished visual/image controls: replaced the transcript scroller with a custom end-anchored virtualized list, sent natural local image dimensions with history pages, cached visual heights per width across restarts, and kept conversation header height consistent across themes and loads. Standalone images, diagrams, charts, and visuals now share uniform spacing and non-overlapping top toolbars, and the image lightbox browses every image across the full conversation with pointer-centered trackpad pinch and `Cmd/Ctrl + wheel` zoom — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Improved provider error presentation and retry visibility: compact error rows now lead directly with the provider's message, retry notices display inline in the transcript progress cursor, transient Claude Code API failures resume automatically (up to 3 consecutive attempts), Codex retries surface HTTP status and provider error reasons, and OpenCode 1.x polls session status to display silent ACP retries — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Turned the sidebar Marketplace count badge into a direct **Updates** button (including managed language servers), folded long replies relayed from other conversations behind **Show all** / **Show less**, and updated local and remote permission, question, and plan notifications (plus the macOS notch) to state what the gate actually asks — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Annotated all built-in CadencR MCP tools and pre-approved trusted CadencR tools in Codex thread configuration so read-only and trusted workspace calls no longer pause ~3 seconds per call in Auto Review, while keeping settings changes, gate answers, `browser_evaluate`, and external URLs under review — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Reviewed and corrected ~12,200 interface translations across German, Spanish, French, Japanese, and Brazilian Portuguese for natural phrasing, consistent register, and accurate terminology, fixed English pluralization and copy issues, and localized previously hardcoded editor and review-comment labels — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Replaced the Christmas snowfall and pine garland effects with a calendar-driven list of dated seasonal events (currently empty). **Season mode** stays hidden outside active event dates while keeping your opt-in preference for future events — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Expanded opt-in usage analytics (decision version 2) with daily deduplicated feature-used events and allowlisted settings/bucketed-count summaries (never prompts, paths, names, or models). Users who previously opted into usage analytics are asked once more to confirm before any new events are sent; users who opted out are not asked again — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**Backend**] Fixed streamed tool inputs being overwritten whenever an incoming partial JSON fragment happened to be valid JSON on its own (such as a bare digit or `{}`), preventing corrupted tool arguments and missing todo items — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Deleting a conversation from the sidebar now opens the full confirmation dialog with live running terminal and browser counts, closes them only after deletion succeeds, and stops terminal tabs from spawning a new shell during deletion — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed remote phone and iOS issues: HTML visuals (`cadencr-html`) and paired-machine calls now work on remote mobile browsers, branch pickers open as touch-sized bottom sheets with larger launch-sentence tap targets, and left-edge swipes on iOS open the sidebar instead of triggering Safari's back gesture — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Stopped WebSocket reconnect resyncs from duplicating `/compact` dividers or saved launch error cards, and prevented voluntary mid-turn quits from logging a red failure card for the stopped runtime — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Kept Marketplace installs and **Update all** running when navigating between Marketplace pages, and kept an updated managed agent provider launchable until CadencR restarts — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Redrew HTML visuals when their tab moves to another split pane, restored `Cmd/Ctrl+Enter` confirmation strictly on the frontmost delete/confirm/stash-drop dialog, let `Esc` pass through hovered tooltips so stopping an agent does not take an extra press, fixed clipped text lines at the bottom of sidebar rows, hid overlapping horizontal scrollbars on tab strips (adding mouse-wheel scrolling), made close clicks reliable on unsaved editor tabs, restored the default project color dot after a color reset, and fixed 1px vertical alignment drift on sliding composer labels — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed `"Failed to open terminal: Result too large"` when opening multiple terminals concurrently on macOS, treated `\r\n` as a single break in setup and custom-action logs, stopped crashed language servers from spinning at 100% CPU so the editor reconnects and restarts them automatically, and released the SQLite startup lock immediately when its guard drops — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Kept the last known PR status and checks while a Git forge is unreachable (and reported connection outages once in the sidebar footer instead of painting `"Network Error"` on every row), fixed starting conversations from remote-only branches without checking out the base or overwriting uncommitted changes, fixed inaccurate settings registry defaults (`editor_auto_save`, `animations_enabled`), rejected invalid project setting values on write, stopped flushing drafts to deleted conversations, and prevented slow MCP server probes from stalling the next turn's live stream — [@rle-mino](https://github.com/rle-mino).
- [**provider:claude**] Separated Claude skills (including `claude.ai` synced skills) from commands in the `/` menu, kept `/cadencr:review` strictly read-only on a pinned commit SHA range, and ensured relayed replies carry all top-level text without stalling when background tasks settle mid-turn — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Reported Codex `declined` file patches as errors in the transcript and changed-files accounting instead of successful edits — [@rle-mino](https://github.com/rle-mino).

### 🔒 Security

- [**Backend**] Hardened multi-machine mesh, on-demand cloning, and cross-machine delegation with HTTPS-only SSRF-filtered peer calls, pinned X25519 machine keys sealing relayed credentials to the recipient, exact-origin TLS certificate pinning in Electron main, fail-closed startup revocation gates, symlink-safe and protocol-restricted remote cloning, `--no-overwrite-ignore` on remote branch checkouts, cross-machine privilege-escalation checks on `project_spawn_session`, and confirmed-delegation enforcement before answering remote gates via MCP — [@rle-mino](https://github.com/rle-mino).
- [**dependencies**] Updated `serde_json` to `1.0.157` (`RUSTSEC-2026-0649`, `RUSTSEC-2026-0650`, `RUSTSEC-2026-0659`), `rustix` to `1.1.6` (`RUSTSEC-2026-0486`), `domutils` to `4.1.2` (`GHSA-42h4-gpjh-8xhf`, `GHSA-67qx-9g9r-35qr`), `es-toolkit` to `1.54.0` (`GHSA-mc5p-3gj7-h877`), and `axios` to `1.22.0`, replaced yanked `serde` and `pin-project-lite` versions, and removed the unused `utoipa-axum` / unmaintained `paste` dependency (`RUSTSEC-2024-0436`) — [@rle-mino](https://github.com/rle-mino).

## v0.17.3 - 2026-12-22

Previous release: v0.17.2 - 2026-12-19

### ✨ Added

- [**Desktop**] Added a **Show the main pane as a card in splits** setting under **Settings → Appearance → Layout**. Turn it on to give the main pane the same frame as the split panes beside it. It is off by default, and the main pane's tabs now line up with the neighboring cards in every split layout — [@edjubert](https://github.com/edjubert), [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**Desktop**] Opening a conversation now does less work before you can type: background updates no longer wake every open conversation, local data is saved when the app is idle, and the Git tab prepares each file's diff only as it comes near the screen — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] The marketplace now shows icons and screenshots for the official Cursor and Antigravity connectors, the TypeScript language server, and the official themes — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**Desktop**] Projects with tens of thousands of untracked files no longer freeze the Git tab or make the app run out of memory and reload in a loop. Past 2,000 untracked files, the largest untracked folders appear as a single row with their file count. You can still commit or stash such a folder whole, and the Git tab suggests adding generated data to `.gitignore` — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Committing a file whose name contains brackets, such as `[id].ts`, no longer adds other files that match the name as a pattern. A commit also keeps running if the window reloads or loses its connection — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] HTML visuals now draw any Lucide icon an agent names, including former names such as `layout`, instead of showing an "Unknown icon" error — [@rle-mino](https://github.com/rle-mino).

### 🔒 Security

- [**dependencies**] Updated `parse5` to `8.1.1` (GHSA-wp8c-jm64-5g84), which the app uses to render HTML inside Markdown, and `plist` to `5.1.2` (GHSA-rwwr-mcmf-whxp) in the macOS packaging tools, to resolve two denial-of-service advisories — [@rle-mino](https://github.com/rle-mino).

## v0.17.2 - 2026-12-19

Previous release: v0.17.1 - 2026-12-15

### ✨ Added

- [**Desktop**] Open file links from conversations and Markdown previews even when they point through a symlink, outside the workspace, or into a worktree that no longer exists. CadencR can find the matching file in the main checkout, shows where it opened the file and whether you can edit it, and lets you reveal it in your file manager. Saving through a symlink preserves the link — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Each configurable `/cadencr:*` skill now remembers its own agent, model, effort, permission mode, and worktree choices. The wizard checks those choices against the agents and permissions still available when you reopen it — [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**Desktop**] Projects without Git now hide unavailable Git actions and show a single notice in the composer. You can send prompts directly in the folder, while schedules and skills that require an isolated worktree still check that one can be created — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Provider plugins can now defer model discovery until you open the model picker or start a session, and run version checks only on request. With a compatible connector, opening an empty draft no longer starts the provider CLI or prompts you to sign in — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] The macOS installer now has a larger drag-to-Applications window, a custom volume icon, and a Retina background with labels designed for both light and dark mode — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**Backend**] Agents waiting for a reply now receive the full answer even when an ACP provider finishes responding before it acknowledges the prompt — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Cursor and Antigravity MCP calls now show the actual tool name and arguments in approval requests and conversation history as soon as the provider supplies them. Inline visuals and tool results stay attached to the same call across reconnects — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] An open draft stays editable if CadencR cannot refresh the conversation settings — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] When a workspace or project settings file cannot be read, the JSON editor now explains the error and blocks edits that could overwrite the existing file — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] The built-in browser now restores web tabs without saving local file paths. Agents get clear access-denied or page-changed messages without private browser error details — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Inline HTML visuals now send their content once over a private channel so another page cannot receive it if the frame navigates away — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Remote push notifications now retire the old subscription when the server key changes and keep the endpoint available for retry if removal fails — [@rle-mino](https://github.com/rle-mino).
- [**provider:opencode**] OpenCode session requests now bypass proxies, refuse redirects, and require HTTPS except for direct connections to a local loopback address — [@rle-mino](https://github.com/rle-mino).

## v0.17.1 - 2026-12-14

Previous release: v0.17.0 - 2026-12-07

### ✨ Added

- [**Backend**] Added `/cadencr:orchestrate` and `project_merge_session` so a lead agent can split work across named worker worktrees, inherit permission modes, merge each worker's branch automatically through `follow.merge` (sending merge conflicts or missing commits back to the worker), and wake once with a single grouped report when every worker settles — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Added automatic mid-turn recovery across Claude Code, Codex, and ACP providers when an agent process exits unexpectedly or a provider outage outlasts CLI retries. Interrupted tool calls close cleanly, CadencR resumes with a clear divider explaining why, resends only prompts missing from the provider's history, and displays a `Reconnecting…` status when a turn stays silent for more than 90 seconds — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Upgraded `/cadencr:visualize` with a built-in UI component kit, Lucide icons, sparklines, themed `cadencr:diagram` node graphs with clickable file nodes, and versioned HTML visual artifacts (`project_visual_create`, `project_visual_edit`, `project_visual_read`) so agents can edit visuals incrementally while earlier versions fold to an expandable line. Tall visuals now fade with a **Show the whole visual** toggle, and Vega-Lite charts render themed, locale-formatted tooltips while keeping specs aligned with your active theme — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added **CadencR Terminal Dark** and **CadencR Terminal Light** built-in themes, along with optional terminal-chrome styling, unified square corners, configurable block tabs, and a native block caret in chat and scheduled prompts that custom and duplicated themes can opt into — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Themes can now declare ambient halo **motion** (`still`, `circular`, `lava`, or `glow`), a shared drift duration, and a global **intensity** multiplier (`0`–`2`) in `chrome.texture`, including a live lava-lamp simulation and full-field orbital motion that keep running while the window is unfocused — [@edjubert](https://github.com/edjubert).
- [**Desktop**] Added pane **Fullscreen** mode (`⌘⌥Z` or the tab-strip button) to fold the sidebar and focus the active tab without losing your split layout (with an option to keep fullscreen across conversation switches), plus custom keyboard shortcuts for saved layouts using a conflict-checking, layout-aware shortcut recorder — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Projects can now configure worktree **destroy commands** (`destroy_worktree`) that run inside a worktree before archiving removes it—for tearing down containers, databases, or other setup leftovers. They run as their own archive step, refuse dirty worktrees, and pause so you can retry or remove the worktree anyway on failure — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Right-clicking (or long-pressing on touch devices) an agent's file link in the transcript now shows its full path with **Copy path**, **Copy path with line**, and **Open file** actions, while ignoring invalid non-positive line or column positions — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Phone inbox cards now display conversation label chips on the project line below the timestamp — [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**Desktop**] Faster cold startup and window restore: CadencR now shows the main window on its first painted frame at your saved size, position, and display (showing the splash screen only when startup is slow or fails), opens the restored conversation directly without a fade, defers `electron-updater` loading until the service is ready, probes service health as soon as it listens, and loads the login shell environment in parallel with opening the database — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Reduced first-prompt latency, token overhead, and idle resource usage: new conversations prewarm runtimes and provisional worktrees for Claude Code, Codex, OpenCode 1.x, and opt-in ACP connectors, overlap startup with pre-turn checkpoints, run lean auto-naming on lightweight models (Claude `haiku`, Codex `gpt-6-luna`), shorten CadencR prompt text and MCP tool schemas, exclude three unused Claude built-in tools, retire unwatched idle runtimes, and substantially reduce idle polling and port-scan CPU — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Refined the agent transcript with a centered reading column, a subtle top dissolve, a configurable sticky prompt reminder and "you are here" range band in the message navigator, and scroll-wheel support over the rail and side margins — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Improved live streaming responsiveness and lowered GPU and JS memory overhead by pacing large streamed text bursts evenly, revealing streamed words via text-color animations without per-word compositor layers, avoiding workspace-wide re-renders on token deltas, removing offscreen rounded and mask layers, keeping Git status visible while refreshing, focusing new composers immediately, and keeping the composer editable while a prompt is being delivered — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Restored **Quit and resume on next launch** as the default voluntary quit choice alongside **Stop agents and quit**, keeping verified process cleanup before exit while resuming both interrupted turns and agents waiting on background work on the next launch when restart resume is enabled — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Orchestration workflow skills (`review`, `rescue`, `parallelize`, `handoff`, `status`, `orchestrate`) now recommend interactive `cadencr-ui` widgets and diagrams where useful, and inline `cadencr-ui` cards drop redundant floating chrome and outer borders for a cleaner fit — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**Desktop**] Fixed conversation transcripts jumping back to the bottom or showing phantom bottom padding when closing history gaps, scrolling from inside an HTML visual, or merging persisted snapshots, while preserving compact-flow seams and unseen message ranges — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Hardened editor saves and tab closures against data loss with atomic writes, stale-revision conflict rejection, stable buffer identities across Save As and tab-limit eviction, preserved drafts across remounts and focus changes, safe tab-closure cancellation, and readable merge-conflict choices across themes — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed orchestrated child-session replies (`follow.completion`, `reply on_turn_end`) dropping earlier report text or waiting indefinitely when background work settled mid-turn; replies now carry every top-level text written for the request, wait only for unsettled background work, and display partial waiting replies with a clock icon instead of marking them complete — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Deduplicated prompt-queue retries after lost enqueue responses, centralized turn transitions so stale completions cannot interfere with newer prompts, scoped provider capabilities and live controls per workspace and active session, reconciled live stop markers without duplicating them, and waited for a fresh status snapshot on WebSocket reconnect — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Kept viewed agent runtimes and Codex, OpenCode, and ACP runtimes with running background terminals or tasks alive at rest, closed prewarmed runtimes before quit checks, extended graceful service shutdown to 15 seconds before `SIGKILL`, preserved provisional worktrees whose ignored or copied files changed, and ended shell runs promptly after the shell exits even if a background process keeps output open — [@rle-mino](https://github.com/rle-mino).
- [**provider:claude**] Fixed Claude's **Default** model option spawning on Haiku instead of the model reported by the CLI catalog — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Prevented Codex writing a project trust entry in `config.toml` from forcing a runtime respawn, read MCP statuses from the active thread so `cadencr-*` servers stay marked available after a turn, and stopped treating paused (`SIGSTOP`) agent processes on macOS as unexpected exits — [@rle-mino](https://github.com/rle-mino).
- [**provider:opencode**] Removed empty `New session` leftovers from OpenCode slash-command probes, reused cached slash-command and agent listings, skipped redundant standalone API moves on OpenCode 2.x in-place resumes, and stopped idle OpenCode 1.x sessions from polling usage every second — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed unpinned scheduled prompts running on the CLI default model instead of the model shown by the schedule editor's chip — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Updated the Linux desktop updater and `cadencr update` CLI to track dedicated `vX.Y.Z-linux-alpha` prereleases so Linux installations continue receiving updates under GitHub Immutable Releases without downgrading — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed long unbroken paths and URLs overflowing Markdown bubbles, inconsistent split-pane gutters on marketplace themes, and touch long-presses selecting the whole app on iOS — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed conversation header subtitles keeping provisional branch names after auto-naming, live quit markers being dropped until reload, drafts being lost after a failed send, and file-opening toasts sticking after a quick dismiss — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Preserved ANSI colors in background custom action output (while stripping raw OSC sequences) and retained stream error details and pre-burst context in renderer diagnostics — [@rle-mino](https://github.com/rle-mino).

### 🔒 Security

- [**Backend**] Prevented agent-initiated `project_spawn_session` calls from escalating child sessions to `bypassPermissions` or `fullAccess` from lower-privilege sessions, and required explicit user confirmation for `project_update_settings` and `workspace_update_settings` in automatic permission modes — [@rle-mino](https://github.com/rle-mino).
- [**dependencies**] Updated `unzipper` to `0.12.5` (GHSA-2756-j7rr-9464) and `css-what` to `8.1.0` (GHSA-4x64-245j-54h4, GHSA-2xp8-p559-r942, GHSA-9j36-46c5-8qff) to resolve Zip Slip and moderate dependency advisories — [@rle-mino](https://github.com/rle-mino).

## v0.17.0 - 2026-12-07

Previous release: v0.16.4 - 2026-11-25

![CadencR v0.17.0 announcement, with a minimal handheld silhouette and a floating emerald interactive card on graphite](https://raw.githubusercontent.com/merkr-software/cadencr/v0.17.0/docs/changelog/v0.17.0/in-your-pocket.png)

### ✨ Added

- [**Desktop**] Agents can now render interactive `cadencr-ui` widgets inside conversation replies—such as forms, decision cards, triage checklists, and sortable tables—as well as blocking questions above the composer. Submitting a widget sends your choices directly back to the agent, keeps the transcript clean, and locks in the submitted values across reloads, forks, and paired devices — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added full interface localization in six languages: English, Spanish, German, Japanese, French, and Brazilian Portuguese, plus a System option that follows your device locale. Switch languages live without restarting from Settings or onboarding; existing workspaces stay in English and receive a one-time prompt when a matching system language is available — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Overhauled the mobile, tablet, and foldable experience with a device-aware phone layout, bottom tab bar, touch-sized controls, and an Agents inbox home screen with swipe actions to pin, complete, or archive conversations. Wide touch screens and foldables keep your session open across folds and rotations with a side tab rail and dockable sidebar, while Remote Access pairing shows the auto-renewing QR code immediately alongside numbered steps, device management, and an upgraded scanner — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added an opt-in Holiday season mode (off by default) that layers gentle falling snow and a pine garland over your active theme, reacting to scrolling and window motion when Fluid animations are enabled. Toggle it from Settings → Appearance, the sidebar, or the command palette, or enable it from the seasonal prompt — [@edjubert](https://github.com/edjubert), [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Marketplace tiles, spotlights, and detail pages can now display cryptographically verified listing icons and captioned screenshot galleries with full-screen lightbox viewing as plugins publish signed media — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Git **Merge** and **Update branch** now stream live output and continue running in the background when you close their dialog, matching Commit and Push. The conversation header shows progress and reopens the live output, and failure toasts reopen the corresponding dialog via **View output** — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Added plugin backend event streaming (protocol v2) with automatic reconnect resync and support for isolated plugin editor surfaces (`contributes.editor`) with unified editor selection. Built-in Full Neovim remains active alongside a guided Settings → Editor migration panel for switching to a standalone Neovim editor plugin once installed — [@edjubert](https://github.com/edjubert).
- [**Backend**] The service now writes INFO-and-above diagnostics to a private, owner-only rotating local `service.log` (10 MiB × 4 archives) that never leaves your machine and excludes agent prompts and raw output; its location is shown in Settings → About — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] ACP provider descriptors can declare provider-specific subagent carrier tool names (`subagent_tool_names`) so CadencR tracks subagent activity consistently across providers — [@edjubert](https://github.com/edjubert), [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**Backend**] Significantly sped up cold startup on large databases by checking SQLite page statistics before deciding to compact, moving to incremental background vacuuming, and automatically trimming oversized tool outputs and inline tool images in old archived conversations past the retention window. Opening a compacted conversation shows a dismissible notice explaining what was trimmed, and search results mark it with a `Compacted` badge — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Improved remote/mobile load times and desktop responsiveness by serving minified, Brotli-compressed renderer bundles, lazy-loading heavy views, diff viewers, syntax highlighters, and archives on demand, stopping redundant workspace redraws and Git status refetches on conversation switches, and pausing timers in hidden pooled workspaces — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Swiping up on an open macOS notch island folds it away once content reaches the end of scroll, and permission or question peeks dismiss immediately when answered inside the app — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Capped running subagent rows above the composer to 3 rows on desktop (and 1 on phones), folding additional agents into a summary row that opens a full list in a popover or bottom sheet — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Turned sidebar **Type to filter** off by default so typing with sidebar focus no longer opens the filter unintentionally (preserving existing explicit choices), and made sidebar **Reset** restore every display and behavior option — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Quitting CadencR voluntarily now stops active agent turns and owned background work with a single confirmation and a clear transcript marker for manual resume, keeping automatic restart recovery for updates, service restarts, and crashes — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Extended the primary-tinted top pane lamplight glow to all rail-chassis themes, including marketplace and duplicated custom themes — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**Desktop**] Stopped conversation transcripts from jumping while code blocks highlight, images decode, or conversations open by reserving remembered image dimensions and limiting glide animations to live streaming replies — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Kept your chosen app zoom level consistent across route changes, window resizes, reloads, crash recoveries, and restarts — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Clamped long conversation titles and project names sent to the notch island without splitting emoji, preventing repeated notch validation errors — [@edjubert](https://github.com/edjubert).
- [**Backend**] Surfaced automatic conversation naming errors so you can retry, kept the first prompt from waiting on title generation, and preserved manual title edits made while auto-naming is running — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Distinguished missing settings from unreadable settings before launching agents, kept settings and privacy recovery reachable inside the same window, and surfaced Claude/Codex profile validity and unavailable attachment errors clearly — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Separated Git status errors from watcher failures per conversation, preserved partial diff counts when individual files cannot be measured, paused review-comment checks until the target branch is available, and enforced each conversation's assigned worktree checkout — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Isolated locally installed ACP providers in their own process group so child processes are cleaned up on stop or exit, and kept process groups tracked across `EPERM` checks on macOS — [@edjubert](https://github.com/edjubert), [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Kept file search, `@` mentions, and the command palette working when subdirectories or ignore rules cannot be read, and prevented pressing `Enter` or `Tab` on an empty or errored composer popover from sending the text as a prompt — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Prevented background history resyncs from raising unhandled rejections while disconnected and showed a single notice when post-turn transcript repair fails — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Probed session configuration only for live runtimes and omitted noisy locationless `ResizeObserver` notifications from diagnostic exports — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Restored label autocomplete suggestions from archived conversations and selected the current label text automatically when opening the label editor — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Restored `Shift+Tab` focus navigation back to the prompt without clipping its focus ring, and fixed mobile terminal key bar buttons (`Tab`, `Esc`, arrow keys) so they reach the shell through the renderer — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Updated CeleriTTY to 1.3.3 so moving the window between displays with different pixel densities refreshes terminal glyph metrics before resizing the canvas and grid — [@edjubert](https://github.com/edjubert).
- [**Desktop**] Preserved unknown marketplace catalog entry kinds across repeated parses for forward compatibility — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Rejected explicit CLI path overrides whose version probe times out or never completes — [@edjubert](https://github.com/edjubert).

### 🔒 Security

- [**Backend**] Kept raw Claude CLI output and user prompt text out of `INFO`-level logs and logged error messages while preserving diagnostic sizes, parse reasons, and schema field names — [@rle-mino](https://github.com/rle-mino).
- [**dependencies**] Resolved RustSec and npm security advisories across backend and desktop dependencies, including `zip`, `rsa`, `rmcp`, `url`, `sqlx`, `fast-xml-parser`, `cross-spawn`, `minimatch`, `ws`, `dompurify`, `glob`, and `tar`, and replaced unmaintained `tokio-io` and `serde_yaml_ng` — [@rle-mino](https://github.com/rle-mino), [@edjubert](https://github.com/edjubert).

## v0.16.4 - 2026-11-25

Previous release: v0.16.3 - 2026-11-19

### ✨ Added

- [**Backend**] Added support for Google Antigravity through a separate provider plugin. The integration exposes native models, permission modes, and slash commands, and shows background replies and subagent activity with model and token usage. It requires a local `agy` installation and Google sign-in — [@rle-mino](https://github.com/rle-mino).
- [**provider:opencode**] Added support for OpenCode 2.x alongside 1.x, including model selection, session forking, interactive questions, subagent activity, and conversation and token-history imports — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Send follow-up messages during a running turn with ACP providers that support steering. The conversation shows when the agent has received each follow-up — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Messages queued by agents in other conversations appear above the composer with their sender. You can edit, remove, or send them immediately, and your own queued prompts retain priority — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Share an in-app browser tab with an agent through an approval prompt. Before you share, the agent sees the site's origin. Shared tabs are marked, and you can revoke access from the tab menu. Page load failures appear inside the affected tab with a retry action where available — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Open Vega-Lite charts and interactive HTML visuals in full screen. Click an inline image or screenshot in an agent reply to inspect it in a lightbox — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] See how many subagents are running from the conversation's sidebar row in presets that display activity details — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] The `@@` conversation picker, composer chips, and transcript links show each conversation's project badge, making cross-project references easier to recognize — [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**Desktop**] New conversations reuse the provider, model, profile, reasoning effort, and permission mode from the last prompt, plus Fast mode where supported. CadencR validates those choices for the new conversation — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Supported automatic permission modes can grant one-time approval to verified CadencR tools attached to the current conversation. External MCP tools and actions that require review continue through the provider's permission flow — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Agent questions that require a listed answer show the available choices in the conversation and in sidebar quick replies. The permission picker uses provider-defined colors when available — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Recently opened workspaces stay ready for faster switching, and visible conversations preload their history. Creating a conversation makes fewer requests to refresh other workspaces — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Live replies and sidebar activity remain more responsive while multiple agents stream or Git and terminal tasks are running. Model and slash-command lists remain available while CadencR refreshes them in the background — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Large Git diffs load on demand. When a diff exceeds its size limit, the Git tab directs you to the per-file view or the Editor — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Editor search reports how many files exceeded its size limit and follows file symlinks whose targets are inside the project. The file tree and live updates follow Git ignore rules, including nested `.gitignore` files and `.git/info/exclude` — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Native agents receive consistent formatting guidance for rich Markdown and inline local images in conversation replies — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**Desktop**] Conversation history fills gaps as you scroll or jump through the timeline, keeps your reading position when earlier messages load, and retries loading missed messages after reconnecting — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Opening a conversation during a live reply shows the text already streamed. Rewind waits for the interrupted turn's final text to be saved, preventing incomplete-history errors — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Archiving the open conversation selects the next active conversation in sidebar order and keeps the Archived section collapsed — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Saved conversations still open when provider discovery is unavailable. Model discovery errors explain how to recover, and MCP connection status follows the active session through reconnects and runtime changes — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Stop escalates when an agent fails to finish after cancellation. Restart recovery resumes conversations whose background work was interrupted and respects recorded user stops — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] ACP compaction clears its working indicator when the turn ends, and queued prompts can proceed once the conversation is ready. Reject & Stop delivers the next queued prompt after the blocked turn has ended — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Claude Code and Codex plans accept approval, change requests, and rejection through the API and MCP. Rejecting a Codex plan closes the request without sending a revision prompt, and repeated answers report that the request has already closed — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Subagent cards report uncached input and output tokens, avoiding inflated totals from repeated cached context — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Large terminal pastes keep their input order, failed input shows an error in the Terminal and Neovim, and closing a terminal leaves any unfinished command unexecuted — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Git shows when a target branch is missing and keeps unpublished commits visible when an upstream branch is deleted. Editor blame and change markers report failed Git reads — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Project port badges stay visible between scans and exclude provider infrastructure listeners. Pull request badges keep refreshing after credential changes and during slow Git reads — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Unreadable workspace settings show the affected file and the reason, preserving the existing onboarding state — [@rle-mino](https://github.com/rle-mino).

### 🔒 Security

- [**provider:codex**] CadencR masks potentially sensitive values in Codex configuration errors while keeping the affected setting visible for troubleshooting — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Revoking a paired remote device closes its active connections and immediately invalidates its cached credentials, even if the request is interrupted — [@rle-mino](https://github.com/rle-mino).

## v0.16.3 - 2026-11-19

Previous release: v0.16.2 - 2026-11-11

### ✨ Added

- [**Desktop**] Rename a project or its folder, move the folder to a new location, or reconnect a project to a folder you moved outside CadencR. The sidebar flags missing folders. Moving a project from CadencR requires idle agents and preserves Git worktree links and supported agent state — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] The bundled `cadencr` command can open the app, jump to a project or a specific line in a file, add projects, and check for updates. The Linux alpha server archive supports running CadencR without a desktop session via `cadencr serve`, generating device pairing links via `cadencr pair`, and installing server updates via `cadencr update` — [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**Desktop**] Smoothed conversation scrolling while replies stream. Follow mode keeps the Working timer steady, new lines glide in when animations are enabled, and folded rows keep their height as they come into view — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Compact flow shows the latest reasoning line while the agent thinks and gives failed tool steps a separate line for the error reason — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**Desktop**] Fixed live replies appearing frozen until the turn ended, including during fast output and when the window stopped drawing frames. Stream updates continue reaching the transcript as the reply arrives — [@edjubert](https://github.com/edjubert), [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Connection drops show a Reconnecting notice while conversation, app, and custom-tab streams recover. The sidebar checks service health as soon as a connection comes back — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Model, thinking effort, permission mode, and Codex Fast mode changes made during a service outage wait for reconnection. The composer shows what is waiting and applies the latest choice after the service confirms it — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Conversation history and older messages show the reason and a Retry action when they fail to load. Worktree and first-prompt setup wait for the saved history — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Failed responses to questions, permission requests, and plans show an error with the request available to retry. Requests remain open if they cannot be saved or delivered, and the sidebar waits quietly while a restarted agent restores a request — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed a failed worktree setup sending the next prompt to the project root. Retry provisions or recovers the chosen worktree before the agent starts — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Archiving a conversation pauses its scheduled prompts and custom actions, including deliveries waiting on a running check. After unarchiving, you can resume the schedules manually — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Dismissing a non-blocking Codex question leaves the agent's turn running. Questions can still be answered after a restart, and a dismissed question stays dismissed when a turn finishes — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Stop ends commands left running by the interrupted turn and reports when there is no turn to stop. The next turn can finish normally after an earlier Stop races with completion — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Fixed fork and rewind with Codex 0.167 and later while preserving support for earlier versions. Refused operations report the actual rejection, and missing history identifies the provider that no longer has the conversation — [@rle-mino](https://github.com/rle-mino).
- [**provider:claude**] Claude Code's first prompt can start while MCP status loads in the background — [@rle-mino](https://github.com/rle-mino).
- [**provider:claude**] Claude Code turns resumed by background-task results stay active even when the conversation is closed or the first response is slow — [@rle-mino](https://github.com/rle-mino).
- [**provider:claude**] Fixed Claude using Sonnet to write a plan when Haiku was selected — [@rle-mino](https://github.com/rle-mino).
- [**provider:claude**] The permission chip shows Default when Claude is using its manual approval mode — [@rle-mino](https://github.com/rle-mino).
- [**provider:claude**] Fixed imports, rewind, and fork missing Claude Code transcripts when the project path is long — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Update progress and Restart when agents finish survive a window reload. Unofficial Linux installations show their update status as unsupported from startup — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] The in-app browser shows the active tab's page error and clears it when the tab recovers or closes — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Editor file trees keep refreshing independently across devices even when one device switches conversations — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] The Git and Editor tabs show control characters in filenames explicitly so the original paths remain identifiable — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Restored readable menus and confirmation dialogs for installed textured themes such as Catppuccin Frost — [@edjubert](https://github.com/edjubert).
- [**Desktop**] Opening Excalidraw files with bundled fonts no longer generates blocked CDN font requests — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed live terminal settings missing changes to nested Alacritty imports or switched symlinks on macOS — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Improved cleanup of leftover agent processes during restart and prevented exited process groups from being reported as failed stops on macOS — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed errors when the same screenshot was saved concurrently — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Surfaced failures to read or save session state while keeping ongoing turns active where possible — [@rle-mino](https://github.com/rle-mino).

### 🔒 Security

- [**Backend**] Paired remote devices have independent rate limits, so heavy traffic or retries with revoked credentials from one device are less likely to disrupt other devices behind the same tunnel — [@rle-mino](https://github.com/rle-mino).
- [**dependencies**] Updated `quinn-udp` to 0.5.16 to address a security advisory — [@rle-mino](https://github.com/rle-mino).

## v0.16.2 - 2026-11-11

Previous release: v0.16.1 - 2026-11-08

### ✨ Added

- [**Desktop**] Added custom-tab replacements for Terminal, Git, Editor, and Preview, selected in Settings. Replacements keep the built-in location and shortcut, fall back when unavailable, and let the original tab return when opening content that needs it. Custom tabs with Git read access can also resolve monorepo paths to open files correctly — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Expanded sidebar quick replies to handle permission denials with feedback, multiple questions, multiple selections, and free-text answers, with a queue of waiting requests, open and close controls, and an Off setting. Phones use a manually opened bottom sheet; plans remain in the conversation — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added durable archive cleanup: the confirmation dialog closes immediately while a progress toast follows terminal shutdown, browser-tab closure, worktree removal, and branch deletion. Cleanup continues through window reloads, with per-step results and interrupted cleanup available to resume after a service restart. Unarchiving waits for active cleanup to stop before making the conversation usable again. Removing blocked worktrees or branches requires explicit confirmation — [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**Desktop**] Refined the Detailed sidebar preset with clearer title and reply hierarchy, status-colored timestamps, and lighter counters, while keeping running-check indicators inside folded rows — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Made model selection more resilient and responsive by keeping the last known catalog during refresh failures, showing a visible notice, and sharing cached configuration probes when opening sessions or changing models. Agent provider listings use the same service catalog — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Reduced marketplace downloads and repeated signature verification by reusing verified catalog versions and conditional refreshes. Installation and preview requests resolve their packages from the service’s verified catalog — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**Desktop**] Fixed app zoom changing when opening Settings or narrowing the desktop window. Rapid zoom steps add up consistently, and desktop and remote-phone zoom preferences stay separate — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Kept question Submit and dismiss buttons reachable when option previews contain wide or tall diagrams. Previews scroll within the form, and long paths wrap instead of clipping its controls — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Made failed tool calls visible in compact flow, expanded tool cards, and sub-agent summaries, including failed reads, searches, directory listings, commands, and MCP calls reported by Codex — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed Stop waiting behind prompt startup or manual compaction, and prevented undelivered follow-up prompts from starting a new turn after Stop. Cancelled follow-ups remain visible as not delivered and can be retried; compaction cancelled before it starts is shown as stopped — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed shutdown and cancellation leaving child processes running after custom actions, Claude commands, or worktree setup. Setup scripts no longer hang on interactive shell-startup questions, and are cancelled when their conversation or worktree is removed or the service exits — [@rle-mino](https://github.com/rle-mino).
- [**provider:claude**] Fixed resumed conversations ending before Claude answers when old background-task notifications arrive. Sleep interruptions use a shorter stop deadline, and a refused pause keeps pending permission requests answerable — [@rle-mino](https://github.com/rle-mino).
- [**provider:claude**] Fixed rewind, fork, transcript imports, commands, extensions, and usage reads ignoring a profile’s Claude configuration directory. Branching with a deleted profile now fails before changing the conversation, and a slow model probe no longer blocks other profiles — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Preserved running sub-agents’ streamed output and tool-call associations across new root turns, avoiding missing output and duplicate or unmatched tool blocks — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed pane layouts losing their latest changes during saves, made failed saves visible and retryable, and applied settings, model choices, worktree defaults, and starter layouts only after the service confirms them — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed Git gutter markers misclassifying added and removed lines, review comments naming files from the wrong directory in monorepos, and accented or newline-containing filenames losing diff statistics or review associations — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed one slow repository blocking other Git watchers and subscriptions. Watchers skip ignored directories and read-only events, reducing unnecessary refreshes and Linux watch exhaustion; older Git versions use compatible commands, with installed capabilities shown in Settings → About — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Kept Add comment accessible in narrow browser toolbars and restored keyboard focus to its composer after selecting a page element or editing a comment — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed terminal cursor shapes and blinking requested by Neovim and shells, and applied live Alacritty cursor defaults through CeleriTTY 1.3.2 — [@edjubert](https://github.com/edjubert).
- [**Desktop**] Added qualified tsgo 0.1.1 marketplace sources with a pinned shutdown fix, so clean language-server shutdown exits successfully. The rebuilt executable is identified as a Cadencr build and does not carry the upstream executable’s signature — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Replaced misleading marketplace configuration errors with the actual trust failure and recovery guidance. Unreadable stored trust can be preserved and rebuilt; trust written by a newer app requires an update — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Made provider crashes report a bounded, credential-masked reason, avoided false idle-runtime errors during shutdown, and made MCP writes go through the running service with a clear error when it cannot be reached — [@rle-mino](https://github.com/rle-mino).

### 🔒 Security

- [**Desktop**] Applied one revocation policy across marketplace providers, language servers, custom tabs, and themes: installation, updates, and native-code startup are refused without a current authenticated policy, while unblocked installed themes and tab pages remain usable — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Ensured revoked custom-tab connections receive their policy close reason — [@rle-mino](https://github.com/rle-mino).

## v0.16.1 - 2026-11-08

Previous release: v0.16.0 - 2026-11-03

### ✨ Added

- [**Desktop**] Added marketplace management for language servers: browse compatible versions, explicitly install, update, or remove servers, and choose a primary server plus optional linters per language, globally or per project. Editors suggest compatible tools without downloading them automatically, combine diagnostics from active servers, and retain support for existing local installations. Available packages depend on the signed catalog and each server's runtime requirements — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added a Reconnecting notice while an agent provider retries its stream, with the reported reason visible until the connection recovers — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Extended Stop all agents, sleep handling, and application shutdown to agents in conversations that are not open in this window, including work started by schedules, MCP, or another device. Stop progress and failures remain visible until the service confirms the outcome — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added marketplace guides covering installation, updates, permissions, and publishing your own providers, themes, custom tabs, and multi-export plugins — [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**Desktop**] Removed the first-party Pi connector source and added support for signed marketplace retirement and ownership handoffs, with a separate catalog channel that preserves compatibility for older clients. Existing installations and conversations are retained; a successor connector requires separate admission and installation, without automatic migration of old sessions — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Brought scheduled prompts into the conversation composer's card layout, with the launch destination, mode, model, effort, access, and profile controls together — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Reduced unnecessary prompt-composer updates to keep typing responsive during long streaming replies — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Sped up local application packaging with a dedicated Rust build profile and compilation limited to the service binary; release builds also reuse warmed dependency caches — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**Desktop**] Fixed Copy and other message actions overlapping the next tool step in compact flow, with balanced spacing around prompts and replies while actions are visible — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Kept dialogs within the visible screen on phones and small windows. Merge and Update branch dialogs wrap long names and paths, keep their action buttons accessible, bring submission errors into view, and hide keyboard hints on touchscreens — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed agent sessions freezing when model, effort, access, or runtime changes waited on a busy provider. Mid-turn prompts defer incompatible setting changes until the agent is free, and failed status saves or forced stops are reported explicitly — [@rle-mino](https://github.com/rle-mino).
- [**provider:claude**] Fixed conversations remaining stuck on Working when Claude's result or background-task messages change shape, and Stop timing out after a sub-agent permission request. Malformed results and unresponsive stops now end with an explicit error instead of leaving the turn running indefinitely — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed ACP connectors losing streamed events or permission requests during busy turns. Stop now waits for protocol cancellation before escalating, terminal waits no longer block other events, and terminating a terminal also stops its child processes — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed stale agent statuses after reconnecting and controls appearing successful before the service acknowledged them. Plan decisions can also be submitted after the original agent process has gone, with delivery failures shown to every connected viewer — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed clearing a conversation reporting success when its archive or resume-state changes could not be saved. The operation now saves atomically and preserves the conversation on failure — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Kept the saved thinking effort aligned with runtime changes so forks, schedules, session lists, and usage records use the effective setting — [@rle-mino](https://github.com/rle-mino).
- [**provider:opencode**] Fixed large model catalogs being truncated and OpenCode appearing unavailable after a temporary refresh failure. The last known models remain available while refreshes retry — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed prompts being rejected when the composer attached a profile that the conversation's actual provider could not use — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed Git operations targeting the wrong checkout for projects opened in monorepo subfolders. Changed files, editor gutters, conflicts, staging, and review comments now use consistent repository paths, and failed refreshes no longer discard review comments — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed concurrent Git mutations interfering with each other and localized Git output breaking conflict detection. Merge recovery failures remain visible instead of leaving an unexplained partial operation — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed cancelling a quit confirmation affecting the next window close. The app can quit when its renderer stops responding, reports a failed background service with a Restart action, and prevents that service from lingering after the desktop exits — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed starting a development worktree from stopping the main checkout's agents or replaying copied schedules and queued messages — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed project deletion failing when conversations contained review comments or recorded agent runtime IDs — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Replaced generic Git, port, and database failures with actionable error messages — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed missing stack frames in opted-in renderer diagnostic reports, preserving valid application locations while excluding private error text and machine paths — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Kept announcement artwork and interface screenshots sharp in the v0.16.0 news article, including when enlarged — [@rle-mino](https://github.com/rle-mino).

### 🔒 Security

- [**Desktop**] Closed active remote connections when remote access is disabled or a device is revoked, and made failed listener or tunnel restarts leave remote access visibly off — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Bound project and workspace MCP control access to the individual server process and its conversation, preventing callers from substituting another conversation's identity or reaching an unattached server's routes — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Kept browser-control credentials out of agent, terminal, and custom-action environments, restricted browser MCP credentials to their own conversation, and limited automatic browser-tool approval to Cadencr's verified server rather than a matching name — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Required explicit code-trust consent for custom tabs that run commands, including renewed consent for previously approved command tabs. Listed programs run with your account's rights and are not a sandbox — [@rle-mino](https://github.com/rle-mino).
- [**provider:claude**] Matched simultaneous permission answers to their exact requests, preventing an answer for one tool from approving another. Prompt acknowledgements also no longer consume unrelated tool results — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Rejected unknown server requests instead of presenting a generic approval and inventing an acceptance response, and surfaced terminal stream errors to the conversation — [@rle-mino](https://github.com/rle-mino).

## v0.16.0 - 2026-11-03

Previous release: v0.15.1 - 2026-10-28

![CadencR v0.16.0 marketplace announcement, with four minimal tilted tiles over a subtle emerald gradient on graphite](https://raw.githubusercontent.com/merkr-software/cadencr/v0.16.0/docs/changelog/v0.16.0/marketplace-minimal.png)

### ✨ Added

- [**Desktop**] Opened the marketplace for discovering, installing, and updating agent providers, themes, and custom tabs, with theme previews, compatible versions, and packages that combine several extensions. Skills and MCP servers appear alongside them, managed through each supported agent CLI in its active profile, with per-CLI installation state and updates — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added pop panes: turn a split pane into a header or side rail that expands when focused and folds away when another pane takes focus. Keep tools within reach while giving the active pane more space, with smooth transitions and the layout preserved — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added automatic recovery for agent turns interrupted by an update, restart, or crash. The quit dialog lets you resume working agents next time or stop them, with visible transcript markers and a manual Resume action; recovery can be disabled in Settings — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added pull-request approval details and merge controls in the pull-request tab, including the available merge methods, auto-merge, and merge queues where the forge supports them. Readiness, missing approvals, and blocking checks remain visible before confirmation — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added a composer wizard for `/cadencr` skills that spawn conversations, so you can choose their provider, model, thinking effort, mode, and worktree before sending — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added sidebar block and project reordering, remembered folds, fixed-height rows, and stronger detail colors, with shared display options for project conversations, For me, In progress, and Recent — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Introduced telemetry with separate opt-ins for diagnostics and detailed usage, both off until enabled. A minimal monthly installation counter is on when configured and has its own switch; all three channels can be disabled in Settings → About → Privacy and telemetry. Remote payloads exclude code, prompts, replies, terminal output, and credentials — [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**Desktop**] Cursor now runs through the official marketplace provider plugin. Install the Cursor connector and restart Cadencr to continue existing Cursor conversations; access choices are configured per conversation, and the unsupported `/compact` and terminal-resume actions are no longer offered — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Rebuilt Settings as focused pages with searchable individual settings, direct command-palette entries, and a live sidebar preview — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Reworked custom actions around one header launcher with a searchable menu, live output and run history, remembered per-conversation variables, and project/global action management. Background actions can also run from the Schedules page, once or on interval, daily, weekly, and monthly rules — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Made compact flow the default: consecutive tools and thinking fold into one line showing the latest step, with expandable history and more even conversation spacing — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Refreshed sub-agent cards with live status, the latest action and available run details, including agents that pause or resume. Spawned Cadencr conversations use the same cards and open directly from the transcript — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Brought running agents, side questions, schedules, the prompt queue, deferred requests, and skill setup into a shared stack above the prompt. Crowded sections fold into summaries, while the block you are using stays open — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Turn timers now retain agent time, time waiting on you, and reported model changes across reloads and connected devices, with the same saved summary in conversation history — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Marking the open For me conversation done now opens the next waiting entry automatically, or shows “All caught up” when the list is empty — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**Desktop**] Fixed conversations silently switching back to an older or default model when a scheduled prompt, another connection, or a retry started the next turn. For me also refreshes stale provider and model details — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed question drafts disappearing when switching conversations and preserved entered answers after a failed submission — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed the mobile prompt being covered by the on-screen keyboard, composer suggestions extending off-screen, and sideways prompt scrolling while an agent runs — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed sidebar taps triggering the wrong row action on touchscreens and project guide lines crossing the expand/collapse chevrons — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed terminal history replay injecting old query replies into the shell prompt, and updated the terminal renderer for focused-pane cursor and query-reply ordering fixes — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed hidden tool results appearing in previews. Truncated results now render in place with their full size and explicit Show all / Show less controls, while image payloads stay out of bounded previews — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Made transcript-save failures visible and reconciled recovered persistence without interrupting an agent whose work was already accepted — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed Escape failing to dismiss keyboard-opened shortcut tooltips — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Retained important React diagnostic evidence when ResizeObserver notifications fill the report — [@rle-mino](https://github.com/rle-mino).

## v0.15.1 - 2026-10-27

Previous release: v0.15.0 - 2026-10-26

### ✨ Added

- [**provider:codex**] Added support for asynchronous questions: Codex can ask for your input while continuing to work, and your answer reaches the active turn or starts a follow-up if it has already finished. Overlapping question forms appear one at a time without losing later questions — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added diagnostic reports that retain recent UI errors and activity across restarts, with export from crash screens and Settings → About Cadencr → Diagnostics. Reports include available JavaScript and React component stacks and stay local until you choose to share them — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**provider:claude**] Fixed dismissing a question terminating Claude's session and causing subsequent prompts to fail with “Broken pipe.” Closing a question now stops the turn without killing the runtime, preserves queued prompts and inter-agent replies, and shows the intentional-stop marker — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Fixed follow-up messages being lost or duplicated around context compaction. Messages wait in the persistent queue while compaction blocks input, delivery is confirmed only after Codex accepts it, and retries preserve the same message without duplicating the transcript — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed a React update loop when an untitled editor tab was missing or removed while its editor was still mounted — [@rle-mino](https://github.com/rle-mino).

## v0.15.0 - 2026-10-26

Previous release: v0.14.1 - 2026-10-22

![CadencR v0.15.0 announcement, with Command and K keycaps above an abstract prompt field](https://raw.githubusercontent.com/merkr-software/cadencr/v0.15.0/docs/changelog/v0.15.0/find-it-faster.png)

### ✨ Added

- [**Desktop**] Added inline charts and interactive visuals to agent replies with `/cadencr:visualize`. Charts, diagrams, explainers, and small interactive tools appear directly in the conversation, follow the current theme, and offer source viewing and copying; interactive HTML runs in an isolated frame without network or application access — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added `/cadencr:side` for asking a read-only side question without steering the working agent. Answers stream in a temporary mini-conversation above the composer, survive reloads, and can be closed or kept as a separate thread in the sidebar — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added a persistent prompt queue for follow-up messages that should wait until the agent finishes its current turn. Queued messages can be edited, removed, or sent immediately to steer the current turn; delivery failures remain visible with their explanation and retry controls — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Added MCP tools for reading and changing global and project settings, including worktree setup commands, editor preferences, and notification options. Changes are validated together and update open windows; permission bypasses, agent executable paths, credential routing, and remote-access controls remain user-only — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added a notification-destination choice during onboarding, recommending the notch only when a notched display is connected. Your choice is saved after confirmation, replacing the automatic switch to notch notifications on every Mac — [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**Desktop**] Redesigned the prompt composer around a single card with a clear launch summary, a tray for attachments, pasted text, editor and terminal selections, pull requests, and review comments, plus searchable prompt history and saved drafts. Mode, model, effort, access, and context controls stay accessible in narrow panes and on mobile; stopping an agent requires two presses of Escape, and review comments leave the Git pane only after their prompt is sent — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Rebuilt the command palette around conversations that need attention, working agents, and recent activity, with previews and improved ranking. Search active or archived conversations, files with `@`, commands with `>`, and message content with `#`; switch between project and workspace scope, open matching messages directly, and use result actions from the keyboard — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Reworked the Agents view to show all agents by default and prioritize waiting requests, failures, active work, and unread replies. Cards show pending questions and permissions, adapt to available width, refresh as work changes, and offer an explicit Re-sort action so cards do not move while you interact with them — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Made shortcut hints clearer with consistent key symbols and labels that follow your custom bindings, including controls, menus, and the shortcut reference — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Passed automatic-title task hints and naming instructions to ACP connectors so they can distinguish title generation from an ordinary coding conversation — [@edjubert](https://github.com/edjubert).

### 🐛 Fixed

- [**provider:claude**] Fixed background commands, agents, monitors, and scheduled wakeups being stopped before Claude could resume. Idle connection cleanup now preserves pending background work, and runtime-changing settings wait until that work settles instead of silently cancelling it — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed copying long terminal selections losing text that had scrolled outside the viewport; selections now retain their original starting point when dragging or auto-scrolling in either direction — [@edjubert](https://github.com/edjubert).
- [**Desktop**] Fixed file links opened before Neovim finished starting missing syntax highlighting and plugin initialization. The editor appears early enough to answer startup prompts, then opens the requested file once initialization completes — [@edjubert](https://github.com/edjubert).
- [**Desktop**] Fixed pull-request checks and review statuses stopping their updates while an integrated browser pane or custom tab had keyboard focus — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed custom tabs swallowing conversation-wide keyboard shortcuts. Cadencr respects your rebound shortcuts first, and tabs can declare their own bindings with visible conflict explanations — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed custom-tab native backends continuing to run after their conversation was archived or deleted, including changes made from another client; unarchiving restores their availability — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed live Git status missing continuous file changes and accumulating redundant refreshes during sustained writes — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed database permission checks releasing SQLite locks while other connections were active, preserving transaction isolation when additional read or write pools open — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed onboarding buttons running their action twice from a single click — [@rle-mino](https://github.com/rle-mino).

### 🔒 Security

- [**Backend**] Hardened remote pairing and authentication with pairing codes kept out of URL query strings, stricter origin handling, and limits on repeated failed authentication attempts — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Restricted privileged desktop operations to trusted application frames and tightened browser automation permissions. Agents cannot inspect local files or Cadencr itself through browser tools, and external-site approval is limited to the requested origin — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Sanitized rendered diagram SVG before display and isolated HTML and SVG previews with restrictions on network access, embedded frames, form submissions, and forwarded keyboard shortcuts — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Tightened permissions for private databases, settings, and temporary storage, and prevented Git-host authentication failures from exposing credential-command output — [@rle-mino](https://github.com/rle-mino).
- [**dependencies**] Updated vulnerable JavaScript and Rust dependencies, including diagram sanitization, content preview, and archive-processing components — [@rle-mino](https://github.com/rle-mino).

## v0.14.1 - 2026-10-22

Previous release: v0.14.0 - 2026-10-20

### ✨ Added

- [**Desktop**] Added a documented stdio protocol and Rust SDK for custom-tab native backends, with conformance checks and executable packaging for Apple Silicon and Intel Macs and Linux x86_64. Activity explains refused starts and repeated crashes and offers an Allow restart action. Existing backend manifests must replace `command`/`args` with `protocol` and per-platform `binary` entries; scripts and programs launched from PATH are no longer supported as backends — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Added the `project_archive_session` MCP tool so agents can archive completed conversations in their current project, optionally include their spawn parent or descendants, and clean up terminals, browser tabs, worktrees, and branches. Conversation history is retained, cleanup results are reported per step, and working agents, pending requests, and the caller's own conversation are protected — [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**Desktop**] Made messages sent by another conversation's agent easier to identify with a sender tab showing its provider, conversation title, and time; hovering or focusing the sender highlights that conversation in the sidebar, and clicking opens it — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added project and conversation context to background Git results, Git status errors, and fallback notifications, so their source stays clear while you work elsewhere; repeated Git status errors now share one notification — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Updated the built-in terminal engine to CeleriTTY 1.2.5 — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Separated CLI and SDK versioning and publishing from application releases so developer tools can be updated independently. Application releases no longer include the CLI binary — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**Desktop**] Fixed uncommitted local changes disabling Push and Open pull request even when committed changes were ready to push or compare; both actions remain available from the Git menu and keyboard shortcuts — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed absolute file links outside the project failing to open in Neovim, including reports in shared or temporary folders; failed opens now show the backend's explanation — [@edjubert](https://github.com/edjubert).
- [**Desktop**] Fixed provider update notifications disappearing after clicking Update or retaining outdated Update and Details buttons after the update finished — [@rle-mino](https://github.com/rle-mino).

### 🔒 Security

- [**dependencies**] Updated Electron to fix HID/USB permission checks being attributed to the wrong origin, and updated Markdown, HTTP redirect, development-server, and test dependencies to address security advisories — [@rle-mino](https://github.com/rle-mino).

## v0.14.0 - 2026-10-20

Previous release: v0.13.1 - 2026-10-15

![CadencR v0.14.0 custom tabs announcement, with a large emerald plus and abstract overlapping tabs](https://raw.githubusercontent.com/merkr-software/cadencr/v0.14.0/docs/changelog/v0.14.0/everyday-improvements.png)

### ✨ Added

- [**Desktop**] Added local custom tabs alongside the built-in workspace tabs, with tools to create or import a tab project, choose where it is available, and configure it globally or per project. Tabs can use scoped Cadencr data, request permission to run declared commands, or bring a trusted native backend; access badges, consent controls, and an Activity view make their access visible. An SDK, design kit, authoring guide, and examples help you build tools that fit the workspace — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added a Preview tab for PDF, Word, Excel, PowerPoint, CSV, and TSV documents, also accessible from file links and the editor. Documents written by an agent can open beside the conversation automatically; spreadsheet previews calculate missing formula results when supported and flag formulas they could not compute — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added support for displaying local images and screenshots posted by agents when using Cadencr remotely, so conversation visuals remain available from another device — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added provider version checks and updates in Settings, showing installed and available versions, notifying you when updates are available, and offering a version picker for supported providers. Remote clients can inspect versions while updates run from the host — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added tracking for every branch a conversation works on, with controls to link or unlink branches and switch between their pull requests inside the Git tab. The conversation header follows the checked-out branch, and sidebar PR badges open the corresponding review — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Added command-gated schedules that send a prompt only when a check fails, including the command's output. Agents can create one-time or recurring schedules, then list, update, pause, or delete schedules targeting their own conversation; checks are skipped while that conversation is busy or needs your input, and timeouts stop child processes even after their launcher exits — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added manual conversation ordering within sidebar groups through drag-and-drop or keyboard shortcuts, with saved ordering shared by the project tree, Pinned, and filtered views — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added back and forward navigation through conversations, focused workspace tabs, and pages with Cmd+[ / Cmd+] on macOS or Ctrl+[ / Ctrl+] elsewhere — [@baptou12](https://github.com/baptou12), [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added macOS notch controls to show the island on the built-in display, primary display, or both, with thin activity strips, a full notch style, or hidden compact status on screens without a hardware notch — [@edjubert](https://github.com/edjubert).

### 🔧 Changed

- [**Desktop**] Made For me a prioritized list of next actions: answer requests, inspect failed turns, address pull-request checks or feedback, review replies, and merge ready proposals. Choose 3, 5, or all actions, and optionally keep entries until marked done; unread and failed-turn markers survive a reload — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Improved Mermaid diagram readability with theme-aware rendering, less aggressive shrinking in messages, and a full-screen view with pan, zoom, and keyboard controls — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Redesigned the Commits view around commit messages and push state, with distinct branch and tag labels, explicit Not pushed indicators, and remote ahead/behind counts; pushing now refreshes the graph immediately — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Improved pull-request readability with clearer headings, separated review threads, quieter successful checks, and accessible status colors. Review badges, images, and external-link indicators now stay inline in Markdown — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Made file trees more compact and readable, fixed overlapping long filenames on transparent themes, and simplified Git status colors while keeping deleted files and staging controls distinct — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Restyled notifications and placed them above the sidebar footer so they leave the workspace visible, with a top-center fallback when the sidebar is collapsed or on mobile — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**Desktop**] Fixed prompts sent from Agents-view cards remaining undelivered until the individual conversation was opened, including after a restart or reconnect. Sending stays visibly pending, preserves drafts until delivery, and restores text and attachments on failure — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed agent statuses and working timers disagreeing between devices or staying stale after a service restart; opening an already running conversation now shows its actual elapsed time, and pending requests retain their attention indicators after a reload — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed merges reporting success without including changes after an agent switched branches inside its worktree; merges now use the checked-out branch and reject sources with nothing new to merge — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed split-pane keyboard shortcuts leaving focus in the previous pane, and docking a split tab unexpectedly switching the main tab; the dock control also uses a clearer icon and tooltip — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed sidebar conversation rows disappearing into a blank area when sections above them changed height, without requiring a scroll to restore them — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed closing a terminal shell triggering false backend-disconnection messages or attempts to restart the exited shell — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed closing or snoozing a macOS notch notification bringing the main window to the foreground; Cadencr activates only when opening a conversation — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed notification and menu clicks dragging the application window — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed the mobile keyboard remaining open after submitting a prompt — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed invalid image requests and image-decoding failures lacking a clear error in changelogs, pull requests, and image previews; replacing a failed image source now retries the new image — [@rle-mino](https://github.com/rle-mino).

## v0.13.1 - 2026-10-15

Previous release: v0.13.0 - 2026-10-13

### ✨ Added

- [**Desktop**] Added an Archive all sessions action to project menus, with confirmation and a count of archived and retained conversations; pinned conversations, running agents, and pending questions or permission requests are kept — [@edjubert](https://github.com/edjubert), [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added a 5-minute to 2-hour snooze for macOS notch notifications, with early resume and continued access to the agent list on hover; notification previews can also be closed without opening their conversation — [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**Desktop**] Made Pinned foldable while keeping attention indicators visible, kept projects reachable beneath long sidebar sections, and added conversation menus, label editing, and row shortcuts to Pinned, For me, In progress, Recent, and cross-project views. Opening a pinned conversation now leaves its parent project folded, and sticky project headers stay readable on iOS — [@edjubert](https://github.com/edjubert), [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Improved terminal wheel and trackpad scrolling, Zellij scrollback, selection anchoring and drag-to-scroll, and recovery from WebGPU glyph upload failures; terminal color queries now receive immediate theme-aware replies, avoiding startup delays in tools such as Vibe — [@edjubert](https://github.com/edjubert), [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Reduced the installed application's size by removing duplicate copies of libraries already bundled into the interface — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Refreshed the user guides and screenshots for the current interface, clarified provider capabilities and branching behavior, and improved full-size screenshot viewing and wide tables on mobile — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**Desktop**] Fixed the Mac Intel application launching without a working backend by packaging the service for the matching processor; Intel downloads now include an explicit x64 suffix — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Fixed new conversations unexpectedly reverting from AutoReview to Default access mode because of legacy project settings or a selection made before initialization; existing conversations keep their saved mode — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed imported Alacritty font and color settings being ignored, including nested imports and partial palettes; edits to imported files now reload live, and configuration or watcher failures are visible — [@edjubert](https://github.com/edjubert), [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed terminal applications reducing truecolor themes to 256 colors, restoring accurate colors in tools such as Vibe — [@edjubert](https://github.com/edjubert), [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed newly opened terminal panes missing keyboard focus while their engine initializes, so terminal shortcuts work without an extra click and delayed focus requests are cancelled when you move elsewhere — [@edjubert](https://github.com/edjubert), [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed installed ACP providers ignoring built-in and custom conversation auto-naming instructions — [@edjubert](https://github.com/edjubert), [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed recent settings edits being lost when leaving the page or overwritten by older saves; failed saves report an error and restore the last confirmed value — [@edjubert](https://github.com/edjubert), [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed page headers shifting and sidebar controls appearing twice when collapsing the sidebar on macOS; native window controls now align with the page header — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed compact notch agent indicators and their overflow count disappearing beneath the hardware cutout when several agents are active — [@rle-mino](https://github.com/rle-mino).

## v0.13.0 - 2026-10-13

Previous release: v0.12.1 - 2026-10-10

### ✨ Added

- [**Desktop**] Added a configurable sidebar with Classic, Focus, Supervise, and Detailed presets, live sample previews, and undo. Choose row details, last-reply previews, and todo progress; group and sort conversations across projects, save filtered views, and use For me, In progress, Recent, and a collapsed rail to reach agents that need attention. Display choices sync between devices, while sidebar width and expansion state are remembered — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added automatic pane layouts, enabled by default, that keep the agent visible when browser pages or file-and-line links open beside the conversation. The mode remembers pane sizes, respects manual layout changes, preserves prompt focus, and offers undo plus workspace and conversation controls — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added a message navigator along the conversation's right edge: preview your prompts on hover, jump to one with a click or Alt+Up/Down, and reach older prompts without loading every intervening turn; it can be disabled in Interface settings — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added macOS notch notifications with live agent activity, brief previews for completed turns and requests, and an attention-first list that opens conversations on click. Presence and animation are configurable; macOS installs adopt this destination while preserving disabled notifications, and unsupported devices use system banners — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added message counts by provider and model to Usage Stats, alongside token totals, with daily cell grids and detailed day cards. New conversations show the last 30 days before the first prompt, with a remembered Messages/Tokens switch; Settings includes message totals and daily averages — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added an editable auto-naming prompt in Settings, prefilled with the built-in instructions and resettable, so you can customize how new conversations are titled — [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**Desktop**] New conversations now start with the provider and model from your last accepted manual prompt across projects, replacing project-level and global session-model defaults while keeping conversation overrides — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Folded the worktree branch and setup status into the conversation title block, correcting header spacing and keeping setup details accessible from the keyboard — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Improved contributor setup with matching frontend/backend credentials and environment diagnostics, shortened checks through scoped pre-commit hooks and parallel CI, and reduced worktree database disk usage with copy-on-write clones on APFS — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**Desktop**] Fixed reading positions jumping or briefly showing blank content when scrolling up through long conversations or loading older history — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed thinking levels being lost or carried over from the wrong model when starting conversations or switching models and providers; saved choices now resolve consistently, native profile defaults are respected, and persistence errors are visible — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed unsupported-permission-mode errors when starting Codex, Cursor, or other non-Claude conversations, and kept the mode control aligned with the provider's effective mode — [@rle-mino](https://github.com/rle-mino).
- [**provider:claude**] Fixed queued prompt and slash-command lifecycle updates in current Claude Code versions appearing as unrecognized-message errors in the transcript — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Restored visible reasoning summaries for supported models using Codex's default OpenAI provider, including resumed conversations, while preserving explicit profile choices and other inference providers' defaults — [@rle-mino](https://github.com/rle-mino).
- [**provider:opencode**] Fixed OpenCode conversations failing to start after an installation moved or was upgraded by rediscovering missing or stale executable paths without requiring a service restart — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed checkpoints missing local edits in files marked assume-unchanged or changed immediately after an index write, preventing rewinds from restoring stale content over those edits — [@rle-mino](https://github.com/rle-mino).

### 🔒 Security

- [**Backend**] Closed a local authentication bypass where an ordinary API request carrying a WebSocket Upgrade header could skip its token check; only the known, self-authenticating WebSocket routes are exempt — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Hardened Git comparison-target validation against option injection and multi-record input, rejected object IDs absent from the local repository, and prevented read-only checks from triggering remote transport — [@rle-mino](https://github.com/rle-mino).

## v0.12.1 - 2026-10-10

Previous release: v0.12.0 - 2026-09-21

### ✨ Added

- [**Desktop**] Added an explicit pending state for context usage when the provider has not reported its window size, showing known token counts without a guessed percentage; Claude's reported windows are remembered across restarts — [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**provider:claude**] New Claude Code conversations now default to Auto permission mode, falling back to Accept Edits when the selected model is known not to support Auto and keeping the displayed mode in sync — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Reduced prompt startup delays by reusing the runtime when its configuration is unchanged and avoiding duplicated waits for MCP startup — [@rle-mino](https://github.com/rle-mino).
- [**provider:opencode**] Reduced conversation startup delays and fixed incomplete MCP configuration discovery when OpenCode returns a large configuration — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Made per-turn checkpoints faster in larger repositories and included newly staged files in their snapshots — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Improved touch interactions in conversations: web links open on a tap or plain click, dragging link text preserves selection, long presses allow native text selection, and a mobile Copy as menu offers Markdown, Slack, plain text, and email formats — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**provider:claude**] Restored Cadencr's browser, project, and workspace MCP tools in current Claude Code versions while retaining compatibility with older clients — [@rle-mino](https://github.com/rle-mino).
- [**provider:claude**] Fixed advertised model aliases such as Opus or Sonnet failing to resolve when their capitalization differs — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Fixed slow model discovery making Codex models disappear from the picker, while keeping Stop, session closure, and stream recovery responsive — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Fixed event-stream failures during bursts of agent or command output, preserving event order and reducing processing overhead for large outputs — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Fixed resuming long conversations failing because their returned history exceeded the transport message limit — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed Cursor conversations failing to start after switching to Auto or another model that does not support the previous model's Fast or thinking options — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed missing Nerd Font glyphs and ignored font settings in Neovim by using the same font family and size resolution as the terminal; configuration errors now appear visibly without discarding an already running editor — [@edjubert](https://github.com/edjubert).
- [**Desktop**] Fixed agent links written as bare absolute paths failing to open supported local documents in their default application — [@baptou12](https://github.com/baptou12).
- [**Desktop**] Fixed terminals failing to load when accessing Cadencr remotely through a browser — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed the blurred top edge and incorrect viewport sizing in the installed iOS web app — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Aligned sidebar conversation status indicators with project logos and their title text — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed scrolling the pull-request checks list also moving the review timeline underneath it — [@rle-mino](https://github.com/rle-mino).

### 🔒 Security

- [**dependencies**] Updated vulnerable Electron, HTTP, Markdown, sanitization, image-processing, and build-tool dependencies, with additional hardening against unsafe HTTP cache reuse — [@rle-mino](https://github.com/rle-mino).

## v0.12.0 - 2026-09-21

Previous release: v0.11.5 - 2026-09-02

### ✨ Added

- [**Desktop**] Added a real Neovim editor pane using your own configuration and plugins, with file-tree and quick-open navigation, file-and-line references, mouse input, and restart controls when Neovim exits — [@edjubert](https://github.com/edjubert), [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added local ACP provider connectors: create a connector project with authoring instructions or import an existing built Git repository, then restart Cadencr to discover its models and use its supported session controls and resume capabilities — [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Added named Codex profiles with an optional native `config.toml` and environment overrides, profile management in Settings, a default profile, and per-session selection in Info with matching model catalogs and runtime controls — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added optional parent and descendant selection when archiving a conversation, with linked-session counts before confirmation — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added browser profile and site controls to manage isolated or persistent browsing sessions, site permissions, stored site data, and agent access from the workspace — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added local browsing history and bookmarks with address-bar suggestions to find and revisit pages — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added browser tab organization and lazy workspace restoration so saved tabs load when needed — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added native find-in-page and page zoom controls in the embedded browser — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added browser popup handling with blocked-popup controls and support for opening links through secondary clicks — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added per-workspace browser downloads with progress, pause, resume, cancel, and reveal-in-folder controls, plus destination handling that avoids overwriting existing files — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Added responsive viewport emulation in the embedded browser to inspect layouts at different screen sizes while keeping screenshots and element annotations aligned — [@rle-mino](https://github.com/rle-mino).

### 🔧 Changed

- [**Desktop**] Replaced the terminal renderer with CeleriTTY 1.2.2, powered by WebGPU and Rust/WASM, with persistent shell sessions, split-pane reconnection, copy/paste, and live Alacritty font, color, cursor, and scrollback settings — [@edjubert](https://github.com/edjubert), [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Improved responsiveness in long conversations, large code blocks, nested agent activity, sidebar lists, and conversation search; large outputs use previews with explicit full-content loading, while Bash output keeps its command card and access to earlier lines — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Separated provider branding from sidebar status: a blue activity ring identifies working agents, a green check identifies finished responses with unread messages, and permission/question indicators remain directly accessible — [@rle-mino](https://github.com/rle-mino).

### 🐛 Fixed

- [**Desktop**] Fixed mismatched provider logos, model selections, and agent modes when loading or switching providers; provider and model now update together using the resolved session, project, and global defaults — [@edjubert](https://github.com/edjubert), [@rle-mino](https://github.com/rle-mino).
- [**provider:codex**] Fixed parent and subagent activity appearing in the wrong conversation or leaving the session in an incorrect working/completed state, including resumed activity and completion around compaction — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Preserved unsaved editor buffers across formatting and external file updates, and fixed large save/format requests being rejected by the API's default request-size limit — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed Git sub-tab keyboard sequences stopping when text was selected — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed stale allocated-port badges reappearing after a service disconnect or restart — [@rle-mino](https://github.com/rle-mino).
- [**Desktop**] Fixed unnecessary missing-project errors after deleting a custom theme workspace — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed Git status and branch lookups failing for plain-folder projects while preserving errors for broken repositories — [@rle-mino](https://github.com/rle-mino).
- [**Backend**] Fixed agent CLI discovery under fish by reading the exported login-shell path correctly — [@edjubert](https://github.com/edjubert).
- [**Desktop**] Fixed remote browser clients attempting desktop-only embedded-browser operations; the Browser tab now explains its desktop requirement — [@rle-mino](https://github.com/rle-mino).

### 🔒 Security

- [**dependencies**] Updated vulnerable JavaScript and Rust dependency chains, including Astro, Sharp, Orval, concurrency primitives, and HTTP libraries — [@rle-mino](https://github.com/rle-mino).

## v0.11.5 - 2026-09-02

Previous release: v0.11.4 - 2026-08-31

### 🐛 Fixed

- [**Desktop**] Fixed long agent streams filling the transcript with repeated React error `#185` cards; streaming Markdown updates now stay off React's nested-update path while preserving the latest content when a stream stops or restarts — [@baptou12](https://github.com/baptou12).
- [**Desktop**] Fixed agent-provided `file://` links failing when clicked; common documents and media now open in their default app while executable, script, shortcut, unknown, missing, directory, remote-host, and unsafe-scheme targets remain blocked with visible errors — [@baptou12](https://github.com/baptou12).

## v0.11.4 - 2026-08-31

Previous release: v0.11.3 - 2026-08-18

### 🔧 Changed

- [**Desktop**] Made sidebar conversations denser and easier to scan by carrying working, pending-permission or question, and unread status on each provider mark instead of reserving a separate robot/status column, while keeping pending actions directly accessible from the tinted mark.

### 🐛 Fixed

- [**Desktop**] Fixed `Cmd+B` hiding the sidebar without releasing its panel width; the main workspace now expands into the freed space and returns to its previous layout when the sidebar is restored.
- [**provider:claude**] Restored Cadencr browser, project, and workspace MCP tools in current Claude Code releases by negotiating a compatible protocol version instead of sending the newer malformed tool-list response.
- [**Backend**] Fixed worktree setup progress and output being lost or left permanently running after a conversation reopens, reconnects, or the service restarts; setup state and transcripts now persist together, active runs replay in order, and interrupted runs become retryable errors with their captured output intact.
- [**Backend**] Fixed spawned sessions from managed worktrees selecting a non-Git parent project when no target was supplied; spawns now default to the caller's project and include the underlying Git error when branch setup fails.

## v0.11.3 - 2026-08-18

Previous release: v0.11.2 - 2026-08-14

### 🔧 Changed

- [**Desktop**] Made long model pickers easier to scan by grouping models by provider under sticky headers, collapsing inactive provider sections, and keeping the popover on its initially chosen side while searching.

### 🐛 Fixed

- [**provider:codex**] Fixed new Codex Usage Stats records being inflated when sessions resume or events replay, and prevented independent provider sessions from interfering with one another's cumulative counters; each completed Codex response is now recorded once, while previously stored totals remain unchanged.
- [**Desktop**] Fixed the global sidebar divider failing to resize in flat, single-pane agent layouts while preserving resize limits, collapsed-sidebar behavior during other pane drags, and keyboard resizing.
- [**provider:codex**] Fixed `.xls` and `.xlsx` prompt attachments being rejected before Codex could receive them through the existing temporary-file reference path.

## v0.11.2 - 2026-08-14

Previous release: v0.11.1 - 2026-08-11

### 🐛 Fixed

- [**Desktop**] Fixed large persisted worktree setup logs repeatedly consuming renderer memory and triggering WebSocket reconnect loops; setup history now replays as one idempotent snapshot capped to the latest 128 KiB for display while the complete log remains stored for diagnostics.

## v0.11.1 - 2026-08-11

Previous release: v0.10.0 - 2026-08-02

### ✨ Added

- [**Desktop**] Added user-authored color themes: duplicate any built-in or custom theme, name it before creation, edit its portable theme file with an agent in a dedicated project while changes repaint the app live, export it for sharing, and move it safely to the Trash when deleted.
- [**Desktop**] Added background storage optimization that removes verified duplicate command output and moves pasted images into separate durable blob storage, with resumable sidebar progress. Settings now also offer an opt-in 1–365 day policy and a manual run for shortening long command output in inactive archived conversations; conversations, messages, user text, and agent replies are never deleted.
- [**Desktop**] Added a searchable **Monospace font** setting under Appearance that discovers installed fonts on demand and live-applies the selected family across terminals, editors, and code snippets.
- [**Desktop**] Added a customizable `Cmd+Alt+W` / `Ctrl+Alt+W` shortcut to cycle the current conversation's branch and worktree behavior, automatically skipping choices that cannot apply to the selected branch.

### 🐛 Fixed

- [**provider:codex**] Preserved Codex reasoning-section boundaries while streaming, so distinct thinking phases remain separated instead of running together in the transcript.
- [**Desktop**] Restored **Add a comment** element selection after a full in-app browser refresh, while cleaning up abandoned picker state when the page navigates or the tab closes.
- [**Desktop**] Expanded the effective hit area for horizontal resize handles so drags work across the full visible interaction zone.
- [**Desktop**] Collapsed the Codex Fast mode label to its icon in narrow agent panes so the prompt metadata bar no longer overflows while retaining its tooltip and accessible label.

### 🔒 Security

- [**dependencies**] Updated Mermaid to 11.16.1 for upstream prototype-pollution hardening and PostCSS to 8.5.23 to prevent unsafe source-map loading, alongside refreshed Electron, RMCP, OpenSSL, UUID, Tokio Stream, Base64, and CodeQL dependencies.

## v0.10.0 - 2026-08-02

Previous release: v0.9.1 - 2026-07-30

### ✨ Added

- [**Desktop**] Added durable Usage Stats with provider-native token totals that survive conversation archival or deletion, import the previous 30 days from local Claude, Codex, and OpenCode histories, break activity down by provider, model, and thinking effort, and warn visibly if shutdown or recording failures may have left totals incomplete.
- [**Desktop**] Replaced one-shot scheduled messages with recurring schedules that run once, at intervals, daily, weekly, or monthly in the user's timezone; schedules can post into an existing conversation or start a new conversation with its own worktree behavior, and use the full prompt composer with file and conversation references, commands, skills, model, thinking, mode, access, and profile controls. Existing undelivered scheduled messages carry over, including overdue messages that were still pending.
- [**provider:codex**] Added a persistent Fast mode control beside the session's model and thinking controls, using Codex priority service tier when supported and switching safely for new, resumed, compacted, and already-running conversations.
- [**Desktop**] Added a prompt-time action and keyboard shortcut to reuse the live worktree from an `@@`-referenced conversation, so follow-up work can continue on that conversation's branch without manually locating or recreating its checkout.
- [**Desktop**] Added explicit Plain, Force with lease, and Force push modes with the exact Git command shown before execution, keyboard submission, live output, and the ability to send a running push to the background and reopen it later.
- [**Desktop**] Added live port badges to sidebar conversations, attributing listening servers started by a conversation's terminal, active agent, or worktree so running previews can be found without searching transcripts or processes.
- [**Desktop**] Added a full-screen prompt-image viewer with zoom, pan, copy, save, and keyboard navigation, while keeping unsent image attachments when switching conversations and restoring them when returning to the draft.

### 🔧 Changed

- [**Desktop**] Made long, streaming conversations substantially lighter by parsing only the active Markdown block, bounding oversized message and tool payloads without breaking their structured data, and letting the browser skip off-screen diff painting while preserving measured row heights.
- [**Desktop**] Redesigned Task and Agent sub-agent activity as a compact timeline with scannable action rows, expandable reasoning and output, and full-history detail when opened.

### 🐛 Fixed

- [**Desktop**] Fixed prompt screenshots appearing as truncated walls of base64 instead of images, including live-send, reload, reconciliation, and retry paths; retries now fail visibly rather than silently dropping an attachment that is no longer available.
- [**Desktop**] Fixed stash selections showing no changes, stashes with untracked files appearing empty, merge and root commits reporting incorrect file lists, and untracked files lacking added-line counts in Changes and commit or stash dialogs.
- [**provider:opencode**] Fixed Task sub-agents disappearing after OpenCode changed their ACP tool kind, while handling the new task output envelope and tightening child-session pairing so parallel sub-agents remain attached to the correct action.
- [**Desktop**] Fixed running conversations on mobile repeatedly surfacing React nested-update errors during heavy agent streaming.
- [**Desktop**] Fixed archive-cleanup shortcuts conflicting with Git-tab bindings, and made branch deletion validate the feature's actual target before removing a branch.
- [**Desktop**] Fixed Git view-mode labels clipping their descenders and kept the file-list toggle visible but disabled, with an explanatory label and tooltip, in views where the toggle does not apply.
- [**Desktop**] Fixed the transcript-to-composer boundary showing a visible seam in translucent themes and short conversations losing auto-scroll behavior near the composer.

### 🔒 Security

- [**dependencies**] Updated Astro, Sharp, PostCSS, and affected transitive packages to patched releases, completed the Astro 7 compatibility migration, and tightened pnpm overrides so security pins stay confined to compatible package lines and the one affected consumer.

## v0.9.1 - 2026-07-30

Previous release: v0.9.0 - 2026-07-28

### 🐛 Fixed

- [**Desktop**] Fixed renderer crashes and repeated reconnect waves during long, tool-heavy conversations by deferring off-screen diff rendering, showing oversized inline diffs without expensive highlighting, preserving reconnect backoff, releasing abandoned session transports, and making overloaded WebSocket clients wait and retry cleanly instead of entering a reconnect storm.
- [**Desktop**] Fixed images in GitHub and GitLab pull-request descriptions and review comments failing to load, including images from private repositories, while bounding automatic and off-screen image work, keeping forge credentials on the exact connected origin, blocking local-network proxy targets, and aligning each review-thread selection control with its first comment’s author details.

## v0.9.0 - 2026-07-28

Previous release: v0.8.1 - 2026-07-24

### ✨ Added

- [**Desktop**] Added a provider-neutral pull-request and merge-request workflow for GitHub and GitLab: connect remotes from Git settings, see proposal and check health from the sidebar and rebuilt Git tab, inspect unresolved review threads and inline annotations, navigate them by file or keyboard, select individual or all comments, and send the resulting review context directly to an agent. The shipped workflow also handles missing forge setup, GitHub throttling, custom GitLab CLI authentication, unresolved-thread counts, branch-backed conversations whose worktree has been removed, host-bound HTTPS credential transport, and complete revocation of stored or CLI-derived access.
- [**Backend**] Added cross-project worker follow-ups so an orchestrator can send additional instructions to an existing spawned session instead of replacing it with a new worker, while preserving reactive gates and replies.

### 🐛 Fixed

- [**Desktop**] Fixed Cursor access-mode changes appearing in the UI without changing the running session; Default and Auto Review now take effect on the next permission request, while transitions that alter sandbox launch flags restart safely.
- [**Backend**] Fixed spawned sessions losing their requested thinking effort during initialization, and kept followed child-completion output owned by the child so parent conversations ask how to proceed instead of rewriting the result.
- [**Desktop**] Fixed model pickers showing a provider, model, and agent-mode combination that did not match the backend-confirmed session selection.
- [**provider:claude**] Fixed Claude context usage being scaled against a stale or incorrect window, especially for native one-million-token models such as Fable; the running model's reported window is now learned and applied earlier, and unknown windows hide the meter instead of displaying a misleading percentage.
- [**Desktop**] Fixed running conversations on iOS entering a scroll feedback loop or repeatedly re-pinning the bottom; remote sessions also have more request headroom, and unrelated fetch counters no longer re-render the entire app.
- [**Desktop**] Fixed Git history, graphs, and diffs falling back to `HEAD` after a feature branch had already been resolved, including conversations whose worktree was removed but whose branch remains available.
- [**Desktop**] Fixed newly created directories appearing as single untracked folder entries in Changes instead of expanding to the files users can inspect, stage, and review.
- [**Desktop**] Fixed grouped sidebar conversations blending into light and dark themes, unchecked controls losing their visible edge in dark themes, and restored pane focus opening tooltips without user intent.
- [**Desktop**] Fixed cramped Git connection settings, oversized project-tooling controls, shifting Git toolbar actions, low-contrast Session Info buttons, and Claude profile labels that could confuse the session override with the globally active profile.

### 🔒 Security

- [**Backend**] Hardened local and remote service boundaries by removing the service authentication token from spawned shells and Git processes, blocking final-component symlink and race-prone file mutations, enforcing project and feature ownership for editor, terminal, and file-watcher access, bounding and rate-limiting WebSocket transport, using constant-time token checks, restricting secret storage permissions, and preventing internal errors or migration paths from exposing sensitive details.
- [**dependencies**] Updated Rust networking, TLS, async-runtime and file-walking libraries plus GitHub Actions and frontend build tooling, with compatibility guards for the supported Electron Vite bundle.

## v0.8.1 - 2026-07-24

Previous release: v0.8.0 - 2026-07-23

### 🐛 Fixed

- [**Desktop**] Fixed Git change-tree stage and unstage controls flickering, disappearing, or resetting tree state during refreshes and long-list scrolling; per-file loaders now remain visible until backend Git state confirms each checkbox transition.
- [**Desktop**] Fixed root conversation provider icons being offset when some sessions had children, while keeping nested rows and their hover targets full width and expressing hierarchy through consistent internal indentation.
- [**provider:opencode**] Fixed OpenCode provider icons appearing as a solid block in the sidebar or a squashed pale rectangle in model selectors by replacing the broken assets with theme-readable versions of the official logomark.
- [**provider:codex**] Fixed high-resolution image results crashing Codex conversations when app-server frames exceeded the previous transport limit; image-sized payloads now remain bounded but supported, and genuine transport failures are reported accurately instead of being misidentified as process exits.

## v0.8.0 - 2026-07-23

Previous release: v0.7.2 - 2026-07-17

### ✨ Added

- [**Desktop**] Added a keyboard-first Git changes workflow with an easier file tree, flat and tree views, conflicts shown first, viewed progress, nearby unified/split controls, open-in-Editor actions, and per-file stage and unstage controls that protect unsaved and unresolved work.
- [**Desktop**] Added complete stash controls to create named stashes with optional untracked files and to apply, pop, or drop existing stashes, with destructive confirmation, visible progress and errors, and direct conflict handoff back to the working changes.
- [**Desktop**] Added branch Update controls that show the incoming branch and ahead/behind counts, offer merge or rebase, and keep conflicts recoverable; conflicted files can be opened in the Editor to accept the current side, incoming side, or both before continuing or aborting the update.
- [**Desktop**] Added provider, model, and thinking-effort badges to sidebar conversations plus popovers for answering pending permission and question gates without opening the conversation, including command previews and suppression of redundant prompts for the active conversation.
- [**Desktop**] Added project logo selection to onboarding and Project Settings by ranking tracked repository images into a thumbnail grid, with a native file picker for external images and automatic fallback to the project color when an icon is unavailable.
- [**Desktop**] Added provider-aware model favorites to every model picker, with starred models grouped above the catalog, shared workspace persistence, search compatibility, and a rebindable `Cmd`/`Ctrl+S` shortcut while a picker is open.
- [**Desktop**] Added token-usage details to the conversation context bar on hover or keyboard focus, including total, input, and output tokens plus whether the context has been compacted.
- [**Desktop**] Added initial support for the Cursor agent with model and effort selection, collaboration and access modes, attachments, resumable conversations, plans, permissions, and Auto Review. The current Cursor ACP integration does not report context usage, omits details from some tools such as the file path for Read, does not expose a question tool, and provides limited sub-agent information; CadencR will surface more as Cursor makes it available through ACP.

### 🔧 Changed

- [**Desktop**] Introduced the Emerald Reserve visual identity and new CadencR Dark and CadencR Light themes across the desktop app, splash screen, generated icons, tool accents, and marketing site, with softer surfaces, clearer sidebar and app chrome, refreshed product captures, and consistent brand assets generated from one source.

### 🐛 Fixed

- [**Backend**] Fixed new worktrees forgetting the branch they were created from and later comparing or merging against `main`; the selected source branch now stays attached to the worktree.
- [**Desktop**] Fixed mobile conversation layouts by keeping the composer and Send control visible above short or first-opened software keyboards, limiting desktop-only chassis styling to desktop widths, and adding reliable edge-swipe open and swipe-close gestures for the sidebar.
- [**Desktop**] Fixed the slash-command and skill picker being cropped by the prompt composer, preserving the editor width while clamping the menu to the available space above the prompt.
- [**Desktop**] Fixed unchecked checkboxes and switches having near-invisible borders in light themes, with clearer control edges and keyboard-focus rings while preserving dark-theme styling.
- [**Desktop**] Fixed split-pane close controls overlapping tab labels or disappearing until hover in the CadencR themes.
- [**Desktop**] Fixed intrusive browser-native hover text appearing over Bash and file-change tool rows.

## v0.7.2 - 2026-07-17

Previous release: v0.7.1 - 2026-07-15

### ✨ Added

- [**Desktop**] Added leading-`!` shell commands to the prompt composer for Claude, Codex, and OpenCode sessions, with a dedicated shell mode, streamed and persisted output, worktree-aware local execution where needed, provider-native execution when supported, cancellation and restart recovery, and command results carried into subsequent conversation context.
- [**Backend**] Added push-based agent orchestration so spawned or messaged sessions can deliver permission, plan, and question gates plus completed results directly into the parent’s active turn, with explicit queue and reject modes, interruption-safe follow-ups, and durable delivery claims and UUIDs that recover replies across interruptions and restarts without duplicating stored messages.
- [**Desktop**] Added first-class Linux x86-64 releases as AppImage, DEB, and RPM packages, with XDG-aware data paths, executable sidecar packaging, and in-app updates for every official Linux format.
- [**Documentation**] Added macOS and Linux download detection, distro-specific installation guidance, and copy-paste install commands across the website, repository README, and GitHub release notes.

### 🔧 Changed

- [**Developer experience**] Made macOS and Linux compatibility an explicit repository requirement, including platform-specific automated coverage where practical and a required disclosure of any real-platform verification still needed.

### 🐛 Fixed

- [**provider:claude**] Fixed custom Claude proxy models and MCP-spawned sessions being routed or validated against the wrong provider or profile when a model ID resembled another provider’s naming scheme; selected provider ownership, exact catalog ownership, and the chosen Claude profile now stay aligned through model selection, spawn, and runtime reconstruction.

## v0.7.1 - 2026-07-15

Previous release: v0.7.0 - 2026-07-14

### ✨ Added

- [**Desktop**] Added a searchable Branches view to the Git tab for local and remote branches, with current-branch and attached-worktree context, branch-scoped commit graphs, and commit diffs that can be inspected without checking out the branch.
- [**Desktop**] Added persistent editor language modes that can be selected for one file or every file with the same extension, keeping syntax highlighting and language tooling aligned when automatic detection is not enough.
- [**Desktop**] Added rich copy actions across conversations and rendered previews, including plain text, Markdown, Slack mrkdwn, and email-safe formatted HTML for either a selection or a complete message block.

### 🔧 Changed

- [**Desktop**] Made dense workspace navigation easier to scan with tighter nested-conversation spacing and a bounded, searchable, virtualized MCP server list in Session Info.

### 🐛 Fixed

- [**Backend**] Fixed stale or partially removed worktrees leaving conversations stuck on phantom setup state by distinguishing live registrations from residual folders, recovering safely when worktrees or branches are already gone, and reporting partial archive-cleanup failures without discarding successful cleanup steps.
- [**Backend**] Fixed Cadencr orchestration skills failing with some MCP clients by advertising a client-compatible spawn schema, requiring the actual spawn and link capabilities before reporting the project server ready, and making handoff linking explicit after a successful spawn.
- [**Desktop**] Fixed provider command syntax in the prompt composer so Claude slash commands can appear mid-prompt, Codex skill references use `$`, and OpenCode slash commands remain anchored to the prompt start.
- [**Desktop**] Fixed the Cadencr brand header overlapping macOS window controls in both expanded and collapsed sidebar layouts without adding unused space in browser or non-macOS sessions.

## v0.7.0 - 2026-07-14

Previous release: v0.6.7 - 2026-07-09

### ✨ Added

- [**Desktop**] Added cross-conversation prompt references: type `@@` in the composer to search conversations across registered projects, insert a clickable reference, and have the agent load the selected history as scoped context through the workspace MCP.
- [**Desktop**] Added provider-neutral `/cadencr:*` orchestration skills for review, rescue, status, parallel work, and handoff, surfaced in both `/` and `$` composer menus and expanded only when sent so repositories stay untouched.
- [**Desktop**] Added an agent-session hierarchy to the project sidebar, with linked parent/child gate and reply events, actionable child permission and question summaries, and source-conversation links on generated messages so delegated work stays traceable.
- [**Backend**] Added explicit cross-project spawning through `project_spawn_session`, including target-project provider/model defaults, target-aware thinking levels, provenance checks, and safe dispatch-error reporting that avoids duplicate retries.
- [**Desktop**] Added an opt-in Summary conversation mode that folds each completed turn into an expandable tool recap and final answer, with per-tool counts, attributed colors, Git numstat, and a footer collapse control for long expanded turns.
- [**Desktop**] Added richer first-run onboarding with preferences, runtime and auto-name model selection, a welcome step, and a dismissible per-project setup dialog for accent color and worktree defaults.
- [**Desktop**] Added sanitized inline and block HTML rendering to Markdown surfaces, plus repo-relative image resolution in editor Markdown previews with visible loading and error states.
- [**Desktop**] Added Catppuccin Mocha and Latte themes across the workspace, terminal, and Git diff viewer.
- [**Desktop**] Added background commit execution with live progress, workspace access while pre-commit hooks run, and preserved actionable output when a commit fails.

### 🔧 Changed

- [**provider:codex**] Improved Codex conversations with server-advertised reasoning levels such as Ultra, detailed multi-part thinking summaries, complete WebSearch and WebFetch details, and correct nesting for new and resumed sub-agent streams.
- [**provider:claude**] Let custom Claude proxy models declare their supported thinking levels so existing effort controls work without provider-specific hardcoding.
- [**Desktop**] Cleaned up tool-call presentation across providers by normalizing MCP calls, hiding internal runtime plumbing, presenting skill reads semantically, and enriching compact and Summary-mode tool chips.

### 🐛 Fixed

- [**Backend**] Fixed user prompts that could be lost, duplicated, reordered, or left pending across steering, reconnects, scheduled delivery, multi-viewer sessions, and transient dispatch failures by giving each message one canonical UUID and a durable, idempotent delivery lifecycle.
- [**Desktop**] Fixed prompts, permission responses, resume requests, and other controls being silently dropped during WebSocket reconnect windows by queueing outbound envelopes and flushing them in order after session initialization.
- [**Desktop**] Fixed PNG and other image files in Git diffs being treated as empty textless binaries by preserving their bytes and rendering added, deleted, and before/after previews with accurate metadata.
- [**Desktop**] Fixed live conversations jumping while the agent streams, first prompts rendering out of chronological order after pagination, older-history loading appearing stuck when Summary mode collapses a page, pending-message receipts snapping away, and Summary mode folding turns before a steered prompt is received or while a question is still active.
- [**Desktop**] Fixed mobile and remote conversation usability by keeping Send available while an agent runs, preserving iOS scroll position when older history loads, and preventing background push wakes from masquerading as active device connections.
- [**Desktop**] Fixed Git diff expansion and scroll state resetting during live updates, and ignored callbacks from replaced session sockets so stale connections cannot overwrite current state.
- [**Desktop**] Fixed absolute filesystem paths entered in the Browser so they open as correctly encoded local `file://` URLs, including names with reserved characters.

### 🔒 Security

- [**dependencies**] Updated Electron, Axios, CodeMirror, Lexical, Mermaid, Radix UI, the Agent Client Protocol, CodeQL, Rust concurrency/authentication/file-walking libraries, and build tooling, including upstream memory-safety fixes in Electron and `rand`.

## v0.6.7 - 2026-07-09

Previous release: v0.6.6 - 2026-07-05

### 🔧 Changed

- [**Desktop**] Improved sub-agent panels with sticky auto-scroll, collapsible thinking and shell output, streaming reasoning previews, and accurate running state for Claude background sub-agents so long delegated work stays readable without looking finished too early.
- [**Desktop**] Expanded context menus for feature rows and terminal panes, including clipboard-backed feature copy actions and terminal pane controls with shared icon and shortcut rendering.
- [**Desktop**] Made large workspaces significantly more responsive by coalescing streaming agent updates, throttling active markdown re-parses, windowing streaming sub-agent steps, narrowing sidebar subscriptions, deferring heavy feature mounts, deduplicating terminal/status/catalog requests, and reducing file-tree invalidation storms.
- [**Desktop**] Reworked Git diff loading for large changesets so the Git panel opens from a cheap changed-files list and fetches visible file patches lazily, preventing multi-megabyte unified diffs from freezing the renderer.
- [**Desktop**] Reduced packaged macOS app size by trimming renderer-only dependencies from the app archive, shipping a single renderer copy, and size-optimizing the Rust sidecar release profile.
- [**Backend**] Improved project and workspace MCP tool reliability with clearer schemas, provider discovery guidance, canonical provider/model handling, and adapter-owned model alias resolution.

### 🐛 Fixed

- [**Desktop**] Fixed file-tree freshness in large repositories by deciding lazy versus full-tree loading before starting full walks, refreshing open file/image reads through coalesced exact invalidations, and honoring nested `.gitignore` rules in the watcher.
- [**Desktop**] Fixed worktree Git status and diff inconsistencies for untracked files by sharing the same binary-file heuristic across stats and diffs, showing small non-UTF-8 text files lossily, and skipping large binaries instead of mislabeling them.
- [**Backend**] Fixed Sync from CLI for worktree-backed features so Claude transcript refreshes resolve the feature worktree cwd instead of the project root.
- [**Backend**] Fixed agent model alias validation when a live provider probe is unavailable by falling back to the static catalog during canonicalization.
- [**Backend**] Fixed the hot agent-state todo lookup to use the session/tool-use index instead of scanning the full agent message table.
- [**Backend**] Fixed malformed streaming deltas so an inline error block stays in transcript order within its coalesced batch instead of jumping ahead of earlier valid deltas.
- [**Desktop**] Fixed terminal paste security by removing the privileged Electron clipboard-read IPC and relying on browser clipboard permissions for user-initiated paste actions.
- [**Desktop**] Fixed `pnpm dev` shutdown so Ctrl-C reaps the full dev process group instead of leaving child processes behind.

## v0.6.6 - 2026-07-05

Previous release: v0.6.5 - 2026-07-05

### ✨ Added

- [**Desktop**] Added an embedded Excalidraw editor for `.excalidraw` files, with lazy-loaded canvas assets, dirty-state tracking, auto-save, and `Cmd`/`Ctrl+S` support so diagrams can be edited directly from the Cadencr editor instead of as raw JSON.
- [**Desktop**] Added a Stashes tab to the Git panel, showing stash descriptions, timestamps, and numstat summaries with one-click expansion into the exact stash diff.

### 🔧 Changed

- [**Desktop**] Improved agent selection by hiding unavailable local providers from selectable catalogs, throttling failed provider probes, and falling back from stale provider settings to an installed provider.
- [**Desktop**] Changed terminal behavior for new worktrees so idle shells relocate automatically while busy terminals keep the existing warning and are never killed unexpectedly.
- [**Backend**] Hardened live-session plumbing with typed WebSocket action contracts, centralized status lifecycle handling, smaller backend modules, and mutex-poison recovery so streaming/session state is easier to keep consistent.

### 🐛 Fixed

- [**provider:claude**] Fixed Claude Code sessions that could appear to stop mid-message by preserving unknown raw payloads, surfacing unmodeled events and stream diagnostics, adding sequence-gap detection and post-turn tail repair, and preventing permission dispatch from being stranded.
- [**provider:claude**] Fixed cancelled Claude control requests so stale permission responses are not written to closed stdin after the provider has already cancelled the request.
- [**provider:codex**] Fixed live Codex turns being cut short by availability-probe timeouts, while keeping catalog/status probes and cleanup paths bounded.
- [**Backend**] Fixed stacked permission prompts so accepting an older runtime permission no longer clears a newer queued permission request.
- [**Desktop**] Fixed prompt references so `$` skill mentions can be inserted anywhere in a prompt and `@` file mentions search the backend live, including files created after the feature first loaded.
- [**Desktop**] Fixed multiple UI freezes by virtualizing content-search results, progressively rendering large Git diffs, coalescing settings invalidations, and caching LSP probe results.
- [**Desktop**] Fixed project settings text fields, especially worktree setup commands, so late settings fetches do not roll back in-progress edits.
- [**Desktop**] Fixed worktree setup execution so configured setup commands run in a PTY-backed interactive login shell with terminal-like environment initialization, bounded output, and collapsed-by-default progress that expands on errors.
- [**Desktop**] Fixed sidebar and Frost-theme polish, including collapsed global sidebars re-expanding during unrelated resize drags, LSP symbol hover blur in Frost themes, inline-code contrast, and mobile-friendly project-row affordances.
- [**Desktop**] Fixed Apple Silicon download recommendations in Safari and Firefox so macOS users are not pointed at the Intel DMG when Chromium-only architecture APIs are unavailable.
- [**github_actions**] Fixed desktop release publication so GitHub Actions builds signed/notarized assets without letting electron-builder create duplicate same-tag releases, then creates one draft release, uploads the complete asset set, verifies updater/Homebrew assets, and only then publishes the release.

### 🔒 Security

- [**dependencies**] Updated desktop, landing, backend, and tooling dependencies, including Electron/electron-builder/electron-updater, Axios, React, Zustand, Rust TLS/certificate/randomness libraries, and a 40-package npm/yarn maintenance batch with focused compatibility fixes.

## v0.6.5 - 2026-07-05

Previous release: v0.6.4 - 2026-06-29

### 🐛 Fixed

- [**github_actions**] Deploy failure — no application changes were published. The GitHub release workflow created duplicate same-tag releases and published an incomplete immutable `v0.6.5` release, so the real changes were moved to `v0.6.6`. See https://github.com/merkr-software/CadencR/releases/tag/v0.6.5

## v0.6.4 - 2026-06-29

Previous release: v0.6.3 - 2026-06-25

### ✨ Added

- [**Desktop**] Added Rewind and Fork actions for persisted user messages, letting users roll a conversation and tracked code back to an earlier turn or branch it into a new feature with provider-backed transcript truncation, pre-turn tracked-code checkpoints, dirty-worktree confirmation, untracked local-file preservation, and a hard abort if code restore cannot be completed before conversation history is changed.
- [**Desktop**] Added Mermaid diagram rendering for markdown across agent surfaces, with strict parsing, streaming-safe source fallback, source/diagram toggles, and a zoom/pan viewer so generated diagrams are readable without destabilizing the conversation.
- [**Desktop**] Added a Session Info action to sync events that were added by continuing the same provider conversation in the CLI, appending only the missing messages to the existing Cadencr conversation.

### 🔧 Changed

- [**provider:claude**] Moved Claude Code profile storage into the JSON settings file so profiles can be inspected and edited programmatically while preserving existing profile APIs, redaction, denied-key validation, and one-time migration from the legacy SQLite table.
- [**Desktop**] Improved the Unified Agents view with an auto-pruned `/exclude` filter, a new `/pin:true` filter, a collapsible filter input, and tighter toolbar sizing.
- [**Desktop**] Changed terminal and agent-chat link handling so `Cmd`/`Ctrl` click routes internal domains such as localhost into the scoped Cadencr browser tab, external links open in the system browser, and right-click menus offer both open targets plus copy.
- [**Desktop**] Changed feature sidebar menus with a control to close a feature's live terminals and browser tabs without opening it, including bulk browser-tab cleanup and terminal teardown that avoids re-adopting killed shells.
- [**Desktop**] Changed Git diff layout selection into a persistent preference so Unified/Split mode stays in sync between the Git tab and Settings across sessions and projects.

### 🐛 Fixed

- [**provider:claude**] Fixed session profile persistence so changing the global Claude profile only affects new sessions instead of mutating the profile used by existing conversations.
- [**Desktop**] Fixed remote/mobile reconnect storms by backing off WebSocket retries after rate limits, honoring `Retry-After`, and batching editor settings reads that previously amplified reconnect traffic.
- [**Desktop**] Fixed the Git graph crash reported in #88 by always passing Virtuoso a valid components object after the last commit page loads.
- [**Desktop**] Fixed stale sidebar agent counts by sourcing the working-agent indicator from live WebSocket session state and showing an active dot while agents are running.
- [**Desktop**] Fixed Frost theme popovers that could be clipped or displaced by backdrop-filter containers, including context-menu submenus and Git graph commit hover cards.
- [**Desktop**] Fixed fullscreen mobile sidebar gaps by moving safe-area padding onto the sidebar surface so it reaches the screen edges while keeping controls clear of the notch and home indicator.

## v0.6.3 - 2026-06-25

Previous release: v0.6.2 - 2026-06-23

### 🐛 Fixed

- [**provider:claude**] Fixed Claude Code sessions that could stop silently after resuming a completed background session, after CLI schema drift, or after a mid-turn stream close by preserving known text/tool blocks, surfacing CLI stderr, provider errors, and unknown messages inline, refreshing stale resume IDs before spawn, and recognizing Claude rate-limit telemetry without showing it as an unknown message.
- [**provider:claude**] Fixed prompt-area Claude profile selection so new conversations keep the selected/default profile, model lists refresh when switching between Anthropic and Bedrock profiles, and the selector stays synchronized across conversations.
- [**provider:codex**] Fixed Codex compaction recovery when the app server reports a different active turn ID, retrying steering with the active turn instead of leaving the conversation idle while the original stream continues.
- [**Backend**] Fixed worktree Git setup for GUI-launched sessions by preserving the login-shell `PATH`, tolerating shell startup noise, and waiting longer for shell initialization so Git LFS and other user-installed helpers remain available.
- [**Desktop**] Fixed deleting or archiving a fresh conversation so stale chat routes close immediately, archived conversations are not reopened from the home route, and failed deletion of a running session does not drop live backend handles.
- [**Desktop**] Fixed Settings navigation highlighting after clicks and scrolls, including short sections and off-the-fold targets that previously selected the wrong section.
- [**Desktop**] Fixed global sidebar resizing by enforcing a usable minimum width and clamping saved sidebar widths that were already too narrow.

## v0.6.2 - 2026-06-23

Previous release: v0.6.1 - 2026-06-22

### 🔧 Changed

- [**Desktop**] Improved large-conversation opening performance by loading a smaller initial agent stream window, backfilling older history only as needed, staggering non-agent tab hydration, parsing large diffs off the main thread, and auto-collapsing very large changed files in the Git tab.

### 🐛 Fixed

- [**Desktop**] Fixed startup dead-ends by detecting databases that were already opened by a newer Cadencr version before applying migrations, showing clear splash-screen recovery actions, supporting pre-migration backup restore, and smoke-testing the packaged service sidecar in the release workflow.
- [**Desktop**] Fixed production white screens by capturing renderer crashes and unhandled React errors in local diagnostics, showing copyable error details, and offering a UI reload path while background agents can keep running.
- [**Desktop**] Fixed Git diff readability by using the same file header for collapsed and expanded rows, matching status icons and count colors consistently, and keeping Edit/Write inline diffs in the green file-change style after they load.
- [**github_actions**] Fixed Homebrew cask publishing by testing the release cask update script before building assets and hardening its tap update flow so Homebrew installs can be updated reliably after a release.

### 🔒 Security

- [**dependencies**] Updated release, desktop, landing, and backend dependencies, including Vite/Astro hardening for development tooling and landing builds, SQLx, sha2, serde_json, CodeQL Action, and actions/checkout.

## v0.6.1 - 2026-06-22

Previous release: v0.6.0 - 2026-06-22

### 🐛 Fixed

- [**Desktop**] Fixed the macOS packaged app failing to start the bundled service on machines without Homebrew OpenSSL installed by building the service sidecar with vendored OpenSSL and adding a release guard that rejects Homebrew-linked sidecars before assets are published.
- [**Backend**] Fixed MCP-spawned sessions so an explicitly requested provider is preserved during model validation instead of being overridden by model-based auto-routing.
- [**Backend**] Fixed formatter execution when a formatter exits before reading stdin, returning a user-visible formatting error instead of surfacing an internal broken-pipe failure.

## v0.6.0 - 2026-06-22

Previous release: v0.5.1 - 2026-06-16

### ✨ Added

- [**Desktop**] Added Cadencr-owned project and workspace MCP orchestration, surfaced in Settings and available to agent sessions, so agents can inspect workspace activity, list and search projects, tail and compare conversation context, and safely **message or spawn scoped sessions** without leaving the active Cadencr workspace.
- [**Backend**] Added **JSON-backed global and project settings** for **programmatic configuration changes**, while preserving the existing settings APIs, validation, migration path, and user-visible errors for malformed or unsupported settings.
- [**Desktop**] Added a much more capable editor workspace with **large-file read-only mode**, **hybrid lazy file-tree loading**, git gutter markers, **LSP diagnostics and status**, symbol navigation, references, rename, workspace symbols, formatting, and multi-server language tooling for TypeScript, linters, and formatters.
- [**Desktop**] Added **scheduled conversation prompts** with a prompt-bar split button, date/time picker, scheduled-message cards, and backend scheduling, so follow-up work can be queued for a conversation instead of kept in a separate reminder.
- [**Desktop**] Added **in-conversation search** with `Cmd+F` / `Ctrl+F`, highlighted matches, match navigation, `Enter` / `Shift+Enter`, and `Escape`, making long agent runs easier to search like an IDE or browser page.
- [**Desktop**] Added a global **Pinned conversations** section above the project list, with persisted pin state, so important or long-running conversations stay reachable without scrolling through chronological history.
- [**Desktop**] Added remote Web Push notifications for paired browser/PWA clients, so remote Cadencr sessions can notify the user when agent work finishes.
- [**provider:claude**] Added per-session Claude profile selection before the first prompt and during a conversation, with profile overrides applied when prompts are dispatched.
- [**Desktop**] Added Carbon Owl and Paper Owl square themes, plus a distinct file-patch tool-call color in the agent stream.

### 🔧 Changed

- [**Desktop**] Refreshed first-turn session tips and the landing documentation around recent workspace, browser, editor, settings, shortcut, and prompting workflows.

### 🐛 Fixed

- [**provider:claude**] Fixed Claude worktree sessions for subfolder projects by preserving root-level Claude configuration, skills, commands, rules, and MCP settings inside generated worktrees, so skills available before entering a worktree remain available afterward.
- [**Backend**] Fixed worktree session reliability by preventing new worktree sessions from reusing the project's main working tree, replaying persisted setup output, and making MCP-spawned worktree sessions start consistently.
- [**provider:claude**] Fixed conversation status while Claude background agents are still running, so the session stays visibly active instead of showing completed work too early.
- [**Desktop**] Fixed compaction feedback by showing in-progress compacting status and cursor state across providers while compaction is running.
- [**Desktop**] Fixed branch-switch truthfulness for worktree-backed projects by surfacing that the switch is deferred until the first message instead of implying the underlying worktree branch changed immediately.
- [**provider:codex**] Fixed Codex permission-mode propagation and live permission-mode handling so spawned sessions and running conversations keep the requested access behavior.
- [**provider:opencode**] Fixed OpenCode thinking-effort handling by clearing unsupported effort values when the selected model cannot use them.
- [**Backend**] Fixed incompatible-model session startup by clearing unsupported thinking-effort settings and recognizing dynamic per-model effort keys plus remote-access settings.
- [**provider:claude**] Fixed Claude API errors and pending steering prompts so provider error messages are surfaced and turn-boundary prompts no longer leave conversations stuck pending.
- [**Desktop**] Fixed editor and shell polish around fresh-file `Cmd+Click`, hover sizing, Frost theme worktree visibility, worktree setup badges, and route/highlight build warnings.

## v0.5.1 - 2026-06-16

Previous release: v0.5.0 - 2026-06-14

### ✨ Added

- [**Desktop**] Added an explicit branch/worktree mode selector before the first prompt, so users can choose whether an agent runs on the selected branch or a new branch, and whether it uses the project folder or a dedicated worktree.
- [**Desktop**] Added Browser reload and page-zoom shortcuts, with per-tab page zoom that does not resize the rest of the desktop app.
- [**Desktop**] Added an editor Copy Path action, available from the file tree and active editor with `Cmd+Shift+C` / `Ctrl+Shift+C`, for copying the project-relative file path.
- [**Desktop**] Added a Kill terminals cleanup option to archive and delete dialogs, including a `T` shortcut and live terminal count, so feature cleanup can stop lingering shells.
- [**Desktop**] Added sidebar unread dots when an agent finishes while its conversation is not open, and clears them as soon as the conversation is viewed.

### 🔧 Changed

- [**Backend**] New “from branch” sessions now create their branch after the first prompt names the feature, so generated branch names match the feature title instead of a placeholder.

### 🐛 Fixed

- [**Desktop**] Fixed Browser feature-pane shortcuts so they work while the embedded web page has keyboard focus, including focus handoff that prevents macOS error beeps after leaving the Browser pane.
- [**Desktop**] Fixed “Agent finished” notifications so they are suppressed for the conversation currently open in the hash-routed desktop app.
- [**Backend**] Fixed branch setup failures so the prompt is aborted with a visible branch setup error instead of silently running on the wrong branch.

## v0.5.0 - 2026-06-14

Previous release: v0.4.1 - 2026-06-10

### ✨ Added

- [**Desktop**] Added an embedded Browser workspace tab with per-feature tabs, an address bar, normal/private browsing modes, comments, keyboard shortcuts, permission-gated local-file and external-URL opens, and the `cadencr-browser` MCP tools agents need to test web work in-place: outline snapshots with element refs, scoped HTML snapshots, partial page screenshots, console and network inspection, waits, clicks, fills, hovers, keypresses, JavaScript evaluation, and user-selected element context.
- [**Desktop**] Added a Git graph view with commit rows, changed-file diffs, and online commit links to make branch history easier to inspect from the Git tab.
- [**Desktop**] Added Frost Dark and Frost Light glass themes with matching editor, diff, terminal, modal, and popover styling.
- [**Desktop**] Added sidebar activity indicators for busy feature surfaces so active work is easier to spot.

### 🔧 Changed

- [**Desktop**] Replaced the file-tree worktree header with a file-search trigger so opening files from the editor area takes fewer clicks.
- [**Desktop**] Switched the Cadencr wordmark to Figtree 800 across the splash screen, sidebar, and onboarding for more consistent branding.
- [**Desktop**] Tuned Frost vibrancy, split-tab glass, modal scrims, overlays, popovers, and ambient halo animation, including throttling the halo while idle to reduce GPU use.

### 🐛 Fixed

- [**provider:claude**] Fixed queued Claude Code prompts and interrupted turns so prompts are acknowledged on the next response and interrupted turns wait for completion instead of leaving stale state behind.
- [**Desktop**] Fixed pending steering prompts so they no longer keep turns active after the pending state has cleared.
- [**Desktop**] Fixed sent prompt drafts so submitted text does not reappear in the input.
- [**Desktop**] Fixed AskUserQuestion free-text handling so number keys no longer select options while typing in the “Other” field and focus resets correctly between questions.
- [**Desktop**] Fixed dropdown submenus that were clipped by parent overflow by rendering them through a portal.
- [**Desktop**] Fixed Git diff navigation so selecting a changed file reliably scrolls to that file.
- [**Desktop**] Fixed Frost theme readability and blur behavior in packaged builds, including modal readability when `backdrop-filter` is unavailable and blurred Git graph hover cards.

## v0.4.1 - 2026-06-10

Previous release: v0.4.0 - 2026-06-07

### 🔧 Changed

- [**Desktop**] Improved prompt attachments so uploaded files are prepared per provider, making mixed text, image, and file prompts more consistent across agents.
- [**Backend**] Let custom actions run in a terminal split, so command output remains visible and recoverable instead of being limited to the action detail panel.
- [**Desktop**] Improved mobile workspace ergonomics with per-device zoom, a unified code font, touch-friendly diff controls, and safer prompt focus behavior when opening conversations.
- [**Backend**] Split websocket session protocol payloads into focused modules to keep live-session handling easier to maintain without changing the user workflow.

### 🐛 Fixed

- [**provider:codex**] Fixed PDF prompt attachments so Codex receives them as file references instead of unsupported inline content.
- [**provider:claude**] Fixed Claude Code context-usage bars so they scale against the session's real context window instead of the default 200k-token window.
- [**Desktop**] Fixed reused worktree branch selection so a manually chosen branch is preserved while project settings finish loading.
- [**Desktop**] Fixed custom-action recovery so runs that were active before restart no longer remain stuck.

## v0.4.0 - 2026-06-07

Previous release: v0.3.6 - 2026-06-03

### ✨ Added

- [**Desktop**] Added remote env: pair a phone, tablet, or second computer by QR code or link, then control the same local Cadencr workspace from the browser. Remote env includes host sidebar controls, pairing gate, trusted-device flow, installable PWA metadata/icons, mobile shell, mobile editor and terminal layouts, terminal key bar, live connected-device feedback, sleep-prevention controls, and connection fixes for multi-device, sleep/wake, re-pairing, stream model labels, and bidirectional session controls. On the backend it adds the remote listener, device-token authentication, pairing codes, TLS support, LAN/tunnel connection details, persisted remote devices, remote session mirroring, authenticated shared access to sessions, terminals, and LSP routes, plus loopback-only host controls, bearer-token checks, rate limiting, security headers, cache controls, and safer remote file handling.
- [**Desktop**] Added Monokai and Monokai Light themes.
- [**Desktop**] Added a feature unarchive action so archived work can be restored from the app.

### 🔧 Changed

- [**Desktop**] Reworked sidebar ordering so conversations float to the top after user messages while project order remains stable within a session.
- [**Backend**] Removed the 300-second custom-action timeout so long-running commands can continue until they finish or are cancelled.

### 🐛 Fixed

- [**Desktop**] Fixed terminal clear shortcuts so the terminal can be cleared reliably from the keyboard.

## v0.3.6 - 2026-06-03

Previous release: v0.3.5 - 2026-06-03

### ✨ Added

- [**Desktop**] Added a unified-agents "New session" button with project selection and `Cmd+Shift+N` / `Ctrl+Shift+N`, so new conversations can start directly from the agents view.
- [**Desktop**] Added `/exclude` filtering and per-agent hide controls to the unified agents view, making it easier to focus on the sessions that matter.
- [**Desktop**] Added command-palette and sidebar search shortcuts, plus a faster keyboard path for hiding and pinning agents.
- [**Backend**] Added session MCP server status support for OpenCode, Claude Code, and Codex so connected MCP servers can be surfaced while conversations run.

### 🔧 Changed

- [**Desktop**] Refined unified-agent filtering, filter help, card state, and sidebar links around hidden and excluded sessions.

### 🐛 Fixed

- [**Desktop**] Fixed session and query refresh behavior around shortcut-driven agent actions so UI state stays current after keyboard commands.
- [**provider:opencode**] Flattened OpenCode ACP tool results before display so tool output renders consistently in session streams.

### 🔒 Security

- [**provider:opencode**] Stopped logging raw OpenCode MCP discovery output so local MCP configuration details are not exposed in debug logs.

## v0.3.5 - 2026-06-03

Previous release: v0.3.4 - 2026-06-02

### ✨ Added

- [**Desktop**] Added a redesigned Settings page with grouped cards, clearer section headings, and more consistent controls for providers, themes, notifications, file icons, LSP servers, and permission modes.

### 🔧 Changed

- [**Desktop**] Kept gitignored files and folders visible in the editor file tree as dimmed entries, so ignored project files can still be opened without losing their status context.

### 🐛 Fixed

- [**Desktop**] Fixed empty-session cleanup so conversations without useful session content are deleted instead of being archived as clutter.
- [**provider:claude**] Fixed Claude Code model discovery so changing the active profile refreshes the model list immediately.
- [**provider:claude**] Fixed Claude sessions stuck in `bypassPermissions` so they can recover when the stored permission mode no longer matches the available launch capability.
- [**provider:codex**] Fixed Codex and ACP steering prompts after stop/resume so pending prompts are replayed and receipt state stays accurate.
- [**provider:codex**] Fixed Codex permission-mode persistence across session re-seeding so conversations keep the requested access mode.

### 🔒 Security

- [**dependencies**] Updated reviewed npm dependency overrides and lockfile entries for vulnerable transitive packages.

## v0.3.4 - 2026-06-02

Previous release: v0.3.3 - 2026-06-01

### 🔧 Changed

- [**Backend**] Ran provider CLI launches, worktree setup commands, and custom actions through a non-interactive login shell so user-installed tools are found without triggering zsh prompt/plugin startup errors.

### 🐛 Fixed

- [**Desktop**] Fixed websocket-backed sessions on feature pages so live agent status follows backend updates and prompt drafts stay cleared after sending.

### 🔒 Security

- [**Backend**] Restricted agent-requested ACP terminal commands to a small safe environment so provider-selected commands do not inherit user secrets unless they are explicitly passed through ACP environment variables.

## v0.3.3 - 2026-06-01

Previous release: v0.3.2 - 2026-05-27

### ✨ Added

- [**Desktop**] Added conversation imports for existing Claude Code, Codex CLI, and OpenCode sessions so prior agent work can be brought into a project as Cadencr features with provider and model context preserved.

### 🔧 Changed

- [**Desktop**] Reworked custom actions so the header shows up to four actions inline, inline and overflow actions share the same live output/details surface, and long-running manual runs remain visible and cancellable after menus close.
- [**Desktop**] Made archive cleanup safer by disabling destructive cleanup choices that would target the default branch or the main worktree.
- [**provider:claude**] Kept Claude bypass available as an explicit permission mode in the selector and Shift+Tab cycle while separating it from the underlying launch capability.

### 🐛 Fixed

- [**provider:claude**] Fixed Claude Code model handling on Anthropic, Bedrock, and Vertex by applying profile env to model discovery, preserving Claude Code's default system prompt, and resolving stored aliases to the active catalog model at launch.
- [**provider:claude**] Fixed Claude bypass reliability so sessions spawned without the capability can rearm before the next prompt and resume in the requested bypass mode.
- [**Desktop**] Fixed prompt drafts so they stay scoped to the feature instead of leaking or restoring across conversation switches.
- [**Desktop**] Fixed the sidebar label editor so rename opens reliably after the context menu closes.
- [**Desktop**] Fixed the Terminal tab so closing the last pane immediately starts a fresh focused terminal instead of leaving a blank panel.

### 🔒 Security

- [**Backend**] Hardened managed npm language-server installs by keeping lifecycle scripts disabled, requiring packages to be at least 14 days old, and enabling stricter pnpm trust controls.
- [**provider:claude**] Constrained Claude Code import session IDs to safe file names before loading local transcript files.

## v0.3.2 - 2026-05-27

Previous release: v0.3.1 - 2026-05-25

### ✨ Added

- [**provider:codex**] Added Codex access modes for new Codex conversations: Default, Full Access, and Auto Review, with the active access mode visible from the session meta bar and configurable in Settings.
- [**provider:codex**] Added per-session Codex access-mode persistence so existing conversations keep the mode they started with while new conversations use the current default.
- [**Desktop**] Added clipboard image paste support in the agent prompt so screenshots can be attached without drag-and-drop.

### 🔧 Changed

- [**Desktop**] Improved image prompt attachments by routing dropped images to the correct prompt and highlighting prompt cards while dragging.
- [**Backend**] Improved compact and resume handling so agent sessions recover pending compact state more reliably across backend and frontend lifecycle transitions.
- [**Backend**] Improved macOS SSH agent handling so terminals and Codex sessions preserve or recover `SSH_AUTH_SOCK` when Cadencr is launched from the GUI.

### 🐛 Fixed

- [**provider:codex**] Fixed Codex permission response timeouts so approvals and denials do not leave prompts stuck waiting.
- [**provider:claude**] Fixed a Claude Code bypass-permission issue where a rejected `bypassPermissions` switch could be handled like an `auto` compatibility fallback, leaving future prompts aligned to a rejected mode.
- [**Desktop**] Fixed a first-prompt permission-mode race so the mode selected before sending the first prompt is applied when the agent starts.
- [**Backend**] Fixed Git workflow operations so status, checkout, commit, and push actions avoid background lock conflicts.
- [**provider:claude**] Fixed Claude sub-agent close detection so closed sub-agent windows are classified correctly.

## v0.3.1 - 2026-05-25

Previous release: v0.3.0 - 2026-05-24

### ✨ Added

- Added editor previews for Markdown, HTML, SVG, and image files so generated docs and visual assets can be inspected without leaving Cadencr.
- Added broader `.env` file visibility in the file tree, file picker, editor, and language handling.
- Added sidebar grouping for features that share the same worktree, making related sessions easier to scan.

### 🔧 Changed

- Improved file-tree navigation by automatically revealing the active editor file.
- Improved live Git diff refresh behavior so changed files and viewed-state collapse stay in sync while work continues.
- Updated the new-session tips list to mention the new editor preview workflow.

### 🐛 Fixed

- Fixed SVG previews to run in a sandbox, while preserving preview zoom and `Cmd+W` / `Ctrl+W` close-buffer behavior.
- Fixed the file-tree agent shortcut so `Cmd+Shift+A` works when the file tree has focus.
- Fixed the Settings About row to use the Cadencr logo consistently.

## v0.3.0 - 2026-05-24

Previous release: v0.2.2 - 2026-05-20

### ✨ Added

- Added an LSP-powered editor workflow with Cmd-click go-to-definition, clickable symbol hints, diagnostics, server status, and an editor settings list for supported language servers.
- Added automatic language-server discovery, managed downloads, crash backoff, idle shutdown, and lifecycle controls so editor intelligence starts and stops with the active workspace.
- Added in-buffer search and replace, go-to-line, editor-scoped shortcuts, Markdown preview, and a free-buffer flow for starting a scratch file and saving it later.
- Added a fully reworked file tree with a new tree engine, better folder interactions, lazy ignored-directory loading, and configurable file icons.
- Added global agent verbosity modes so users can choose how much session detail Cadencr shows while agents work.
- Added One Dark and One Light themes, a global theme drawer, and theme-aware diff rendering.

### 🔧 Changed

- Improved agent session readability with clearer compact tool rows, expandable collapsed work, better stream hints, and more stable scrolling during long runs.
- Made large sessions open faster by deferring non-agent hydration, paginating persisted agent state, and adding database indexes for agent message history.
- Made large workspaces easier to browse by reducing file-tree jank and avoiding eager rendering of ignored directory contents.
- Improved editor polish around active tabs, selection highlights, status indicators, prompt-panel height, and sidebar resizing.
- Made LSP downloads and discovery more reliable by filtering proxy shims, streaming downloads with a User-Agent, and routing server messages to user-visible toasts.

### 🐛 Fixed

- Fixed prompt drafts leaking across conversation switches and cleared stale prompt text when switching away from an uninitialized conversation.
- Fixed inline diff expansion so one file's expanded state no longer affects another file.
- Fixed archive confirmation double-submit behavior so the modal cannot accidentally target the next feature.
- Fixed file-tree folder actions, manual feature rename visibility, active-agent card shadows, and collapsed edit/write rows.
- Fixed editor issues around Cmd+Z immediately after opening a file, stale dirty state when reopening files, active-line selection visibility, and blame refresh after editor mount.
- Fixed merge conflict handling so the merge dialog surfaces conflicts explicitly instead of failing silently.
- Fixed shortcuts-help opening across QWERTY and AZERTY keyboard layouts.

### 🔒 Security

- Added SHA-256 verification for managed LSP downloads before Cadencr runs the downloaded binary.

## v0.2.2 - 2026-05-20

Previous release: v0.2.1 - 2026-05-20

### 🔧 Changed

- Removed the `Cmd+D` editor split shortcuts to avoid conflicts with normal editor selection workflows.

### 🐛 Fixed

- Fixed image-only prompts so provider conversations can start with screenshots or visual context without requiring extra text.
- Fixed multi-file patch rendering so changed files display reliably in patch views.
- Fixed sidebar toggles so editor buffers stay open while resizing or hiding the sidebar.
- Fixed agent session state so working status appears before runtime startup work begins.
- Fixed app visibility restores so existing agents are not reconnected unnecessarily.
- Fixed GitHub Copilot model routing through OpenCode-backed sessions.

### 🔒 Security

- Updated OpenSSL dependencies to include the latest patched `0.10.x` release.

## v0.2.1 - 2026-05-20

Previous release: v0.2.0

### ✨ Added

- Added clearer task tracking in agent sessions, so Claude task updates can appear as structured todos instead of being buried in tool output.

### 🔧 Changed

- Made keyboard shortcuts more reliable across keyboard layouts and prevented native zoom shortcuts from fighting the app's saved zoom preference.
- Made reconnect behavior more aggressive and surfaced offline status more clearly when the local backend disconnects.
- Improved diff navigation by opening changed files at the first edited line and making edit actions less visually heavy.

### 🐛 Fixed

- Fixed prompt drafts leaking between conversations.
- Fixed prompt receipt timing for Codex steering messages and Claude Code steering prompts by using replayed user messages, reducing confusing pending/sent states.
- Fixed landing-page SEO indexing and mobile horizontal scrolling issues.

## v0.2.0 - 2026-05-18

Previous release: v0.1.3 (df0a9d0038c7869d9b04199d2f78bb5f3dc3ac67)

### Added

- Added archive cleanup controls for safely removing feature worktrees and deleting feature branches, including dirty-worktree and unmerged-branch warnings.
- Added reusable patch diff rendering for inline edit diffs and the Git tab.
- Added Codex steering prompt receipt support and keyboard-layout-aware shortcut handling.

### Changed

- Refined the sidebar and unified agent UI with clearer shortcut badges, portal hover tooltips, persistent row heights, and improved session timing state.
- Persisted project worktree defaults for smoother feature setup.
- Trimmed tool-call paths and Bash commands relative to the working directory for more readable agent output.

### Fixed

- Kept new sessions idle until the first prompt is sent.
- Kept working-directory queries alive for unfocused unified-grid agents.
- Passed response instructions through the OpenCode ACP adapter.

## v0.1.3 - 2026-05-17

Previous release: v0.1.2 (42c9183a091f1e37e5fc40c4dc8d31a6e1977bf9)

### Added

- Added a dedicated download page that recommends the right macOS build when the browser exposes platform details.
- Added direct manual download targets for macOS DMG and ZIP artifacts.

### Changed

- Updated landing page download CTAs to point to the dedicated download page.
- Derived the landing site version and release asset URLs from package metadata.
- Replaced the desktop update notification toast with a sidebar update pill and post-update changelog dialog.

### Fixed

- Fixed GitHub release CTA icon sizing and visual alignment in the recommended download card.
- Kept download asset sizes on one line in the manual target list.
- Themed Sonner toast variants with desktop design tokens.

## v0.1.2 - 2026-05-17

Previous release: v0.1.1

### Added

- Added a release command workflow to prepare changelogs, validate versions, run release preflight checks, and create annotated release tags.
- Added support for changelog-only releases when no landing news article is needed.

### Changed

- Documented the Cloudflare deployment setup for the landing site.
- Published GitHub release notes from the changelog section used for each release.
- Cleaned desktop test output by replacing console error filtering with MSW-based handling.

### Fixed

- Included the session id in the OpenCode resume command.
- Started the agent turn timer correctly when bootstrapping from a paused state.
- Hardened updater installation behavior and CI release workflows.
- Enabled pnpm before setup-node caching in CI.
- Configured Git identity in the workflow harness.
- Avoided Codex runtime requirements in command kind coverage tests.
