//! Calls of Python and JavaScript code that change files, with the
//! expression that names each target.

mod table;

use self::table::{Shape, AMBIGUOUS, FILE_MODULES, JAVASCRIPT, PYTHON};
use super::source::{word_positions, Language, Source};
use super::values::{Range, Values};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Effect {
    Delete,
    Write,
}

#[derive(Debug, Default)]
pub(super) struct FileChanges {
    pub(super) targets: Vec<(Effect, Range)>,
    /// A function that changes files is used in a way this scan cannot follow.
    pub(super) unknown: bool,
}

/// Functions of a module, unlike `Path` methods of the same name.
const PATH_FIRST_MODULES: &[&str] = &["os", "shutil"];

const MAX_CALLS: usize = 256;

/// Longest expression read before a method name.
const MAX_RECEIVER_BYTES: usize = 2_048;

pub(super) fn file_changes(source: &Source<'_>, values: &Values<'_>) -> FileChanges {
    let table = match source.language {
        Language::Python => PYTHON,
        _ => JAVASCRIPT,
    };
    let mut out = FileChanges::default();
    let mut seen = 0;
    for (name, shape) in table {
        for at in word_positions(&source.lower, name) {
            seen += 1;
            if seen > MAX_CALLS {
                out.unknown = true;
                return out;
            }
            let mention = Mention::new(source, at, name);
            out.unknown |= mention.called && mention.has_unread_receiver();
            if mention.called {
                mention.add_targets(*shape, values, &mut out);
            } else if mention.may_be_an_alias(source) {
                out.unknown = true;
            }
        }
        // `fs["rmSync"](...)`.
        out.unknown |= source.literals.iter().any(|literal| {
            literal.value.eq_ignore_ascii_case(name)
                && source.code[..literal.start].trim_end().ends_with('[')
                && source.code[literal.end..]
                    .trim_start()
                    .strip_prefix(']')
                    .is_some_and(|rest| rest.trim_start().starts_with('('))
        });
    }
    // `fileinput.input(file, inplace=True)`.
    out.unknown |= word_positions(&source.lower, "inplace").next().is_some()
        && source.lower.contains("fileinput");
    if source.language == Language::JavaScript {
        out.add_bun_writes(source, values);
    }
    out
}

impl FileChanges {
    fn add_bun_writes(&mut self, source: &Source<'_>, values: &Values<'_>) {
        for (at, marker) in source.lower.match_indices("bun.write(") {
            let start = at + marker.len();
            let arguments = values.arguments_in((start, source.closing(start)));
            self.add(Effect::Write, arguments.first().copied());
        }
    }

    fn add(&mut self, effect: Effect, target: Option<Range>) {
        match target {
            Some(range) => self.targets.push((effect, range)),
            None => self.unknown = true,
        }
    }
}

struct Mention<'a> {
    source: &'a Source<'a>,
    name: &'a str,
    at: usize,
    called: bool,
    /// Start of the arguments.
    open: usize,
    /// The object the method is called on.
    receiver: Option<Range>,
}

impl<'a> Mention<'a> {
    fn new(source: &'a Source<'a>, at: usize, name: &'a str) -> Self {
        let end = at + name.len();
        let rest = &source.code[end..];
        let gap = rest.len() - rest.trim_start_matches([' ', '\t']).len();
        let called = rest[gap..].starts_with('(')
            && !line_before(source, at).ends_with("def ")
            && !line_before(source, at).ends_with("function ");
        Self {
            source,
            name,
            at,
            called,
            open: end + gap + 1,
            receiver: receiver(source, at),
        }
    }

    /// A method of an expression this scan did not follow.
    fn has_unread_receiver(&self) -> bool {
        self.receiver.is_none() && self.source.code[..self.at].trim_end().ends_with('.')
    }

    fn receiver_text(&self) -> &str {
        self.receiver
            .map_or("", |(start, end)| self.source.lower[start..end].trim())
    }

    fn is_on_file_module(&self) -> bool {
        let receiver = self.receiver_text();
        let last = receiver.rsplit('.').next().unwrap_or(receiver);
        FILE_MODULES.contains(&last) || receiver.starts_with("require(")
    }

    /// `from os import remove`, `const { rm } = require("fs")`.
    fn is_imported(&self) -> bool {
        word_positions(&self.source.lower, self.name).any(|at| {
            let line = line_around(self.source, at);
            line.contains("import") || line.contains("require(")
        })
    }

    fn may_be_an_alias(&self, source: &Source<'_>) -> bool {
        let line = line_around(source, self.at);
        let after = source.code[self.at + self.name.len()..].trim_start();
        // The module, not its class.
        if self.name == "zipfile" && after.starts_with('.') {
            return false;
        }
        if AMBIGUOUS.contains(&self.name) && !self.is_on_file_module() {
            return line.trim_start().starts_with("from ") && after.starts_with("as ");
        }
        if line.contains("import") || line.contains("require(") {
            return after.starts_with("as ") || (after.starts_with(':') && line.contains('{'));
        }
        // A definition, a keyword argument or a property of the same name.
        !(after.starts_with(['=', ':', '(']) && !after.starts_with("==")
            || line_before(source, self.at).ends_with("def "))
    }

    fn add_targets(&self, shape: Shape, values: &Values<'_>, out: &mut FileChanges) {
        let arguments = values.arguments_in((self.open, self.source.closing(self.open)));
        if !self.changes_files(shape, &arguments) {
            return;
        }
        let first = arguments.first().copied();
        let second = arguments.get(1).copied();
        // The path is the object of the method, or its first argument.
        let (own, other) = if self.takes_path_first() {
            (first, second)
        } else {
            (self.receiver, first)
        };
        match shape {
            Shape::Delete => out.add(Effect::Delete, first),
            Shape::Write => out.add(Effect::Write, first),
            Shape::Move => {
                out.add(Effect::Delete, first);
                out.add(Effect::Write, second);
            }
            Shape::Second => out.add(Effect::Write, second),
            Shape::DeleteSelf => out.add(Effect::Delete, own),
            Shape::WriteSelf => out.add(Effect::Write, own),
            Shape::MoveSelf => {
                out.add(Effect::Delete, own);
                out.add(Effect::Write, other);
            }
            Shape::Open => self.add_open(&arguments, out),
            Shape::Export => out.targets.extend(self.exported(&arguments)),
            Shape::Extract => out.targets.extend(self.extracted(&arguments)),
        }
    }

    /// Whether a name that other objects share is the one of a file here.
    fn changes_files(&self, shape: Shape, arguments: &[Range]) -> bool {
        !AMBIGUOUS.contains(&self.name)
            || self.is_on_file_module()
            || (self.receiver.is_none() && (self.name == "open" || self.is_imported()))
            || self.is_path_method(shape, arguments)
    }

    fn takes_path_first(&self) -> bool {
        self.receiver.is_none()
            || PATH_FIRST_MODULES
                .iter()
                .any(|module| self.receiver_text().ends_with(module))
    }

    /// The file a library saves to or opens, unless it only reads.
    fn exported(&self, arguments: &[Range]) -> Option<(Effect, Range)> {
        let only_reads = arguments
            .iter()
            .take(2)
            .any(|range| self.text(Some(*range)).contains("readonly:true"));
        let target = arguments.first().copied()?;
        (!only_reads && !self.is_keyword(target)).then_some((Effect::Write, target))
    }

    /// The directory an archive is unpacked to.
    fn extracted(&self, arguments: &[Range]) -> Option<(Effect, Range)> {
        let (start, end) = *arguments.get(usize::from(self.name == "extract"))?;
        let skipped = self.source.code[start..end]
            .find("path=")
            .map_or(0, |found| found + 5);
        Some((Effect::Write, (start + skipped, end)))
    }

    /// The methods that `Path` shares with other objects.
    fn is_path_method(&self, shape: Shape, arguments: &[Range]) -> bool {
        let only = match arguments {
            [only] => *only,
            _ => return self.name == "touch" && self.receiver.is_some(),
        };
        if self.receiver.is_none() || self.is_keyword(only) {
            return false;
        }
        match shape {
            Shape::MoveSelf => true,
            Shape::Open => self.source.language == Language::Python && self.is_write_mode(only),
            Shape::Export => self.name != "connect" && self.source.language == Language::Python,
            _ => false,
        }
    }

    fn add_open(&self, arguments: &[Range], out: &mut FileChanges) {
        let is_path_method = self.name == "open" && self.receiver.is_some() && {
            !self.is_on_file_module() && self.source.language == Language::Python
        };
        let modes = if is_path_method {
            arguments
        } else {
            arguments.get(1..).unwrap_or_default()
        };
        let mode = modes.iter().copied().find(|range| {
            let text = self.text(Some(*range));
            text.starts_with("mode=") || !self.is_keyword(*range)
        });
        if mode.is_some_and(|range| self.is_write_mode(range)) {
            let target = if is_path_method {
                self.receiver
            } else {
                arguments.first().copied()
            };
            out.add(Effect::Write, target);
        }
    }

    /// Anything but a literal that only reads.
    fn is_write_mode(&self, (start, end): Range) -> bool {
        let text = self.text(Some((start, end)));
        if text.contains("o_") {
            return ["o_wronly", "o_rdwr", "o_creat", "o_trunc", "o_append"]
                .iter()
                .any(|flag| text.contains(flag));
        }
        match self.source.literals_in(start, end) {
            [mode] => mode.value.contains(['w', 'a', 'x', '+']) && !mode.value.contains('.'),
            _ => !text.starts_with(|c: char| c.is_ascii_digit()) && !text.contains("=>"),
        }
    }

    fn is_keyword(&self, range: Range) -> bool {
        let text = self.text(Some(range));
        text.split_once('=').is_some_and(|(key, value)| {
            !value.starts_with('=')
                && !key.is_empty()
                && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        })
    }

    fn text(&self, range: Option<Range>) -> String {
        let (start, end) = range.unwrap_or_default();
        self.source.lower[start..end]
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect()
    }
}

/// The expression before `.name(`: names, attributes and balanced brackets.
fn receiver(source: &Source<'_>, at: usize) -> Option<Range> {
    let bytes = source.code.as_bytes();
    let dot = source.code[..at].trim_end().len().checked_sub(1)?;
    if bytes[dot] != b'.' {
        return None;
    }
    let mut start = dot;
    let mut depth = 0usize;
    while start > 0 {
        if dot - start > MAX_RECEIVER_BYTES {
            return None;
        }
        match bytes[start - 1] {
            b')' | b']' | b'}' => depth += 1,
            b'(' | b'[' | b'{' if depth == 0 => break,
            b'(' | b'[' | b'{' => depth -= 1,
            _ if depth > 0 => {}
            byte if byte.is_ascii_alphanumeric()
                || matches!(byte, b'_' | b'.' | b'$' | b'"' | b'\'') => {}
            _ => break,
        }
        start -= 1;
    }
    (start < dot).then_some((start, dot))
}

fn line_before<'a>(source: &'a Source<'_>, at: usize) -> &'a str {
    let before = &source.lower[..at];
    &before[before.rfind(['\n', ';']).map_or(0, |i| i + 1)..]
}

fn line_around<'a>(source: &'a Source<'_>, at: usize) -> &'a str {
    let start = source.lower[..at].rfind(['\n', ';']).map_or(0, |i| i + 1);
    let end = source.lower[at..]
        .find(['\n', ';'])
        .map_or(source.lower.len(), |i| at + i);
    &source.lower[start..end]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(exe: &str, code: &str) -> Vec<(Effect, String)> {
        let source = Source::new(exe, code);
        let values = Values::new(&source, &[]);
        let changes = file_changes(&source, &values);
        let mut out: Vec<_> = changes
            .targets
            .iter()
            .map(|(effect, range)| (*effect, values.path(*range).unwrap_or_default()))
            .collect();
        if changes.unknown {
            out.push((Effect::Write, "unknown".to_owned()));
        }
        out
    }

    #[test]
    fn finds_what_code_changes() {
        use Effect::{Delete, Write};
        for (exe, code, expected) in [
            ("python3", "Path('a').unlink()", vec![(Delete, "a")]),
            (
                "python3",
                "p=Path('a')\np.write_text(x)",
                vec![(Write, "a")],
            ),
            ("python3", "Path('a').open('w')", vec![(Write, "a")]),
            (
                "python3",
                "open('a', mode='w').write(x)",
                vec![(Write, "a")],
            ),
            (
                "python3",
                "os.rename('a', 'b')",
                vec![(Delete, "a"), (Write, "b")],
            ),
            (
                "python3",
                "Path('a').rename('b')",
                vec![(Delete, "a"), (Write, "b")],
            ),
            ("python3", "shutil.copy('a', 'b')", vec![(Write, "b")]),
            ("python3", "z.extractall('a')", vec![(Write, "a")]),
            (
                "python3",
                "from os import remove\nremove('a')",
                vec![(Delete, "a")],
            ),
            ("python3", "f = shutil.rmtree", vec![(Write, "unknown")]),
            ("python3", "map(os.remove, x)", vec![(Write, "unknown")]),
            (
                "python3",
                "from shutil import rmtree as r",
                vec![(Write, "unknown")],
            ),
            ("node", "require('fs').rmSync('a')", vec![(Delete, "a")]),
            (
                "node",
                "const {rmSync}=require('fs'); rmSync('a')",
                vec![(Delete, "a")],
            ),
            (
                "node",
                "require('fs')['rmSync']('a')",
                vec![(Write, "unknown")],
            ),
            ("node", "fs.openSync('a', 'w')", vec![(Write, "a")]),
        ] {
            let expected: Vec<_> = expected
                .into_iter()
                .map(|(effect, path)| (effect, path.to_owned()))
                .collect();
            assert_eq!(found(exe, code), expected, "{code}");
        }
    }

    #[test]
    fn ignores_what_only_reads_or_computes() {
        for (exe, code) in [
            ("python3", "open('a').read()"),
            ("python3", "open('a', 'rb', encoding='utf-8')"),
            ("python3", "'a'.replace('b', 'c'); x.remove(1); y.copy()"),
            ("python3", "sys.stdout.write('os.remove()')"),
            ("python3", "df.rename(columns={'a': 'b'})"),
            ("node", "fs.readFileSync('a'); [].map(x => x.id)"),
            ("node", "fs.openSync('a', 'r')"),
        ] {
            assert_eq!(found(exe, code), Vec::new(), "{code}");
        }
    }
}
