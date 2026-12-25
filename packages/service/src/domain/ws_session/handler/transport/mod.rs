//! Bidirectional pump for authenticated, upgraded session sockets.
//!
//! - [`socket`] — one connection's tasks, inbound loop, rate limit and cleanup.
//! - [`inbound_lanes`] — the order commands and controls run in.
//! - [`outbound`] — the bounded outbound queue and priority closes.
//!
//! The pump knows neither the wire protocol nor `AppState`: it reaches them
//! through [`SessionHost`], so its tests run without either.

use std::future::Future;
use std::sync::Arc;

use axum::extract::ws::Message;
use futures::future::BoxFuture;
use tokio::sync::mpsc::UnboundedSender;

mod inbound_lanes;
mod outbound;
mod socket;

pub(in crate::domain::ws_session) use inbound_lanes::let_controls_through;
pub(super) use socket::run;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Lane {
    /// Ordered commands that can start, steer or end a turn.
    Ordered,
    /// Ordered commands that do not hold up controls.
    Neutral,
    Control,
    ConcurrentRead,
}

/// What a connection does with its commands and subscriptions.
pub(super) trait SessionHost: Send + Sync + 'static {
    /// The decoded command, queued as is so it retains its original identity.
    type Envelope: Send;

    /// Decode and classify once. Invalid frames receive the returned wire error.
    fn decode(text: &str) -> Result<(Lane, Self::Envelope), Message>;
    fn rate_limit_error(retry_after_ms: u64) -> Message;
    /// Keep the full dispatch future out of the lane workers' layout. It is
    /// allocated only when the command reaches the front of its lane.
    fn run_envelope(
        self: Arc<Self>,
        envelope: Self::Envelope,
        sender: UnboundedSender<Message>,
    ) -> BoxFuture<'static, ()>;

    /// Stop read-only subscriptions before draining accepted commands.
    fn detach_read_only_watchers(
        &self,
        sender: &UnboundedSender<Message>,
    ) -> impl Future<Output = ()> + Send;
    /// Release all subscriptions after the drain or on cancellation.
    fn detach_viewer(&self, sender: &UnboundedSender<Message>) -> impl Future<Output = ()> + Send;
}
