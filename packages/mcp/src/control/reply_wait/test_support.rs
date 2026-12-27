//! Reply waits for the tests of the crates above, which end a responder's turn
//! in a running service.

use sqlx::SqlitePool;

/// `requester` waits for what `responder` answers to its message `request`,
/// already handed over. `kind` is how the two sessions are linked.
pub async fn armed_wait(
    pool: &SqlitePool,
    requester: i64,
    responder: i64,
    request: i64,
    kind: &str,
) {
    let mut tx = pool.begin().await.unwrap();
    super::insert_pending(&mut tx, requester, responder, request, kind)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    super::arm(pool, responder, request).await.unwrap();
}
