//! Masks what looks like a credential in text sent to a model.
//!
//! Names of variables survive, values do not: the model has to understand the
//! change, never to repeat a secret in a public description. Masking too much
//! costs a detail, too little costs a secret.

use std::borrow::Cow;
use std::sync::LazyLock;

use regex_lite::Regex;

/// The end of a name that says its value is secret, any case.
const NAME: &str = r"(?:(?:password|passwd|passphrase|secret|token|credential|api[_-]?key|(?:private|access|account|signing|encryption)[_-]?key)[a-z0-9_-]*|(?:\b|_)pass\b)";

type Rules = Vec<(Regex, &'static str)>;

/// Rules for any text. Code that reads a secret (`token = read_token()`) stays.
static RULES: LazyLock<Rules> = LazyLock::new(|| {
    compiled(&[
        (
            r"-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|\z)",
            "[private key]",
        ),
        // User info of a URL: `https://user:token@host`.
        (r#"(?i)\b([a-z][a-z0-9+.-]*://)[^/\s@'"]+@"#, "${1}***@"),
        (
            r"(?i)\b((?:proxy-)?authorization\W{1,4}(?:bearer|basic|token)\s+)(?:[a-z_-]+=['\x22]?)?[^\s'\x22]+",
            "${1}***",
        ),
        // A header given whole: `-H "Private-Token: …"`.
        (r#"(?i)(["'][\w-]*NAME:[ \t]*)[^"'\n]+"#, "${1}***"),
        // A quoted literal, with or without a type before it. A line cut
        // short has lost its closing quote.
        (
            r#"(?i)(NAME["'`]?\]?(?:\s*:[&'\w<>\[\] ]{1,40})?\s*(?::=|=>|!==?|={1,3}|:)\s*)(?:"(?:\\.|[^"\\\n]){4,}"?|'(?:\\.|[^'\\\n]){4,}'?|`(?:\\.|[^`\\\n]){4,}`?)"#,
            r#"${1}"***""#,
        ),
        // `KEY=value`, wherever it stands: a script, a command line, a query.
        (r#"(?i)(NAME=)[^\s"'`{($=>&][^\s"'`]*"#, "${1}***"),
        (
            r"(?m)^([+\- ]?\s*(?:export\s+)?[A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|_PASS)[A-Z0-9_]*=)\S+",
            "${1}***",
        ),
        // `name: value` and `name = value` on a line of their own. A digit
        // tells a value from the name of a variable or of a type.
        (
            r#"(?im)^([+\- ]?[ \t]*(?:[-*#][ \t]*)?["']?[\w.-]*NAME["']?[ \t]*[:=][ \t]*)[^\s(){}<>,;"'`]*[0-9][^\s(){}<>,;"'`]*[ \t]*$"#,
            "${1}***",
        ),
        // Well-known token shapes.
        (
            r"\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|ATATT[A-Za-z0-9_=-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|sk-[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,})",
            "***",
        ),
    ])
});

/// Further rules for settings files, where a value needs no quotes and is
/// never code: all of it goes, whatever it looks like.
static SETTINGS_RULES: LazyLock<Rules> = LazyLock::new(|| {
    compiled(&[
        (
            r#"(?im)^([+\- ]?[ \t]*(?:[-*#;][ \t]*)*["']?[\w./-]*NAME["']?[ \t]*(?:=>|[:=])[ \t]*)\S.*$"#,
            "${1}***",
        ),
        // A container's variables: `- name: DB_PASSWORD`, then its `value:`.
        (
            r#"(?im)^([+\- ]?[ \t]*(?:-[ \t]*)?name:[ \t]*["']?[\w.-]*NAME["']?[ \t]*\n[+\- ]?[ \t]*value:[ \t]*)\S.*$"#,
            "${1}***",
        ),
        // Terraform: `variable "db_password" { default = "…" }`.
        (
            r#"(?i)(NAME["'][ \t]*\{[^{}]*?\bdefault[ \t]*=[ \t]*)\S.*"#,
            "${1}***",
        ),
        // `<password>…</password>`, `<string name="api_key">…</string>` and
        // `<add key="ApiKey" value="…"/>`.
        (r"(?i)(<[^<>\n]*NAME[^<>]*>)[^<\n]+", "${1}***"),
        (
            r#"(?i)(NAME["'][^<>\n]*?\bvalue[ \t]*=[ \t]*["'])[^"'\n]+"#,
            "${1}***",
        ),
    ])
});

/// `password: |`, whose value is the indented lines that follow.
static BLOCK_VALUE: LazyLock<Regex> = LazyLock::new(|| {
    let opening =
        r#"(?i)^[+\- ]?[ \t]*(?:-[ \t]+)?["']?[\w./-]*NAME["']?:[ \t]*[|>][0-9+-]*[ \t]*$"#;
    Regex::new(&opening.replace("NAME", NAME)).expect("valid redaction pattern")
});

fn compiled(rules: &[(&str, &'static str)]) -> Rules {
    rules
        .iter()
        .map(|(pattern, mask)| {
            let pattern = pattern.replace("NAME", NAME);
            (
                Regex::new(&pattern).expect("valid redaction pattern"),
                *mask,
            )
        })
        .collect()
}

pub fn redact(text: &str) -> String {
    masked(text, &RULES)
}

/// [`redact`], for the content of a settings file.
pub fn redact_settings(text: &str) -> String {
    masked(&without_block_values(&redact(text)), &SETTINGS_RULES)
}

fn without_block_values(text: &str) -> String {
    let mut kept = String::with_capacity(text.len());
    // Indentation of the name whose value is being left out.
    let mut name_indent = None;
    for line in text.lines() {
        let content = line.strip_prefix(['+', '-', ' ']).unwrap_or(line);
        let indent = content.len() - content.trim_start().len();
        if name_indent.is_some_and(|name| content.trim().is_empty() || indent > name) {
            continue;
        }
        name_indent = BLOCK_VALUE.is_match(line).then_some(indent);
        kept.push_str(line);
        kept.push('\n');
    }
    if !text.ends_with('\n') {
        kept.pop();
    }
    kept
}

fn masked(text: &str, rules: &Rules) -> String {
    let mut masked = Cow::Borrowed(text);
    for (pattern, mask) in rules {
        if pattern.is_match(&masked) {
            masked = Cow::Owned(pattern.replace_all(&masked, *mask).into_owned());
        }
    }
    masked.into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_that_look_secret_are_masked() {
        let cases = [
            ("+STRIPE_SECRET=abc123", "+STRIPE_SECRET=***"),
            ("+  \"apiKey\": \"q1w2e3r4t5\",", "+  \"apiKey\": \"***\","),
            ("url = https://me:pw@host/x", "url = https://***@host/x"),
            ("glpat-abcdefghij0123456789", "***"),
            (
                "-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----\nrest",
                "[private key]\nrest",
            ),
            (
                "+const password = 'my secret phrase';",
                "+const password = \"***\";",
            ),
            (
                "+const API_TOKEN: &str = \"hunter2\";",
                "+const API_TOKEN: &str = \"***\";",
            ),
            ("+if password == \"hunter2\" {", "+if password == \"***\" {"),
            // The line was too long to show whole.
            ("+token: \"abcdefgh…", "+token: \"***\""),
            ("+mysql --password=letmein db", "+mysql --password=*** db"),
            ("+password=letmein", "+password=***"),
            ("+password: hunter2", "+password: ***"),
            ("+DB_PASS=hunter2", "+DB_PASS=***"),
            ("+  pass: \"hunter2\",", "+  pass: \"***\","),
            (
                "+os.environ[\"SECRET_KEY\"] = \"abcd\"",
                "+os.environ[\"SECRET_KEY\"] = \"***\"",
            ),
            (
                "+curl -H \"PRIVATE-TOKEN: abcd efgh\" x",
                "+curl -H \"PRIVATE-TOKEN: ***\" x",
            ),
            (
                "+Authorization: Token token=\"abcdef\"",
                "+Authorization: Token ***\"",
            ),
            (
                "+aws_secret_access_key = wJalrXUtnFEMI0K7MDENG",
                "+aws_secret_access_key = ***",
            ),
        ];
        for (text, expected) in cases {
            assert_eq!(redact(text), expected);
        }
    }

    #[test]
    fn a_settings_file_keeps_no_value_of_a_secret_name() {
        let cases = [
            ("+  POSTGRES_PASSWORD: letmein", "+  POSTGRES_PASSWORD: ***"),
            (
                "+spring.datasource.password = a b(c",
                "+spring.datasource.password = ***",
            ),
            ("+; token = abc,def", "+; token = ***"),
            (
                "+  - name: DB_PASSWORD\n+    value: letmein",
                "+  - name: DB_PASSWORD\n+    value: ***",
            ),
            ("+<password>letmein</password>", "+<password>***</password>"),
            (
                "+<add key=\"ApiKey\" value=\"abc\"/>",
                "+<add key=\"ApiKey\" value=\"***\"/>",
            ),
            (
                "+<string name=\"google_api_key\">abcd</string>",
                "+<string name=\"google_api_key\">***</string>",
            ),
            (
                "+  password: |\n+    letmein\n+\n+    again\n+  replicas: 3",
                "+  password: ***\n+  replicas: 3",
            ),
            (
                "+variable \"db_password\" {\n+  type = string\n+  default = \"abc\"\n+}",
                "+variable \"db_password\" {\n+  type = string\n+  default = ***\n+}",
            ),
            ("+  replicas: 3", "+  replicas: 3"),
            ("+  password:\n+    min: 12", "+  password:\n+    min: 12"),
        ];
        for (text, expected) in cases {
            assert_eq!(redact_settings(text), expected);
        }
    }

    #[test]
    fn code_about_tokens_is_left_readable() {
        for text in [
            "+let token = read_token(path)?;",
            "+fn password_field() -> Field {",
            "+const TOKENS: usize = 12;",
            "+  token: string;",
            "+    token: token.clone(),",
            "+  maxTokens: 4096,",
            "+if token == expected {",
            "+<Field password={value} />",
            "+self.token = token",
            "+let bypass = \"always\";",
            "+passed = \"3 tests\"",
        ] {
            assert_eq!(redact(text), text);
        }
    }
}
