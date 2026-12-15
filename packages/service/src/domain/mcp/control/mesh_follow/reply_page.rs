//! How many turn ends one follow answer carries. The calling machine reads
//! at most 4 MiB of an answer (`mesh::client`): a follower back after many
//! long turns would otherwise ask for the same too-large answer forever. An
//! answer carries the turn ends that fit [`PAGE_BYTES`] (one at least), the
//! follower's cursor moves past them, and the next answer carries the rest;
//! a turn end too long on its own keeps its end, saying how much it left out.

use crate::domain::mcp::control::reply_wait::{omitted_marker, REPLY_TEXT_BYTES};
use crate::domain::mesh::follow_wire::PeerReply;

/// Turn ends read per answer, before the byte budget picks how many go.
pub(super) const ROWS_READ: i64 = 32;
/// The serialized turn ends of one answer, well under the caller's 4 MiB
/// (gates and the rest of the snapshot share it).
const PAGE_BYTES: usize = 1024 * 1024;
/// The serialized size one turn end may take (64 KiB): twice the texts of a
/// reply ([`REPLY_TEXT_BYTES`]), so their JSON escapes fit too.
const REPLY_BYTES: usize = 2 * REPLY_TEXT_BYTES;
/// The characters of a body worth reading, from its end: one more than
/// [`REPLY_BYTES`] can carry, so a body read this far is always cut.
pub(super) const BODY_CHARS_READ: i64 = REPLY_BYTES as i64 + 1;

/// The first `replies` that fit one answer, each cut to [`REPLY_BYTES`].
/// Each comes with its body's full size in characters, which the end of the
/// body read may fall short of.
pub(super) fn page(replies: impl IntoIterator<Item = (PeerReply, usize)>) -> Vec<PeerReply> {
    let mut used = 0;
    let mut page = Vec::new();
    for (mut reply, total) in replies {
        bound(&mut reply, total);
        let size = serialized_len(&reply);
        if !page.is_empty() && used + size > PAGE_BYTES {
            break;
        }
        used += size;
        page.push(reply);
    }
    page
}

/// Cut a body too long to travel at a character boundary, keeping its end
/// (where the latest word is) after a marker saying how many of its `total`
/// characters it left out.
fn bound(reply: &mut PeerReply, total: usize) {
    if serialized_len(reply) <= REPLY_BYTES {
        return;
    }
    let mut keep = REPLY_BYTES;
    loop {
        let start = reply
            .body
            .ceil_char_boundary(reply.body.len().saturating_sub(keep));
        let tail = &reply.body[start..];
        let candidate = omitted_marker(total.saturating_sub(tail.chars().count())) + tail;
        if json_len(&candidate) + json_len(&reply.status) + 64 <= REPLY_BYTES || keep == 0 {
            reply.body = candidate;
            return;
        }
        keep /= 2;
    }
}

/// `{"id":…,"status":"…","body":"…"}`, give or take a few bytes.
fn serialized_len(reply: &PeerReply) -> usize {
    json_len(&reply.body) + json_len(&reply.status) + 64
}

/// The length of `text` as a JSON string body (escapes counted).
fn json_len(text: &str) -> usize {
    text.chars()
        .map(|c| match c {
            '"' | '\\' | '\n' | '\r' | '\t' | '\u{8}' | '\u{c}' => 2,
            c if (c as u32) < 0x20 => 6,
            c => c.len_utf8(),
        })
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(id: i64, body: String) -> (PeerReply, usize) {
        let total = body.chars().count();
        let reply = PeerReply {
            id,
            status: "completed".into(),
            body,
        };
        (reply, total)
    }

    #[test]
    fn one_answer_carries_what_fits_and_the_next_the_rest() {
        let replies: Vec<_> = (1..=20).map(|id| reply(id, "x".repeat(60_000))).collect();
        let first = page(replies.clone());
        assert_eq!(first.len(), 17);
        let rest = page(replies.into_iter().filter(|(r, _)| r.id > 17));
        assert_eq!(rest.iter().map(|r| r.id).collect::<Vec<_>>(), [18, 19, 20]);
        assert!(first.iter().all(|r| r.body.len() == 60_000), "kept whole");
    }

    #[test]
    fn a_turn_end_too_long_alone_keeps_its_end_and_says_what_it_left_out() {
        let long = format!("{}é\"end", "\n".repeat(5 * 1024 * 1024));
        let cut = page([reply(7, long), reply(8, "short".into())]);
        assert_eq!(cut.len(), 2, "the next one still fits");
        assert!(serialized_len(&cut[0]) <= REPLY_BYTES);
        let encoded = serde_json::to_string(&cut[0]).unwrap();
        assert!(encoded.len() <= REPLY_BYTES, "{}", encoded.len());
        let kept = cut[0].body.split_once(")\n\n").unwrap().1.chars().count();
        assert!(cut[0].body.starts_with(&format!(
            "… ({} earlier characters omitted; read the session for the full text)\n\n",
            5 * 1024 * 1024 + 5 - kept
        )));
        assert!(cut[0].body.ends_with("\né\"end"), "the latest word stays");
        assert_eq!(cut[1].body, "short");
    }

    #[test]
    fn a_body_read_in_part_counts_its_unread_start() {
        let (read, _) = reply(9, format!("{}z", "y".repeat(BODY_CHARS_READ as usize - 1)));
        let cut = page([(read, 9_000_000)]);
        let kept = cut[0].body.split_once(")\n\n").unwrap().1.chars().count();
        assert!(cut[0]
            .body
            .starts_with(&format!("… ({} earlier", 9_000_000 - kept)));
        assert!(cut[0].body.ends_with("yz"));
        assert!(serialized_len(&cut[0]) <= REPLY_BYTES);
    }
}
