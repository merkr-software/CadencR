//! Heredoc bodies: kept as the input of their command, skipped as text inside
//! a substitution.

use super::Parser;

impl Parser<'_> {
    /// Copy a heredoc body: its quotes and parentheses are text.
    pub(super) fn copy_heredoc_body(&mut self, end: &Delimiter, out: &mut String) {
        while self.pos < self.bytes.len() {
            let start = self.pos;
            let line = self.read_heredoc_line(end.quoted);
            out.push_str(&self.input[start..self.pos]);
            if end.matches(&line) {
                return;
            }
        }
        self.complete = false;
    }

    /// Next line of a heredoc, joined to the following ones when it ends with
    /// a backslash and the shell expands the body.
    fn read_heredoc_line(&mut self, quoted: bool) -> String {
        let mut out = String::new();
        loop {
            let rest = &self.input[self.pos..];
            let line = rest.split_inclusive('\n').next().unwrap_or(rest);
            self.pos += line.len();
            let has_newline = line.ends_with('\n');
            let text = line.trim_end_matches(['\n', '\r']);
            let backslashes = text.len() - text.trim_end_matches('\\').len();
            if quoted || !has_newline || backslashes.is_multiple_of(2) {
                out.push_str(text);
                return out;
            }
            out.push_str(&text[..text.len() - 1]);
        }
    }

    pub(super) fn owns_pending_heredoc(&self) -> bool {
        self.pending_heredocs.last().is_some_and(|doc| {
            doc.pipeline_idx == self.pipelines.len() && doc.segment_idx == self.cur_segments.len()
        })
    }

    pub(super) fn consume_pending_heredocs(&mut self) {
        let pending = std::mem::take(&mut self.pending_heredocs);
        for doc in pending {
            let end = Delimiter {
                word: doc.delimiter,
                strip_tabs: doc.strip_tabs,
                quoted: doc.quoted,
            };
            let mut body = String::new();
            let mut closed = false;
            while self.pos < self.bytes.len() {
                let line = self.read_heredoc_line(end.quoted);
                if end.matches(&line) {
                    closed = true;
                    break;
                }
                body.push_str(&line);
                body.push('\n');
            }
            if !closed {
                self.complete = false;
            }
            let mut subs = Vec::new();
            let mut expansions = Vec::new();
            if !end.quoted {
                body = self.expand_known_variables(&body);
                subs = self.extract_unquoted_heredoc_subs(&body);
                expansions = plain_expansions(&body);
                expansions.extend(subs.iter().map(|sub| format!("$({sub})")));
            }
            if let Some(seg) = self
                .pipelines
                .get_mut(doc.pipeline_idx)
                .and_then(|p| p.segments.get_mut(doc.segment_idx))
            {
                seg.heredocs.push(body);
                seg.embedded_scripts.extend(subs);
                seg.expansions.extend(expansions);
            }
        }
    }

    pub(super) fn extract_unquoted_heredoc_subs(&mut self, body: &str) -> Vec<String> {
        let mut sub = Parser::new(body);
        while sub.pos < sub.bytes.len() {
            match sub.bytes[sub.pos] {
                b'\\' => {
                    sub.pos += 1;
                    let _ = sub.next_char();
                }
                b'$' if sub.peek(1) == Some(b'(') => {
                    sub.pos += 2;
                    sub.push_embedded_parens();
                }
                b'`' => {
                    let mut dummy = String::new();
                    sub.read_backtick_into(&mut dummy);
                }
                _ => {
                    let _ = sub.next_char();
                }
            }
        }
        if !sub.complete {
            self.complete = false;
        }
        sub.cur_embedded
    }
}

/// What ends a heredoc body.
pub(super) struct Delimiter {
    pub(super) word: String,
    /// `<<-` strips the leading tabs of its lines.
    pub(super) strip_tabs: bool,
    /// The body is text the shell does not expand.
    pub(super) quoted: bool,
}

impl Delimiter {
    /// Delimiter of the heredoc whose `<<` was just read.
    pub(super) fn after_operator(text: &str) -> Self {
        let (rest, strip_tabs) = match text.strip_prefix('-') {
            Some(rest) => (rest, true),
            None => (text, false),
        };
        let raw = rest
            .trim_start_matches([' ', '\t'])
            .split([' ', '\t', '\n', ';', '&', '|', '<', '>', '(', ')'])
            .next()
            .unwrap_or("");
        Self {
            word: raw.replace(['"', '\'', '\\'], ""),
            strip_tabs,
            quoted: raw.contains(['"', '\'', '\\']),
        }
    }

    fn matches(&self, line: &str) -> bool {
        if self.strip_tabs {
            line.trim_start_matches('\t') == self.word
        } else {
            line == self.word
        }
    }
}

/// `$NAME` and `${NAME...}` in an expanded heredoc body.
fn plain_expansions(body: &str) -> Vec<String> {
    let mut out = Vec::new();
    for (at, _) in body.match_indices('$').take(256) {
        if body[..at].ends_with('\\') {
            continue;
        }
        let rest = &body[at + 1..];
        let length = if rest.starts_with('{') {
            rest.find('}').map_or(0, |end| end + 1)
        } else {
            rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                .unwrap_or(rest.len())
        };
        if length > 0 {
            out.push(body[at..at + 1 + length].to_owned());
        }
    }
    out
}
