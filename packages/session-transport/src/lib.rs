//! Bidirectional pump for upgraded session sockets.
#![cfg_attr(
    not(test),
    deny(clippy::let_underscore_must_use, clippy::unused_result_ok)
)]

use axum::extract::ws::WebSocket;
use cadencr_session_transport_api::{SessionHost, SessionTransport};
use futures::future::BoxFuture;

mod connection;
mod inbound_lanes;
mod outbound;

pub struct Transport;

impl<H: SessionHost> SessionTransport<H> for Transport {
    fn run(&self, socket: WebSocket, host: H) -> BoxFuture<'static, ()> {
        Box::pin(connection::run(socket, host))
    }

    fn let_controls_through(&self) {
        inbound_lanes::let_controls_through();
    }
}
