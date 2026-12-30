//! Word-reading, quoting (single, POSIX double, ANSI-C `$'...'`), and balanced
//! substitution helpers for `guardrails::shell::Parser`.

use super::heredocs::Delimiter;
use super::{braces, tokens, Parser};

const MAX_NESTING: usize = 48;
const MAX_EXPANSIONS: usize = 256;

impl<'a> Parser<'a> {
    pub(super) fn push_embedded_parens(&mut self) {
        let sub = self.read_balanced_parens();
        if !sub.trim().is_empty() {
            self.cur_embedded.push(sub);
        }
    }

    /// `${...}`, whose braces and commas are never a brace expansion.
    fn read_parameter_into(&mut self, out: &mut String) {
        let start = self.pos;
        self.nested(|parser| parser.read_parameter_body(out));
        self.note_expansion(start);
    }

    /// Read something that can contain itself, up to a sane depth.
    fn nested(&mut self, read: impl FnOnce(&mut Self)) {
        if self.nesting >= MAX_NESTING {
            self.complete = false;
            self.pos = self.bytes.len();
            return;
        }
        self.nesting += 1;
        read(self);
        self.nesting -= 1;
    }

    /// Remember the expansion that ends here: its value is not known.
    fn note_expansion(&mut self, start: usize) {
        if self.cur_expansions.len() < MAX_EXPANSIONS {
            if let Some(text) = self.input.get(start..self.pos) {
                self.cur_expansions.push(text.to_owned());
            }
        }
    }

    /// `$NAME`, `$1`, `$@`.
    fn read_plain_variable(&mut self, out: &mut String) {
        let start = self.pos;
        if let Some(length) = tokens::special_parameter_length(&self.input[start..]) {
            self.pos += length;
            out.push(tokens::TOKEN);
            return;
        }
        self.push_next_char(out);
        let first = self.peek(0);
        if first.is_some_and(|b| b.is_ascii_alphabetic() || b == b'_') {
            while self
                .peek(0)
                .is_some_and(|b| b.is_ascii_alphanumeric() || b == b'_')
            {
                self.push_next_char(out);
            }
        } else if first.is_some_and(|b| b.is_ascii_digit() || matches!(b, b'@' | b'*')) {
            self.push_next_char(out);
        } else {
            return;
        }
        self.note_expansion(start);
    }

    fn read_parameter_body(&mut self, out: &mut String) {
        self.pos += 2;
        out.push_str("${");
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b'}' => {
                    self.pos += 1;
                    out.push('}');
                    return;
                }
                b'\\' => self.read_escape(out),
                b'\'' => self.read_single_quoted(out),
                b'"' => self.read_double_quoted(out),
                b'`' => self.read_backtick_into(out),
                b'$' if self.peek(1) == Some(b'(') => self.read_dollar_parens_into(out),
                b'$' if self.peek(1) == Some(b'{') => self.read_parameter_into(out),
                _ => self.push_next_char(out),
            }
        }
        self.complete = false;
    }

    pub(super) fn read_word(&mut self) -> (String, bool) {
        let mut word = String::new();
        let mut was_quoted = false;
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b' ' | b'\t' | b'\r' | b'\n' | b';' | b'|' | b'&' | b'>' | b'<' | b'(' | b')' => {
                    break;
                }
                b'\\' if self.peek(1) == Some(b'\n') => self.pos += 2,
                b'\\' | b'\'' | b'"' => {
                    was_quoted = true;
                    self.read_quoted(&mut word);
                }
                b'$' if self.peek(1) == Some(b'\'') => {
                    was_quoted = true;
                    self.read_ansi_c_quoted(&mut word);
                }
                b'`' => self.read_backtick_into(&mut word),
                b'$' if self.peek(1) == Some(b'(') => self.read_dollar_parens_into(&mut word),
                b'$' if self.known_variable(false).is_some() => {
                    self.push_known_variable(false, &mut word);
                }
                b'$' if self.peek(1) == Some(b'{') => self.read_parameter_into(&mut word),
                b'$' => self.read_plain_variable(&mut word),
                marker @ (b'{' | b',' | b'}') => {
                    self.pos += 1;
                    word.push(match marker {
                        b'{' => braces::OPEN,
                        b',' => braces::SEPARATOR,
                        _ => braces::CLOSE,
                    });
                }
                _ => self.push_next_char(&mut word),
            }
        }
        (word, was_quoted)
    }

    fn read_quoted(&mut self, word: &mut String) {
        match self.bytes[self.pos] {
            b'\'' => self.read_single_quoted(word),
            b'"' => self.read_double_quoted(word),
            _ => self.read_escape(word),
        }
    }

    fn push_known_variable(&mut self, in_double_quotes: bool, out: &mut String) {
        if let Some((value, length)) = self.known_variable(in_double_quotes) {
            out.push_str(&value);
            self.pos += length;
        }
    }

    fn read_escape(&mut self, out: &mut String) {
        self.pos += 1;
        if let Some(ch) = self.next_char() {
            if ch != '\n' {
                out.push(ch);
            }
        }
    }

    fn read_single_quoted(&mut self, out: &mut String) {
        self.pos += 1;
        while self.pos < self.bytes.len() {
            if self.bytes[self.pos] == b'\'' {
                self.pos += 1;
                return;
            }
            self.push_next_char(out);
        }
        self.complete = false;
    }

    fn read_double_quoted(&mut self, out: &mut String) {
        self.nested(|parser| parser.read_double_quoted_body(out));
    }

    fn read_double_quoted_body(&mut self, out: &mut String) {
        self.pos += 1;
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b'"' => {
                    self.pos += 1;
                    return;
                }
                b'\\' => {
                    self.pos += 1;
                    if let Some(ch) = self.next_char() {
                        // POSIX double-quote escapes only apply to $, `, ", \, and newline.
                        match ch {
                            '\n' => {}
                            '$' | '`' | '"' | '\\' => out.push(ch),
                            other => {
                                out.push('\\');
                                out.push(other);
                            }
                        }
                    }
                }
                b'$' if self.peek(1) == Some(b'(') => self.read_dollar_parens_into(out),
                b'$' if self.known_variable(true).is_some() => {
                    self.push_known_variable(true, out);
                }
                b'$' if self.peek(1) == Some(b'{') => self.read_parameter_into(out),
                b'$' => self.read_plain_variable(out),
                b'`' => self.read_backtick_into(out),
                _ => self.push_next_char(out),
            }
        }
        self.complete = false;
    }

    fn read_dollar_parens_into(&mut self, out: &mut String) {
        let start = self.pos;
        self.pos += 2;
        let sub = self.read_balanced_parens();
        if tokens::prints_a_token(&sub) {
            out.push(tokens::TOKEN);
            self.cur_embedded.push(sub);
            return;
        }
        out.push_str("$(");
        out.push_str(&sub);
        out.push(')');
        if is_arithmetic(&sub) {
            // `$((...))` only runs the substitutions inside it. A bare `((...))`
            // is arithmetic too, except in dash where it nests subshells.
            let inner = self.extract_unquoted_heredoc_subs(&sub);
            self.cur_embedded.extend(inner);
        } else {
            self.note_expansion(start);
            if !sub.trim().is_empty() {
                self.cur_embedded.push(sub);
            }
        }
    }

    pub(super) fn read_backtick_into(&mut self, out: &mut String) {
        let start = self.pos;
        self.pos += 1;
        let mut sub = String::new();
        let mut closed = false;
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b'`' => {
                    self.pos += 1;
                    closed = true;
                    break;
                }
                b'\\' => {
                    self.pos += 1;
                    self.push_next_char(&mut sub);
                }
                _ => self.push_next_char(&mut sub),
            }
        }
        if !closed {
            self.complete = false;
        }
        self.note_expansion(start);
        out.push('`');
        out.push_str(&sub);
        out.push('`');
        if !sub.trim().is_empty() {
            self.cur_embedded.push(sub);
        }
    }

    pub(super) fn read_balanced_parens(&mut self) -> String {
        let mut depth = 1usize;
        let mut out = String::new();
        let mut quote: Option<u8> = None;
        let mut heredocs: Vec<Delimiter> = Vec::new();
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if quote == Some(b'\'') || (quote == Some(b'"') && b != b'\\') {
                if Some(b) == quote {
                    quote = None;
                }
                self.push_next_char(&mut out);
                continue;
            }
            if b == b'\\' {
                self.push_next_char(&mut out);
                self.push_next_char(&mut out);
                continue;
            }
            match b {
                b'\'' | b'"' => {
                    quote = Some(b);
                    self.push_next_char(&mut out);
                }
                b'<' if self.input[self.pos..].starts_with("<<<") => {
                    self.pos += 3;
                    out.push_str("<<<");
                }
                b'<' if self.peek(1) == Some(b'<') => {
                    heredocs.push(Delimiter::after_operator(&self.input[self.pos + 2..]));
                    self.pos += 2;
                    out.push_str("<<");
                }
                b'\n' if !heredocs.is_empty() => {
                    self.push_next_char(&mut out);
                    for delimiter in heredocs.drain(..) {
                        self.copy_heredoc_body(&delimiter, &mut out);
                    }
                }
                b'(' => {
                    depth += 1;
                    self.pos += 1;
                    out.push('(');
                }
                b')' => {
                    depth -= 1;
                    self.pos += 1;
                    if depth == 0 {
                        return out;
                    }
                    out.push(')');
                }
                _ => self.push_next_char(&mut out),
            }
        }
        self.complete = false;
        out
    }
}

fn is_arithmetic(sub: &str) -> bool {
    let Some(inner) = sub.strip_prefix('(').and_then(|s| s.strip_suffix(')')) else {
        return false;
    };
    let mut depth = 0usize;
    for b in inner.bytes() {
        match b {
            b'(' => depth += 1,
            b')' if depth == 0 => return false,
            b')' => depth -= 1,
            _ => {}
        }
    }
    depth == 0
}
