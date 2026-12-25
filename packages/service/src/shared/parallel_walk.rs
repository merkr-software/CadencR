//! Directory walks spread over several threads, for trees a user waits on.

use std::sync::atomic::{AtomicUsize, Ordering};

use ignore::{DirEntry, Error, WalkBuilder, WalkState};

use super::discard::IgnoreClosed;

/// Reading folders gains little past this: 9,500 entries take 36 ms on one
/// thread, 16 on 4 and 13 on 7, for twice the processor time.
const MAX_THREADS: usize = 4;

static WALKS: AtomicUsize = AtomicUsize::new(0);

/// What one walk gets of the processor. The trees of several conversations
/// refresh together while agents write: with four threads each, their walks
/// would take longer than with one.
struct Share {
    threads: usize,
}

impl Share {
    fn take() -> Self {
        let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
        let running = WALKS.fetch_add(1, Ordering::Relaxed);
        Self {
            threads: threads_for(cores, running),
        }
    }
}

impl Drop for Share {
    fn drop(&mut self) {
        WALKS.fetch_sub(1, Ordering::Relaxed);
    }
}

/// Threads of a walk that starts while `running` others do.
fn threads_for(cores: usize, running: usize) -> usize {
    (MAX_THREADS.min(cores) / (running + 1)).max(1)
}

/// What `keep` makes of each entry or failure of the walk, **in no particular
/// order**: a caller that shows the list sorts it. `keep` runs on the walker
/// threads. Blocking.
pub fn collect<T: Send>(
    mut walker: WalkBuilder,
    keep: impl Fn(Result<DirEntry, Error>) -> Option<T> + Sync,
) -> Vec<T> {
    let share = Share::take();
    let (tx, rx) = std::sync::mpsc::channel();
    walker.threads(share.threads).build_parallel().run(|| {
        let (tx, keep) = (tx.clone(), &keep);
        Box::new(move |entry| {
            if let Some(kept) = keep(entry) {
                tx.send(kept).ignore_closed();
            }
            WalkState::Continue
        })
    });
    drop(tx);
    rx.into_iter().collect()
}

/// What `each` finds for every item, **in no particular order**: for a list of
/// folders to read once. Blocking.
pub fn flat_map<I: Sync, T: Send>(items: &[I], each: impl Fn(&I) -> Vec<T> + Sync) -> Vec<T> {
    let share = Share::take();
    let next = AtomicUsize::new(0);
    let work = || {
        let mut found = Vec::new();
        while let Some(item) = items.get(next.fetch_add(1, Ordering::Relaxed)) {
            found.extend(each(item));
        }
        found
    };
    std::thread::scope(|scope| {
        let workers: Vec<_> = (0..share.threads.min(items.len()))
            .map(|_| scope.spawn(work))
            .collect();
        let join = |worker: std::thread::ScopedJoinHandle<'_, Vec<T>>| {
            worker
                .join()
                .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
        };
        workers.into_iter().flat_map(join).collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn walks_that_run_together_share_the_threads_of_one() {
        assert_eq!(
            [1, 2, 4, 14].map(|cores| threads_for(cores, 0)),
            [1, 2, 4, 4]
        );
        assert_eq!(
            [1, 2, 3, 9].map(|running| threads_for(14, running)),
            [2, 1, 1, 1]
        );
    }

    #[test]
    fn every_item_is_worked_on_once() {
        let mut found = flat_map(&[1, 2, 3], |item| vec![*item; *item]);
        found.sort_unstable();
        assert_eq!(found, [1, 2, 2, 3, 3, 3]);
        assert!(flat_map(&[] as &[usize], |item| vec![*item]).is_empty());
    }

    #[test]
    fn every_entry_and_failure_is_kept_once() {
        let root = tempfile::tempdir().unwrap();
        for dir in 0..20 {
            let dir = root.path().join(format!("d{dir}"));
            std::fs::create_dir(&dir).unwrap();
            for file in 0..20 {
                std::fs::write(dir.join(format!("f{file}")), "").unwrap();
            }
        }
        let mut paths = collect(WalkBuilder::new(root.path()), |entry| {
            Some(entry.unwrap().into_path())
        });
        paths.sort();
        paths.dedup();
        assert_eq!(paths.len(), 1 + 20 + 20 * 20);

        let missing = collect(WalkBuilder::new(root.path().join("gone")), |entry| {
            Some(entry.is_err())
        });
        assert_eq!(missing, [true]);
    }
}
