//! Remote-access domain logic: device-token persistence, pairing exchange, and
//! the HTTP routes. Runtime/transport state (the listener, pairing-code store,
//! live-session registry, pepper) lives in the [`listener`]'s controller.

mod listener;
pub mod live;
pub mod models;
mod net;
pub mod pairing;
pub mod paths;
pub mod repo;
pub mod revocation;
pub mod routes;
pub(crate) mod secrets;
pub(crate) mod tls;
pub mod tokens;
mod tunnel;

pub use crate::domain::settings_allowlist::{REMOTE_ENABLED_SETTING, REMOTE_TUNNEL_HOST_SETTING};
pub use listener::{
    restore_at_startup, RemoteConfig, RemoteContext, RemoteController, RemoteError, RemoteInfo,
};
pub use routes::{loopback_router, public_router};
pub use tokens::DeviceId;
pub use tunnel::{load_tunnel_host, sanitize_tunnel_host};
