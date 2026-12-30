//! Shell variables whose value the text of the script gives away.
//!
//! `S=/tmp/w; rm -rf "$S/a"` is judged with `/tmp/w`. A variable counts as
//! known only when the script names it once outside `$NAME`, in an assignment
//! that always runs before what follows: nothing else can then change it.

use std::collections::BTreeMap;
use std::rc::Rc;

pub(crate) type Variables = Rc<BTreeMap<String, String>>;

const MAX_VARIABLES: usize = 32;

/// Stands for the path `$(mktemp)` prints: a new name in the temp directory.
const MKTEMP_PATH: &str = "/tmp/mktemp.d";

/// Commands that set variables this scan cannot name.
const DYNAMIC_SETTERS: &[&str] = &[
    "eval",
    "source",
    "let",
    "mapfile",
    "readarray",
    "getopts",
    "declare",
    "typeset",
    "local",
    "IFS",
    "printf -v",
];

/// Variables the path rules expand themselves.
const EXPANDED_LATER: &[&str] = &["$HOME", "${HOME}", "$TMPDIR", "${TMPDIR}"];

#[derive(Default)]
pub(super) struct Scope {
    known: Variables,
    /// Known only until the end of the current `&&` chain.
    in_chain: Vec<String>,
    /// Open `{` groups, and open `if`, `for`, `while`, `case` blocks.
    groups: usize,
    blocks: usize,
    /// Assignments looked at: each one scans the whole script.
    examined: usize,
    dynamic: Option<bool>,
}

impl Scope {
    pub(super) fn inheriting(outer: &Variables, input: &str) -> Self {
        let mut known = Rc::clone(outer);
        if known.keys().any(|name| bare_uses(input, name) > 0) {
            Rc::make_mut(&mut known).retain(|name, _| bare_uses(input, name) == 0);
        }
        Self {
            known,
            ..Self::default()
        }
    }

    pub(super) fn known(&self) -> Variables {
        Rc::clone(&self.known)
    }

    pub(super) fn track_keyword(&mut self, word: &str) {
        match word {
            "{" => self.groups += 1,
            "}" => self.groups = self.groups.saturating_sub(1),
            "if" | "while" | "until" | "for" | "case" | "select" => self.blocks += 1,
            "fi" | "done" | "esac" => self.blocks = self.blocks.saturating_sub(1),
            _ => {}
        }
    }
    pub(super) fn knowing(known: Variables) -> Self {
        Self {
            known,
            ..Self::default()
        }
    }

    pub(super) fn is_empty(&self) -> bool {
        self.known.is_empty()
    }

    pub(super) fn value(&self, name: &str) -> Option<&String> {
        self.known.get(name)
    }

    /// Outside any group or block, so what is read here always runs.
    pub(super) fn always_runs(&self) -> bool {
        self.groups + self.blocks == 0
    }

    /// Forget what only held in the `&&` chain that ends.
    pub(super) fn end_chain(&mut self) {
        if self.in_chain.is_empty() {
            return;
        }
        let known = Rc::make_mut(&mut self.known);
        for name in self.in_chain.drain(..) {
            known.remove(&name);
        }
    }

    /// Keep the value the script `input` gives to `name`, if nothing else in
    /// it can change the variable.
    pub(super) fn learn(&mut self, input: &str, name: String, value: &str, in_chain: bool) {
        self.examined += 1;
        if self.examined > MAX_VARIABLES {
            return;
        }
        let dynamic = *self
            .dynamic
            .get_or_insert_with(|| sets_unnamed_variables(input));
        let Some(value) = literal_value(value) else {
            return;
        };
        if dynamic || bare_uses(input, &name) != 1 {
            return;
        }
        if in_chain {
            self.in_chain.push(name.clone());
        }
        Rc::make_mut(&mut self.known).insert(name, value);
    }
}

fn literal_value(value: &str) -> Option<String> {
    if is_mktemp(value) {
        return Some(MKTEMP_PATH.to_owned());
    }
    let plain = EXPANDED_LATER
        .iter()
        .fold(value.to_owned(), |text, known| text.replace(known, ""));
    let literal = !value.is_empty() && !plain.contains(['$', '`', '*', '?', '[', '{', '\\', '\n']);
    literal.then(|| value.to_owned())
}

/// `$(mktemp)`, `$(mktemp -d)`, `$(mktemp -t name)`.
fn is_mktemp(value: &str) -> bool {
    let Some(command) = value.strip_prefix("$(").and_then(|v| v.strip_suffix(')')) else {
        return false;
    };
    let mut words = command.split_whitespace();
    words.next() == Some("mktemp")
        && words.all(|word| {
            word.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
                && !word.contains("..")
                && !word.starts_with("-p")
                && !word.starts_with("--")
        })
}

/// Occurrences of `name` that are not `$name` or `${name...}` reads.
fn bare_uses(input: &str, name: &str) -> usize {
    let is_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    input
        .match_indices(name)
        .filter(|(at, _)| {
            let before = &input[..*at];
            let after = &input[at + name.len()..];
            if before.ends_with(is_word) || after.starts_with(is_word) {
                return false;
            }
            let assigns_default = after.starts_with(":=") || after.starts_with('=');
            let reads = before.ends_with('$') || (before.ends_with("${") && !assigns_default);
            !reads
        })
        .count()
}

/// Whether the script can set variables without naming them: `eval`, a
/// sourced file, `read "$name"`.
fn sets_unnamed_variables(input: &str) -> bool {
    if DYNAMIC_SETTERS.iter().any(|word| has_word(input, word)) {
        return true;
    }
    let names_dynamically = ["read", "unset", "export", "readonly"]
        .iter()
        .any(|setter| {
            input.match_indices(setter).any(|(at, _)| {
                input[at + setter.len()..]
                    .trim_start_matches([' ', '\t', '"', '\'', '-', 'r', 's'])
                    .starts_with('$')
            })
        });
    names_dynamically || sources_with_dot(input)
}

fn has_word(input: &str, word: &str) -> bool {
    input.match_indices(word).any(|(at, _)| {
        let is_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
        !input[..at].ends_with(is_word) && !input[at + word.len()..].starts_with(is_word)
    })
}

/// `. file` where a command is expected, unlike the `.` of `find . -name x`.
fn sources_with_dot(input: &str) -> bool {
    input.match_indices('.').any(|(at, _)| {
        if !input[at + 1..].starts_with([' ', '\t']) {
            return false;
        }
        let before = input[..at].trim_end_matches([' ', '\t']);
        before.is_empty()
            || before.ends_with([';', '&', '|', '(', '{', '\n'])
            || ["then", "do", "else"]
                .iter()
                .any(|keyword| before.ends_with(keyword))
    })
}
