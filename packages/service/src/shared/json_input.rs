//! JSON embedded as text in requests and settings. Bound the input before
//! constructing a tree and accept exactly one value of the expected shape.
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

/// A single setting or layout fits inside the default HTTP body limit.
pub(crate) const MAX_SETTING_BYTES: usize = 2 * 1024 * 1024;

pub(crate) fn object(text: &str, limit: usize) -> Result<Map<String, Value>, String> {
    parse(text, limit, '{')
}

pub(crate) fn array<T: DeserializeOwned>(text: &str, limit: usize) -> Result<Vec<T>, String> {
    parse(text, limit, '[')
}

fn parse<T: DeserializeOwned>(text: &str, limit: usize, opening: char) -> Result<T, String> {
    if text.len() > limit {
        return Err(format!("JSON input exceeds {limit} bytes"));
    }
    if !text.trim_start().starts_with(opening) {
        return Err(match opening {
            '{' => "expected a JSON object".into(),
            _ => "expected a JSON array".into(),
        });
    }
    // Keep serde_json's recursion limit and reject trailing values, even if
    // the first value alone passes application-specific validation.
    let mut decoder = serde_json::Deserializer::from_str(text);
    let value = T::deserialize(&mut decoder).map_err(|e| format!("not valid JSON: {e}"))?;
    decoder.end().map_err(|e| format!("not valid JSON: {e}"))?;
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_shape_size_depth_and_the_entire_document() {
        assert!(object(" {}", 3).is_ok());
        assert!(object(" {}", 2).is_err());
        for text in ["null", "[]", "{}{}", "{} trailing", "{"] {
            assert!(object(text, 128).is_err());
        }
        let nested = format!(r#"{{"x":{}0{}}}"#, "[".repeat(150), "]".repeat(150));
        assert!(object(&nested, 512).is_err());
        assert!(array::<String>(r#"["a"]"#, 5).is_ok());
        for text in ["[1]", "{}", "[null]", "[] true"] {
            assert!(array::<String>(text, 32).is_err());
        }
    }
}
