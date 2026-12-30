//! Short and long options of a command, with their values.

/// How a command's short and long options are read.
pub(super) struct Options {
    /// Short flags that take a value, attached or in the next argument.
    pub(super) short_values: &'static [u8],
    /// Long flags that take a value and matter to the caller.
    pub(super) long_values: &'static [&'static str],
}

/// An option with its value, when it takes one.
pub(super) struct Parsed<'a> {
    pub(super) options: Vec<(&'a str, Option<&'a str>)>,
    pub(super) operands: Vec<&'a str>,
}

impl<'a> Parsed<'a> {
    pub(super) fn values(&self, names: &[&str]) -> Vec<&'a str> {
        self.options
            .iter()
            .filter(|(name, _)| names.contains(name))
            .filter_map(|(_, value)| *value)
            .filter(|value| *value != "-")
            .collect()
    }

    pub(super) fn has(&self, names: &[&str]) -> bool {
        self.options.iter().any(|(name, _)| names.contains(name))
    }
}

pub(super) fn parse<'a>(args: &'a [String], spec: &Options) -> Parsed<'a> {
    let mut out = Parsed {
        options: Vec::new(),
        operands: Vec::new(),
    };
    let mut idx = 0;
    while let Some(arg) = args.get(idx) {
        idx += 1;
        if arg == "--" {
            out.operands.extend(args[idx..].iter().map(String::as_str));
            break;
        }
        if let Some(long) = arg.strip_prefix("--") {
            let (name, value) = match long.split_once('=') {
                Some((name, value)) => (name, Some(value)),
                None => (long, None),
            };
            // GNU tools accept any unambiguous beginning of a long option.
            let full = spec
                .long_values
                .iter()
                .find(|known| **known == name)
                .or_else(|| {
                    spec.long_values
                        .iter()
                        .find(|known| name.len() >= 3 && known.starts_with(name))
                });
            match (full, value) {
                (Some(full), None) => {
                    out.options.push((full, args.get(idx).map(String::as_str)));
                    idx += 1;
                }
                (Some(full), value) => out.options.push((full, value)),
                (None, value) => out.options.push((name, value)),
            }
            continue;
        }
        if !arg.starts_with('-') || arg.len() < 2 {
            out.operands.push(arg);
            continue;
        }
        for (pos, flag) in arg.char_indices().skip(1) {
            let end = pos + flag.len_utf8();
            let name = &arg[pos..end];
            if !flag.is_ascii() || !spec.short_values.contains(&(flag as u8)) {
                out.options.push((name, None));
                continue;
            }
            let attached = &arg[end..];
            if attached.is_empty() {
                out.options.push((name, args.get(idx).map(String::as_str)));
                idx += 1;
            } else {
                out.options.push((name, Some(attached)));
            }
            break;
        }
    }
    out
}
