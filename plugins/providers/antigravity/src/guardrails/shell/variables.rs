//! Reads known variables where the script uses them, and learns new ones as
//! its assignments go by.

use super::scope::Scope;
use super::{is_env_assignment, ChainOp, Parser, Segment};

impl Parser<'_> {
    /// Value of the `$NAME` or `${NAME}` at the current position, with the
    /// length of the reference.
    pub(super) fn known_variable(&self, in_double_quotes: bool) -> Option<(String, usize)> {
        let rest = &self.input[self.pos + 1..];
        let (name, length) = match rest.strip_prefix('{') {
            Some(braced) => {
                let end = braced.find('}')?;
                (&braced[..end], end + 3)
            }
            None => {
                let end = rest
                    .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                    .unwrap_or(rest.len());
                (&rest[..end], end + 1)
            }
        };
        let value = self.scope.value(name)?;
        // Unquoted, the shell splits the value into words.
        let splits = !in_double_quotes && value.contains(char::is_whitespace);
        (!splits).then(|| (value.clone(), length))
    }

    /// `text` with the variables whose value is known replaced.
    pub(super) fn expand_known_variables(&self, text: &str) -> String {
        if self.scope.is_empty() || !text.contains('$') {
            return text.to_owned();
        }
        let mut reader = Parser::new(text);
        reader.scope = Scope::knowing(self.scope.known());
        let mut out = String::with_capacity(text.len());
        while let Some(byte) = reader.peek(0) {
            if byte == b'\\' {
                reader.push_next_char(&mut out);
                reader.push_next_char(&mut out);
                continue;
            }
            match (byte == b'$')
                .then(|| reader.known_variable(true))
                .flatten()
            {
                Some((value, length)) => {
                    out.push_str(&value);
                    reader.pos += length;
                }
                None => reader.push_next_char(&mut out),
            }
        }
        out
    }

    /// Learn from the pipeline that just ended, then forget what only held in
    /// its chain.
    pub(super) fn update_variables(&mut self, next_op: ChainOp, in_background: bool) {
        let previous = self.pipelines.last().map_or(ChainOp::Seq, |p| p.next_op);
        let certain = self.scope.always_runs() && !in_background && previous != ChainOp::Or;
        if let ([segment], true) = (self.cur_segments.as_slice(), certain) {
            let assigned: Vec<(String, String)> = assigning_words(segment)
                .filter_map(|word| word.split_once('='))
                .map(|(name, value)| (name.to_owned(), value.to_owned()))
                .collect();
            for (name, value) in assigned {
                self.scope
                    .learn(self.input, name, &value, previous == ChainOp::And);
            }
        }
        if next_op != ChainOp::And {
            self.scope.end_chain();
        }
    }
}

/// `A=1 B=2` alone, or after `export`. Before a command, they only hold for it.
fn assigning_words(segment: &Segment) -> impl Iterator<Item = &String> {
    let (own, exported) = match segment.words.split_first() {
        None => (segment.assignments.as_slice(), &[][..]),
        Some((first, rest))
            if matches!(first.as_str(), "export" | "readonly")
                && rest.iter().all(|word| is_env_assignment(word)) =>
        {
            (segment.assignments.as_slice(), rest)
        }
        Some(_) => (&[][..], &[][..]),
    };
    own.iter().chain(exported)
}

#[cfg(test)]
mod tests {
    use super::super::parse_command_line;

    fn last_words(script: &str) -> Vec<String> {
        let parsed = parse_command_line(script);
        let pipeline = parsed.pipelines.last().unwrap();
        pipeline.segments.last().unwrap().words.clone()
    }

    #[test]
    fn expands_variables_the_script_sets_once() {
        for (script, expected) in [
            ("S=/tmp/w; ls \"$S/a\"", "/tmp/w/a"),
            ("cd x && S=/tmp/w && ls ${S}/a", "/tmp/w/a"),
            ("A=/tmp; B=$A/b; ls $B", "/tmp/b"),
            ("export S=/tmp/w; ls $S", "/tmp/w"),
            ("T=$(mktemp -d); ls $T/a", "/tmp/mktemp.d/a"),
            ("S=\"a b\"; ls \"$S\"", "a b"),
        ] {
            assert_eq!(last_words(script), ["ls", expected], "{script}");
        }
    }

    #[test]
    fn leaves_variables_that_may_have_another_value() {
        for script in [
            "S=/tmp/w; S=/etc; ls $S",
            "test -d x && S=/tmp/w; ls $S",
            "true || S=/tmp/w; ls $S",
            "if x; then S=/tmp/w; fi; ls $S",
            "f() { S=/tmp/w; }; ls $S",
            "function f { S=/tmp/w; }; ls $S",
            "S=/tmp/w; read S; ls $S",
            "S=/tmp/w; read \"$n\"; ls $S",
            "S=/tmp/w; . ./env; ls $S",
            "S=/tmp/w; eval \"$X\"; ls $S",
            "S=/tmp/w | cat; ls $S",
            "S=/tmp/w & ls $S",
            "S=/tmp/w true; ls $S",
            "S=/tmp/w; for S in a; do :; done; ls $S",
            "S=\"a b\"; ls $S",
            "S=$(cat x); ls $S",
            "S=/tmp/w; ls '$S'",
        ] {
            assert_eq!(last_words(script), ["ls", "$S"], "{script}");
        }
    }
}
