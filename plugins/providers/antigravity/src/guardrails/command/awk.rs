//! awk programs: the commands they start and the files they write.

use super::super::paths::{evaluate_write_target, resolve_target, EvalVerdict};
use super::super::scripts::Source;
use super::super::shell::Segment;
use super::code::{is_opaque_file, stdin_texts};
use super::{EvalFrame, ShellEvaluator};

#[derive(Default)]
struct AwkInput<'a> {
    programs: Vec<&'a str>,
    files: Vec<&'a str>,
    /// `gawk -i inplace` rewrites its operands.
    in_place: bool,
    operands: &'a [String],
}

fn awk_input(args: &[String]) -> AwkInput<'_> {
    let mut out = AwkInput::default();
    let mut idx = 0;
    while let Some(arg) = args.get(idx) {
        let next = args.get(idx + 1).map(String::as_str);
        idx += 1;
        match arg.as_str() {
            "--" => break,
            "-F" | "-v" | "--assign" | "--field-separator" => idx += 1,
            "-f" | "--file" | "-e" | "--source" | "-i" | "--include" => {
                match arg.trim_start_matches('-') {
                    "f" | "file" => out.files.extend(next),
                    "e" | "source" => out.programs.extend(next),
                    _ if next == Some("inplace") => out.in_place = true,
                    _ => out.files.extend(next),
                }
                idx += 1;
            }
            _ if !arg.starts_with('-') || arg == "-" => {
                idx -= 1;
                break;
            }
            _ => {
                let attached = arg
                    .strip_prefix("-f")
                    .or_else(|| arg.strip_prefix("--file="));
                out.files.extend(attached);
                out.programs.extend(arg.strip_prefix("--source="));
            }
        }
    }
    let mut rest = args.get(idx..).unwrap_or(&[]);
    if out.files.is_empty() && out.programs.is_empty() {
        if let Some((program, operands)) = rest.split_first() {
            out.programs.push(program);
            rest = operands;
        }
    }
    out.operands = rest;
    out
}

impl ShellEvaluator<'_> {
    pub(super) fn evaluate_awk(
        &self,
        args: &[String],
        segment: Option<&Segment>,
        frame: EvalFrame<'_>,
    ) -> EvalVerdict {
        let mut input = awk_input(args);
        let mut ask_user = false;
        for file in &input.files {
            if matches!(*file, "-" | "/dev/stdin") {
                let before = input.programs.len();
                input.programs.extend(stdin_texts(segment));
                ask_user |= input.programs.len() == before;
            } else {
                ask_user |= is_opaque_file(file, self, frame);
            }
        }
        let expansions = segment.map_or(&[][..], |seg| seg.expansions.as_slice());
        for program in &input.programs {
            // `awk "$PROGRAM"`.
            ask_user |= expansions.iter().any(|text| text == program.trim());
            if let Some(denied) = self
                .evaluate_awk_program(program, frame)
                .fold(&mut ask_user)
            {
                return denied;
            }
        }
        if input.in_place {
            for file in input.operands {
                if let Some(denied) = self.evaluate_awk_output(file, frame).fold(&mut ask_user) {
                    return denied;
                }
            }
        }
        EvalVerdict::from_ask(ask_user)
    }

    fn evaluate_awk_program(&self, program: &str, frame: EvalFrame<'_>) -> EvalVerdict {
        let code = without_text(program);
        let compact: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        // `@name(...)` calls a function named by a variable.
        let mut ask_user = compact.contains('@');
        let pipes = compact.replace("||", "").contains('|');
        if pipes || compact.contains("system(") {
            if let Some(denied) = self.deny_spawned(&Source::new("awk", program), frame) {
                return denied;
            }
            ask_user = true;
        }
        for (start, target_end) in redirections(&code) {
            let target = program[start..target_end].trim();
            let file = target
                .strip_prefix('"')
                .and_then(|rest| rest.strip_suffix('"'))
                .filter(|file| !file.contains(['"', '\\']));
            let Some(file) = file else {
                ask_user = true;
                continue;
            };
            if let Some(denied) = self.evaluate_awk_output(file, frame).fold(&mut ask_user) {
                return denied;
            }
        }
        EvalVerdict::from_ask(ask_user)
    }

    fn evaluate_awk_output(&self, file: &str, frame: EvalFrame<'_>) -> EvalVerdict {
        let resolved = resolve_target(file, frame.cwd, self.ctx.env);
        evaluate_write_target(&resolved, file, true, self.access, self.ctx)
    }
}

/// `program` with its strings, regular expressions and comments blanked.
fn without_text(program: &str) -> String {
    let mut out = String::with_capacity(program.len());
    let mut closing: Option<char> = None;
    let mut escaped = false;
    let mut previous = '{';
    for ch in program.chars() {
        let blank = |out: &mut String| out.extend(std::iter::repeat_n(' ', ch.len_utf8()));
        if let Some(end) = closing {
            if ch == end && !escaped {
                closing = None;
                out.push(ch);
                previous = 'x';
            } else {
                blank(&mut out);
            }
            escaped = ch == '\\' && !escaped;
            if ch == '\n' {
                closing = None;
            }
            continue;
        }
        let opens_regex = ch == '/' && "{(,;!~&|\n}".contains(previous);
        if ch == '"' || ch == '#' || opens_regex {
            closing = Some(if ch == '#' { '\n' } else { ch });
            escaped = false;
        }
        if ch.is_ascii() {
            out.push(ch);
        } else {
            blank(&mut out);
        }
        if !ch.is_whitespace() || ch == '\n' {
            previous = ch;
        }
    }
    out
}

/// Ranges of the targets of `print > target`, outside parentheses.
fn redirections(code: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut depth = 0usize;
    let mut prints = false;
    let bytes = code.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            b'(' | b'[' => depth += 1,
            b')' | b']' => depth = depth.saturating_sub(1),
            b';' | b'\n' | b'{' | b'}' => prints = false,
            b'p' if code[at..].starts_with("print") => prints = true,
            b'>' if prints && depth == 0 => {
                let start = at + 1 + usize::from(bytes.get(at + 1) == Some(&b'>'));
                let end = code[start..]
                    .find([';', '\n', '}'])
                    .map_or(code.len(), |length| start + length);
                out.push((start, end));
                at = end;
                continue;
            }
            _ => {}
        }
        at += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_redirections_outside_text_and_comparisons() {
        for (program, expected) in [
            ("{ print \"a;b\" > \"/etc/x\" }", vec!["\"/etc/x\""]),
            ("{ print $1 >> f }", vec!["f"]),
            ("{ print ($1 > 2) }", vec![]),
            ("$1 > 2 { print }", vec![]),
            ("/a>b/ { print \">\" }", vec![]),
        ] {
            let code = without_text(program);
            let found: Vec<&str> = redirections(&code)
                .into_iter()
                .map(|(start, end)| program[start..end].trim())
                .collect();
            assert_eq!(found, expected, "{program}");
        }
    }

    #[test]
    fn finds_the_program_after_options() {
        let args = |raw: &str| -> Vec<String> { raw.split(' ').map(str::to_owned).collect() };
        for (raw, programs, files) in [
            ("-F: -v a=1 P f", vec!["P"], vec![]),
            ("P -f", vec!["P"], vec![]),
            ("-f x.awk f", vec![], vec!["x.awk"]),
            ("--assign x=1 P", vec!["P"], vec![]),
        ] {
            let args = args(raw);
            let input = awk_input(&args);
            assert_eq!(input.programs, programs, "{raw}");
            assert_eq!(input.files, files, "{raw}");
        }
    }
}
