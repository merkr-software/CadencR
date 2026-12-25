//! The kind of a failed database operation: the only part of a database error
//! a diagnostic may carry. It names the `sqlx` error variant or, for an error
//! SQLite returned, its primary result code, from the fixed lists here;
//! anything else reads as `other`. The driver's message, which can quote SQL,
//! table and column names, values and paths, never reaches telemetry.

// SQLite primary result codes (the low byte of the extended code sqlx reports).
pub(crate) const SQLITE_BUSY: i32 = 5;
pub(crate) const SQLITE_LOCKED: i32 = 6;

const OTHER: &str = "other";

/// SQLite's primary result codes (<https://www.sqlite.org/rescode.html>).
/// An extended code (`SQLITE_BUSY_SNAPSHOT`, `SQLITE_IOERR_READ`…) reads as
/// its primary code.
const PRIMARY_CODES: &[(i32, &str)] = &[
    (1, "SQLITE_ERROR"),
    (2, "SQLITE_INTERNAL"),
    (3, "SQLITE_PERM"),
    (4, "SQLITE_ABORT"),
    (SQLITE_BUSY, "SQLITE_BUSY"),
    (SQLITE_LOCKED, "SQLITE_LOCKED"),
    (7, "SQLITE_NOMEM"),
    (8, "SQLITE_READONLY"),
    (9, "SQLITE_INTERRUPT"),
    (10, "SQLITE_IOERR"),
    (11, "SQLITE_CORRUPT"),
    (12, "SQLITE_NOTFOUND"),
    (13, "SQLITE_FULL"),
    (14, "SQLITE_CANTOPEN"),
    (15, "SQLITE_PROTOCOL"),
    (16, "SQLITE_EMPTY"),
    (17, "SQLITE_SCHEMA"),
    (18, "SQLITE_TOOBIG"),
    (19, "SQLITE_CONSTRAINT"),
    (20, "SQLITE_MISMATCH"),
    (21, "SQLITE_MISUSE"),
    (22, "SQLITE_NOLFS"),
    (23, "SQLITE_AUTH"),
    (24, "SQLITE_FORMAT"),
    (25, "SQLITE_RANGE"),
    (26, "SQLITE_NOTADB"),
    (27, "SQLITE_NOTICE"),
    (28, "SQLITE_WARNING"),
];

/// A curated database failure kind; only [`DatabaseFailure::of`] and
/// [`DatabaseFailure::APP`] build one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DatabaseFailure(&'static str);

impl DatabaseFailure {
    /// CadencR found the failure itself (a write that matched no row, stored
    /// data it cannot read) and described it in its own message: no driver
    /// error to name.
    pub(crate) const APP: Self = Self("app");

    /// The kind of `error`, whose SQLite primary result code is `primary`
    /// (see `primary_code`; parsed once by the caller, which classifies the
    /// error with it too). The name comes from this module, never from
    /// `error`'s text.
    pub(crate) fn of(error: &sqlx::Error, primary: Option<i32>) -> Self {
        Self(primary.map_or_else(|| variant_name(error), sqlite_name))
    }

    pub fn as_str(self) -> &'static str {
        self.0
    }
}

fn variant_name(error: &sqlx::Error) -> &'static str {
    match error {
        sqlx::Error::Configuration(_) => "configuration",
        sqlx::Error::InvalidArgument(_) => "invalid_argument",
        sqlx::Error::Io(_) => "io",
        sqlx::Error::Tls(_) => "tls",
        sqlx::Error::Protocol(_) => "protocol",
        sqlx::Error::RowNotFound => "row_not_found",
        sqlx::Error::TypeNotFound { .. } => "type_not_found",
        sqlx::Error::ColumnIndexOutOfBounds { .. } => "column_index_out_of_bounds",
        sqlx::Error::ColumnNotFound(_) => "column_not_found",
        sqlx::Error::ColumnDecode { .. } => "column_decode",
        sqlx::Error::Encode(_) => "encode",
        sqlx::Error::Decode(_) => "decode",
        sqlx::Error::AnyDriverError(_) => "any_driver",
        sqlx::Error::PoolTimedOut => "pool_timed_out",
        sqlx::Error::PoolClosed => "pool_closed",
        sqlx::Error::WorkerCrashed => "worker_crashed",
        sqlx::Error::Migrate(_) => "migrate",
        sqlx::Error::InvalidSavePointStatement => "invalid_savepoint_statement",
        sqlx::Error::BeginFailed => "begin_failed",
        // `Database` without a readable code, `ConfigFile` (never returned
        // at runtime) and variants sqlx adds.
        _ => OTHER,
    }
}

fn sqlite_name(primary: i32) -> &'static str {
    PRIMARY_CODES
        .iter()
        .find(|(code, _)| *code == primary)
        .map_or(OTHER, |(_, name)| name)
}

/// The primary result code of an error SQLite returned: the low byte of the
/// extended code sqlx reports (`SQLITE_BUSY_SNAPSHOT` is `SQLITE_BUSY`).
/// `None` for any other error. Parsed once per error: the driver allocates
/// the code's text on each call.
pub(crate) fn primary_code(error: &sqlx::Error) -> Option<i32> {
    let sqlx::Error::Database(database) = error else {
        return None;
    };
    Some(database.code()?.parse::<i32>().ok()? & 0xff)
}

#[cfg(test)]
mod tests {
    use std::borrow::Cow;
    use std::error::Error as StdError;
    use std::fmt;

    use sqlx::error::{DatabaseError, ErrorKind};

    use super::*;

    const SECRET: &str = "SELECT secret FROM private_table WHERE path = '/Users/private'";

    /// A driver error reporting `code`, with a message that must never leak.
    #[derive(Debug)]
    struct Coded(Option<&'static str>);

    impl fmt::Display for Coded {
        fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str(SECRET)
        }
    }

    impl StdError for Coded {}

    impl DatabaseError for Coded {
        fn message(&self) -> &str {
            SECRET
        }

        fn code(&self) -> Option<Cow<'_, str>> {
            self.0.map(Cow::Borrowed)
        }

        fn as_error(&self) -> &(dyn StdError + Send + Sync + 'static) {
            self
        }

        fn as_error_mut(&mut self) -> &mut (dyn StdError + Send + Sync + 'static) {
            self
        }

        fn into_error(self: Box<Self>) -> Box<dyn StdError + Send + Sync + 'static> {
            self
        }

        fn kind(&self) -> ErrorKind {
            ErrorKind::Other
        }
    }

    /// The failure kind of a driver error reporting `code`, through the same
    /// primary-code parsing as `from_sqlx`.
    fn sqlite(code: Option<&'static str>) -> &'static str {
        let error = sqlx::Error::Database(Box::new(Coded(code)));
        DatabaseFailure::of(&error, primary_code(&error)).as_str()
    }

    #[test]
    fn an_extended_sqlite_code_reads_as_its_primary_code() {
        // Extended codes: BUSY_RECOVERY, BUSY_SNAPSHOT, LOCKED_SHAREDCACHE,
        // IOERR_READ, IOERR_LOCK, READONLY_DBMOVED, CONSTRAINT_NOTNULL.
        for (code, name) in [
            ("5", "SQLITE_BUSY"),
            ("261", "SQLITE_BUSY"),
            ("517", "SQLITE_BUSY"),
            ("6", "SQLITE_LOCKED"),
            ("262", "SQLITE_LOCKED"),
            ("266", "SQLITE_IOERR"),
            ("3850", "SQLITE_IOERR"),
            ("1032", "SQLITE_READONLY"),
            ("1299", "SQLITE_CONSTRAINT"),
            ("1", "SQLITE_ERROR"),
            ("11", "SQLITE_CORRUPT"),
            ("13", "SQLITE_FULL"),
            ("14", "SQLITE_CANTOPEN"),
            ("26", "SQLITE_NOTADB"),
        ] {
            assert_eq!(sqlite(Some(code)), name, "{code}");
        }
    }

    #[test]
    fn an_unknown_or_missing_sqlite_code_is_other() {
        // SQLITE_OK, SQLITE_ROW and SQLITE_DONE are not failures.
        for code in [
            Some("0"),
            Some("100"),
            Some("101"),
            Some("-1"),
            Some("busy"),
        ] {
            assert_eq!(sqlite(code), "other", "{code:?}");
        }
        assert_eq!(sqlite(None), "other");
    }

    /// Exactly SQLite's primary codes 1 to 28, each under its own name.
    #[test]
    fn primary_codes_are_sqlite_names_by_ascending_code() {
        assert_eq!(PRIMARY_CODES.len(), 28);
        assert_eq!(PRIMARY_CODES[0].0, 1);
        assert!(PRIMARY_CODES
            .windows(2)
            .all(|pair| pair[0].0 + 1 == pair[1].0));
        for (code, name) in PRIMARY_CODES {
            assert_eq!(sqlite_name(*code), *name);
            assert!(
                name.strip_prefix("SQLITE_")
                    .is_some_and(|rest| rest.bytes().all(|b| b.is_ascii_uppercase())),
                "{name}"
            );
        }
        // Values from https://www.sqlite.org/rescode.html, independent of the table.
        for (code, name) in [
            (1, "SQLITE_ERROR"),
            (3, "SQLITE_PERM"),
            (4, "SQLITE_ABORT"),
            (5, "SQLITE_BUSY"),
            (6, "SQLITE_LOCKED"),
            (7, "SQLITE_NOMEM"),
            (8, "SQLITE_READONLY"),
            (9, "SQLITE_INTERRUPT"),
            (10, "SQLITE_IOERR"),
            (11, "SQLITE_CORRUPT"),
            (13, "SQLITE_FULL"),
            (14, "SQLITE_CANTOPEN"),
            (17, "SQLITE_SCHEMA"),
            (19, "SQLITE_CONSTRAINT"),
            (20, "SQLITE_MISMATCH"),
            (25, "SQLITE_RANGE"),
            (26, "SQLITE_NOTADB"),
            (28, "SQLITE_WARNING"),
        ] {
            assert_eq!(sqlite_name(code), name, "{code}");
        }
    }

    #[test]
    fn a_driver_failure_is_named_by_its_variant_never_its_text() {
        let migrate = sqlx::migrate::MigrateError::VersionMissing(1);
        let cases: Vec<(sqlx::Error, &str)> = vec![
            (sqlx::Error::Configuration(SECRET.into()), "configuration"),
            (
                sqlx::Error::InvalidArgument(SECRET.into()),
                "invalid_argument",
            ),
            (sqlx::Error::Io(std::io::Error::other(SECRET)), "io"),
            (sqlx::Error::Tls(SECRET.into()), "tls"),
            (sqlx::Error::Protocol(SECRET.into()), "protocol"),
            (sqlx::Error::RowNotFound, "row_not_found"),
            (
                sqlx::Error::TypeNotFound {
                    type_name: SECRET.into(),
                },
                "type_not_found",
            ),
            (
                sqlx::Error::ColumnIndexOutOfBounds { index: 3, len: 1 },
                "column_index_out_of_bounds",
            ),
            (
                sqlx::Error::ColumnNotFound(SECRET.into()),
                "column_not_found",
            ),
            (
                sqlx::Error::ColumnDecode {
                    index: SECRET.into(),
                    source: SECRET.into(),
                },
                "column_decode",
            ),
            (sqlx::Error::Encode(SECRET.into()), "encode"),
            (sqlx::Error::Decode(SECRET.into()), "decode"),
            (sqlx::Error::AnyDriverError(SECRET.into()), "any_driver"),
            (sqlx::Error::PoolTimedOut, "pool_timed_out"),
            (sqlx::Error::PoolClosed, "pool_closed"),
            (sqlx::Error::WorkerCrashed, "worker_crashed"),
            (sqlx::Error::Migrate(Box::new(migrate)), "migrate"),
            (
                sqlx::Error::InvalidSavePointStatement,
                "invalid_savepoint_statement",
            ),
            (sqlx::Error::BeginFailed, "begin_failed"),
        ];
        for (error, name) in cases {
            let failure = DatabaseFailure::of(&error, None).as_str();
            assert_eq!(failure, name, "{error:?}");
            assert!(
                failure.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'),
                "{failure}"
            );
        }
        assert_eq!(DatabaseFailure::APP.as_str(), "app");
    }
}
