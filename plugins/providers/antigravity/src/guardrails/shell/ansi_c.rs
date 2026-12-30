//! `$'...'`, with the escapes of C.

use super::Parser;

impl<'a> Parser<'a> {
    pub(super) fn read_ansi_c_quoted(&mut self, out: &mut String) {
        self.pos += 2;
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b'\'' => {
                    self.pos += 1;
                    return;
                }
                b'\\' => {
                    self.pos += 1;
                    self.decode_ansi_c_escape(out);
                }
                _ => self.push_next_char(out),
            }
        }
        self.complete = false;
    }

    fn decode_ansi_c_escape(&mut self, out: &mut String) {
        let Some(ch) = self.next_char() else {
            return;
        };
        match ch {
            'n' => out.push('\n'),
            'r' => out.push('\r'),
            't' => out.push('\t'),
            '\\' | '\'' | '"' => out.push(ch),
            'x' => {
                let hex = self.take_hex_digits(2);
                if let Ok(byte) = u8::from_str_radix(hex, 16) {
                    out.push(byte as char);
                }
            }
            'u' | 'U' => {
                let max = if ch == 'u' { 4 } else { 8 };
                let hex = self.take_hex_digits(max);
                if let Ok(code) = u32::from_str_radix(hex, 16) {
                    if let Some(decoded) = char::from_u32(code) {
                        out.push(decoded);
                    }
                }
            }
            '0'..='7' => {
                let mut val = (ch as u8 - b'0') as u32;
                for _ in 0..2 {
                    if let Some(b @ b'0'..=b'7') = self.peek(0) {
                        self.pos += 1;
                        val = val * 8 + (b - b'0') as u32;
                    } else {
                        break;
                    }
                }
                if let Some(decoded) = char::from_u32(val) {
                    out.push(decoded);
                }
            }
            other => {
                out.push('\\');
                out.push(other);
            }
        }
    }

    fn take_hex_digits(&mut self, max: usize) -> &'a str {
        let start = self.pos;
        let mut count = 0;
        while count < max && self.peek(0).is_some_and(|b| b.is_ascii_hexdigit()) {
            self.pos += 1;
            count += 1;
        }
        &self.input[start..self.pos]
    }
}
