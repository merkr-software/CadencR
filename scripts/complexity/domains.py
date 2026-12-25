"""Which domains of the Rust service may use which (docs/ARCHITECTURE.md, Service domains)."""
from collections import defaultdict

ROOT = "packages/service/src/"

# From the bottom up: a layer may use itself and the ones listed before it. The rest of the
# base is the crate `cadencr-base`, where the compiler refuses a link to a domain.
LAYERS = {
    "base": ["settings", "settings_allowlist", "settings_store"],
    "git": ["checkpoints", "git"],
    "agents": ["agents", "imports", "subagents"],
    "projects": ["custom_actions", "diff_comments", "feature_events", "feature_layouts", "features",
                 "placement", "projects", "search", "workflow", "workspace"],
    "conversations": ["blobs", "gate_registry", "goals", "permission_bridge", "prompt_queue",
                      "restart_continuations", "runtime_stream", "session_status", "sessions",
                      "ui_asks", "visual_artifacts", "visual_frame", "ws_session"],
    "mesh": ["mesh", "remote"],
    "plugins": ["marketplace", "plugin_bundles", "plugin_tabs", "themes"],
    "schedules": ["quotas", "schedules"],
    "editor": ["editor", "lsp"],
    "terminal": ["neovim", "ports", "resources", "terminal"],
    "mcp": ["mcp"],
    "server": ["maintenance", "push", "telemetry", "usage_stats"],
}
RANK = {layer: rank for rank, layer in enumerate(LAYERS)}
LAYER = {module: layer for layer, modules in LAYERS.items() for module in modules}
# Layers that may not use the server either. The others still reach `AppState`;
# a domain joins this set once it owns its state.
CLOSED = {"base"}


def locate(file):
    """The layer and module of a service file, or None outside the service and for `domain/mod.rs`."""
    parts = file.removeprefix(ROOT).removesuffix(".rs").split("/")
    if not file.startswith(ROOT) or parts == ["domain", "mod"]:
        return None
    if parts[0] != "domain":
        # The root `remote` runs the remote-access server; `domain::remote` belongs to mesh.
        return "server", parts[0]
    if parts[1] not in LAYER:
        raise ValueError(f"{file}: add `{parts[1]}` to a layer in scripts/complexity/domains.py")
    return LAYER[parts[1]], parts[1]


def wrong_way_links(graph):
    """List, per pair of layers, the files using modules of a higher layer."""
    links = defaultdict(list)
    for file, targets in sorted(graph.items()):
        located = locate(file)
        if located is None:
            continue
        source = located[0]
        used = defaultdict(set)
        for above, module in filter(None, map(locate, targets)):
            if RANK[above] > RANK[source] and (above != "server" or source in CLOSED):
                used[above].add(module)
        for above, modules in used.items():
            links[f"{source} -> {above}"].append(f"{file} uses {', '.join(sorted(modules))}")
    return dict(links)
