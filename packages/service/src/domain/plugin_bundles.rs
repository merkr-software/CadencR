//! Plugins of several parts being built on this machine
//! (`docs/MULTI_EXPORT_PLUGINS.md`, "Local authoring").
//!
//! A bundle is one author folder, `~/.cadencr/plugins/bundles/<id>/`, with a
//! `plugin.json` naming its parts: tabs, pages, providers and themes, each a
//! complete folder of its own kind. The folder is one Git repository and one
//! project, the layout `cadencr plugin validate --kind plugin` checks and a
//! release is made from.
//!
//! Every part runs from there. The tab registry and the theme store look its
//! folder up through [`members`] and treat it as any local tab or theme; a
//! provider is a local descriptor pointing at the part's build
//! (`agents::providers::development::part`).

pub mod authoring;
pub mod members;
pub mod models;
pub mod routes;
mod scaffold;
pub mod summary;
pub mod watcher;
pub mod workspace;

pub use routes::{plugin_bundles_loopback_router, plugin_bundles_router};
