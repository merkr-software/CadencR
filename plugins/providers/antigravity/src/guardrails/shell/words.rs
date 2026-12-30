//! What a word or a stray parenthesis means where the lexer meets it: argument,
//! redirect target, `case` pattern or function name.

use super::{braces, is_env_assignment, tokens, ChainOp, Parser, PendingHereDoc, RedirectKind};

impl Parser<'_> {
    /// Outside a group, `)` only ends a `case` pattern: drop the pattern, which
    /// is no command. Anywhere else the line was not understood.
    pub(super) fn consume_stray_close_paren(&mut self) {
        self.pos += 1;
        if self.case_depth == 0 {
            self.complete = false;
        } else {
            self.drop_case_pattern();
        }
        self.finish_pipeline(ChainOp::Seq);
    }

    fn drop_case_pattern(&mut self) {
        let opens_case = |words: &[String]| words.len() >= 3 && words.iter().any(|w| w == "case");
        if opens_case(&self.cur_words) {
            return;
        }
        self.cur_words.clear();
        let kept = self
            .cur_segments
            .iter()
            .rposition(|seg| opens_case(&seg.words))
            .map_or(0, |idx| idx + 1);
        for dropped in self.cur_segments.drain(kept..) {
            self.cur_embedded.extend(dropped.embedded_scripts);
        }
    }

    /// `name()` defines a function: forget the name, so the body that follows
    /// is read as commands.
    pub(super) fn consume_function_parens(&mut self) -> bool {
        let rest = &self.input[self.pos..];
        let inner = rest.trim_start_matches([' ', '\t']);
        if self.cur_words.is_empty() || !inner.starts_with(')') {
            return false;
        }
        self.pos += rest.len() - inner.len() + 1;
        self.expects_keyword = true;
        if let Some(name) = self.cur_words.pop() {
            self.define_function(name);
        }
        if self.cur_words.last().is_some_and(|w| w == "function") {
            self.cur_words.pop();
        }
        true
    }

    fn define_function(&mut self, name: String) {
        self.first_function.get_or_insert(self.pipelines.len());
        let body: String = self.input[self.pos..]
            .chars()
            .take_while(|c| *c != '}')
            .filter(|c| !c.is_whitespace())
            .take(4096)
            .collect();
        self.fork_bomb |= body.contains(&format!("{name}|{name}&"));
        self.functions.push(name);
    }

    /// `name=(a b)` lists words: only the substitutions inside it run.
    pub(super) fn consume_array_parens(&mut self) -> bool {
        let opens_array = self.pos >= 2
            && self.bytes[self.pos - 2] == b'='
            && self.pending_redirect.is_none()
            && self
                .cur_words
                .last()
                .is_some_and(|word| word.ends_with('=') && is_env_assignment(word));
        if opens_array {
            let items = self.read_balanced_parens();
            let inner = self.extract_unquoted_heredoc_subs(&items);
            self.cur_embedded.extend(inner);
        }
        opens_array
    }

    /// `((i++))` and `for ((;;))` run nothing but the substitutions inside.
    pub(super) fn consume_arithmetic(&mut self) -> bool {
        let rest = &self.input[self.pos..];
        let is_loop = self.cur_words.last().is_some_and(|word| word == "for");
        let Some(end) = rest.strip_prefix('(').and_then(|text| text.find("))")) else {
            return false;
        };
        let text = &rest[1..=end];
        let computes = if is_loop {
            text.split(';').all(tokens::only_computes)
        } else {
            self.expects_keyword && tokens::only_computes(text)
        };
        // A closing parenthesis inside means the first `))` may not be the end.
        if !computes || text.contains(['(', ')', '`']) {
            return false;
        }
        self.pos += end + 3;
        self.push_word("((".to_owned(), true);
        true
    }

    /// Operators of `[[ a && b < c ]]`, which separate no command.
    pub(super) fn consume_test_operator(&mut self) -> bool {
        if !self.in_test {
            return false;
        }
        let length = match (self.peek(0), self.peek(1)) {
            (Some(b'&'), Some(b'&')) | (Some(b'|'), Some(b'|')) => 2,
            (Some(b'<' | b'>'), Some(b'(')) => return false,
            (Some(b'<' | b'>' | b'(' | b')' | b'|' | b'\n'), _) => 1,
            _ => return false,
        };
        self.pos += length;
        true
    }

    /// Whether the `(` at the current position directly follows a word.
    pub(super) fn is_glued_to_a_word(&self) -> bool {
        !self.cur_words.is_empty()
            && self.pos > 0
            && !matches!(
                self.bytes[self.pos - 1],
                b' ' | b'\t' | b'\r' | b'\n' | b';' | b'|' | b'&' | b'>' | b'<' | b'(' | b')'
            )
    }

    pub(super) fn consume_word(&mut self) {
        let (marked, was_quoted) = self.read_word();
        if marked.is_empty() && !was_quoted {
            return;
        }
        let is_heredoc = matches!(
            self.pending_redirect,
            Some(RedirectKind::HereDoc { .. } | RedirectKind::HereString)
        );
        if is_heredoc || !marked.contains(braces::OPEN) {
            self.push_word(braces::literal(&marked), was_quoted);
            return;
        }
        let Some(words) = braces::expand(&marked) else {
            self.complete = false;
            self.push_word(braces::literal(&marked), was_quoted);
            return;
        };
        let redirect = self.pending_redirect;
        // The shell drops the empty words of an expansion.
        for word in words.into_iter().filter(|w| !w.is_empty()) {
            self.pending_redirect = redirect;
            self.push_word(word, was_quoted);
        }
    }

    pub(super) fn push_word(&mut self, word: String, was_quoted: bool) {
        if let Some(kind) = self.pending_redirect.take() {
            return self.push_redirect_target(kind, word, was_quoted);
        }
        if !was_quoted {
            if names_descriptor(&word) && self.peek(1) != Some(b'(') {
                match self.peek(0) {
                    Some(b'>') => return self.consume_write_redirect(),
                    Some(b'<') => return self.consume_read_redirect(),
                    _ => {}
                }
            }
            self.track_syntax(&word);
        }
        self.expects_keyword &= !was_quoted
            && matches!(
                word.as_str(),
                "!" | "{" | "time" | "if" | "then" | "else" | "elif" | "do" | "while" | "until"
            );
        self.cur_words.push(word);
    }

    fn push_redirect_target(&mut self, kind: RedirectKind, word: String, was_quoted: bool) {
        if let RedirectKind::HereString = kind {
            return self.cur_herestrings.push(word);
        }
        if word.is_empty() {
            return;
        }
        match kind {
            RedirectKind::HereString => {}
            RedirectKind::Write => self.cur_writes.push(word),
            RedirectKind::Read => self.cur_reads.push(word),
            RedirectKind::WriteOrFd => {
                let is_fd = word == "-" || word.bytes().all(|b| b.is_ascii_digit());
                self.cur_writes.extend((!is_fd).then_some(word));
            }
            RedirectKind::ReadOrFd => {
                let is_fd = word.bytes().all(|b| b.is_ascii_digit() || b == b'-');
                self.cur_reads.extend((!is_fd).then_some(word));
            }
            RedirectKind::HereDoc { strip_tabs } => {
                self.pending_heredocs.push(PendingHereDoc {
                    delimiter: word,
                    strip_tabs,
                    quoted: was_quoted,
                    pipeline_idx: self.pipelines.len(),
                    segment_idx: self.cur_segments.len(),
                });
            }
        }
    }

    /// Follow the keywords that open and close blocks, tests and groups.
    fn track_syntax(&mut self, word: &str) {
        if word == "{" {
            self.open_named_body();
        }
        if self.expects_keyword {
            self.scope.track_keyword(word);
        }
        match word {
            "case" if self.expects_keyword => self.case_depth += 1,
            "esac" if self.expects_keyword => self.case_depth = self.case_depth.saturating_sub(1),
            "[[" if self.expects_keyword => self.in_test = true,
            "]]" => self.in_test = false,
            // `if true { ... }`: zsh opens a group there.
            "{" if !self.expects_keyword => self.complete = false,
            _ => {}
        }
    }

    /// `function name {` and `coproc name {`: the only braces that open a
    /// group after a name.
    fn open_named_body(&mut self) {
        let [.., keyword, name] = self.cur_words.as_slice() else {
            return;
        };
        let is_function = keyword == "function";
        if !is_function && keyword != "coproc" {
            return;
        }
        let name = name.clone();
        self.cur_words.truncate(self.cur_words.len() - 2);
        if is_function {
            self.define_function(name);
        }
        self.expects_keyword = true;
    }
}

/// The `2` of `2>file` and the `{fd}` of `{fd}>file`.
fn names_descriptor(word: &str) -> bool {
    let name = word
        .strip_prefix('{')
        .and_then(|rest| rest.strip_suffix('}'));
    match name {
        Some(name) => {
            !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        }
        None => !word.is_empty() && word.bytes().all(|b| b.is_ascii_digit()),
    }
}
