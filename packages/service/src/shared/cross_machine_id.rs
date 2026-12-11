//! Ids that name the same conversation or session on every CadencR machine.
//!
//! Rows keep their INTEGER ids, which only mean something in one database;
//! `features.uuid` and `agent_sessions.uuid` are the identity peers exchange.
//! Every insert sets one (a delegating machine passes its own instead); the
//! database fills any insert that left it out and refuses to change one.

/// A fresh random (version 4) UUID, lowercase and hyphenated.
pub fn new_uuid() -> String {
    uuid::Uuid::new_v4().hyphenated().to_string()
}

#[cfg(test)]
mod tests {
    #[test]
    fn ids_are_lowercase_v4_and_fresh() {
        let id = super::new_uuid();
        let parsed = uuid::Uuid::parse_str(&id).unwrap();
        assert_eq!(parsed.get_version_num(), 4);
        assert_eq!(id, id.to_lowercase());
        assert_ne!(id, super::new_uuid());
    }
}
