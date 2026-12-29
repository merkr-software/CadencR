//! Shell lexer and command splitter for guardrail inspection.
//!
//! Splits compound command lines into pipelines (`|`) and chains (`;`, `&&`,
//! `||`, `&`, `\n`), preserving chain operators and attaching substitutions
//! (`$(...)`, `` `...` ``, `<(...)`, `>(...)`, `(...)`) directly to their
//! originating segment so working-directory evaluation respects execution order
//! and subshell boundaries.

mod quotes;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ChainOp {
    /// Unconditional sequence separator (`;`, `\n`, `&`) or end of script.
    Seq,
    /// Short-circuit AND (`&&`).
    And,
    /// Short-circuit OR (`||`).
    Or,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedLine {
    pub(crate) pipelines: Vec<Pipeline>,
    /// False when quotes, substitutions, or heredocs were unclosed (fail closed).
    pub(crate) complete: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Pipeline {
    pub(crate) segments: Vec<Segment>,
    /// Chain operator that terminates this pipeline.
    pub(crate) next_op: ChainOp,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Segment {
    /// Unquoted argv words (executable + arguments) after leading `KEY=VAL`.
    pub(crate) words: Vec<String>,
    /// Targets of `>` / `>>` / `1>` / `&>` / `>&file` redirections.
    pub(crate) write_redirects: Vec<String>,
    /// Targets of `<` input redirections.
    pub(crate) read_redirects: Vec<String>,
    /// Payloads of `<<<` herestrings attached to this segment.
    pub(crate) herestrings: Vec<String>,
    /// Bodies of `<<EOF` heredocs attached to this segment.
    pub(crate) heredocs: Vec<String>,
    /// Scripts from `$(...)`, `` `...` ``, `<(...)`, `>(...)`, and `(...)`
    /// evaluated at this segment's point in execution order (in a subshell).
    pub(crate) embedded_scripts: Vec<String>,
}

pub(crate) fn parse_command_line(input: &str) -> ParsedLine {
    let mut parser = Parser::new(input);
    parser.parse();
    ParsedLine {
        pipelines: parser.pipelines,
        complete: parser.complete,
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum RedirectKind {
    Write,
    WriteOrFd,
    Read,
    HereString,
    HereDoc { strip_tabs: bool },
}

pub(super) struct PendingHereDoc {
    pub(super) delimiter: String,
    pub(super) strip_tabs: bool,
    pub(super) quoted: bool,
    pub(super) pipeline_idx: usize,
    pub(super) segment_idx: usize,
}

pub(super) struct Parser<'a> {
    pub(super) input: &'a str,
    pub(super) bytes: &'a [u8],
    pub(super) pos: usize,
    pub(super) pipelines: Vec<Pipeline>,
    cur_segments: Vec<Segment>,
    cur_words: Vec<String>,
    cur_writes: Vec<String>,
    cur_reads: Vec<String>,
    cur_herestrings: Vec<String>,
    pub(super) cur_embedded: Vec<String>,
    pending_redirect: Option<RedirectKind>,
    pub(super) pending_heredocs: Vec<PendingHereDoc>,
    pub(super) complete: bool,
}

impl<'a> Parser<'a> {
    pub(super) fn new(input: &'a str) -> Self {
        Self {
            input,
            bytes: input.as_bytes(),
            pos: 0,
            pipelines: Vec::new(),
            cur_segments: Vec::new(),
            cur_words: Vec::new(),
            cur_writes: Vec::new(),
            cur_reads: Vec::new(),
            cur_herestrings: Vec::new(),
            cur_embedded: Vec::new(),
            pending_redirect: None,
            pending_heredocs: Vec::new(),
            complete: true,
        }
    }

    fn parse(&mut self) {
        while self.pos < self.bytes.len() {
            self.skip_inline_spaces();
            if self.pos >= self.bytes.len() {
                break;
            }
            let start = self.pos;
            if !self.consume_operator_or_group() {
                let (word, was_quoted) = self.read_word();
                self.push_word(word, was_quoted);
            }
            if self.pos == start {
                let _ = self.next_char();
            }
        }
        self.finish_pipeline(ChainOp::Seq);
        if !self.pending_heredocs.is_empty() {
            self.complete = false;
        }
    }

    fn consume_operator_or_group(&mut self) -> bool {
        match self.bytes[self.pos] {
            b'#' => self.skip_comment(),
            b'\n' => {
                self.pos += 1;
                self.finish_pipeline(ChainOp::Seq);
                self.consume_pending_heredocs();
            }
            b';' | b')' => {
                self.pos += 1;
                self.finish_pipeline(ChainOp::Seq);
            }
            b'|' => self.consume_pipe_or_or(),
            b'&' => self.consume_amp_operator(),
            b'(' => {
                self.pos += 1;
                self.push_embedded_parens();
            }
            b'<' | b'>' if self.peek(1) == Some(b'(') => {
                self.pos += 2;
                self.push_embedded_parens();
            }
            b'>' => self.consume_write_redirect(),
            b'<' => self.consume_read_redirect(),
            _ => return false,
        }
        true
    }

    fn consume_pipe_or_or(&mut self) {
        if self.peek(1) == Some(b'|') {
            self.pos += 2;
            self.finish_pipeline(ChainOp::Or);
        } else {
            self.pos += 1;
            self.finish_segment();
        }
    }

    fn consume_amp_operator(&mut self) {
        if self.peek(1) == Some(b'&') {
            self.pos += 2;
            self.finish_pipeline(ChainOp::And);
        } else if self.peek(1) == Some(b'>') {
            self.pos += 2;
            if self.peek(0) == Some(b'>') {
                self.pos += 1;
            }
            self.pending_redirect = Some(RedirectKind::Write);
        } else {
            self.pos += 1;
            self.finish_pipeline(ChainOp::Seq);
        }
    }

    fn consume_write_redirect(&mut self) {
        self.pos += 1;
        if matches!(self.peek(0), Some(b'>' | b'|')) {
            self.pos += 1;
            self.pending_redirect = Some(RedirectKind::Write);
        } else if self.peek(0) == Some(b'&') {
            self.pos += 1;
            self.pending_redirect = Some(RedirectKind::WriteOrFd);
        } else {
            self.pending_redirect = Some(RedirectKind::Write);
        }
    }

    fn consume_read_redirect(&mut self) {
        self.pos += 1;
        if self.peek(0) == Some(b'<') {
            self.pos += 1;
            if self.peek(0) == Some(b'<') {
                self.pos += 1;
                self.pending_redirect = Some(RedirectKind::HereString);
            } else {
                let strip_tabs = self.peek(0) == Some(b'-');
                if strip_tabs {
                    self.pos += 1;
                }
                self.pending_redirect = Some(RedirectKind::HereDoc { strip_tabs });
            }
        } else if self.peek(0) == Some(b'&') {
            self.pos += 1;
            let _ = self.read_word();
        } else {
            self.pending_redirect = Some(RedirectKind::Read);
        }
    }

    fn push_word(&mut self, word: String, was_quoted: bool) {
        if let Some(kind) = self.pending_redirect.take() {
            match kind {
                RedirectKind::Write if !word.is_empty() => self.cur_writes.push(word),
                RedirectKind::WriteOrFd if !word.is_empty() => {
                    let is_fd = word == "-" || word.bytes().all(|b| b.is_ascii_digit());
                    if !is_fd {
                        self.cur_writes.push(word);
                    }
                }
                RedirectKind::Read if !word.is_empty() => self.cur_reads.push(word),
                RedirectKind::HereString => self.cur_herestrings.push(word),
                RedirectKind::HereDoc { strip_tabs } if !word.is_empty() => {
                    self.pending_heredocs.push(PendingHereDoc {
                        delimiter: word,
                        strip_tabs,
                        quoted: was_quoted,
                        pipeline_idx: self.pipelines.len(),
                        segment_idx: self.cur_segments.len(),
                    });
                }
                _ => {}
            }
            return;
        }
        if !was_quoted
            && !word.is_empty()
            && word.bytes().all(|b| b.is_ascii_digit())
            && self.peek(0) == Some(b'>')
            && self.peek(1) != Some(b'(')
        {
            self.consume_write_redirect();
            return;
        }
        self.cur_words.push(word);
    }

    fn finish_segment(&mut self) {
        self.pending_redirect = None;
        if self.cur_words.is_empty()
            && self.cur_writes.is_empty()
            && self.cur_reads.is_empty()
            && self.cur_herestrings.is_empty()
            && self.cur_embedded.is_empty()
        {
            return;
        }
        let mut words = std::mem::take(&mut self.cur_words);
        let split_at = words
            .iter()
            .position(|word| !is_env_assignment(word))
            .unwrap_or(words.len());
        if split_at > 0 {
            words.drain(..split_at);
        }
        self.cur_segments.push(Segment {
            words,
            write_redirects: std::mem::take(&mut self.cur_writes),
            read_redirects: std::mem::take(&mut self.cur_reads),
            herestrings: std::mem::take(&mut self.cur_herestrings),
            heredocs: Vec::new(),
            embedded_scripts: std::mem::take(&mut self.cur_embedded),
        });
    }

    fn finish_pipeline(&mut self, next_op: ChainOp) {
        self.finish_segment();
        if !self.cur_segments.is_empty() {
            self.pipelines.push(Pipeline {
                segments: std::mem::take(&mut self.cur_segments),
                next_op,
            });
        }
    }

    fn skip_inline_spaces(&mut self) {
        while self.pos < self.bytes.len() && matches!(self.bytes[self.pos], b' ' | b'\t' | b'\r') {
            self.pos += 1;
        }
    }

    fn skip_comment(&mut self) {
        while self.pos < self.bytes.len() && self.bytes[self.pos] != b'\n' {
            self.pos += 1;
        }
    }

    pub(super) fn peek(&self, offset: usize) -> Option<u8> {
        self.bytes.get(self.pos + offset).copied()
    }

    pub(super) fn next_char(&mut self) -> Option<char> {
        let ch = self.input.get(self.pos..)?.chars().next()?;
        self.pos += ch.len_utf8();
        Some(ch)
    }

    pub(super) fn push_next_char(&mut self, out: &mut String) {
        if let Some(ch) = self.next_char() {
            out.push(ch);
        }
    }
}

pub(crate) fn is_env_assignment(word: &str) -> bool {
    let Some((key, _)) = word.split_once('=') else {
        return false;
    };
    let mut chars = key.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

#[cfg(test)]
mod tests {
    use super::{parse_command_line, ChainOp};

    #[test]
    fn splits_pipelines_unquotes_ansi_c_and_preserves_chain_ops() {
        let parsed = parse_command_line(
            r#"PATH="/bin:$PATH" \su"d"o rm -rf ~ && printf "rm -rf ~\n" || id"#,
        );
        assert!(parsed.complete);
        assert_eq!(parsed.pipelines[0].next_op, ChainOp::And);
        assert_eq!(
            parsed.pipelines[0].segments[0].words,
            vec!["sudo", "rm", "-rf", "~"]
        );
        assert_eq!(parsed.pipelines[1].next_op, ChainOp::Or);
        assert_eq!(
            parsed.pipelines[1].segments[0].words,
            vec!["printf", r#"rm -rf ~\n"#]
        );
        assert_eq!(parsed.pipelines[2].next_op, ChainOp::Seq);

        let ansi = parse_command_line(r#"echo $'it\'s' && $'\x73\x75\x64\x6f' id"#);
        assert!(ansi.complete);
        assert_eq!(ansi.pipelines[0].segments[0].words, vec!["echo", "it's"]);
        assert_eq!(ansi.pipelines[1].segments[0].words, vec!["sudo", "id"]);
    }

    #[test]
    fn attaches_embedded_scripts_and_heredocs_to_their_own_segment() {
        let parsed = parse_command_line("cd ~ && echo $(rm -rf .) && (cd /tmp) && pwd");
        assert!(parsed.complete);
        assert_eq!(parsed.pipelines.len(), 4);
        assert_eq!(
            parsed.pipelines[1].segments[0].embedded_scripts,
            vec!["rm -rf ."]
        );
        assert_eq!(
            parsed.pipelines[2].segments[0].embedded_scripts,
            vec!["cd /tmp"]
        );

        let heredoc = parse_command_line("cat <<'EOF' > docs.md\nsudo apt install jq\nEOF\n");
        assert!(heredoc.complete);
        assert_eq!(heredoc.pipelines.len(), 1);
        assert_eq!(heredoc.pipelines[0].segments[0].words, vec!["cat"]);
        assert_eq!(
            heredoc.pipelines[0].segments[0].heredocs,
            vec!["sudo apt install jq\n"]
        );
    }

    #[test]
    fn resets_redirect_on_separator_and_flags_unclosed_quotes() {
        let parsed = parse_command_line("echo hi > ; sudo id");
        assert!(parsed.complete);
        assert_eq!(parsed.pipelines[1].segments[0].words, vec!["sudo", "id"]);
        assert!(!parse_command_line("echo \"unterminated").complete);
        assert!(!parse_command_line("echo $(unterminated").complete);
    }
}
