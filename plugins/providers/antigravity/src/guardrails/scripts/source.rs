//! Inline code split into what runs and what is text: string literals and
//! comments are blanked, so that a rule never matches a mere sentence.

use super::super::names::{is_javascript, is_python};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Literal {
    pub(crate) value: String,
    /// Byte range in the code, prefix and quotes included.
    pub(crate) start: usize,
    pub(crate) end: usize,
    /// `f"{x}"` or `` `${x}` ``: `value` keeps the placeholders.
    pub(super) interpolated: bool,
    /// Holds escape sequences, which `value` does not decode.
    pub(super) escaped: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Language {
    Python,
    JavaScript,
    /// Not read precisely: every string counts as a possible target.
    Other,
}

pub(crate) struct Source<'a> {
    pub(super) raw: &'a str,
    /// `raw` without the content of its strings and comments, same length.
    pub(super) code: String,
    /// `code` in lower case.
    pub(super) lower: String,
    pub(crate) literals: Vec<Literal>,
    pub(super) language: Language,
}

impl<'a> Source<'a> {
    pub(crate) fn new(exe: &str, raw: &'a str) -> Self {
        let language = if is_python(exe) {
            Language::Python
        } else if is_javascript(exe) {
            Language::JavaScript
        } else {
            Language::Other
        };
        let mut lexer = Lexer {
            raw,
            bytes: raw.as_bytes(),
            masked: raw.as_bytes().to_vec(),
            literals: Vec::new(),
            language,
        };
        if language == Language::Other {
            lexer.collect_loose_literals();
        } else {
            lexer.read_code(0, false);
        }
        let mut literals = lexer.literals;
        literals.sort_by_key(|literal| literal.start);
        // Whole characters are blanked, so this cannot fail.
        let code = String::from_utf8(lexer.masked).unwrap_or_else(|_| raw.to_owned());
        Self {
            raw,
            lower: code.to_ascii_lowercase(),
            code,
            literals,
            language,
        }
    }

    /// Whether `text` appears in the code, outside its strings.
    pub(crate) fn runs(&self, text: &str) -> bool {
        self.code.contains(text)
    }

    pub(super) fn is_precise(&self) -> bool {
        self.language != Language::Other
    }

    pub(super) fn literals_in(&self, start: usize, end: usize) -> &[Literal] {
        let from = self.literals.partition_point(|l| l.start < start);
        let to = self.literals.partition_point(|l| l.start < end);
        &self.literals[from..to.max(from)]
    }

    /// End of the bracketed text that starts at `start`, just after its
    /// opening bracket.
    pub(super) fn closing(&self, start: usize) -> usize {
        let mut depth = 0usize;
        for (at, byte) in self.code.bytes().enumerate().skip(start) {
            match byte {
                b'(' | b'[' | b'{' => depth += 1,
                b')' | b']' | b'}' if depth == 0 => return at,
                b')' | b']' | b'}' => depth -= 1,
                _ => {}
            }
        }
        self.code.len()
    }
}

struct Lexer<'a> {
    raw: &'a str,
    bytes: &'a [u8],
    masked: Vec<u8>,
    literals: Vec<Literal>,
    language: Language,
}

impl Lexer<'_> {
    fn blank(&mut self, from: usize, to: usize) {
        for byte in &mut self.masked[from..to] {
            if *byte != b'\n' {
                *byte = b' ';
            }
        }
    }

    /// Read code from `at`, up to the `}` that closes a placeholder when
    /// `in_placeholder`. Returns where it stopped.
    fn read_code(&mut self, mut at: usize, in_placeholder: bool) -> usize {
        let mut depth = 0usize;
        while at < self.bytes.len() {
            let byte = self.bytes[at];
            let next = self.bytes.get(at + 1).copied();
            match (self.language, byte) {
                (_, b'{') => depth += 1,
                (_, b'}') if in_placeholder && depth == 0 => return at,
                (_, b'}') => depth = depth.saturating_sub(1),
                (Language::Python, b'#') => {
                    at = self.blank_until(at, "\n");
                    continue;
                }
                (Language::JavaScript, b'/') if next == Some(b'/') => {
                    at = self.blank_until(at, "\n");
                    continue;
                }
                (Language::JavaScript, b'/') if next == Some(b'*') => {
                    at = self.blank_until(at, "*/");
                    continue;
                }
                (Language::JavaScript, b'/') if self.starts_regex(at) => {
                    if let Some(end) = self.regex_end(at) {
                        self.blank(at + 1, end);
                        at = end + 1;
                        continue;
                    }
                }
                (_, b'"' | b'\'') => {
                    if let Some(end) = self.read_string(at) {
                        at = end;
                        continue;
                    }
                }
                (Language::JavaScript, b'`') => {
                    at = self.read_template(at);
                    continue;
                }
                _ => {}
            }
            at += 1;
        }
        at
    }

    fn blank_until(&mut self, from: usize, end: &str) -> usize {
        let to = self
            .raw
            .get(from..)
            .and_then(|rest| rest.find(end))
            .map_or(self.bytes.len(), |found| from + found);
        self.blank(from, to);
        to
    }

    /// A `/` where a value is expected starts a regular expression.
    fn starts_regex(&self, at: usize) -> bool {
        let before = String::from_utf8_lossy(&self.masked[at.saturating_sub(64)..at]);
        let before = before.trim_end();
        before.is_empty()
            || before.ends_with([
                '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '>',
            ])
            || ["return", "typeof", "case", "in", "of"]
                .iter()
                .any(|word| before.ends_with(word))
    }

    fn regex_end(&self, at: usize) -> Option<usize> {
        let mut in_class = false;
        let mut idx = at + 1;
        while let Some(byte) = self.bytes.get(idx) {
            match byte {
                b'\n' => return None,
                b'\\' => idx += 1,
                b'[' => in_class = true,
                b']' => in_class = false,
                b'/' if !in_class => return Some(idx),
                _ => {}
            }
            idx += 1;
        }
        None
    }

    fn read_string(&mut self, quote_at: usize) -> Option<usize> {
        let quote = self.bytes[quote_at];
        let is_python = self.language == Language::Python;
        let start = if is_python {
            self.prefix_start(quote_at)
        } else {
            quote_at
        };
        let prefix = self.raw[start..quote_at].to_ascii_lowercase();
        let triple = is_python && self.bytes[quote_at..].starts_with(&[quote; 3]);
        let width = if triple { 3 } else { 1 };
        let body = quote_at + width;
        let mut end = body;
        let mut escaped = false;
        loop {
            match self.bytes.get(end)? {
                b'\\' => {
                    escaped = true;
                    end += 2;
                }
                b'\n' if !triple => return None,
                byte if *byte == quote
                    && (!triple || self.bytes[end..].starts_with(&[quote; 3])) =>
                {
                    break;
                }
                _ => end += 1,
            }
        }
        let interpolated = prefix.contains('f') && self.raw[body..end].contains('{');
        self.blank(body, end);
        if interpolated {
            self.reveal_placeholders(body, end);
        }
        self.push_literal(start, body, end, end + width, interpolated, escaped);
        Some(end + width)
    }

    /// Start of the `f`, `r`, `b` letters stuck to a quote.
    fn prefix_start(&self, quote_at: usize) -> usize {
        let mut start = quote_at;
        while start > 0
            && quote_at - start < 2
            && matches!(
                self.bytes[start - 1].to_ascii_lowercase(),
                b'r' | b'b' | b'f' | b'u'
            )
        {
            start -= 1;
        }
        let glued = start > 0
            && (self.bytes[start - 1].is_ascii_alphanumeric() || self.bytes[start - 1] == b'_');
        if glued {
            quote_at
        } else {
            start
        }
    }

    /// The `{...}` of an f-string runs: keep it as code.
    fn reveal_placeholders(&mut self, from: usize, to: usize) {
        let mut at = from;
        while at < to {
            if self.bytes[at] == b'{' && self.bytes.get(at + 1) == Some(&b'{') {
                at += 2;
                continue;
            }
            if self.bytes[at] == b'{' {
                let end = (at..to).find(|i| self.bytes[*i] == b'}').unwrap_or(to);
                self.masked[at..end].copy_from_slice(&self.bytes[at..end]);
                if end < to {
                    self.masked[end] = b'}';
                }
                at = end;
            }
            at += 1;
        }
    }

    fn read_template(&mut self, start: usize) -> usize {
        let mut at = start + 1;
        let mut text_from = at;
        let mut interpolated = false;
        let mut escaped = false;
        while at < self.bytes.len() {
            match self.bytes[at] {
                b'\\' => {
                    escaped = true;
                    at += 2;
                }
                b'`' => break,
                b'$' if self.bytes.get(at + 1) == Some(&b'{') => {
                    interpolated = true;
                    self.blank(text_from, at);
                    at = self.read_code(at + 2, true);
                    text_from = (at + 1).min(self.bytes.len());
                    at += 1;
                }
                _ => at += 1,
            }
        }
        if at >= self.bytes.len() {
            // Unclosed: what follows may be code after all.
            return start + 1;
        }
        self.blank(text_from, at);
        self.push_literal(start, start + 1, at, at + 1, interpolated, escaped);
        at + 1
    }

    fn push_literal(
        &mut self,
        start: usize,
        body: usize,
        body_end: usize,
        end: usize,
        interpolated: bool,
        escaped: bool,
    ) {
        if body < body_end {
            self.literals.push(Literal {
                value: unescape(&self.raw[body..body_end]),
                start,
                end,
                interpolated,
                escaped,
            });
        }
    }

    /// Quoted text wherever it is, for the languages not read precisely.
    fn collect_loose_literals(&mut self) {
        let mut unclosed: Vec<u8> = Vec::new();
        let mut at = 0;
        while at < self.bytes.len() {
            let quote = self.bytes[at];
            if quote == b'\\' {
                at += 2;
                continue;
            }
            if matches!(quote, b'"' | b'\'' | b'`') && !unclosed.contains(&quote) {
                let mut end = at + 1;
                while end < self.bytes.len() && self.bytes[end] != quote {
                    end += if self.bytes[end] == b'\\' { 2 } else { 1 };
                }
                if end < self.bytes.len() {
                    self.push_literal(at, at + 1, end, end + 1, false, false);
                    at = end + 1;
                    continue;
                }
                unclosed.push(quote);
            }
            at += 1;
        }
    }
}

fn unescape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(ch) = chars.next() {
        out.extend(if ch == '\\' { chars.next() } else { Some(ch) });
    }
    out
}

pub(super) fn contains_word(haystack: &str, needle: &str) -> bool {
    word_positions(haystack, needle).next().is_some()
}

/// Where `needle` appears as a whole word.
pub(super) fn word_positions<'a>(
    haystack: &'a str,
    needle: &'a str,
) -> impl Iterator<Item = usize> + 'a {
    let is_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    haystack
        .match_indices(needle)
        .map(|(at, _)| at)
        .filter(move |at| {
            !haystack[..*at].ends_with(is_word)
                && !haystack[at + needle.len()..].starts_with(is_word)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blanks_text_and_keeps_code() {
        for (exe, raw, code) in [
            ("python3", "a('x') # it's", "a(' ')       "),
            ("python3", "'''a\n\"b''' + c", "''' \n  ''' + c"),
            ("python3", "f'{a}b' + r'\\'", "f'{a} ' + r'\\'"),
            (
                "node",
                "x.replace(/'/g, ''); y('a')",
                "x.replace(/ /g, ''); y(' ')",
            ),
            ("node", "`a${f(`b`)}c` // d", "` ${f(` `)} `     "),
            ("node", "a / b; c('/')", "a / b; c(' ')"),
        ] {
            assert_eq!(Source::new(exe, raw).code, code, "{raw}");
        }
    }

    #[test]
    fn handles_text_outside_ascii() {
        let source = Source::new("python3", "p('é', \"日本\")");
        let values: Vec<&str> = source.literals.iter().map(|l| l.value.as_str()).collect();
        assert_eq!(values, ["é", "日本"]);
        assert_eq!(source.code.len(), source.raw.len());
    }
}
