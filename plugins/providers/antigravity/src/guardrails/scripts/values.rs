//! The path an expression of inline code stands for, when the code says it:
//! literals, variables assigned once, and the usual path helpers.

mod helpers;
mod join;

use std::cell::Cell;

use self::join::{join, parent};
use super::source::{word_positions, Language, Literal, Source};

const MAX_DEPTH: usize = 8;

/// Code read to follow the variables of one script.
const MAX_READ_BYTES: usize = 32 * 1024 * 1024;

/// Longest expression, or line, that is followed.
const MAX_EXPRESSION_BYTES: usize = 4_096;

/// Code that can rebind a variable without naming it in an assignment.
const DYNAMIC_BINDINGS: &[&str] = &["globals", "locals", "vars", "setattr", "exec", "eval"];

pub(super) type Range = (usize, usize);

pub(super) struct Values<'a> {
    source: &'a Source<'a>,
    arguments: &'a [String],
    rebinds: bool,
    read_bytes: Cell<usize>,
}

impl<'a> Values<'a> {
    pub(super) fn new(source: &'a Source<'a>, arguments: &'a [String]) -> Self {
        let rebinds = DYNAMIC_BINDINGS
            .iter()
            .any(|name| word_positions(&source.code, name).next().is_some());
        Self {
            source,
            arguments,
            rebinds,
            read_bytes: Cell::new(0),
        }
    }

    pub(super) fn path(&self, range: Range) -> Option<String> {
        if !self.source.is_precise() {
            return self.literal(self.trim(range)).map(|l| l.value.clone());
        }
        self.evaluate(range, 0)
    }

    /// Take `bytes` from what may be read, unless none is left.
    fn may_read(&self, bytes: usize) -> bool {
        let read = self.read_bytes.get().saturating_add(bytes);
        self.read_bytes.set(read);
        read <= MAX_READ_BYTES
    }

    fn evaluate(&self, range: Range, depth: usize) -> Option<String> {
        let (start, end) = self.trim(range);
        if depth > MAX_DEPTH
            || start >= end
            || end - start > MAX_EXPRESSION_BYTES
            || !self.may_read(end - start)
        {
            return None;
        }
        let code = &self.source.code[start..end];
        if let Some(literal) = self.literal((start, end)) {
            return self.literal_value(literal, depth);
        }
        if code.starts_with('(') && self.source.closing(start + 1) == end - 1 {
            return self.evaluate((start + 1, end - 1), depth + 1);
        }
        if let Some((at, operator)) = self.last_operator((start, end)) {
            let left = self.evaluate((start, at), depth + 1)?;
            let right = self.evaluate((at + 1, end), depth + 1)?;
            return Some(if operator == b'+' {
                format!("{left}{right}")
            } else {
                join(&left, &right)
            });
        }
        if code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'$'))
        {
            return self.evaluate(self.binding(code)?, depth + 1);
        }
        if let Some(receiver) = code.strip_suffix(".parent") {
            return self
                .evaluate((start, start + receiver.len()), depth + 1)
                .map(|path| parent(&path));
        }
        self.helper((start, end), depth)
    }

    fn literal(&self, (start, end): Range) -> Option<&Literal> {
        let literals = &self.source.literals;
        let at = literals.binary_search_by_key(&start, |l| l.start).ok()?;
        (literals[at].end == end).then(|| &literals[at])
    }

    fn literal_value(&self, literal: &Literal, depth: usize) -> Option<String> {
        if literal.escaped {
            return None;
        }
        if !literal.interpolated {
            return Some(literal.value.clone());
        }
        let opener = if self.source.language == Language::Python {
            "{"
        } else {
            "${"
        };
        let mut out = String::new();
        let mut rest = literal.value.as_str();
        while let Some((text, after)) = rest.split_once(opener) {
            let (name, tail) = after.split_once('}')?;
            let is_name =
                !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
            out.push_str(text);
            out.push_str(&self.evaluate(self.binding(name).filter(|_| is_name)?, depth + 1)?);
            rest = tail;
        }
        out.push_str(rest);
        Some(out)
    }

    /// Ranges of the arguments between two parentheses.
    pub(super) fn arguments_in(&self, (start, end): Range) -> Vec<Range> {
        let mut out = Vec::new();
        let mut depth = 0usize;
        let mut from = start;
        for at in start..end {
            match self.source.code.as_bytes()[at] {
                b'(' | b'[' | b'{' => depth += 1,
                b')' | b']' | b'}' => depth = depth.saturating_sub(1),
                b',' if depth == 0 => {
                    out.push((from, at));
                    from = at + 1;
                }
                _ => {}
            }
        }
        out.push((from, end));
        out.retain(|range| {
            let (from, to) = self.trim(*range);
            from < to
        });
        out
    }

    /// Last `+`, or else last `/` in Python, outside brackets and strings.
    fn last_operator(&self, (start, end): Range) -> Option<(usize, u8)> {
        let bytes = self.source.code.as_bytes();
        let mut depth = 0usize;
        let mut slash = None;
        for at in (start..end).rev() {
            match bytes[at] {
                b')' | b']' | b'}' => depth += 1,
                b'(' | b'[' | b'{' => depth = depth.saturating_sub(1),
                b'+' if depth == 0 => return Some((at, b'+')),
                b'/' if depth == 0
                    && slash.is_none()
                    && self.source.language == Language::Python =>
                {
                    slash = Some((at, b'/'));
                }
                _ => {}
            }
        }
        slash
    }

    /// Right-hand side of the only assignment of `name`.
    fn binding(&self, name: &str) -> Option<Range> {
        if self.rebinds || name.is_empty() || !self.may_read(self.source.code.len()) {
            return None;
        }
        let code = &self.source.code;
        let mut found = None;
        for at in word_positions(code, name) {
            let before = &code[..at];
            let line_start = before.rfind(['\n', ';']).map_or(0, |i| i + 1);
            if at - line_start > MAX_EXPRESSION_BYTES {
                return None;
            }
            let lead = before[line_start..].trim();
            let after = code[at + name.len()..].trim_start_matches([' ', '\t']);
            if lead.ends_with('.') {
                continue;
            }
            if is_assignment(after) {
                if found.is_some() || !matches!(lead, "" | "const" | "let" | "var" | "{") {
                    return None;
                }
                let value = code.len() - after.len() + 1;
                found = Some((value, self.statement_end(value)));
            } else if rebinds_name(lead, after, line_rest(code, at)) {
                return None;
            }
        }
        found
    }

    fn statement_end(&self, start: usize) -> usize {
        let mut depth = 0usize;
        for (at, byte) in self.source.code.bytes().enumerate().skip(start) {
            match byte {
                b'(' | b'[' | b'{' => depth += 1,
                b')' | b']' | b'}' if depth == 0 => return at,
                b')' | b']' | b'}' => depth -= 1,
                b';' | b'\n' if depth == 0 => return at,
                b',' if depth == 0 && self.source.language == Language::JavaScript => return at,
                _ => {}
            }
        }
        self.source.code.len()
    }

    /// Everything `range` may be made of: itself, then what its variables are
    /// assigned or iterate over.
    pub(super) fn origins(&self, range: Range) -> Vec<Range> {
        let mut out = vec![range];
        let mut next = 0;
        while next < out.len() && out.len() < 16 {
            let (start, end) = out[next];
            next += 1;
            if end - start > MAX_EXPRESSION_BYTES {
                continue;
            }
            let names: Vec<&str> = self.source.code[start..end]
                .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                .filter(|word| word.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_'))
                .collect();
            for name in names {
                for assigned in self.assigned(name) {
                    if !out.contains(&assigned) {
                        out.push(assigned);
                    }
                }
            }
        }
        out
    }

    fn assigned(&self, name: &str) -> Vec<Range> {
        let code = &self.source.code;
        if !self.may_read(code.len()) {
            return Vec::new();
        }
        word_positions(code, name)
            .filter_map(|at| {
                let after = code[at + name.len()..].trim_start_matches([' ', '\t']);
                let skipped = if is_assignment(after) {
                    1
                } else if after.starts_with("in ") || after.starts_with("of ") {
                    3
                } else {
                    return None;
                };
                let value = code.len() - after.len() + skipped;
                Some((value, self.statement_end(value)))
            })
            .take(4)
            .collect()
    }

    fn trim(&self, (start, end): Range) -> Range {
        let text = &self.source.code[start..end];
        let from = start + (text.len() - text.trim_start().len());
        (from, from.max(start + text.trim_end().len()))
    }
}

fn is_assignment(after: &str) -> bool {
    after.starts_with('=') && !after.starts_with("==") && !after.starts_with("=>")
}

fn line_rest(code: &str, at: usize) -> &str {
    let rest = &code[at..];
    rest.split(['\n', ';']).next().unwrap_or(rest)
}

/// Whether a mention gives `name` another value than its assignment.
fn rebinds_name(lead: &str, after: &str, line: &str) -> bool {
    let augmented = after.split_once('=').is_some_and(|(operator, _)| {
        !operator.is_empty()
            && operator.len() <= 3
            && operator.bytes().all(|b| b"+-*/%&|^:?<>@".contains(&b))
            && !matches!(operator, "<" | ">")
    });
    let declares = lead
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|word| {
            matches!(
                word,
                "for"
                    | "as"
                    | "def"
                    | "lambda"
                    | "global"
                    | "nonlocal"
                    | "function"
                    | "class"
                    | "import"
                    | "catch"
            )
        });
    let in_tuple = after.starts_with(',')
        && line
            .split_once('=')
            .is_some_and(|(targets, _)| !targets.contains(['(', '[', '{']))
        && !lead.contains(['(', '[', '{', '=']);
    let ends_tuple = lead.ends_with(',') && is_assignment(after);
    augmented
        || declares
        || in_tuple
        || ends_tuple
        || after.starts_with("++")
        || after.starts_with("--")
        || after.starts_with("=>")
        || line.contains("=>") && (lead.ends_with(['(', ',']) && after.starts_with([',', ')']))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn value(exe: &str, code: &str) -> Option<String> {
        let source = Source::new(exe, code);
        let arguments = ["first".to_owned()];
        let start = source.code.rfind("use(").unwrap() + 4;
        let end = source.closing(start);
        Values::new(&source, &arguments).path((start, end))
    }

    #[test]
    fn follows_paths_through_the_code() {
        for (exe, code, expected) in [
            ("python3", "use('a')", "a"),
            ("python3", "p = 'a/b'\nuse(p)", "a/b"),
            ("python3", "p='a'; q=Path(p) / 'b'; use(q)", "a/b"),
            ("python3", "p='a'\nuse(f'{p}/b.txt')", "a/b.txt"),
            ("python3", "use(os.path.join('/a', 'b', '/c'))", "/c"),
            ("python3", "use(os.path.expanduser('~/a'))", "~/a"),
            ("python3", "use(Path.home() / '.ssh')", "~/.ssh"),
            ("python3", "use(os.environ['HOME'] + '/x')", "~/x"),
            ("python3", "use(sys.argv[1])", "first"),
            ("python3", "d = tempfile.mkdtemp()\nuse(d)", "/tmp/mktemp.d"),
            ("node", "const p = 'a', q = 1; use(p)", "a"),
            ("node", "const p = 'a'; use(`${p}/b`)", "a/b"),
            ("node", "use(path.join(os.homedir(), 'x', '..'))", "~/x/.."),
        ] {
            assert_eq!(value(exe, code).as_deref(), Some(expected), "{code}");
        }
    }

    #[test]
    fn gives_up_on_values_that_may_change() {
        for (exe, code) in [
            ("python3", "use(p)"),
            ("python3", "p='a'\np='/etc'\nuse(p)"),
            ("python3", "p='a'\np+='/../..'\nuse(p)"),
            ("python3", "p='a'\nfor p in x: use(p)"),
            ("python3", "p='a'\ndef f(p): use(p)"),
            ("python3", "p='a'\nwith x as p: use(p)"),
            ("python3", "p='a'\np, q = x\nuse(p)"),
            ("python3", "p='a'\nq, p = x\nuse(p)"),
            ("python3", "p='a'\nglobals()['p']='/etc'\nuse(p)"),
            ("python3", "use('\\x2fetc')"),
            ("python3", "use('a' % b)"),
            ("python3", "use(os.environ['X'])"),
            ("python3", "use('a' if b else 'c')"),
            ("node", "let p = 'a'; p = b; use(p)"),
            ("node", "const p = 'a'; x.map((p) => use(p))"),
            ("node", "const p = 'a'; x.map(p => use(p))"),
        ] {
            assert_eq!(value(exe, code), None, "{code}");
        }
    }
}
