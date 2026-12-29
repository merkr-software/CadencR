//! Word-reading, quoting (single, POSIX double, ANSI-C `$'...'`), and balanced
//! substitution helpers for `guardrails::shell::Parser`.

use super::Parser;

impl<'a> Parser<'a> {
    pub(super) fn push_embedded_parens(&mut self) {
        let sub = self.read_balanced_parens();
        if !sub.trim().is_empty() {
            self.cur_embedded.push(sub);
        }
    }

    pub(super) fn read_word(&mut self) -> (String, bool) {
        let mut word = String::new();
        let mut was_quoted = false;
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b' ' | b'\t' | b'\r' | b'\n' | b';' | b'|' | b'&' | b'>' | b'<' | b'(' | b')' => {
                    break;
                }
                b'\\' => {
                    was_quoted = true;
                    self.read_escape(&mut word);
                }
                b'$' if self.peek(1) == Some(b'\'') => {
                    was_quoted = true;
                    self.read_ansi_c_quoted(&mut word);
                }
                b'\'' => {
                    was_quoted = true;
                    self.read_single_quoted(&mut word);
                }
                b'"' => {
                    was_quoted = true;
                    self.read_double_quoted(&mut word);
                }
                b'`' => self.read_backtick_into(&mut word),
                b'$' if self.peek(1) == Some(b'(') => self.read_dollar_parens_into(&mut word),
                _ => self.push_next_char(&mut word),
            }
        }
        (word, was_quoted)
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

    fn read_ansi_c_quoted(&mut self, out: &mut String) {
        self.pos += 2;
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b'\'' => {
                    self.pos += 1;
                    return;
                }
                b'\\' => {
                    self.pos += 1;
                    self.decode_ansi_c_escape(out);
                }
                _ => self.push_next_char(out),
            }
        }
        self.complete = false;
    }

    fn decode_ansi_c_escape(&mut self, out: &mut String) {
        let Some(ch) = self.next_char() else {
            return;
        };
        match ch {
            'n' => out.push('\n'),
            'r' => out.push('\r'),
            't' => out.push('\t'),
            '\\' | '\'' | '"' => out.push(ch),
            'x' => {
                let hex = self.take_hex_digits(2);
                if let Ok(byte) = u8::from_str_radix(hex, 16) {
                    out.push(byte as char);
                }
            }
            'u' | 'U' => {
                let max = if ch == 'u' { 4 } else { 8 };
                let hex = self.take_hex_digits(max);
                if let Ok(code) = u32::from_str_radix(hex, 16) {
                    if let Some(decoded) = char::from_u32(code) {
                        out.push(decoded);
                    }
                }
            }
            '0'..='7' => {
                let mut val = (ch as u8 - b'0') as u32;
                for _ in 0..2 {
                    if let Some(b @ b'0'..=b'7') = self.peek(0) {
                        self.pos += 1;
                        val = val * 8 + (b - b'0') as u32;
                    } else {
                        break;
                    }
                }
                if let Some(decoded) = char::from_u32(val) {
                    out.push(decoded);
                }
            }
            other => {
                out.push('\\');
                out.push(other);
            }
        }
    }

    fn take_hex_digits(&mut self, max: usize) -> &'a str {
        let start = self.pos;
        let mut count = 0;
        while count < max && self.peek(0).is_some_and(|b| b.is_ascii_hexdigit()) {
            self.pos += 1;
            count += 1;
        }
        &self.input[start..self.pos]
    }

    fn read_double_quoted(&mut self, out: &mut String) {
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
                b'`' => self.read_backtick_into(out),
                _ => self.push_next_char(out),
            }
        }
        self.complete = false;
    }

    fn read_dollar_parens_into(&mut self, out: &mut String) {
        self.pos += 2;
        let sub = self.read_balanced_parens();
        out.push_str("$(");
        out.push_str(&sub);
        out.push(')');
        if !sub.trim().is_empty() {
            self.cur_embedded.push(sub);
        }
    }

    pub(super) fn read_backtick_into(&mut self, out: &mut String) {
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
        out.push('`');
        out.push_str(&sub);
        out.push('`');
        if !sub.trim().is_empty() {
            self.cur_embedded.push(sub);
        }
    }

    fn read_balanced_parens(&mut self) -> String {
        let mut depth = 1usize;
        let mut out = String::new();
        let mut quote: Option<u8> = None;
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

    pub(super) fn consume_pending_heredocs(&mut self) {
        let pending = std::mem::take(&mut self.pending_heredocs);
        for doc in pending {
            let mut body = String::new();
            let mut closed = false;
            while self.pos < self.bytes.len() {
                let line_start = self.pos;
                while self.pos < self.bytes.len() && self.bytes[self.pos] != b'\n' {
                    self.pos += 1;
                }
                let raw_line = &self.input[line_start..self.pos];
                let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
                if self.pos < self.bytes.len() && self.bytes[self.pos] == b'\n' {
                    self.pos += 1;
                }
                let cmp = if doc.strip_tabs {
                    line.trim_start_matches('\t')
                } else {
                    line
                };
                if cmp == doc.delimiter {
                    closed = true;
                    break;
                }
                body.push_str(line);
                body.push('\n');
            }
            if !closed {
                self.complete = false;
            }
            let subs = if doc.quoted {
                Vec::new()
            } else {
                self.extract_unquoted_heredoc_subs(&body)
            };
            if let Some(seg) = self
                .pipelines
                .get_mut(doc.pipeline_idx)
                .and_then(|p| p.segments.get_mut(doc.segment_idx))
            {
                seg.heredocs.push(body);
                seg.embedded_scripts.extend(subs);
            }
        }
    }

    fn extract_unquoted_heredoc_subs(&mut self, body: &str) -> Vec<String> {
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
