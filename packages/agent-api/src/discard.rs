//! Explicitly handle dropped runtime channels and one-time initialization.

use tokio::sync::{broadcast, mpsc, oneshot, watch};

/// A channel send whose only failure is "the receiver hung up": the
/// connection, turn or task it served has ended, so there is nobody left to
/// deliver to. Bounded `try_send` is deliberately absent: a full channel drops
/// a live message, which is a real failure.
pub trait IgnoreClosed {
    fn ignore_closed(self);
}

impl<T> IgnoreClosed for Result<(), mpsc::error::SendError<T>> {
    fn ignore_closed(self) {}
}

/// Fails only when no subscriber is listening right now.
impl<T> IgnoreClosed for Result<usize, broadcast::error::SendError<T>> {
    fn ignore_closed(self) {}
}

impl<T> IgnoreClosed for Result<(), watch::error::SendError<T>> {
    fn ignore_closed(self) {}
}

impl<T> IgnoreClosed for Result<(), std::sync::mpsc::SendError<T>> {
    fn ignore_closed(self) {}
}

/// Waiting for a signal whose sender may be dropped instead of fired: both end
/// the wait the same way.
impl<T> IgnoreClosed for Result<T, oneshot::error::RecvError> {
    fn ignore_closed(self) {}
}

impl<T> IgnoreClosed for Result<T, watch::error::RecvError> {
    fn ignore_closed(self) {}
}

/// `oneshot::Sender::send` returns the unsent value itself as its error, so
/// it cannot share [`IgnoreClosed`] without also accepting every `Result`.
pub trait SendIgnoreClosed<T> {
    /// Answers a waiter that may have stopped waiting.
    fn send_ignore_closed(self, value: T);
}

impl<T> SendIgnoreClosed<T> for oneshot::Sender<T> {
    fn send_ignore_closed(self, value: T) {
        // The waiter dropped its receiver: the value has nowhere to go.
        drop(self.send(value));
    }
}

/// A value set once per process (or per object) that later calls must not
/// replace: the first one wins and a later one is dropped on purpose.
pub trait KeepFirst<T> {
    fn keep_first(&self, value: T);
}

impl<T> KeepFirst<T> for std::sync::OnceLock<T> {
    fn keep_first(&self, value: T) {
        // Already set: the first value stays, this one is dropped.
        drop(self.set(value));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closed_receivers_are_ignored() {
        let (tx, rx) = mpsc::unbounded_channel::<u8>();
        drop(rx);
        tx.send(1).ignore_closed();

        let (tx, rx) = oneshot::channel::<u8>();
        drop(rx);
        tx.send_ignore_closed(1);
    }

    #[test]
    fn delivered_values_still_arrive() {
        let (tx, mut rx) = mpsc::unbounded_channel::<u8>();
        tx.send(7).ignore_closed();
        assert_eq!(rx.try_recv().ok(), Some(7));

        let (tx, mut rx) = oneshot::channel::<u8>();
        tx.send_ignore_closed(9);
        assert_eq!(rx.try_recv().ok(), Some(9));
    }

    #[test]
    fn the_first_value_is_kept() {
        let cell = std::sync::OnceLock::new();
        cell.keep_first(1);
        cell.keep_first(2);
        assert_eq!(cell.get(), Some(&1));
    }
}
