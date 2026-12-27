use crate::models::FileContent;

/// Files at or above this byte size are flagged as "large": the frontend
/// renders a placeholder until the user explicitly opts in. Picked to keep
/// CodeMirror's synchronous Myers diff under ~150 ms on Apple Silicon for
/// code-shaped text.
pub const LARGE_FILE_BYTES: u64 = 200_000;

/// Number of bytes to sniff when probing for binary content (matches git's
/// own heuristic).
pub(crate) const BINARY_SNIFF_BYTES: usize = 8192;

/// Derive content, size, binary, and large-file metadata from fetched bytes.
/// Invalid UTF-8 is binary content rather than an empty text file; a large
/// text keeps its content.
pub fn classify_content_bytes(old_content: Vec<u8>, new_content: Vec<u8>) -> FileContent {
    let old_size = old_content.len() as u64;
    let new_size = new_content.len() as u64;
    let old_text = String::from_utf8(old_content);
    let new_text = String::from_utf8(new_content);
    let is_binary = old_text.is_err()
        || new_text.is_err()
        || old_text
            .as_ref()
            .is_ok_and(|content| bytes_have_binary_marker(content.as_bytes()))
        || new_text
            .as_ref()
            .is_ok_and(|content| bytes_have_binary_marker(content.as_bytes()));
    let (old_content, new_content) = if is_binary {
        (None, None)
    } else {
        (old_text.ok(), new_text.ok())
    };

    FileContent {
        old_content,
        new_content,
        old_size,
        new_size,
        is_binary,
        is_large: old_size.max(new_size) >= LARGE_FILE_BYTES,
    }
}

/// git's binary heuristic: a NUL byte within the first 8 KB. A non-UTF-8 file
/// with none is still "text" to git — rendered and counted lossily, not skipped.
pub(crate) fn bytes_have_binary_marker(bytes: &[u8]) -> bool {
    bytes.iter().take(BINARY_SNIFF_BYTES).any(|&b| b == 0)
}

/// Read cap of the file content endpoint (`GET /api/git/file-content`): a side
/// past it is refused there (`413 FILE_TOO_LARGE`).
pub(crate) const MAX_SINGLE_FILE_SIDE_BYTES: usize = 16 * 1024 * 1024;

#[cfg(test)]
mod tests {
    use super::*;

    fn classify(old: &str, new: &str) -> FileContent {
        classify_content_bytes(old.as_bytes().to_vec(), new.as_bytes().to_vec())
    }

    #[test]
    fn classify_content_keeps_small_text() {
        let content = classify("hello", "world!");
        assert_eq!(content.old_content.as_deref(), Some("hello"));
        assert_eq!(content.new_content.as_deref(), Some("world!"));
        assert_eq!(content.old_size, 5);
        assert_eq!(content.new_size, 6);
        assert!(!content.is_binary);
        assert!(!content.is_large);
    }

    #[test]
    fn classify_content_flags_large_text_and_keeps_it() {
        let big = "a".repeat(LARGE_FILE_BYTES as usize + 10);
        let content = classify("", &big);
        assert!(content.is_large);
        assert!(!content.is_binary);
        assert!(content.new_content.is_some());
        assert_eq!(content.new_size, LARGE_FILE_BYTES + 10);
    }

    #[test]
    fn classify_content_strips_binary() {
        // NUL byte in the first 8 KB makes the content classify as binary.
        let content = classify("", "hello\0world");
        assert!(content.is_binary);
        assert!(content.old_content.is_none());
        assert!(content.new_content.is_none());
    }

    #[test]
    fn classify_content_bytes_treats_invalid_utf8_as_binary() {
        let content = classify_content_bytes(Vec::new(), vec![0xff, 0xfe]);
        assert!(content.is_binary);
        assert_eq!(content.new_size, 2);
        assert!(content.old_content.is_none());
        assert!(content.new_content.is_none());
    }

    #[test]
    fn classify_content_ignores_null_past_sniff_window() {
        // NUL beyond first 8 KB shouldn't classify as binary (matches git's
        // heuristic; avoids false positives on huge text files that happen
        // to include a NUL deep inside).
        let mut s = "a".repeat(BINARY_SNIFF_BYTES + 10);
        s.push('\0');
        assert!(!classify("", &s).is_binary);
    }
}
