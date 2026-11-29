//! Keep `sqlx::Error` typed on its way into `AppError`: a busy/locked database
//! is a retryable 503 and a uniqueness/foreign-key rejection — the write meets
//! data that already exists or is gone — a 409, distinct from the unexpected
//! failures that stay masked 500s. A NOT NULL or CHECK violation is a bug in the
//! write itself, so it stays an internal error with its telemetry. The driver
//! text (which can quote SQL, table and column names) only ever reaches the logs;
//! telemetry gets the curated [`DatabaseFailure`] instead.

use std::fmt;

use sqlx::error::ErrorKind;

use super::{AppError, Detail, Origin};

mod failure;

pub use failure::DatabaseFailure;

pub(super) const BUSY_PUBLIC_MESSAGE: &str = "The database is busy; please retry in a moment";
pub(super) const CONSTRAINT_PUBLIC_MESSAGE: &str = "The change conflicts with existing data";

// SQLite primary result codes (the low byte of the extended code sqlx reports).
const SQLITE_BUSY: i32 = 5;
const SQLITE_LOCKED: i32 = 6;

#[derive(Debug, PartialEq, Eq)]
enum Class {
    Busy,
    Constraint,
}

/// An unexpected or busy database failure: its message, the source line that
/// created it and the kind of failure. Reads as the message; the origin and
/// the failure kind only feed telemetry.
#[derive(Clone)]
pub struct DatabaseDetail {
    detail: Detail,
    failure: DatabaseFailure,
}

impl DatabaseDetail {
    /// A failure CadencR describes in its own message, with no driver error.
    #[track_caller]
    pub fn new(message: impl Into<String>) -> Self {
        Self::of(DatabaseFailure::APP, message)
    }

    #[track_caller]
    fn of(failure: DatabaseFailure, message: impl Into<String>) -> Self {
        Self {
            detail: Detail::new(message),
            failure,
        }
    }

    /// Rewords the message while keeping its origin and failure kind.
    pub fn map(self, reword: impl FnOnce(String) -> String) -> Self {
        Self {
            detail: self.detail.map(reword),
            failure: self.failure,
        }
    }

    pub(crate) fn origin(&self) -> Origin {
        self.detail.origin()
    }

    pub(crate) fn failure(&self) -> DatabaseFailure {
        self.failure
    }
}

impl fmt::Display for DatabaseDetail {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(&self.detail, f)
    }
}

impl fmt::Debug for DatabaseDetail {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Debug::fmt(&self.detail, f)
    }
}

/// `#[track_caller]` down to [`Detail::new`], with no closure in between: the
/// origin is the `?` (or `AppError::from`) that converted the error.
#[track_caller]
pub(super) fn from_sqlx(error: sqlx::Error) -> AppError {
    let primary = primary_code(&error);
    let failure = DatabaseFailure::of(&error, primary);
    let detail = error.to_string();
    match classify(&error, primary) {
        Some(Class::Busy) => AppError::DatabaseBusy(DatabaseDetail::of(failure, detail)),
        Some(Class::Constraint) => AppError::ConstraintViolation(detail),
        None => AppError::DatabaseError(DatabaseDetail::of(failure, detail)),
    }
}

/// `primary` is the error's [`primary_code`].
fn classify(error: &sqlx::Error, primary: Option<i32>) -> Option<Class> {
    match error {
        sqlx::Error::PoolTimedOut => Some(Class::Busy),
        sqlx::Error::Database(database) => classify_database(database.kind(), primary),
        _ => None,
    }
}

fn classify_database(kind: ErrorKind, primary: Option<i32>) -> Option<Class> {
    match kind {
        ErrorKind::UniqueViolation | ErrorKind::ForeignKeyViolation => {
            return Some(Class::Constraint)
        }
        ErrorKind::Other => {}
        // NOT NULL, CHECK, and any kind sqlx adds later: internal.
        _ => return None,
    }
    match primary? {
        SQLITE_BUSY | SQLITE_LOCKED => Some(Class::Busy),
        _ => None,
    }
}

/// The primary result code of an error SQLite returned: the low byte of the
/// extended code sqlx reports (`SQLITE_BUSY_SNAPSHOT` is `SQLITE_BUSY`).
/// `None` for any other error. Parsed once per error: the driver allocates
/// the code's text on each call.
fn primary_code(error: &sqlx::Error) -> Option<i32> {
    let sqlx::Error::Database(database) = error else {
        return None;
    };
    Some(database.code()?.parse::<i32>().ok()? & 0xff)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::telemetry::models::DiagnosticTag;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use sqlx::SqlitePool;
    use std::time::Duration;

    async fn memory_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE parent (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE CHECK (name <> ''))",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO parent (id, name) VALUES (1, 'taken')")
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    async fn failing(pool: &SqlitePool, sql: &'static str) -> sqlx::Error {
        sqlx::query(sql).execute(pool).await.unwrap_err()
    }

    /// The curated tag value telemetry would receive for `error`.
    fn failure_of(error: &AppError) -> Option<&'static str> {
        error.diagnostic_tag().map(DiagnosticTag::value)
    }

    #[tokio::test]
    async fn uniqueness_rejections_are_conflicts() {
        let pool = memory_pool().await;
        for sql in [
            "INSERT INTO parent (id, name) VALUES (2, 'taken')",
            "INSERT INTO parent (id, name) VALUES (1, 'other')",
        ] {
            let error = from_sqlx(failing(&pool, sql).await);
            assert!(
                matches!(error, AppError::ConstraintViolation(_)),
                "{sql}: {error:?}"
            );
        }
    }

    /// SQLite reports these with an extended code (`SQLITE_CONSTRAINT_NOTNULL`,
    /// `SQLITE_CONSTRAINT_CHECK`); telemetry gets the primary one.
    #[tokio::test]
    async fn not_null_and_check_violations_stay_internal() {
        let pool = memory_pool().await;
        for sql in [
            "INSERT INTO parent (id, name) VALUES (3, NULL)",
            "INSERT INTO parent (id, name) VALUES (4, '')",
        ] {
            let error = from_sqlx(failing(&pool, sql).await);
            assert!(
                matches!(error, AppError::DatabaseError(_)),
                "{sql}: {error:?}"
            );
            assert_eq!(failure_of(&error), Some("SQLITE_CONSTRAINT"), "{sql}");
        }
    }

    #[tokio::test]
    async fn other_database_errors_stay_internal() {
        let pool = memory_pool().await;
        let error = from_sqlx(failing(&pool, "SELECT * FROM missing_table").await);
        assert!(matches!(error, AppError::DatabaseError(_)), "{error:?}");
        assert_eq!(failure_of(&error), Some("SQLITE_ERROR"));
        let error = from_sqlx(sqlx::Error::RowNotFound);
        assert!(matches!(error, AppError::DatabaseError(_)), "{error:?}");
        assert_eq!(failure_of(&error), Some("row_not_found"));
    }

    #[test]
    fn pool_timeout_is_busy() {
        let error = from_sqlx(sqlx::Error::PoolTimedOut);
        assert!(matches!(error, AppError::DatabaseBusy(_)), "{error:?}");
        assert_eq!(failure_of(&error), Some("pool_timed_out"));
    }

    #[tokio::test]
    async fn a_held_write_lock_is_busy() {
        let dir = tempfile::tempdir().unwrap();
        let options = SqliteConnectOptions::new()
            .filename(dir.path().join("busy.db"))
            .create_if_missing(true)
            .busy_timeout(Duration::ZERO);
        let holder = SqlitePool::connect_with(options.clone()).await.unwrap();
        sqlx::query("CREATE TABLE t (id INTEGER)")
            .execute(&holder)
            .await
            .unwrap();
        let mut lock = holder.begin().await.unwrap();
        sqlx::query("INSERT INTO t (id) VALUES (1)")
            .execute(&mut *lock)
            .await
            .unwrap();

        let contender = SqlitePool::connect_with(options).await.unwrap();
        let error = from_sqlx(failing(&contender, "INSERT INTO t (id) VALUES (2)").await);
        assert!(matches!(error, AppError::DatabaseBusy(_)), "{error:?}");
        assert_eq!(failure_of(&error), Some("SQLITE_BUSY"));
        lock.rollback().await.unwrap();
    }

    #[tokio::test]
    async fn a_write_to_a_read_only_database_is_internal() {
        let dir = tempfile::tempdir().unwrap();
        let options = SqliteConnectOptions::new()
            .filename(dir.path().join("read-only.db"))
            .create_if_missing(true);
        let writer = SqlitePool::connect_with(options.clone()).await.unwrap();
        sqlx::query("CREATE TABLE t (id INTEGER)")
            .execute(&writer)
            .await
            .unwrap();
        writer.close().await;

        let reader = SqlitePool::connect_with(options.read_only(true))
            .await
            .unwrap();
        let error = from_sqlx(failing(&reader, "INSERT INTO t (id) VALUES (1)").await);
        assert!(matches!(error, AppError::DatabaseError(_)), "{error:?}");
        assert_eq!(failure_of(&error), Some("SQLITE_READONLY"));
    }

    #[test]
    fn a_reworded_detail_keeps_its_origin_and_failure() {
        let line = line!() + 1;
        let detail = DatabaseDetail::of(DatabaseFailure::APP, "no rows");
        let detail = detail.map(|message| format!("{message}; ctx"));
        assert_eq!(detail.to_string(), "no rows; ctx");
        assert_eq!(format!("{detail:?}"), "\"no rows; ctx\"");
        assert_eq!(detail.failure(), DatabaseFailure::APP);
        let frame = detail.origin().frame().expect("service source frame");
        assert_eq!(
            (frame.filename.as_str(), frame.lineno),
            ("src/error/database.rs", line)
        );
    }
}
