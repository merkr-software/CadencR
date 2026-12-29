//! Bounded channel-backed JSON-RPC line writers for bidirectional relay pipes.

use std::io;
use std::time::Duration;

use serde_json::Value;
use tokio::io::{AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

const QUEUE_CAPACITY: usize = 256;
const BATCH_BYTE_LIMIT: usize = 64 * 1024;

pub(super) struct PipeWriter {
    tx: mpsc::Sender<Value>,
    task: JoinHandle<io::Result<()>>,
    peer: &'static str,
}

impl PipeWriter {
    pub(super) fn spawn<W>(writer: W, peer: &'static str) -> Self
    where
        W: AsyncWrite + Unpin + Send + 'static,
    {
        let (tx, rx) = mpsc::channel(QUEUE_CAPACITY);
        let task = tokio::spawn(write_loop(writer, rx));
        Self { tx, task, peer }
    }

    pub(super) async fn send(&self, message: Value) -> io::Result<()> {
        self.tx.send(message).await.map_err(|_| {
            io::Error::new(
                io::ErrorKind::BrokenPipe,
                format!("{} closed its input pipe", self.peer),
            )
        })
    }

    /// Close the channel and wait up to `timeout` for queued frames to flush.
    pub(super) async fn finish(self, timeout: Duration) -> io::Result<()> {
        let Self { tx, mut task, peer } = self;
        drop(tx);
        match tokio::time::timeout(timeout, &mut task).await {
            Ok(Ok(result)) => result,
            Ok(Err(join_err)) => Err(io::Error::other(join_err)),
            Err(_) => {
                task.abort();
                Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    format!("timed out flushing {peer} pipe"),
                ))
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
