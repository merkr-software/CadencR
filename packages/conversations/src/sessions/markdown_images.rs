//! The local images a message shows in its markdown, read the way the chat
//! draws them (`isLocalImageSource` in `AgentMarkdownImage.tsx`).

use std::sync::LazyLock;

use percent_encoding::percent_decode_str;
use regex_lite::Regex;

use super::agent_images::{image_path, ImagePath};
use crate::shared::image_file::image_or_svg_mime_for_path;

#[derive(Debug, PartialEq)]
pub(super) struct MarkdownImage {
    /// As the message writes it.
    pub src: String,
    pub alt: String,
    pub path: ImagePath,
}

/// `![alt](src)`, `![alt](<src> "title")`, or a whole `<img …>` tag. The alt
/// text and a bare source may hold one level of their own brackets.
static IMAGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"!\[((?:[^\[\]]|\[[^\[\]]*\])*)\]\(\s*(?:<([^>\n]+)>|((?:[^\s()]|\([^\s()]*\))+))|(<img\b[^<>]*>)",
    )
    .expect("the image pattern is valid")
});
static IMG_SRC: LazyLock<Regex> = LazyLock::new(|| attribute("src"));
static IMG_ALT: LazyLock<Regex> = LazyLock::new(|| attribute("alt"));

fn attribute(name: &str) -> Regex {
    Regex::new(&format!(r#"\s{name}\s*=\s*(?:"([^"]*)"|'([^']*)')"#))
        .expect("the attribute pattern is valid")
}

/// The local images `markdown` shows, in order. The chat does not load a web
/// image, nor a file of another type.
pub(super) fn local_images(markdown: &str) -> Vec<MarkdownImage> {
    let shown = without_inline_code(&without_fences(markdown));
    IMAGE
        .captures_iter(&shown)
        .filter_map(|image| {
            let group = |n: usize| image.get(n).map(|found| found.as_str());
            let (src, alt) = match group(4) {
                Some(tag) => (
                    attribute_value(&IMG_SRC, tag)?,
                    attribute_value(&IMG_ALT, tag).unwrap_or_default(),
                ),
                None => (group(2).or(group(3))?, group(1).unwrap_or_default()),
            };
            Some(MarkdownImage {
                src: src.to_owned(),
                alt: alt.to_owned(),
                path: local_image_path(src)?,
            })
        })
        .collect()
}

/// `markdown` with its fenced blocks blanked: they show their source. One never
/// closed runs to the end.
fn without_fences(markdown: &str) -> String {
    let mut shown = String::with_capacity(markdown.len());
    let mut open: Option<(char, usize)> = None;
    for line in markdown.split_inclusive('\n') {
        if let Some((mark, length)) = open {
            let fence = line.trim_start_matches([' ', '\t', '>']).trim_end();
            if fence.len() >= length && fence.chars().all(|c| c == mark) {
                open = None;
            }
        } else {
            open = opened_fence(line);
            if open.is_none() {
                shown.push_str(line);
                continue;
            }
        }
        shown.push('\n');
    }
    shown
}

/// The mark and length of the fence `line` opens, in a list or a quote too.
fn opened_fence(line: &str) -> Option<(char, usize)> {
    let mut text = line.trim_start();
    while let Some(inner) = text.strip_prefix('>').or_else(|| list_item(text)) {
        text = inner.trim_start();
    }
    let mark = text.chars().next().filter(|c| matches!(c, '`' | '~'))?;
    let info = text.trim_start_matches(mark);
    let length = text.len() - info.len();
    // With a backtick in its info string, it is an inline span.
    let opens = length >= 3 && !(mark == '`' && info.contains('`'));
    opens.then_some((mark, length))
}

/// What follows the bullet or the number of a list item.
fn list_item(text: &str) -> Option<&str> {
    let unnumbered = text.trim_start_matches(|c: char| c.is_ascii_digit());
    let marks: &[char] = if unnumbered.len() == text.len() {
        &['-', '*', '+']
    } else {
        &['.', ')']
    };
    unnumbered
        .strip_prefix(marks)
        .filter(|item| item.starts_with([' ', '\t']))
}

/// `markdown` without its HTML comments, nor the code spans that would read as
/// an image. The text of any other span stays: it may be part of an alt text.
fn without_inline_code(markdown: &str) -> String {
    let mut shown = String::with_capacity(markdown.len());
    let mut rest = markdown;
    let mut comments_close = true;
    while let Some(at) = rest.find(['`', '<']) {
        let (before, from) = rest.split_at(at);
        shown.push_str(before);
        if let Some(comment) = from.strip_prefix("<!--").filter(|_| comments_close) {
            if let Some((_, after)) = comment.split_once("-->") {
                shown.push(' ');
                rest = after;
                continue;
            }
            // Looked for once: a long message may open many.
            comments_close = false;
        }
        let after_ticks = from.trim_start_matches('`');
        let (ticks, _) = from.split_at((from.len() - after_ticks.len()).max(1));
        rest = &from[ticks.len()..];
        match code_span(rest, ticks) {
            Some((code, after)) => {
                shown.push_str(if code.contains(['[', ']', '<']) {
                    " "
                } else {
                    code
                });
                rest = after;
            }
            None => shown.push_str(ticks),
        }
    }
    shown.push_str(rest);
    shown
}

/// The code up to the run of backticks that closes `ticks`, in the same
/// paragraph, and what follows it.
fn code_span<'a>(text: &'a str, ticks: &str) -> Option<(&'a str, &'a str)> {
    if !ticks.starts_with('`') {
        return None;
    }
    let mut from = 0;
    while let Some(at) = text[from..].find('`') {
        let start = from + at;
        if text[from..start].contains("\n\n") {
            return None;
        }
        let after = text[start..].trim_start_matches('`');
        let end = text.len() - after.len();
        if end - start == ticks.len() {
            return Some((&text[..start], after));
        }
        from = end;
    }
    None
}

fn attribute_value<'a>(attribute: &Regex, tag: &'a str) -> Option<&'a str> {
    let found = attribute.captures(tag)?;
    Some(found.get(1).or(found.get(2))?.as_str())
}

/// Where `src` points, if it is an image file on this machine.
fn local_image_path(src: &str) -> Option<ImagePath> {
    // A web address without its scheme.
    if src.starts_with("//") {
        return None;
    }
    let decoded = percent_decode_str(src).decode_utf8().ok()?;
    let path = image_path(src, &decoded).ok()?;
    let (ImagePath::Absolute(file) | ImagePath::Relative(file)) = &path;
    image_or_svg_mime_for_path(file)?;
    Some(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The `(src, alt)` of each image `markdown` shows.
    fn shown(markdown: &str) -> Vec<(String, String)> {
        let images = local_images(markdown).into_iter();
        images.map(|image| (image.src, image.alt)).collect()
    }

    fn sources(markdown: &str) -> Vec<String> {
        shown(markdown).into_iter().map(|(src, _)| src).collect()
    }

    #[test]
    fn reads_every_way_a_message_shows_a_local_image() {
        let reply = "![before](/tmp/a.png)\n![after](/tmp/b.png \"After\") \
            ![spaced](</tmp/my shot.png>) <img alt='tag' data-src=\"no.png\" width=\"320\" src=\"c.svg\">\n\
            ![copy](/tmp/shot(1).png) ![a [b] c](/tmp/d.png) [link](/tmp/e.png)";
        let expected = [
            ("/tmp/a.png", "before"),
            ("/tmp/b.png", "after"),
            ("/tmp/my shot.png", "spaced"),
            ("c.svg", "tag"),
            ("/tmp/shot(1).png", "copy"),
            ("/tmp/d.png", "a [b] c"),
        ];
        assert_eq!(
            shown(reply),
            expected.map(|(src, alt)| (src.to_owned(), alt.to_owned()))
        );
    }

    #[test]
    fn leaves_out_what_the_chat_does_not_load() {
        for src in [
            "https://example.com/a.png",
            "//example.com/a.png",
            "/tmp/demo.mp4",
            "/tmp/notes",
        ] {
            assert_eq!(sources(&format!("![x]({src})")), [""; 0], "{src}");
        }
    }

    #[test]
    fn finds_the_file_behind_a_source() {
        let paths: Vec<ImagePath> = local_images("![](/tmp/my%20shot.png) ![](qa/a.png)")
            .into_iter()
            .map(|image| image.path)
            .collect();
        assert_eq!(
            paths,
            [
                ImagePath::Absolute("/tmp/my shot.png".into()),
                ImagePath::Relative("qa/a.png".into()),
            ]
        );
    }

    #[test]
    fn an_image_written_as_code_is_not_shown() {
        let reply = "Write `![shot](/tmp/no.png)`:\n```md\n![shot](/tmp/no.png)\n```\n\
            ![one](/tmp/1.png)\n1. Then:\n\n     ```md\n     ![in a list](/tmp/no.png)\n     ```\n\
            ![two](/tmp/2.png) <!-- ![hidden](/tmp/no.png) -->\n\
            ````md\n```\n![nested](/tmp/no.png)\n```\n````\n\
            ![three](/tmp/3.png)\n~~~\n![unclosed](/tmp/no.png)";
        assert_eq!(sources(reply), ["/tmp/1.png", "/tmp/2.png", "/tmp/3.png"]);
    }

    #[test]
    fn a_line_starting_with_an_inline_span_opens_no_block() {
        let reply = "```npm i``` ran\n\n![shot](/tmp/a.png)";
        assert_eq!(sources(reply), ["/tmp/a.png"]);
    }
    #[test]
    fn a_block_in_a_list_or_a_quote_hides_only_itself() {
        let reply = "- ```bash\n  pnpm dev\n  ```\n\n![one](/tmp/1.png)\n\
            2. ~~~md\n   ![no](/tmp/no.png)\n   ~~~\n![two](/tmp/2.png)\n\
            > ```md\n> ![no](/tmp/no.png)\n> ```\n\n![three](/tmp/3.png)\n\
            ```md\n```js\n![no](/tmp/no.png)\n```\n![four](/tmp/4.png)";
        assert_eq!(
            sources(reply),
            ["/tmp/1.png", "/tmp/2.png", "/tmp/3.png", "/tmp/4.png"]
        );
    }

    #[test]
    fn an_alt_text_keeps_its_code() {
        let reply = "![the `foo` button](/tmp/a.png) `` a ` ![no](/tmp/no.png) `` \
            a lone ` and <!-- never closed ![shot](/tmp/b.png)";
        let expected = [("/tmp/a.png", "the foo button"), ("/tmp/b.png", "shot")];
        assert_eq!(
            shown(reply),
            expected.map(|(src, alt)| (src.to_owned(), alt.to_owned()))
        );
    }

    #[test]
    fn reads_a_message_that_closes_nothing_in_linear_time() {
        for part in ["<!-- `é` ", "<img ![a](b.png) ", "![ ", "``` ` ", "> - "] {
            let message = part.repeat(200_000 / part.len());
            let started = std::time::Instant::now();
            local_images(&message);
            // Milliseconds when linear, minutes when each part reads the rest again.
            assert!(started.elapsed().as_secs() < 5, "{part}");
        }
    }
}
