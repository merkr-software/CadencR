//! Paths put together or shortened as text.

pub(super) fn join(base: &str, part: &str) -> String {
    if part.starts_with(['/', '~']) {
        part.to_owned()
    } else {
        format!("{}/{part}", base.trim_end_matches('/'))
    }
}

pub(super) fn parent(path: &str) -> String {
    match path.trim_end_matches('/').rsplit_once('/') {
        Some(("", _)) => "/".to_owned(),
        Some((parent, _)) => parent.to_owned(),
        None if path == "~" => "~/..".to_owned(),
        None => ".".to_owned(),
    }
}
