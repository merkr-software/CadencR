//! Boundary for an authenticated, upgraded session socket. The host supplies
//! the actual envelope type so a queued command retains its original identity.

use axum::extract::ws::{Message, WebSocket};
use futures::future::BoxFuture;
use std::future::Future;
use std::sync::Arc;
use tokio::sync::mpsc::UnboundedSender;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Lane {
    /// Ordered commands that can start, steer or end a turn.
    Ordered,
    /// Ordered commands that do not hold up controls.
    Neutral,
    Control,
    ConcurrentRead,
}

pub trait SessionHost: Send + Sync + 'static {
    type Envelope: Send;

    /// Decode and classify once. Invalid frames receive the host's wire error.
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

pub trait SessionTransport<H: SessionHost>: Sync {
    fn run(&self, socket: WebSocket, host: H) -> BoxFuture<'static, ()>;
    /// Open the ordered command's barrier from inside its host dispatch.
    fn let_controls_through(&self);
}
