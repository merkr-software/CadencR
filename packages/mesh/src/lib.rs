//! Multi-machine ("mesh") foundations. Every CadencR install is a machine
//! that can run agents: it has a stable identity (`<data>/node.json`), a row
//! in `mesh_nodes`, and capabilities other machines read before handing it a
//! conversation. Peers join the same table once machines pair.
//!
//! Machines pair with a one-time code (`pairing`), call each other with
//! scoped node tokens (`node_tokens`, `scopes`) over TLS pinned to each
//! other's certificate (`client`), and keep each other current with one
//! bidirectional sync (`sync`, `sync_runner`) carrying descriptions, peers,
//! revocations and introductions. A device paired with any machine gets a
//! token on every other one (`devices`). See `docs/MESH.md`.
//!
//! `remote` is the listener those machines and the paired devices reach. What
//! only the rest of the service can do is asked through [`host::MeshHost`].

// Every intentional discard of a fallible result is named (`shared::discard`)
// or carries an `#[expect]` with its reason; see `.claude/rules/error-handling.md`.
#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

use cadencr_base::{error, shared};

pub mod address;
pub mod capabilities;
pub mod client;
pub mod code;
pub mod devices;
pub mod directory;
pub mod follow_runtime;
pub mod follow_wire;
mod grants;
pub mod host;
pub mod host_name;
pub mod identity;
pub mod identity_keys;
pub mod launch_origin;
pub mod launch_queue;
pub mod link_routes;
pub mod load;
pub mod machine_key;
pub mod models;
pub mod node_tokens;
pub mod pairing;
pub mod peer_api;
pub mod peer_project;
pub mod peers;
pub mod placement;
pub mod placement_query;
pub mod placement_routes;
mod power;
pub mod project_pins;
pub mod pushed_branch;
pub mod remote;
pub mod remote_routes;
pub mod repository;
pub mod revocations;
pub mod revoke;
pub mod routes;
pub mod runtime;
pub mod scopes;
mod seal;
mod service;
pub mod session_wire;
pub mod spawn_requests;
mod startup_probe;
pub mod state;
pub mod sync;
pub mod sync_runner;
pub mod unpair;
pub mod view;
pub mod wire;

pub use service::{MeshPools, MeshSelf, MAX_NAME_CHARS};
pub use startup_probe::spawn_startup_probe;
