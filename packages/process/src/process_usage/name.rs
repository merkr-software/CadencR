//! The name a process is shown under, from its command line.

/// Programs that run a script: the script says more than they do.
const INTERPRETERS: &[&str] = &[
    "node", "bun", "deno", "python", "ruby", "perl", "php", "sh", "bash", "zsh", "fish", "dash",
];

/// Long options that stand alone, whatever the interpreter.
const LONE_OPTIONS: &[&str] = &[
    "enable-source-maps",
    "experimental-strip-types",
    "experimental-transform-types",
    "experimental-vm-modules",
    "expose-gc",
    "hot",
    "inspect",
    "inspect-brk",
    "liftoff-only",
    "login",
    "noprofile",
    "norc",
    "openssl-legacy-provider",
    "posix",
    "smol",
    "trace-warnings",
    "watch",
];

/// `None` when the command line says nothing (it was not readable).
///
/// Only the program and a script's file name come out of it: other arguments
/// can hold a token or a connection string. A script that cannot be told from
/// an argument for sure is left out.
pub(super) fn display_name(arguments: &[String]) -> Option<String> {
    let (first, rest) = arguments.split_first()?;
    let program = program_name(first)?;
    let interpreter = program
        .trim_end_matches(|c: char| c.is_ascii_digit() || c == '.')
        // macOS runs Python from `Python.app/Contents/MacOS/Python`.
        .to_ascii_lowercase();
    if !INTERPRETERS.contains(&interpreter.as_str()) {
        return Some(program);
    }
    Some(match script_name(&interpreter, rest) {
        Some(script) => format!("{program} {script}"),
        None => program,
    })
}

fn program_name(first: &str) -> Option<String> {
    // A login shell is started as `-zsh`. A program can also replace its whole
    // command line with a title (`npm exec @scope/server <url>`): from the
    // first option, assignment or address on, it holds arguments.
    let words: Vec<&str> = first
        .trim()
        .trim_start_matches('-')
        .split_whitespace()
        .take_while(|word| {
            let is_option = word.len() > 1 && word.starts_with('-');
            !(is_option || word.contains('=') || word.contains("://"))
        })
        .collect();
    let name = if words.first()?.contains('/') {
        file_name(&words.join(" ")).to_string()
    } else {
        // A title goes on with a command (`npm start`), or with what it runs
        // (`npm run build`). The next words can be arguments.
        let named = match words.get(1) {
            Some(&("exec" | "run")) => 3,
            _ => 2,
        };
        words[..words.len().min(named)].join(" ")
    };
    (!name.is_empty()).then_some(name)
}

/// The file an interpreter runs, or the module after Python's `-m`. `None` for
/// code passed on the command line or on standard input, for an interactive
/// session, and after an option that may take the next word as its value.
fn script_name<'a>(interpreter: &str, arguments: &'a [String]) -> Option<&'a str> {
    let mut arguments = arguments
        .iter()
        .skip_while(|argument| stands_alone(interpreter, argument));
    let mut script = arguments.next()?;
    if interpreter == "python" && script == "-m" {
        script = arguments.next()?;
    }
    if script.starts_with('-') || script.contains("://") {
        return None;
    }
    Some(file_name(script)).filter(|name| !name.is_empty())
}

/// Whether `option` is known not to take the next word, nor to be code.
fn stands_alone(interpreter: &str, option: &str) -> bool {
    if let Some(long) = option.strip_prefix("--") {
        return match long.split_once('=') {
            // PHP can be given its script, or its code, that way.
            Some(_) if interpreter == "php" => false,
            Some((name, _)) => !matches!(name, "command" | "eval" | "init-command" | "print"),
            // Node, Bun and Deno: the negation of a switch.
            None => long.starts_with("no-") || LONE_OPTIONS.contains(&long),
        };
    }
    let switches = match interpreter {
        "python" => "BEIOPSbdiqsuvx",
        "bash" | "dash" | "sh" | "zsh" => "eilnuvx",
        "fish" => "il",
        "perl" | "ruby" => "w",
        _ => "",
    };
    option
        .strip_prefix('-')
        .is_some_and(|letters| !letters.is_empty() && letters.chars().all(|c| switches.contains(c)))
}

fn file_name(path: &str) -> &str {
    path.trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn name(arguments: &[&str]) -> Option<String> {
        display_name(
            &arguments
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>(),
        )
    }

    #[test]
    fn a_program_is_named_by_its_file() {
        assert_eq!(
            name(&["/Users/me/.local/bin/claude", "--print"]).as_deref(),
            Some("claude")
        );
        assert_eq!(
            name(&["/Applications/My App.app/Contents/My App", "x"]).as_deref(),
            Some("My App")
        );
        assert_eq!(
            name(&["/w/Client - Site/node_modules/.bin/esbuild"]).as_deref(),
            Some("esbuild")
        );
        assert_eq!(name(&["rustc", "--crate-name"]).as_deref(), Some("rustc"));
        assert_eq!(name(&["-zsh"]).as_deref(), Some("zsh"));
        assert_eq!(name(&[]), None);
        assert_eq!(name(&[""]), None);
    }

    #[test]
    fn an_interpreter_is_named_with_its_script() {
        assert_eq!(
            name(&[
                "/opt/node",
                "--liftoff-only",
                "/lib/bin/codegraph.js",
                "serve"
            ])
            .as_deref(),
            Some("node codegraph.js")
        );
        assert_eq!(
            name(&["python3.12", "-m", "http.server", "8000"]).as_deref(),
            Some("python3.12 http.server")
        );
        assert_eq!(
            name(&["bash", "./check.sh"]).as_deref(),
            Some("bash check.sh")
        );
    }

    #[test]
    fn options_that_stand_alone_do_not_hide_the_script() {
        for (arguments, expected) in [
            (&["bash", "-ex", "/w/build.sh", "prod"][..], "bash build.sh"),
            (&["python3", "-u", "app/main.py"], "python3 main.py"),
            (
                &["node", "--max-old-space-size=4096", "--no-warnings", "a.js"],
                "node a.js",
            ),
            (
                &["/x/Python.app/Contents/MacOS/Python", "serve.py"],
                "Python serve.py",
            ),
        ] {
            assert_eq!(name(arguments).as_deref(), Some(expected));
        }
    }

    #[test]
    fn code_and_arguments_never_reach_the_name() {
        for (arguments, expected) in [
            // Code on the command line.
            (&["/bin/zsh", "-c", "export TOKEN=secret"][..], "zsh"),
            (&["bash", "-lc", "curl secret"], "bash"),
            (&["node", "--eval=secret", "secret"], "node"),
            (&["perl", "-E", "say 1/secret"], "perl"),
            (&["php", "-r", "echo 1/secret;"], "php"),
            (&["php", "--process-code=echo 1;", "secret"], "php"),
            (&["fish", "--command", "secret"], "fish"),
            // The script comes from standard input, its arguments follow.
            (&["bash", "-s", "--", "--token", "secret"], "bash"),
            (&["python3", "-", "secret"], "python3"),
            // The next word is the option's value.
            (&["php", "-d", "key=secret", "x.php"], "php"),
            (&["node", "--import", "tsx", "src/a.ts"], "node"),
            (&["bash", "-o", "pipefail", "x.sh"], "bash"),
            (&["deno", "https://me:secret@host/x.ts"], "deno"),
            // A title in place of the command line.
            (
                &["npm exec @scope/postgres postgresql://me:secret@host/db"],
                "npm exec @scope/postgres",
            ),
            (&["npm start secret"], "npm start"),
            (&["npm run deploy secret"], "npm run deploy"),
            (&["worker --token secret"], "worker"),
            (&["worker TOKEN=secret"], "worker"),
            (
                &["/opt/My App/electron --type=renderer --key=a/secret"],
                "electron",
            ),
        ] {
            assert_eq!(name(arguments).as_deref(), Some(expected), "{arguments:?}");
        }
        assert_eq!(name(&["TOKEN=secret"]), None);
    }
}
