//! Low-level, path-based settings file I/O. Pure (no global state) so it is
//! fully unit-testable against temp dirs.

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::{Map, Value};

use crate::error::AppError;

use super::{Scope, SettingWarning};

/// Top-level keys whose value is a nested object the store persists verbatim
/// (e.g. `profiles.<name>.<ENV_KEY>`). They are not part of the flat scalar
/// projection, so they are skipped silently rather than warned on.
const STRUCTURED_KEYS: &[&str] = &["profiles", "codex_profiles", "telemetry"];

// Allow room for many settings and pretty printing. Enforce the same limit
// on writes so the store never produces a file it cannot reopen.
pub(super) const MAX_DOCUMENT_BYTES: usize = 16 * 1024 * 1024;

fn is_structured_key(key: &str) -> bool {
    STRUCTURED_KEYS.contains(&key)
}

/// Read a top-level object section (e.g. `profiles`), if present.
pub fn object_section<'a>(
    doc: &'a Map<String, Value>,
    key: &str,
) -> Result<Option<&'a Map<String, Value>>, AppError> {
    match doc.get(key) {
        Some(serde_json::Value::Object(obj)) => Ok(Some(obj)),
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(_) => Err(invalid_setting(key, "a JSON object")),
    }
}

pub fn edit_object_section<T>(
    doc: &mut Map<String, Value>,
    key: &str,
    update: impl FnOnce(&mut Map<String, Value>) -> Result<T, AppError>,
) -> Result<T, AppError> {
    let mut section = match doc.remove(key) {
        Some(Value::Object(section)) => section,
        None | Some(Value::Null) => Map::new(),
        Some(_) => return Err(invalid_setting(key, "a JSON object")),
    };
    let result = update(&mut section)?;
    if !section.is_empty() {
        doc.insert(key.to_string(), Value::Object(section));
    }
    Ok(result)
}

pub fn read_scalar(
    doc: &Map<String, Value>,
    scope: Scope,
    key: &str,
) -> Result<Option<String>, AppError> {
    let value = match doc.get(key) {
        None | Some(Value::Null) => return Ok(None),
        Some(value) => scalar_value(value)
            .ok_or_else(|| invalid_setting(key, "a string, boolean, or number"))?,
    };
    if scope.spec(key).is_some_and(|spec| !spec.is_valid(&value)) {
        return Err(invalid_setting(key, "a supported value"));
    }
    Ok(Some(value))
}

fn scalar_value(value: &Value) -> Option<String> {
    match value {
        Value::String(value) => Some(value.clone()),
        Value::Bool(value) => Some(value.to_string()),
        Value::Number(value) => Some(value.to_string()),
        _ => None,
    }
}

pub(super) fn invalid_setting(key: &str, expected: &str) -> AppError {
    invalid_settings(format!(
        "Setting '{key}' must be {expected}; fix it via \"Edit JSON\""
    ))
}

pub(super) fn invalid_document(path: &Path, message: &str) -> AppError {
    invalid_settings(format!(
        "Invalid settings in {} ({message}); fix them via \"Edit JSON\"",
        path.display()
    ))
}

pub const SETTINGS_INVALID: &str = "SETTINGS_INVALID";

pub fn invalid_settings(message: impl Into<String>) -> AppError {
    AppError::coded(
        axum::http::StatusCode::BAD_REQUEST,
        SETTINGS_INVALID,
        message,
    )
}

/// Read raw file text. Returns `None` when the file does not exist.
pub fn read_file(path: &Path) -> Result<Option<String>, AppError> {
    use std::io::Read;
    let file = match crate::shared::secure_fs::open_owner_only_read(path) {
        Ok(file) => file,
        Err(error)
            if error
                .downcast_ref::<std::io::Error>()
                .is_some_and(|error| error.kind() == std::io::ErrorKind::NotFound) =>
        {
            return Ok(None)
        }
        Err(error) => return Err(read_failed(path, error.root_cause())),
    };
    let mut text = String::new();
    file.take(MAX_DOCUMENT_BYTES as u64 + 1)
        .read_to_string(&mut text)
        .map_err(|error| read_failed(path, error))?;
    if text.len() > MAX_DOCUMENT_BYTES {
        return Err(read_failed(path, "settings file exceeds 16 MiB"));
    }
    Ok(Some(text))
}

/// Stable code of a settings file (or settings row) that exists but cannot be
/// read. Requests that need the value fail with it instead of using a default.
pub const SETTINGS_READ_FAILED: &str = "SETTINGS_READ_FAILED";

/// A settings file that exists but cannot be read. A 4xx with its own code, so
/// the path and the cause reach the user, who is the one able to fix the file.
pub fn read_failed(path: &Path, cause: impl std::fmt::Display) -> AppError {
    read_failed_from_message(format!(
        "Cadencr could not read the settings file {}: {cause}",
        path.display()
    ))
}

pub fn read_failed_from_message(message: String) -> AppError {
    AppError::coded(
        axum::http::StatusCode::UNPROCESSABLE_ENTITY,
        SETTINGS_READ_FAILED,
        message,
    )
}

/// Project a parsed settings document into a flat `key -> string` map.
///
/// Scalar JSON values are coerced to strings (the storage contract is flat
/// strings, matching the legacy EAV tables): booleans/numbers stringify, `null`
/// is treated as unset, recognized structured sections are skipped silently,
/// and other arrays/objects are skipped with a warning.
pub fn scalars_from_document(
    doc: &serde_json::Map<String, serde_json::Value>,
) -> (BTreeMap<String, String>, Vec<SettingWarning>) {
    let mut out = BTreeMap::new();
    let mut warnings = Vec::new();
    for (key, val) in doc {
        if let Some(value) = scalar_value(val) {
            out.insert(key.clone(), value);
            continue;
        }
        match val {
            Value::Null => {}
            // Recognized nested sections (e.g. `profiles`) are preserved on
            // write and intentionally absent from the flat scalar map — not a
            // mistake, so don't warn.
            Value::Object(_) if is_structured_key(key) => {}
            _ => {
                warnings.push(SettingWarning::new(
                    key.clone(),
                    format!("\"{key}\" must be a string, boolean, or number — value ignored"),
                ));
            }
        }
    }
    (out, warnings)
}

/// Parse a settings document into a flat `key -> string` map.
///
/// An empty document is an empty map. Callers decide whether invalid or
/// oversized JSON is fatal (editor save) or warrants a warning on read.
pub fn parse_object(
    content: &str,
) -> Result<(BTreeMap<String, String>, Vec<SettingWarning>), String> {
    parse_document(content).map(|doc| scalars_from_document(&doc))
}

/// Serialize a settings map to pretty JSON with a trailing newline. Keys are
/// ordered (BTreeMap) so external diffs stay stable.
pub fn serialize_map(map: &BTreeMap<String, String>) -> String {
    let mut text = serde_json::to_string_pretty(map).unwrap_or_else(|_| "{}".to_string());
    text.push('\n');
    text
}

/// Parse the full settings document, preserving nested objects/arrays. This is
/// the canonical write form: it keeps structured sections (e.g. `profiles`)
/// that the flat scalar projection (`parse_object`) deliberately drops. Empty
/// documents are empty objects. Other inputs must be bounded JSON objects.
pub fn parse_document(content: &str) -> Result<serde_json::Map<String, serde_json::Value>, String> {
    if content.len() > MAX_DOCUMENT_BYTES {
        return Err("settings file exceeds 16 MiB".into());
    }
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return Ok(serde_json::Map::new());
    }
    crate::shared::json_input::object(trimmed, MAX_DOCUMENT_BYTES)
}

/// Serialize a full settings document to pretty JSON with a trailing newline.
/// serde_json's `Map` is a `BTreeMap` (no `preserve_order` feature), so keys
/// serialize sorted at every level — stable external diffs, like `serialize_map`.
pub fn serialize_document(map: &serde_json::Map<String, serde_json::Value>) -> String {
    let mut text = serde_json::to_string_pretty(map).unwrap_or_else(|_| "{}".to_string());
    text.push('\n');
    text
}

/// Atomically write `content` to `path`. Thin alias over the shared helper so
/// callers in this module keep reading in settings terms.
pub fn write_atomic(path: &Path, content: &str) -> Result<(), AppError> {
    if content.len() > MAX_DOCUMENT_BYTES {
        return Err(AppError::BadRequest("settings file exceeds 16 MiB".into()));
    }
    if let Some(parent) = path.parent() {
        crate::shared::secure_fs::create_dir_owner_only(parent)
            .map_err(|error| AppError::internal(error.to_string()))?;
    }
    crate::shared::atomic_file::write_atomic_private(path, content)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn settings_writes_and_reads_enforce_private_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
        write_atomic(&path, "{}").unwrap();
        assert_eq!(
            std::fs::metadata(dir.path()).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(read_file(&path).unwrap().as_deref(), Some("{}"));
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let link = dir.path().join("linked.settings.json");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(read_file(&link).is_err());
    }

    #[test]
    fn oversized_settings_are_neither_truncated_nor_written() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        write_atomic(&path, "{}").unwrap();
        let oversized = " ".repeat(MAX_DOCUMENT_BYTES + 1);
        assert!(parse_document(&oversized).is_err());
        assert!(write_atomic(&path, &oversized).is_err());
        assert_eq!(read_file(&path).unwrap().as_deref(), Some("{}"));
        std::fs::write(&path, oversized).unwrap();
        assert!(matches!(
            read_file(&path),
            Err(AppError::Coded {
                code: SETTINGS_READ_FAILED,
                ..
            })
        ));
    }

    #[test]
    fn reading_watched_file_emits_zero_events_while_writes_emit() {
        use crate::shared::file_watch::{test_support::events_through_sentinel, watch_dir_managed};
        use notify_debouncer_mini::notify::RecursiveMode;
        use std::time::Duration;

        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        write_atomic(&file, r#"{"theme_current":"aurora"}"#).unwrap();

        let (tx, mut rx) = tokio::sync::broadcast::channel::<String>(32);
        let _guard = watch_dir_managed(
            dir.path(),
            RecursiveMode::NonRecursive,
            Duration::from_millis(80),
            tx,
            |path| {
                path.file_name()
                    .and_then(|n| n.to_str())
                    .filter(|n| n.ends_with("settings.json"))
                    .map(str::to_string)
            },
            Vec::new,
        )
        .expect("watcher should start");

        let read_file_events = |seen: Vec<String>| -> usize {
            seen.iter().filter(|name| *name == "settings.json").count()
        };
        // Startup and the initial write are reported before this.
        events_through_sentinel(dir.path(), "before.settings.json", &mut rx, String::as_str);

        for _ in 0..10 {
            let content = read_file(&file).unwrap().unwrap();
            assert!(content.contains("aurora"));
        }

        let seen =
            events_through_sentinel(dir.path(), "after.settings.json", &mut rx, String::as_str);
        assert_eq!(
            read_file_events(seen),
            0,
            "reading a watched file must never emit change events"
        );

        std::fs::write(&file, r#"{"theme_current":"dracula"}"#).unwrap();
        let seen =
            events_through_sentinel(dir.path(), "last.settings.json", &mut rx, String::as_str);
        assert_ne!(
            read_file_events(seen),
            0,
            "external write must emit a change event"
        );
    }

    #[test]
    fn missing_file_reads_none() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nope.json");
        assert!(read_file(&path).unwrap().is_none());
    }

    #[test]
    fn write_then_read_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let mut map = BTreeMap::new();
        map.insert("theme_current".to_string(), "tokyo-night".to_string());
        write_atomic(&path, &serialize_map(&map)).unwrap();

        let text = read_file(&path).unwrap().unwrap();
        let (parsed, warnings) = parse_object(&text).unwrap();
        assert_eq!(
            parsed.get("theme_current").map(String::as_str),
            Some("tokyo-night")
        );
        assert!(warnings.is_empty());
    }

    #[test]
    fn coerces_scalars_to_strings() {
        let (map, warnings) =
            parse_object(r#"{"editor_auto_save": true, "editor_max_tabs": 5}"#).unwrap();
        assert_eq!(
            map.get("editor_auto_save").map(String::as_str),
            Some("true")
        );
        assert_eq!(map.get("editor_max_tabs").map(String::as_str), Some("5"));
        assert!(warnings.is_empty());
    }

    #[test]
    fn skips_null_and_warns_on_nested() {
        let (map, warnings) =
            parse_object(r#"{"a": null, "b": {"nested": 1}, "c": "ok"}"#).unwrap();
        assert!(!map.contains_key("a"));
        assert!(!map.contains_key("b"));
        assert_eq!(map.get("c").map(String::as_str), Some("ok"));
        assert_eq!(warnings.len(), 1);
        assert_eq!(warnings[0].key, "b");
    }

    #[test]
    fn rejects_non_object_json() {
        assert!(parse_object("[1, 2, 3]").is_err());
        assert!(parse_object("\"hi\"").is_err());
        assert!(parse_object("{ broken").is_err());
    }

    #[test]
    fn empty_document_is_empty_map() {
        let (map, warnings) = parse_object("   ").unwrap();
        assert!(map.is_empty());
        assert!(warnings.is_empty());
    }

    #[test]
    fn structured_section_is_skipped_without_warning() {
        // A recognized nested section (`profiles`) is absent from the flat scalar
        // projection but must NOT produce a warning (it is preserved on write).
        let (map, warnings) = parse_object(
            r#"{"theme_current":"aurora","profiles":{"bedrock":{"AWS_REGION":"us-east-1"}},"codex_profiles":{"id":{"env":{"OPENAI_API_KEY":"secret"}}}}"#,
        )
        .unwrap();
        assert_eq!(map.get("theme_current").map(String::as_str), Some("aurora"));
        assert!(!map.contains_key("profiles"));
        assert!(!map.contains_key("codex_profiles"));
        assert!(warnings.is_empty());
    }

    #[test]
    fn document_round_trip_preserves_nested_sections() {
        let doc = parse_document(
            r#"{"theme_current":"aurora","profiles":{"bedrock":{"AWS_REGION":"us-east-1"}}}"#,
        )
        .unwrap();
        let text = serialize_document(&doc);
        let reparsed = parse_document(&text).unwrap();
        assert_eq!(reparsed["theme_current"], serde_json::json!("aurora"));
        assert_eq!(
            reparsed["profiles"]["bedrock"]["AWS_REGION"],
            serde_json::json!("us-east-1")
        );
    }

    #[test]
    fn parse_document_rejects_non_object() {
        assert!(parse_document("[1,2,3]").is_err());
        assert!(parse_document("{ broken").is_err());
        assert!(parse_document("  ").unwrap().is_empty());
    }
}
