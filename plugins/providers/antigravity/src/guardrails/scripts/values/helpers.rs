//! The functions of Python and JavaScript that build paths.

use super::join::{join, parent};
use super::{Range, Values};

/// Words of the usual ways to name the home directory.
const HOME_EXPRESSIONS: &[&str] = &[
    "path.home()",
    "pathlib.path.home()",
    "os.homedir()",
    "homedir()",
    "process.env.home",
    "os.environ.get()",
    "os.environ[]",
    "os.getenv()",
];

const TEMP_DIRECTORIES: &[&str] = &[
    "tempfile.gettempdir()",
    "gettempdir()",
    "os.tmpdir()",
    "tmpdir()",
];

const NEW_TEMP_PATHS: &[&str] = &["tempfile.mkdtemp", "mkdtemp", "tempfile.mktemp"];

impl Values<'_> {
    /// `os.path.join(a, b)`, `Path(a)`, `os.homedir()`...
    pub(super) fn helper(&self, (start, end): Range, depth: usize) -> Option<String> {
        let text: String = self.source.lower[start..end]
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();
        let quoted = |name: &str| {
            text.replace(['"', '\''], "") == name
                && (!name.starts_with("os.environ") && name != "os.getenv()"
                    || self
                        .source
                        .literals_in(start, end)
                        .iter()
                        .all(|l| l.value == "HOME"))
        };
        if HOME_EXPRESSIONS.iter().any(|name| quoted(name)) || text.ends_with(").homedir()") {
            return Some("~".to_owned());
        }
        if TEMP_DIRECTORIES.contains(&text.as_str()) {
            return Some("/tmp".to_owned());
        }
        if let Some(index) = text
            .strip_prefix("sys.argv[")
            .and_then(|rest| rest.strip_suffix(']'))
        {
            let index: usize = index.parse().ok()?;
            return self.arguments.get(index.checked_sub(1)?).cloned();
        }
        let open = self.source.code[start..end].find('(')? + start;
        if self.source.closing(open + 1) != end - 1 {
            return None;
        }
        let callee = self.source.lower[start..open].trim();
        let arguments = self.arguments_in((open + 1, end - 1));
        if NEW_TEMP_PATHS.contains(&callee) {
            return arguments.is_empty().then(|| "/tmp/mktemp.d".to_owned());
        }
        if arguments.is_empty() {
            return matches!(callee, "os.getcwd" | "process.cwd" | "path.cwd")
                .then(|| ".".to_owned());
        }
        let mut parts = Vec::with_capacity(arguments.len());
        for argument in &arguments {
            parts.push(self.evaluate(*argument, depth + 1)?);
        }
        match (callee, parts.as_slice()) {
            (
                "str" | "os.fspath" | "os.path.expanduser" | "os.path.abspath" | "os.path.realpath"
                | "os.path.normpath" | "path.normalize",
                [only],
            ) => Some(only.clone()),
            ("os.path.dirname" | "path.dirname", [only]) => Some(parent(only)),
            ("fs.mkdtempsync" | "mkdtempsync", [prefix]) => Some(format!("{prefix}x")),
            ("path" | "pathlib.path" | "os.path.join" | "path.resolve" | "resolve", _) => {
                parts.into_iter().reduce(|base, part| join(&base, &part))
            }
            ("path.join" | "join", _) => parts
                .into_iter()
                .reduce(|base, part| join(&base, part.trim_start_matches('/'))),
            _ => None,
        }
    }
}
