pub(crate) mod activity;
pub mod alacritty_config;
pub(crate) mod cwd;
pub(crate) mod input;
mod protocol;
pub mod routes;
pub(crate) mod service;
#[cfg(any(test, feature = "test-support"))]
pub(crate) mod test_support;

pub use activity::foreground_command_counts_by_feature;
pub use service::PtyManager;
