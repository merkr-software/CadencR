//! The little of the protobuf wire format Cursor's saved conversations need.
//! Unknown fields are kept but never interpreted, so a newer Cursor adding
//! some still reads.

/// One decoded message: its fields, in order.
pub struct Message<'a>(Vec<(u32, Field<'a>)>);

enum Field<'a> {
    Varint(u64),
    Bytes(&'a [u8]),
    /// 32 or 64 bits wide: nothing read here uses one.
    Fixed,
}

impl<'a> Message<'a> {
    /// `None` when `bytes` are not one well-formed message.
    pub fn parse(mut bytes: &'a [u8]) -> Option<Self> {
        let mut fields = Vec::new();
        while !bytes.is_empty() {
            let key = varint(&mut bytes)?;
            let number = u32::try_from(key >> 3).ok().filter(|number| *number > 0)?;
            let field = match key & 7 {
                0 => Field::Varint(varint(&mut bytes)?),
                1 => take(&mut bytes, 8).map(|_| Field::Fixed)?,
                2 => {
                    let length = usize::try_from(varint(&mut bytes)?).ok()?;
                    Field::Bytes(take(&mut bytes, length)?)
                }
                5 => take(&mut bytes, 4).map(|_| Field::Fixed)?,
                _ => return None,
            };
            fields.push((number, field));
        }
        Some(Self(fields))
    }

    /// Every length-delimited field, in order.
    pub fn entries(&self) -> impl DoubleEndedIterator<Item = (u32, &'a [u8])> + '_ {
        self.0.iter().filter_map(|(number, field)| match field {
            Field::Bytes(bytes) => Some((*number, *bytes)),
            _ => None,
        })
    }

    pub fn repeated(&self, number: u32) -> impl DoubleEndedIterator<Item = &'a [u8]> + '_ {
        self.entries()
            .filter(move |(found, _)| *found == number)
            .map(|(_, bytes)| bytes)
    }

    pub fn bytes(&self, number: u32) -> Option<&'a [u8]> {
        self.repeated(number).next_back()
    }

    pub fn message(&self, number: u32) -> Option<Message<'a>> {
        Message::parse(self.bytes(number)?)
    }

    /// Text that is neither missing nor blank.
    pub fn text(&self, number: u32) -> Option<&'a str> {
        std::str::from_utf8(self.bytes(number)?)
            .ok()
            .filter(|text| !text.trim().is_empty())
    }

    pub fn varint(&self, number: u32) -> Option<u64> {
        self.0.iter().rev().find_map(|(found, field)| match field {
            Field::Varint(value) if *found == number => Some(*value),
            _ => None,
        })
    }
}

fn take<'a>(bytes: &mut &'a [u8], length: usize) -> Option<&'a [u8]> {
    let (head, tail) = bytes.split_at_checked(length)?;
    *bytes = tail;
    Some(head)
}

fn varint(bytes: &mut &[u8]) -> Option<u64> {
    let mut value = 0;
    for shift in (0..64).step_by(7) {
        let byte = take(bytes, 1)?[0];
        value |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Some(value);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::Message;

    #[test]
    fn reads_repeated_text_and_numbers_and_skips_unknown_fields() {
        // 1: "hi", 2: 300, 9: fixed32, 10: fixed64, 1: "yo"
        let bytes = [
            &[0x0a, 2, b'h', b'i', 0x10, 0xac, 0x02][..],
            &[0x4d, 0, 0, 0, 0],
            &[0x51, 0, 0, 0, 0, 0, 0, 0, 0],
            &[0x0a, 2, b'y', b'o'],
        ]
        .concat();
        let message = Message::parse(&bytes).unwrap();
        assert_eq!(message.varint(2), Some(300));
        assert_eq!(message.text(1), Some("yo"));
        assert_eq!(
            message.repeated(1).collect::<Vec<_>>(),
            [&b"hi"[..], &b"yo"[..]]
        );
        assert_eq!(message.varint(1), None);
        assert_eq!(message.text(3), None);
    }

    #[test]
    fn refuses_truncated_and_foreign_bytes() {
        assert!(Message::parse(&[0x0a, 5, b'h']).is_none());
        assert!(Message::parse(&[0x80]).is_none());
        assert!(Message::parse(b"{\"role\":\"user\"}").is_none());
        assert!(Message::parse(&[]).is_some());
    }
}
