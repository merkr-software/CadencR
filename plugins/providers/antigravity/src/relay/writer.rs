//! Bounded channel-backed JSON-RPC line writers for bidirectional relay pipes,
//! with asynchronous write-failure monitoring and bounded shutdown delivery.

use std::io;
use std::time::Duration;

use serde_json::Value;
use tokio::io::{AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::Instant;

const QUEUE_CAPACITY: usize = 256;
const BATCH_BYTE_LIMIT: usize = 64 * 1024;

pub(super) struct PipeSender {
    tx: mpsc::Sender<Value>,
    peer: &'static str,
}

impl PipeSender {
    pub(super) async fn send(&self, message: Value) -> io::Result<()> {
        self.tx.send(message).await.map_err(|_| {
            io::Error::new(
                io::ErrorKind::BrokenPipe,
                format!("{} closed its input pipe", self.peer),
            )
        })
    }

    pub(super) async fn send_before(&self, message: Value, deadline: Instant) -> io::Result<()> {
        let timeout_err = || {
            io::Error::new(
                io::ErrorKind::TimedOut,
                format!("timed out enqueueing frame for {}", self.peer),
            )
        };
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(timeout_err());
        }
        match tokio::time::timeout(remaining, self.send(message)).await {
            Ok(result) => result,
            Err(_) => Err(timeout_err()),
        }
    }
}

enum TaskState {
    Running(JoinHandle<io::Result<()>>),
    Exited(io::Result<()>),
}

pub(super) struct PipeTask {
    state: TaskState,
    peer: &'static str,
}

impl PipeTask {
    pub(super) fn spawn<W>(writer: W, peer: &'static str) -> (PipeSender, Self)
    where
        W: AsyncWrite + Unpin + Send + 'static,
    {
        let (tx, rx) = mpsc::channel(QUEUE_CAPACITY);
        let task = tokio::spawn(write_loop(writer, rx));
        (
            PipeSender { tx, peer },
            Self {
                state: TaskState::Running(task),
                peer,
            },
        )
    }

    /// Resolve as soon as the writer task exits (e.g. an asynchronous I/O error
    /// while the opposite pipe stays open). Remains pending if already awaited.
    pub(super) async fn wait_exited(&mut self) -> io::Result<()> {
        let TaskState::Running(task) = &mut self.state else {
            return std::future::pending().await;
        };
        let result = match task.await {
            Ok(result) => result,
            Err(join_err) => Err(io::Error::other(join_err)),
        };
        self.state = TaskState::Exited(match &result {
            Ok(()) => Ok(()),
            Err(err) => Err(io::Error::new(err.kind(), err.to_string())),
        });
        result
    }

    /// Enqueue `replies`, close the sender, and flush all queued frames within
    /// a single bounded `timeout` deadline.
    pub(super) async fn deliver_and_finish(
        self,
        sender: PipeSender,
        replies: Vec<Value>,
        timeout: Duration,
    ) -> io::Result<()> {
        let deadline = Instant::now() + timeout;
        let mut delivered = Ok(());
        for reply in replies {
            if let Err(err) = sender.send_before(reply, deadline).await {
                delivered = Err(err);
                break;
            }
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        let flushed = self.finish(sender, remaining).await;
        delivered.and(flushed)
    }

    /// Close the channel and wait up to `timeout` for queued frames to flush.
    pub(super) async fn finish(self, sender: PipeSender, timeout: Duration) -> io::Result<()> {
        let Self { state, peer } = self;
        drop(sender);
        let mut task = match state {
            TaskState::Running(task) => task,
            TaskState::Exited(outcome) => return outcome,
        };
        let timeout_err = || {
            io::Error::new(
                io::ErrorKind::TimedOut,
                format!("timed out flushing {peer} pipe"),
            )
        };
        if timeout.is_zero() {
            task.abort();
            return Err(timeout_err());
        }
        match tokio::time::timeout(timeout, &mut task).await {
            Ok(Ok(result)) => result,
            Ok(Err(join_err)) => Err(io::Error::other(join_err)),
            Err(_) => {
                task.abort();
                Err(timeout_err())
            }
        }
    }
}

async fn write_loop(
    mut writer: impl AsyncWrite + Unpin,
    mut rx: mpsc::Receiver<Value>,
) -> io::Result<()> {
    let mut buf = Vec::with_capacity(4096);
    while let Some(first) = rx.recv().await {
        buf.clear();
        encode_frame(&mut buf, &first)?;
        while buf.len() < BATCH_BYTE_LIMIT {
            match rx.try_recv() {
                Ok(next) => encode_frame(&mut buf, &next)?,
                Err(_) => break,
            }
        }
        writer.write_all(&buf).await?;
        writer.flush().await?;
        if buf.capacity() > BATCH_BYTE_LIMIT {
            buf = Vec::with_capacity(4096);
        }
    }
    Ok(())
}

fn encode_frame(buf: &mut Vec<u8>, message: &Value) -> io::Result<()> {
    serde_json::to_writer(&mut *buf, message)?;
    buf.push(b'\n');
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[tokio::test]
    async fn wait_exited_surfaces_async_write_failure_immediately() {
        let (writer, reader) = tokio::io::duplex(64);
        drop(reader);
        let (sender, mut task) = PipeTask::spawn(writer, "Antigravity");
        // Enqueue succeeds asynchronously before the write fails.
        sender.send(json!({"id": 1})).await.unwrap();
        let err = tokio::time::timeout(Duration::from_secs(2), task.wait_exited())
            .await
            .expect("writer failure did not surface promptly")
            .unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::BrokenPipe);
        assert!(task
            .finish(sender, Duration::from_millis(50))
            .await
            .is_err());
    }

    #[tokio::test]
    async fn deliver_and_finish_bounds_enqueue_and_flush_on_saturated_queue() {
        // Tiny duplex buffer with an unread reader stalls the writer task once full.
        let (writer, _stalled_reader) = tokio::io::duplex(16);
        let (sender, task) = PipeTask::spawn(writer, "Cadencr");
        let payload = json!({"data": "x".repeat(128)});
        // Saturate both the pipe buffer and the channel queue.
        let mut filled = 0;
        while sender.tx.try_send(payload.clone()).is_ok() {
            filled += 1;
            if filled > QUEUE_CAPACITY + 8 {
                break;
            }
            tokio::task::yield_now().await;
        }
        let start = Instant::now();
        let err = task
            .deliver_and_finish(
                sender,
                vec![payload.clone(), payload],
                Duration::from_millis(80),
            )
            .await
            .unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::TimedOut);
        assert!(
            start.elapsed() < Duration::from_millis(500),
            "shutdown was not bounded: {:?}",
            start.elapsed()
        );
    }

    #[tokio::test]
    async fn deliver_and_finish_flushes_all_replies_in_order() {
        use tokio::io::AsyncReadExt;

        let (writer, mut reader) = tokio::io::duplex(4096);
        let (sender, task) = PipeTask::spawn(writer, "Cadencr");
        task.deliver_and_finish(
            sender,
            vec![json!({"id": 1}), json!({"id": 2})],
            Duration::from_secs(1),
        )
        .await
        .unwrap();
        let mut raw = String::new();
        reader.read_to_string(&mut raw).await.unwrap();
        let frames: Vec<Value> = raw
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(frames, vec![json!({"id": 1}), json!({"id": 2})]);
    }
}
