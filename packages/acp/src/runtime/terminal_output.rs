//! Bounded output shared by streamed terminal updates and ACP terminal requests.

pub const DEFAULT_TERMINAL_OUTPUT_LIMIT: usize = 1024 * 1024; // 1 MiB

#[derive(Default)]
pub struct TerminalOutput {
    buffer: Vec<u8>,
    truncated: bool,
    limit: usize,
}

impl TerminalOutput {
    pub fn new(limit: usize) -> Self {
        Self {
            buffer: Vec::new(),
            truncated: false,
            limit,
        }
    }

    pub fn append(&mut self, chunk: &[u8]) {
        let remaining = self.limit.saturating_sub(self.buffer.len());
        if remaining == 0 {
            self.truncated = true;
            return;
        }
        let take = chunk.len().min(remaining);
        self.buffer.extend_from_slice(&chunk[..take]);
        if take < chunk.len() {
            self.truncated = true;
        }
    }

    pub fn snapshot(&self) -> (String, bool) {
        (
            String::from_utf8_lossy(&self.buffer).to_string(),
            self.truncated,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::TerminalOutput;

    #[test]
    fn output_appends_until_limit_then_truncates() {
        let mut output = TerminalOutput::new(8);
        output.append(b"abcd");
        output.append(b"efghij"); // total 10 -> last 2 dropped
        let (text, truncated) = output.snapshot();
        assert_eq!(text.len(), 8);
        assert!(truncated);
    }
}
