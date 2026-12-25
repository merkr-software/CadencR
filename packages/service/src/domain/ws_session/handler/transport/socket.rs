//! One upgraded connection owns its socket tasks, lanes and cleanup guard.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket};
use futures::StreamExt;
use tokio::sync::mpsc;
use tokio::time::Instant;
use tracing::{debug, warn};

use crate::shared::discard::IgnoreClosed;

use super::inbound_lanes::InboundLanes;
use super::outbound::{
    spawn_outbound_bridge, spawn_socket_sender, OutboundBridgeExit, PriorityShutdown,
    OUTBOUND_SOCKET_CAPACITY, OUTBOUND_SOCKET_SEND_TIMEOUT, RETRY_CLOSE_SEND_TIMEOUT,
};
use super::SessionHost;

const MAX_INBOUND_MESSAGES_PER_SECOND: u16 = 120;
const INBOUND_RATE_RETRY_AFTER_MS: u64 = 5_000;
const GRACEFUL_CLOSE_SEND_TIMEOUT: Duration =
    Duration::from_secs(RETRY_CLOSE_SEND_TIMEOUT.as_secs() + 1);
const GRACEFUL_CLOSE_ECHO_TIMEOUT: Duration = Duration::from_secs(1);

/// Detach the viewer even when remote revocation cancels the connection future.
struct ConnectionLifetime<H: SessionHost> {
    host: Arc<H>,
    sender: Option<mpsc::UnboundedSender<Message>>,
    bridge: tokio::task::AbortHandle,
    socket: tokio::task::AbortHandle,
}

impl<H: SessionHost> ConnectionLifetime<H> {
    /// Immediately abort socket transport tasks so `outbound_rx` drops and
    /// `sender.closed()` fires for all app broadcast forwarders, and detach
    /// read-only watchers before draining in-flight ordered commands.
    async fn detach_transport_and_watchers(&self) {
        self.bridge.abort();
        self.socket.abort();
        if let Some(sender) = self.sender.as_ref() {
            self.host.detach_read_only_watchers(sender).await;
        }
    }

    async fn finish(mut self) {
        if let Some(sender) = self.sender.as_ref() {
            self.host.detach_viewer(sender).await;
        }
        self.sender = None;
    }
}

impl<H: SessionHost> Drop for ConnectionLifetime<H> {
    fn drop(&mut self) {
        if let Some(sender) = self.sender.take() {
            self.bridge.abort();
            self.socket.abort();
            let host = Arc::clone(&self.host);
            tokio::spawn(async move {
                host.detach_viewer(&sender).await;
            });
        }
    }
}

struct InboundRateLimit {
    window_started: Instant,
    count: u16,
}

impl InboundRateLimit {
    fn new() -> Self {
        Self {
            window_started: Instant::now(),
            count: 0,
        }
    }

    fn allow(&mut self, now: Instant) -> bool {
        if now.duration_since(self.window_started) >= Duration::from_secs(1) {
            self.window_started = now;
            self.count = 0;
        }
        self.count = self.count.saturating_add(1);
        self.count <= MAX_INBOUND_MESSAGES_PER_SECOND
    }
}

async fn finish_graceful_close(
    send_task: &mut tokio::task::JoinHandle<()>,
    ws_stream: &mut futures::stream::SplitStream<WebSocket>,
) {
    if !matches!(
        tokio::time::timeout(GRACEFUL_CLOSE_SEND_TIMEOUT, send_task).await,
        Ok(Ok(()))
    ) {
        return;
    }
    // Wait for the close echo; dropping immediately produces code 1006.
    #[expect(
        clippy::let_underscore_must_use,
        reason = "bounded wait for the peer's close echo; the socket closes either way"
    )]
    let _ = tokio::time::timeout(GRACEFUL_CLOSE_ECHO_TIMEOUT, async {
        while let Some(message) = ws_stream.next().await {
            match message {
                Ok(Message::Close(_)) | Err(_) => break,
                Ok(_) => {}
            }
        }
    })
    .await;
}

pub(in crate::domain::ws_session::handler) async fn run<H: SessionHost>(
    socket: WebSocket,
    host: H,
) {
    let host = Arc::new(host);
    let (ws_sink, mut ws_stream) = socket.split();
    let (outbound_tx, outbound_rx) = mpsc::unbounded_channel::<Message>();
    let (socket_tx, socket_rx) = mpsc::channel::<Message>(OUTBOUND_SOCKET_CAPACITY);
    let mut bridge_task = spawn_outbound_bridge(outbound_rx, socket_tx);

    // A separate priority channel lets overload shutdown bypass the full data
    // queue and cancel an in-progress normal `send`. The framed socket may
    // still need to flush bytes it already accepted before it can enqueue the
    // close, so graceful teardown gives that bounded flush time to recover.
    let (mut send_task, close_tx) = spawn_socket_sender(ws_sink, socket_rx);
    let lifetime = ConnectionLifetime {
        host: Arc::clone(&host),
        sender: Some(outbound_tx.clone()),
        bridge: bridge_task.abort_handle(),
        socket: send_task.abort_handle(),
    };
    let mut lanes = {
        let sender = outbound_tx.clone();
        InboundLanes::spawn(move |envelope| {
            Arc::clone(&host).run_envelope(envelope, sender.clone())
        })
    };

    let graceful_close_requested = run_inbound_loop::<H>(
        &mut ws_stream,
        &mut send_task,
        &mut bridge_task,
        &mut lanes,
        &outbound_tx,
        &close_tx,
    )
    .await;

    if graceful_close_requested {
        finish_graceful_close(&mut send_task, &mut ws_stream).await;
    }

    // Abort transport tasks and detach read-only watchers before draining
    // in-flight lane commands so `sender.closed()` immediately tears down
    // broadcast forwarders while in-flight `destroy`/`draft.save` still finish.
    lifetime.detach_transport_and_watchers().await;
    lanes.finish().await;
    lifetime.finish().await;
}

/// Read frames until the peer closes, a lane/sink fails, or backpressure/rate
/// limits request a graceful close. Returns `true` when the caller should wait
/// for the queued close frame to flush.
async fn run_inbound_loop<H: SessionHost>(
    ws_stream: &mut futures::stream::SplitStream<WebSocket>,
    send_task: &mut tokio::task::JoinHandle<()>,
    bridge_task: &mut tokio::task::JoinHandle<OutboundBridgeExit>,
    lanes: &mut InboundLanes<H::Envelope>,
    outbound_tx: &mpsc::UnboundedSender<Message>,
    close_tx: &mpsc::Sender<PriorityShutdown>,
) -> bool {
    let mut inbound_rate = InboundRateLimit::new();
    let lane_ended = lanes.ended();
    loop {
        tokio::select! {
            biased;
            _ = &mut *send_task => {
                debug!("ws_sink closed; ending inbound loop");
                return false;
            }
            _ = lane_ended.notified() => {
                warn!("WebSocket command lane ended; ending connection");
                return false;
            }
            bridge_exit = &mut *bridge_task => {
                return handle_bridge_exit(bridge_exit, close_tx).await;
            }
            msg = ws_stream.next() => match msg {
                Some(Ok(Message::Text(text))) => {
                    if !inbound_rate.allow(Instant::now()) {
                        send_rate_limit_shutdown::<H>(close_tx).await;
                        return true;
                    }
                    let (lane, envelope) = match H::decode(text.as_str()) {
                        Ok(command) => command,
                        Err(error) => {
                            outbound_tx.send(error).ignore_closed();
                            continue;
                        }
                    };
                    let routed = tokio::select! {
                        biased;
                        _ = &mut *send_task => {
                            debug!("ws_sink closed while routing inbound envelope; ending inbound loop");
                            return false;
                        }
                        _ = lane_ended.notified() => {
                            warn!("WebSocket command lane ended while routing; ending connection");
                            return false;
                        }
                        bridge_exit = &mut *bridge_task => {
                            return handle_bridge_exit(bridge_exit, close_tx).await;
                        }
                        result = lanes.route(lane, envelope) => result,
                    };
                    if routed.is_err() {
                        warn!("WebSocket command lane closed; ending connection");
                        return false;
                    }
                }
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return false,
                Some(Ok(_)) => {} // ignore binary, ping, pong
            },
        }
    }
}

async fn send_rate_limit_shutdown<H: SessionHost>(close_tx: &mpsc::Sender<PriorityShutdown>) {
    warn!(
        max_messages_per_second = MAX_INBOUND_MESSAGES_PER_SECOND,
        retry_after_ms = INBOUND_RATE_RETRY_AFTER_MS,
        "WebSocket inbound message rate exceeded"
    );
    let shutdown = PriorityShutdown::RateLimited(H::rate_limit_error(INBOUND_RATE_RETRY_AFTER_MS));
    if close_tx.send(shutdown).await.is_err() {
        debug!("WebSocket sender closed before rate-limit shutdown could be requested");
    }
}

async fn handle_bridge_exit(
    bridge_exit: Result<OutboundBridgeExit, tokio::task::JoinError>,
    close_tx: &mpsc::Sender<PriorityShutdown>,
) -> bool {
    match bridge_exit {
        Ok(OutboundBridgeExit::SendTimeout) => {
            warn!(
                capacity = OUTBOUND_SOCKET_CAPACITY,
                timeout_ms = OUTBOUND_SOCKET_SEND_TIMEOUT.as_millis(),
                "WebSocket peer did not drain the outbound queue before timeout"
            );
            if close_tx.send(PriorityShutdown::Overloaded).await.is_err() {
                debug!("WebSocket sender closed before overload close could be requested");
            }
            true
        }
        Err(error) => {
            warn!(%error, "WebSocket outbound bridge ended abnormally");
            false
        }
        Ok(OutboundBridgeExit::SocketClosed) => {
            debug!("WebSocket outbound bridge closed");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::Lane;
    use super::*;

    #[test]
    fn inbound_rate_limit_resets_after_one_second() {
        let mut limiter = InboundRateLimit::new();
        let start = limiter.window_started;
        for _ in 0..120 {
            assert!(limiter.allow(start));
        }
        assert!(!limiter.allow(start));
        assert!(!limiter.allow(start + Duration::from_millis(999)));
        assert!(limiter.allow(start + Duration::from_secs(1)));
    }

    struct TestHost;

    impl SessionHost for TestHost {
        type Envelope = ();
        fn decode(_: &str) -> Result<(Lane, ()), Message> {
            unreachable!()
        }
        fn rate_limit_error(_: u64) -> Message {
            unreachable!()
        }
        fn run_envelope(
            self: Arc<Self>,
            _: (),
            _: mpsc::UnboundedSender<Message>,
        ) -> futures::future::BoxFuture<'static, ()> {
            unreachable!()
        }
        async fn detach_read_only_watchers(&self, _: &mpsc::UnboundedSender<Message>) {
            unreachable!()
        }
        async fn detach_viewer(&self, sender: &mpsc::UnboundedSender<Message>) {
            sender.send(Message::Text("detached".into())).unwrap();
        }
    }

    #[tokio::test]
    async fn cancelled_connection_detaches_observer_and_aborts_socket_tasks() {
        let (sender, mut receiver) = mpsc::unbounded_channel();
        let bridge = tokio::spawn(std::future::pending::<()>());
        let socket = tokio::spawn(std::future::pending::<()>());
        drop(ConnectionLifetime {
            host: Arc::new(TestHost),
            sender: Some(sender),
            bridge: bridge.abort_handle(),
            socket: socket.abort_handle(),
        });
        assert_eq!(
            receiver.recv().await,
            Some(Message::Text("detached".into()))
        );
        assert!(receiver.recv().await.is_none());
        assert!(bridge.await.unwrap_err().is_cancelled());
        assert!(socket.await.unwrap_err().is_cancelled());
    }
}
