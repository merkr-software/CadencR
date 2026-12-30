//! Files named to a model without their content.

/// Files that exist to hold a secret, judged by name.
pub fn is_sensitive(path: &str) -> bool {
    const EXTENSIONS: [&str; 11] = [
        "pem", "key", "p12", "pfx", "jks", "keystore", "kdbx", "ppk", "asc", "gpg", "tfvars",
    ];
    const NAMES: [&str; 12] = [
        ".netrc",
        ".npmrc",
        ".pypirc",
        ".htpasswd",
        ".pgpass",
        ".git-credentials",
        "credentials",
        "credentials.json",
        "secrets.json",
        "secrets.yml",
        "secrets.yaml",
        "master.key",
    ];
    let path = path.to_ascii_lowercase();
    let name = path.rsplit('/').next().unwrap_or(&path);
    let environment =
        name == ".env" || name == ".envrc" || name.starts_with(".env.") || name.ends_with(".env");
    // `.env.example` documents the variables: that is its purpose.
    let documented = ["example", "sample", "template", "dist"]
        .iter()
        .any(|suffix| name.ends_with(&format!(".{suffix}")));
    (environment && !documented)
        // Terraform writes every value it knows there, its backups included.
        || name.contains(".tfstate")
        || NAMES.contains(&name)
        || ["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"]
            .iter()
            .any(|key| name.starts_with(key))
        || name
            .rsplit_once('.')
            .is_some_and(|(_, extension)| EXTENSIONS.contains(&extension))
}

/// Files of names and values, where a secret needs no quotes to be one.
pub fn is_settings(path: &str) -> bool {
    const EXTENSIONS: [&str; 20] = [
        "yml",
        "yaml",
        "properties",
        "ini",
        "conf",
        "config",
        "cfg",
        "cnf",
        "toml",
        "tf",
        "hcl",
        "json",
        "jsonc",
        "json5",
        "xml",
        "env",
        "example",
        "sample",
        "template",
        "dist",
    ];
    path.rsplit_once('.').is_some_and(|(_, extension)| {
        EXTENSIONS
            .iter()
            .any(|known| extension.eq_ignore_ascii_case(known))
    })
}

/// Files a tool writes: large, and saying nothing the rest does not.
pub fn is_generated(path: &str) -> bool {
    const LOCKFILES: [&str; 12] = [
        "package-lock.json",
        "pnpm-lock.yaml",
        "yarn.lock",
        "bun.lock",
        "cargo.lock",
        "composer.lock",
        "gemfile.lock",
        "poetry.lock",
        "uv.lock",
        "pipfile.lock",
        "go.sum",
        "podfile.lock",
    ];
    let path = path.to_ascii_lowercase();
    let name = path.rsplit('/').next().unwrap_or(&path);
    LOCKFILES.contains(&name)
        || [".min.js", ".min.css", ".map", ".snap", ".svg"]
            .iter()
            .any(|suffix| name.ends_with(suffix))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_made_for_secrets_are_recognised() {
        for path in [
            ".env",
            "api/.env.production",
            "deploy/prod.env",
            "certs/server.PEM",
            "home/.ssh/id_ed25519.pub",
            "config/credentials.json",
            "infra/prod.tfvars",
            "infra/terraform.tfstate.backup",
            ".envrc",
        ] {
            assert!(is_sensitive(path), "{path}");
        }
        for path in [
            ".env.example",
            "src/environment.rs",
            "docs/keys.md",
            "monkey.ts",
        ] {
            assert!(!is_sensitive(path), "{path}");
        }
    }

    #[test]
    fn what_tools_write_is_recognised() {
        assert!(is_generated("web/pnpm-lock.yaml"));
        assert!(is_generated("dist/app.min.js"));
        assert!(!is_generated("src/lock.rs"));
    }
}
