//! What the file keeps, on top of the console's `RUST_LOG` filter: whatever
//! that filter lets the console show, the file never takes debug or trace
//! output, nor the events that carry raw provider traffic or the user's
//! words. Those stay on the console, which is not written to disk.

use tracing::subscriber::Interest;
use tracing::{Level, Metadata};
use tracing_subscriber::filter::LevelFilter;
use tracing_subscriber::layer::{Context, Filter};

/// Targets (a crate or module, with everything under it) whose events carry
/// raw provider output at any level.
const PRIVATE_TARGETS: &[&str] = &[
    // An ACP agent's stderr lines, logged when its provider allows it.
    "acp",
];

/// Fields whose value is raw provider traffic or the user's text: an event
/// carrying one is left out wherever it comes from. Named by field, not by
/// crate, so shared code names no provider.
const PRIVATE_FIELDS: &[&str] = &[
    // The prompt, logged when the runtime starts a query.
    "prompt",
    // The JSON an SDK writes to an agent CLI's stdin: prompts, tool input, images.
    "stdin_json",
    // A raw field an SDK received and could not read.
    "received",
];

/// `accepting` turns the file layer off once the file is closed for good, so
/// its events are no longer formatted for nothing.
pub(super) struct FileFilter<A> {
    accepting: A,
}

impl<A> FileFilter<A> {
    pub(super) fn new(accepting: A) -> Self {
        Self { accepting }
    }
}

fn keeps(metadata: &Metadata<'_>) -> bool {
    *metadata.level() <= Level::INFO
        && !PRIVATE_TARGETS
            .iter()
            .any(|target| is_within(metadata.target(), target))
        && !PRIVATE_FIELDS
            .iter()
            .any(|field| metadata.fields().field(field).is_some())
}

fn is_within(target: &str, scope: &str) -> bool {
    target
        .strip_prefix(scope)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with("::"))
}

impl<S, A: Fn() -> bool> Filter<S> for FileFilter<A> {
    fn enabled(&self, metadata: &Metadata<'_>, _: &Context<'_, S>) -> bool {
        keeps(metadata) && (self.accepting)()
    }

    fn callsite_enabled(&self, metadata: &'static Metadata<'static>) -> Interest {
        // `sometimes`: whether the file still accepts lines changes at run time.
        if keeps(metadata) {
            Interest::sometimes()
        } else {
            Interest::never()
        }
    }

    fn max_level_hint(&self) -> Option<LevelFilter> {
        Some(LevelFilter::INFO)
    }
}

#[cfg(test)]
mod tests {
    use super::is_within;

    #[test]
    fn a_target_covers_its_modules_only() {
        assert!(is_within("acp", "acp"));
        assert!(is_within("acp::stderr", "acp"));
        assert!(!is_within("acpx", "acp"));
        assert!(!is_within("cadencr_service::domain::agents::acp", "acp"));
    }
}
