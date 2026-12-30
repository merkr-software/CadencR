//! `sed`: the files it rewrites in place, and the ones its script writes.

/// Arguments of `sed`, told apart.
#[derive(Default)]
pub(super) struct SedCall<'a> {
    pub(super) scripts: Vec<&'a str>,
    /// `-f`: the script comes from a file.
    script_files: Vec<&'a str>,
    pub(super) in_place: bool,
    pub(super) files: Vec<&'a str>,
}

impl<'a> SedCall<'a> {
    /// Read `--name[=value]`; returns how many more arguments it took.
    fn read_long(&mut self, long: &'a str, next: Option<&'a str>) -> usize {
        let (name, value) = match long.split_once('=') {
            Some((name, value)) => (name, Some(value)),
            None => (long, None),
        };
        let takes_next = value.is_none() && matches!(name, "expression" | "file");
        let value = value.or_else(|| next.filter(|_| takes_next));
        match name {
            "expression" => self.scripts.extend(value),
            "file" => self.script_files.extend(value),
            // GNU accepts `--in-p`.
            _ => self.in_place |= name.starts_with("in") || name == "i",
        }
        usize::from(takes_next)
    }

    /// Read `-ne <script>`; returns how many more arguments it took. After
    /// this one, `remaining` arguments are left.
    fn read_cluster(&mut self, arg: &'a str, next: Option<&'a str>, remaining: usize) -> usize {
        let Some((at, flag)) = arg
            .char_indices()
            .skip(1)
            .find(|(_, flag)| matches!(flag, 'e' | 'f' | 'i' | 'I'))
        else {
            return 0;
        };
        let attached = &arg[at + 1..];
        if matches!(flag, 'i' | 'I') {
            self.in_place = true;
            // BSD takes the backup suffix from the next argument.
            let needed = if self.scripts.is_empty() { 3 } else { 2 };
            let takes_next = attached.is_empty()
                && next.is_some_and(|word| {
                    word.is_empty() || (is_backup_suffix(word) && remaining >= needed)
                });
            return usize::from(takes_next);
        }
        let value = if attached.is_empty() {
            next
        } else {
            Some(attached)
        };
        if flag == 'e' {
            self.scripts.extend(value);
        } else {
            self.script_files.extend(value);
        }
        usize::from(attached.is_empty())
    }
}

/// The `.bak` of `sed -i .bak`, unlike a script or a path.
fn is_backup_suffix(word: &str) -> bool {
    word.starts_with('.') && !word.contains('/') && word.len() <= 16
}

pub(super) fn sed_call(args: &[String]) -> SedCall<'_> {
    let mut out = SedCall::default();
    let mut operands: Vec<&str> = Vec::new();
    let mut idx = 0;
    while let Some(arg) = args.get(idx) {
        let next = args.get(idx + 1).map(String::as_str);
        idx += 1;
        if arg == "--" {
            operands.extend(args[idx..].iter().map(String::as_str));
            break;
        }
        if let Some(long) = arg.strip_prefix("--") {
            idx += out.read_long(long, next);
        } else if arg.starts_with('-') && arg.len() > 1 {
            idx += out.read_cluster(arg, next, args.len() - idx);
        } else {
            operands.push(arg);
        }
    }
    if out.scripts.is_empty() && out.script_files.is_empty() && !operands.is_empty() {
        out.scripts.push(operands.remove(0));
    }
    out.files = operands;
    out.files.retain(|file| !file.is_empty());
    out
}

/// What a script does besides printing.
#[derive(Default)]
struct ScriptEffects<'a> {
    runs_program: bool,
    writes: Vec<&'a str>,
}

/// Files the script writes with `w`, as a command or a flag of `s`.
pub(super) fn sed_written_files<'a>(call: &SedCall<'a>) -> Vec<&'a str> {
    let mut out: Vec<&str> = call
        .scripts
        .iter()
        .flat_map(|script| script_effects(script).writes)
        .collect();
    if call.in_place {
        out.extend(&call.files);
    }
    out
}

/// GNU sed runs commands with `e`.
pub(super) fn sed_runs_program(args: &[String]) -> bool {
    let call = sed_call(args);
    call.script_files
        .iter()
        .any(|file| *file == "-" || file.starts_with("/dev/"))
        || call
            .scripts
            .iter()
            .any(|script| script_effects(script).runs_program)
}

fn script_effects(script: &str) -> ScriptEffects<'_> {
    let mut out = ScriptEffects::default();
    let mut rest = script;
    loop {
        rest = rest.trim_start_matches(|c: char| c.is_whitespace() || matches!(c, ';' | '{' | '}'));
        rest = skip_addresses(rest);
        let Some(command) = rest.chars().next() else {
            return out;
        };
        let after = &rest[command.len_utf8()..];
        let line_end = after.find('\n').unwrap_or(after.len());
        match command {
            'e' => {
                out.runs_program = true;
                rest = &after[line_end..];
            }
            'w' | 'W' => {
                out.writes.push(after[..line_end].trim());
                rest = &after[line_end..];
            }
            'a' | 'i' | 'c' => rest = after_text(after),
            // The rest of the line is a label or a file to read.
            'r' | 'R' | '#' | ':' => rest = &after[line_end..],
            's' | 'y' => {
                let Some(delimiter) = after.chars().next() else {
                    return out;
                };
                let body = &after[delimiter.len_utf8()..];
                let Some(flags) = after_delimiter(body, delimiter)
                    .and_then(|replacement| after_delimiter(replacement, delimiter))
                else {
                    return out;
                };
                let end = flags
                    .find(|c: char| !(c.is_ascii_digit() || "gpiImMe".contains(c)))
                    .unwrap_or(flags.len());
                out.runs_program |= command == 's' && flags[..end].contains('e');
                rest = &flags[end..];
                if let Some(file) = rest.strip_prefix('w').filter(|_| command == 's') {
                    let length = file.find('\n').unwrap_or(file.len());
                    out.writes.push(file[..length].trim());
                    rest = &file[length..];
                }
            }
            _ => rest = after,
        }
    }
}

/// Text goes on to the next line after a backslash.
fn after_text(text: &str) -> &str {
    let mut from = 0;
    while let Some(length) = text[from..].find('\n') {
        let end = from + length;
        if !text[from..end].ends_with('\\') {
            return &text[end..];
        }
        from = end + 1;
    }
    ""
}

/// `1,20`, `$`, `/start/,/end/`, `\%path%`, then `!`.
fn skip_addresses(mut rest: &str) -> &str {
    loop {
        rest = rest.trim_start_matches(|c: char| {
            c.is_ascii_digit() || c.is_whitespace() || matches!(c, ',' | '$' | '!' | '~' | '+')
        });
        let delimiter = match rest.strip_prefix('\\') {
            Some(custom) => custom.chars().next(),
            None => rest.starts_with('/').then_some('/'),
        };
        let Some(delimiter) = delimiter else {
            return rest;
        };
        let body = &rest[usize::from(rest.starts_with('\\')) + delimiter.len_utf8()..];
        match after_delimiter(body, delimiter) {
            Some(after) => rest = after.trim_start_matches(['I', 'M']),
            None => return "",
        }
    }
}

/// Text after the next `delimiter` that is neither escaped nor in brackets.
fn after_delimiter(text: &str, delimiter: char) -> Option<&str> {
    let mut escaped = false;
    for (at, ch) in text.char_indices() {
        if escaped {
            escaped = false;
        } else if ch == '\\' {
            escaped = true;
        } else if ch == delimiter {
            return Some(&text[at + ch.len_utf8()..]);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(raw: &[&str]) -> Vec<String> {
        raw.iter().map(|arg| (*arg).to_owned()).collect()
    }

    #[test]
    fn finds_the_files_written() {
        for (raw, expected) in [
            (vec!["-i", "s/a/b/", "f"], vec!["f"]),
            (vec!["-i", "", "s/a/b/", "f"], vec!["f"]),
            (vec!["-i", ".bak", "s/a/b/", "f"], vec!["f"]),
            (vec!["-I", "", "s/a/b/", "f"], vec!["f"]),
            (vec!["--in-pl", "s/a/b/", "f"], vec!["f"]),
            (vec!["-i.bak", "-e", "s/a/b/", "f", "g"], vec!["f", "g"]),
            (vec!["-n", "/a/w out", "f"], vec!["out"]),
            (vec!["s/a/b/gw out", "f"], vec!["out"]),
            (vec!["s#/x#/w y#", "f"], vec![]),
            (vec!["-n", "1,20p", "f"], vec![]),
        ] {
            let args = args(&raw);
            assert_eq!(sed_written_files(&sed_call(&args)), expected, "{raw:?}");
        }
    }

    #[test]
    fn finds_the_programs_run() {
        for script in ["1e id", "s/a/b/e", "/a/e id", "s/a/b/;e", "\\%x%e id"] {
            assert!(sed_runs_program(&args(&[script])), "{script}");
        }
        for script in [
            "s/a/we/g",
            "/start/,/end/p",
            "/end/d",
            "a\\\nexit",
            "s|e|w|",
        ] {
            assert!(!sed_runs_program(&args(&[script])), "{script}");
        }
    }
}
