//! File changes of the languages whose calls are not read one by one.

use super::source::{contains_word, Source};

/// `s/a/b/g; tr/a/b/`: Perl that only rewrites the text it reads.
pub(in super::super) fn only_substitutes(exe: &str, code: &str) -> bool {
    if exe != "perl" || code.trim().is_empty() {
        return false;
    }
    code.split_inclusive('\n')
        .all(|line| substitutes(line.trim()))
}

fn substitutes(mut rest: &str) -> bool {
    loop {
        rest = rest.trim_start_matches([';', ' ']);
        if rest.is_empty() {
            return true;
        }
        let Some(body) = ["s", "tr", "y"].iter().find_map(|op| rest.strip_prefix(op)) else {
            return false;
        };
        let Some(delimiter @ ('/' | '|' | '#' | '!' | ',')) = body.chars().next() else {
            return false;
        };
        let Some((pattern, after)) = until(&body[1..], delimiter) else {
            return false;
        };
        let Some((replacement, after)) = until(after, delimiter) else {
            return false;
        };
        // `@{[ ... ]}` and `(?{ ... })` run code inside the text.
        if [pattern, replacement]
            .iter()
            .any(|text| text.contains(['@', '`']) || text.contains("?{") || text.contains("${"))
        {
            return false;
        }
        rest = after.trim_start_matches(['g', 'i', 'm', 's', 'x', 'r']);
        if !rest.is_empty() && !rest.starts_with([';', ' ']) {
            return false;
        }
    }
}

fn until(text: &str, delimiter: char) -> Option<(&str, &str)> {
    let mut escaped = false;
    let at = text.char_indices().find_map(|(at, ch)| {
        let ends = ch == delimiter && !escaped;
        escaped = ch == '\\' && !escaped;
        ends.then_some(at)
    })?;
    Some((&text[..at], &text[at + delimiter.len_utf8()..]))
}

/// File changes of a language whose calls are not read.
pub(super) fn may_change_files(source: &Source<'_>, exe: &str) -> bool {
    const WORDS: &[&str] = &[
        "write",
        "writelines",
        "unlink",
        "rename",
        "rmdir",
        "rmtree",
        "remove",
        "delete",
        "truncate",
        "symlink",
        "chmod",
        "chown",
        "copy",
        "move",
        "touch",
        "mkdir",
    ];
    let words: &[&str] = match exe {
        "perl" => &[
            "remove_tree",
            "sysopen",
            "io::file",
            "path::tiny",
            "write_file",
            "spew",
        ],
        "ruby" => &[
            "rm",
            "rm_f",
            "rm_r",
            "rm_rf",
            "remove_dir",
            "remove_entry",
            "mv",
            "cp",
            "cp_r",
            "ln_s",
            "install",
            "open",
            "new",
        ],
        "php" => &["fopen", "file_put_contents", "ftruncate"],
        "lua" | "luajit" => &["open"],
        "Rscript" | "R" => &["file", "sink", "writelines", "save", "saverds"],
        "julia" => &["rm", "mv", "cp", "open"],
        "elixir" => &["rm", "rm_rf", "cp", "write!", "rm!", "rm_rf!"],
        "osascript" => &["empty"],
        _ => &[],
    };
    let lower = &source.lower;
    WORDS
        .iter()
        .chain(words)
        .any(|word| contains_word(lower, word))
        // `s/a/$x/ee` runs what the text holds.
        || (exe == "perl" && ["/ee", "}ee", "|ee", "/gee"].iter().any(|flags| source.raw.contains(flags)))
        // `open(F, ">x")`, `open(F, q(>x))`.
        || (exe == "perl"
            && ["\">", "'>", "(>", "{>", "'+<", "\"+<"]
                .iter()
                .any(|mode| source.raw.contains(mode)))
}
