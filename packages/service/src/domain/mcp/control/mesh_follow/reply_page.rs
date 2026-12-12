//! How many turn ends one follow answer carries. The calling machine reads
//! at most 4 MiB of an answer (`mesh::client`): a follower back after many
//! long turns would otherwise ask for the same too-large answer forever. An
//! answer carries the turn ends that fit [`PAGE_BYTES`] (one at least), the
//! follower's cursor moves past them, and the next answer carries the rest;
//! a turn end too long on its own is cut, saying where to read it in full.

use crate::domain::mesh::follow_wire::PeerReply;

/// Turn ends read per answer, before the byte budget picks how many go.
pub(super) const ROWS_READ: i64 = 32;
/// The serialized turn ends of one answer, well under the caller's 4 MiB
/// (gates and the rest of the snapshot share it).
const PAGE_BYTES: usize = 1024 * 1024;
/// The serialized size one turn end may take.
const REPLY_BYTES: usize = 512 * 1024;
/// The characters of a body worth reading: one more than [`REPLY_BYTES`]
/// can carry, so a body read this far is always cut.
pub(super) const BODY_CHARS_READ: i64 = REPLY_BYTES as i64 + 1;

/// The first `replies` that fit one answer, each cut to [`REPLY_BYTES`].
/// Each comes with its body's full size in bytes, which the body read may
/// fall short of.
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

/// Cut a body too long to travel, at a character boundary, with a note
/// giving its full size, `total` bytes.
fn bound(reply: &mut PeerReply, total: usize) {
    if serialized_len(reply) <= REPLY_BYTES {
        return;
    }
    let note = format!(
        "\n\n[Cut by CadencR: this turn's final text is {total} bytes. \
         Read it in full with project_read_session.]"
    );
    let mut keep = REPLY_BYTES.saturating_sub(note.len());
    loop {
        let cut = reply.body.floor_char_boundary(keep);
        let candidate = format!("{}{note}", &reply.body[..cut]);
        if json_len(&candidate) + json_len(&reply.status) + 64 <= REPLY_BYTES || cut == 0 {
            reply.body = candidate;
            return;
        }
        keep = cut / 2;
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
        let total = body.len();
        let reply = PeerReply {
            id,
            status: "completed".into(),
            body,
        };
        (reply, total)
    }

    #[test]
    fn one_answer_carries_what_fits_and_the_next_the_rest() {
        let replies: Vec<_> = (1..=5).map(|id| reply(id, "x".repeat(300_000))).collect();
        let first = page(replies.clone());
        assert_eq!(first.iter().map(|r| r.id).collect::<Vec<_>>(), [1, 2, 3]);
        let rest = page(replies.into_iter().filter(|(r, _)| r.id > 3));
        assert_eq!(rest.iter().map(|r| r.id).collect::<Vec<_>>(), [4, 5]);
        assert!(first.iter().all(|r| r.body.len() == 300_000), "kept whole");
    }

    #[test]
    fn a_turn_end_too_long_alone_is_cut_and_says_where_to_read_it() {
        let long = format!("{}é\"end", "\n".repeat(5 * 1024 * 1024));
        let cut = page([reply(7, long), reply(8, "short".into())]);
        assert_eq!(cut.len(), 2, "the next one still fits");
        assert!(serialized_len(&cut[0]) <= REPLY_BYTES);
        let encoded = serde_json::to_string(&cut[0]).unwrap();
        assert!(encoded.len() <= REPLY_BYTES, "{}", encoded.len());
        assert!(cut[0]
            .body
            .ends_with("Read it in full with project_read_session.]"));
        assert!(cut[0].body.contains("5242886 bytes"));
        assert_eq!(cut[1].body, "short");
    }

    #[test]
    fn a_body_read_in_part_is_cut_with_its_full_size() {
        let (read, _) = reply(9, "y".repeat(BODY_CHARS_READ as usize));
        let cut = page([(read, 9_000_000)]);
        assert!(cut[0].body.contains("9000000 bytes"));
        assert!(serialized_len(&cut[0]) <= REPLY_BYTES);
    }
}
