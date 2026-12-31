//! The visual and interactive fences of a reply, with their body as the
//! desktop's markdown renderer reads it: a widget's answer names its widget by
//! a hash of that text.

use crate::markdown_fences::OpenFence;

/// A fence the transcript draws instead of showing as code.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum FenceKind {
    Drawing,
    Widget,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Fence {
    pub kind: FenceKind,
    pub source: String,
}

/// The closed `cadencr-ui` and `cadencr-html` fences of `markdown`, in order.
/// One still open is being written, or was cut: it is not an object yet. A
/// fence shown inside another code block is an example, not an object.
pub(super) fn drawn_fences(markdown: &str) -> Vec<Fence> {
    let mut fences = Vec::new();
    let mut open: Option<(OpenFence<'_>, Vec<&str>)> = None;
    for line in markdown.lines() {
        open = open.filter(|(fence, _)| !fence.left_by(line));
        let Some((fence, body)) = open.as_mut() else {
            open = OpenFence::opened_by(line).map(|fence| (fence, Vec::new()));
            continue;
        };
        if !fence.closed_by(line) {
            body.push(fence.body_line(line));
            continue;
        }
        if let Some(kind) = kind_of(fence.language()) {
            fences.push(Fence {
                kind,
                source: body.join("\n"),
            });
        }
        open = None;
    }
    fences
}

fn kind_of(language: &str) -> Option<FenceKind> {
    match language {
        "cadencr-ui" => Some(FenceKind::Widget),
        "cadencr-html" => Some(FenceKind::Drawing),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fence(kind: FenceKind, source: &str) -> Fence {
        Fence {
            kind,
            source: source.into(),
        }
    }

    #[test]
    fn reads_each_drawn_fence_and_leaves_the_other_code() {
        let reply = "Pick:\n```cadencr-ui\n{\n  \"root\": \"a\"\n}\n```\n```json\n{}\n```\n\
                     ~~~~cadencr-html\n<p>```</p>\n~~~~\nDone.";
        assert_eq!(
            drawn_fences(reply),
            [
                fence(FenceKind::Widget, "{\n  \"root\": \"a\"\n}"),
                fence(FenceKind::Drawing, "<p>```</p>"),
            ]
        );
    }

    #[test]
    fn a_fence_in_a_list_or_a_quote_reads_as_the_chat_draws_it() {
        for reply in [
            "- here:\n  ```cadencr-ui\n  {\n    \"a\": 1\n  }\n  ```",
            "- ```cadencr-ui\n  {\n    \"a\": 1\n  }\n  ```\n\n```json\n{}\n```",
            "> ```cadencr-ui\n> {\n>   \"a\": 1\n> }\n> ```",
        ] {
            assert_eq!(
                drawn_fences(reply),
                [fence(FenceKind::Widget, "{\n  \"a\": 1\n}")],
                "{reply}"
            );
        }
    }

    #[test]
    fn a_fence_left_open_in_a_quote_hides_nothing_after_it() {
        assert_eq!(
            drawn_fences("> ```sh\n> ls\n\n```cadencr-ui\n{}\n```"),
            [fence(FenceKind::Widget, "{}")]
        );
    }

    #[test]
    fn an_example_or_an_unfinished_fence_is_no_object() {
        assert_eq!(
            drawn_fences("````markdown\n```cadencr-ui\n{}\n```\n````"),
            []
        );
        assert_eq!(drawn_fences("```cadencr-ui\n{\"root\""), []);
    }
}
