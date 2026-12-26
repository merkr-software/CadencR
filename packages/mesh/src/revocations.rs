//! `mesh_revocations`: the revocations every machine holds and exchanges.
//!
//! Merge rule, the same on every machine so they converge whatever the order
//! of syncs: keep the latest `revoked_at` and the latest `lifted_at`; a
//! subject is revoked while it was never lifted or was revoked again since
//! (a tie is a revocation: revocation wins). Device revocations are never
//! lifted.
//!
//! What a peer sends is checked first: timestamps must be RFC 3339 (stored
//! in one spelling, since they compare as text, and otherwise as sent, so
//! every machine holds the same values); a lift stamped more than
//! [`MAX_LIFT_LEAD`] ahead of this clock is dropped, so no lift can outrank
//! revocations made later; a machine says nothing about its own unpairing.
//! A revocation stamped ahead only keeps its subject revoked longer.

use std::collections::HashMap;

use axum::http::StatusCode;
use chrono::{DateTime, SecondsFormat, TimeDelta, Utc};
use sqlx::SqlitePool;

use super::wire::{RevocationKind, RevocationRecord};
use crate::error::AppError;
use crate::shared::cross_machine_id::is_canonical_uuid;

/// How far ahead of this clock a received lift may be stamped (clock drift
/// between machines); a lift further ahead is dropped.
const MAX_LIFT_LEAD: TimeDelta = TimeDelta::minutes(5);

/// RFC 3339 UTC with milliseconds: sorts as text in time order.
pub fn now_stamp() -> String {
    stamp(Utc::now())
}

pub fn stamp(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// A stamp for a change that replaces one stamped `held`: `now`, or just
/// after `held` when this clock runs behind the machine that stamped it.
pub fn stamp_after(held: &str, now: DateTime<Utc>) -> Result<String, AppError> {
    let after = DateTime::parse_from_rfc3339(held)
        .map_err(|error| AppError::internal(format!("stored mesh time unreadable: {error}")))?
        .with_timezone(&Utc)
        + TimeDelta::milliseconds(1);
    Ok(stamp(now.max(after)))
}

/// Whether a record with these timestamps revokes its subject.
pub fn is_effective(revoked_at: &str, lifted_at: Option<&str>) -> bool {
    lifted_at.is_none_or(|lifted| revoked_at >= lifted)
}

/// SQL: the machine whose id is in `column` is not unpaired (the same rule
/// as [`is_effective`]).
pub fn node_not_revoked_sql(column: &str) -> String {
    format!(
        "NOT EXISTS (SELECT 1 FROM mesh_revocations r WHERE r.kind = 'node' \
         AND r.subject = {column} AND (r.lifted_at IS NULL OR r.revoked_at >= r.lifted_at))"
    )
}

fn effective(record: &RevocationRecord) -> bool {
    is_effective(&record.revoked_at, record.lifted_at.as_deref())
}

type Row = (RevocationKind, String, String, Option<String>, String);

fn record((kind, subject, revoked_at, lifted_at, origin_node_id): Row) -> RevocationRecord {
    RevocationRecord {
        kind,
        subject,
        revoked_at,
        lifted_at,
        origin_node_id,
    }
}

pub async fn list(pool: &SqlitePool) -> Result<Vec<RevocationRecord>, AppError> {
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT kind, subject, revoked_at, lifted_at, origin_node_id FROM mesh_revocations \
         ORDER BY kind, subject",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(record).collect())
}

pub async fn get(
    pool: &SqlitePool,
    kind: RevocationKind,
    subject: &str,
) -> Result<Option<RevocationRecord>, AppError> {
    let row: Option<Row> = sqlx::query_as(
        "SELECT kind, subject, revoked_at, lifted_at, origin_node_id FROM mesh_revocations \
         WHERE kind = ? AND subject = ?",
    )
    .bind(kind)
    .bind(subject)
    .fetch_optional(pool)
    .await?;
    Ok(row.map(record))
}

pub async fn is_revoked(
    pool: &SqlitePool,
    kind: RevocationKind,
    subject: &str,
) -> Result<bool, AppError> {
    Ok(get(pool, kind, subject)
        .await?
        .is_some_and(|record| effective(&record)))
}

/// Every stored record, by kind and subject.
pub type Stored = HashMap<(RevocationKind, String), RevocationRecord>;

pub async fn stored(pool: &SqlitePool) -> Result<Stored, AppError> {
    Ok(list(pool)
        .await?
        .into_iter()
        .map(|record| ((record.kind, record.subject.clone()), record))
        .collect())
}

/// A record whose merge changes what this machine holds.
#[derive(Debug, Clone, PartialEq)]
pub struct Change {
    pub record: RevocationRecord,
    /// The subject was not revoked here before this merge.
    pub newly_effective: bool,
}

/// Merge what `sender` sent into `stored`, in memory: the records that
/// change, with their merged values. Nothing is written: the caller applies
/// the new revocations, then [`store`]s the changes, so a failure leaves the
/// record to merge again on the next sync.
pub fn plan(
    stored: &mut Stored,
    incoming: &[RevocationRecord],
    sender: &str,
    now: DateTime<Utc>,
) -> Result<Vec<Change>, AppError> {
    let mut touched: Vec<((RevocationKind, String), bool)> = Vec::new();
    for record in incoming {
        if record.kind == RevocationKind::Node && record.subject == sender {
            // Its own unpairing is for the other machines to tell.
            continue;
        }
        let record = checked(record, now)?;
        let key = (record.kind, record.subject.clone());
        let before = stored.get(&key);
        let merged = before.map_or_else(|| record.clone(), |held| combine(held, &record));
        if before == Some(&merged) {
            continue;
        }
        if !touched.iter().any(|(seen, _)| *seen == key) {
            touched.push((key.clone(), before.is_some_and(effective)));
        }
        stored.insert(key, merged);
    }
    Ok(touched
        .into_iter()
        .map(|(key, was)| {
            let record = stored[&key].clone();
            Change {
                newly_effective: !was && effective(&record),
                record,
            }
        })
        .collect())
}

fn combine(held: &RevocationRecord, incoming: &RevocationRecord) -> RevocationRecord {
    let newer = incoming.revoked_at > held.revoked_at;
    RevocationRecord {
        kind: held.kind,
        subject: held.subject.clone(),
        revoked_at: held.revoked_at.clone().max(incoming.revoked_at.clone()),
        lifted_at: held.lifted_at.clone().max(incoming.lifted_at.clone()),
        origin_node_id: if newer {
            incoming.origin_node_id.clone()
        } else {
            held.origin_node_id.clone()
        },
    }
}

fn checked(record: &RevocationRecord, now: DateTime<Utc>) -> Result<RevocationRecord, AppError> {
    if !is_canonical_uuid(&record.subject) {
        return Err(invalid(
            &record.subject,
            "its subject is not a canonical id",
        ));
    }
    let lifted_at = match (record.kind, record.lifted_at.as_deref()) {
        (RevocationKind::Device, _) | (_, None) => None,
        (RevocationKind::Node, Some(lifted)) => {
            let at = parse_stamp(&record.subject, lifted)?;
            (at <= now + MAX_LIFT_LEAD).then(|| stamp(at))
        }
    };
    Ok(RevocationRecord {
        kind: record.kind,
        subject: record.subject.clone(),
        revoked_at: stamp(parse_stamp(&record.subject, &record.revoked_at)?),
        lifted_at,
        origin_node_id: record.origin_node_id.clone(),
    })
}

fn parse_stamp(subject: &str, text: &str) -> Result<DateTime<Utc>, AppError> {
    Ok(DateTime::parse_from_rfc3339(text)
        .map_err(|_| invalid(subject, "its timestamp is not RFC 3339"))?
        .with_timezone(&Utc))
}

fn invalid(subject: &str, why: &str) -> AppError {
    AppError::coded(
        StatusCode::BAD_REQUEST,
        "MESH_REVOCATION_INVALID",
        format!("Revocation of {subject} refused: {why}"),
    )
}

/// Write merged records. Each update only moves timestamps forward, so a
/// merge racing this one cannot be undone.
pub async fn store(pool: &SqlitePool, records: &[RevocationRecord]) -> Result<(), AppError> {
    if records.is_empty() {
        return Ok(());
    }
    let changed_at = now_stamp();
    let mut tx = pool.begin().await?;
    for record in records {
        sqlx::query(
            "INSERT INTO mesh_revocations \
                 (kind, subject, revoked_at, lifted_at, origin_node_id, changed_at) \
             VALUES (?, ?, ?, ?, ?, ?) \
             ON CONFLICT(kind, subject) DO UPDATE SET \
                 changed_at = excluded.changed_at, \
                 origin_node_id = CASE WHEN excluded.revoked_at > revoked_at \
                     THEN excluded.origin_node_id ELSE origin_node_id END, \
                 revoked_at = max(revoked_at, excluded.revoked_at), \
                 lifted_at = CASE \
                     WHEN lifted_at IS NULL THEN excluded.lifted_at \
                     WHEN excluded.lifted_at IS NULL THEN lifted_at \
                     ELSE max(lifted_at, excluded.lifted_at) END \
             WHERE excluded.revoked_at > revoked_at \
                OR coalesce(excluded.lifted_at, '') > coalesce(lifted_at, '')",
        )
        .bind(record.kind)
        .bind(&record.subject)
        .bind(&record.revoked_at)
        .bind(&record.lifted_at)
        .bind(&record.origin_node_id)
        .bind(&changed_at)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// How many revocations `peer` must still be told about: in force, about
/// another subject than itself, and changed here since the last sync it
/// acknowledged (`mesh_nodes.revocations_sent_at`). Records from before this
/// bookkeeping (`changed_at` NULL) are not counted.
pub async fn pending_for(pool: &SqlitePool, peer: &str) -> Result<i64, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT count(*) FROM mesh_revocations r JOIN mesh_nodes n ON n.id = ?1 \
         WHERE NOT (r.kind = 'node' AND r.subject = ?1) \
           AND (r.lifted_at IS NULL OR r.revoked_at >= r.lifted_at) \
           AND r.changed_at IS NOT NULL \
           AND (n.revocations_sent_at IS NULL OR r.changed_at >= n.revocations_sent_at)",
    )
    .bind(peer)
    .fetch_one(pool)
    .await?)
}

/// The record for a revocation made on this machine now. It outranks any
/// lift held here, even one stamped ahead of this clock.
pub async fn revocation_here(
    pool: &SqlitePool,
    kind: RevocationKind,
    subject: &str,
    self_id: &str,
) -> Result<RevocationRecord, AppError> {
    let now = now_stamp();
    let held = get(pool, kind, subject).await?;
    let lifted = held.as_ref().and_then(|held| held.lifted_at.clone());
    Ok(RevocationRecord {
        kind,
        subject: subject.to_string(),
        revoked_at: lifted.map_or(now.clone(), |lifted| lifted.max(now)),
        lifted_at: held.and_then(|held| held.lifted_at),
        origin_node_id: self_id.to_string(),
    })
}

/// Pairing with `node_id` again lifts an older unpairing (no-op otherwise),
/// just after it even when it was stamped ahead of this clock.
pub async fn lift_node(pool: &SqlitePool, node_id: &str, self_id: &str) -> Result<(), AppError> {
    let Some(held) = get(pool, RevocationKind::Node, node_id).await? else {
        return Ok(());
    };
    let lifted = stamp_after(&held.revoked_at, Utc::now())?;
    sqlx::query(
        "UPDATE mesh_revocations SET lifted_at = ?, origin_node_id = ?, changed_at = ? \
         WHERE kind = 'node' AND subject = ?",
    )
    .bind(&lifted)
    .bind(self_id)
    .bind(&lifted)
    .bind(node_id)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const N: &str = "8d6f7d0e-0c55-4f2a-9a43-6a0c2a8f0b11";
    const PHONE: &str = "2f0c9a43-1b6e-4c1d-8e2f-3a4b5c6d7e8f";
    const SENDER: &str = "5b7e1c2d-3f4a-4b5c-9d6e-7f8091a2b3c4";

    fn node(subject: &str, revoked_at: &str, lifted_at: Option<&str>) -> RevocationRecord {
        RevocationRecord {
            kind: RevocationKind::Node,
            subject: subject.into(),
            revoked_at: revoked_at.into(),
            lifted_at: lifted_at.map(str::to_string),
            origin_node_id: "origin".into(),
        }
    }

    /// Merge one record as a sync would; whether it newly revokes.
    async fn merge(pool: &SqlitePool, record: &RevocationRecord) -> bool {
        let mut held = stored(pool).await.unwrap();
        let changes = plan(&mut held, std::slice::from_ref(record), SENDER, Utc::now()).unwrap();
        let records: Vec<_> = changes.iter().map(|change| change.record.clone()).collect();
        store(pool, &records).await.unwrap();
        changes.iter().any(|change| change.newly_effective)
    }

    #[test]
    fn a_tie_between_revocation_and_lift_is_a_revocation() {
        let t = "2026-12-11T10:00:00.000Z";
        assert!(is_effective(t, None));
        assert!(is_effective(t, Some(t)));
        assert!(!is_effective(t, Some("2026-12-11T10:00:00.001Z")));
        assert!(is_effective("2026-12-11T10:00:01.000Z", Some(t)));
    }

    #[tokio::test]
    async fn merges_converge_whatever_the_order() {
        let a = node(N, "2026-12-11T10:00:00.000Z", None);
        let lifted = node(
            N,
            "2026-12-11T10:00:00.000Z",
            Some("2026-12-11T11:00:00.000Z"),
        );
        let again = node(N, "2026-12-11T12:00:00.000Z", None);
        let orders = [
            [a.clone(), lifted.clone(), again.clone()],
            [again.clone(), lifted.clone(), a.clone()],
            [lifted.clone(), again.clone(), a.clone()],
        ];
        for order in orders {
            let pool = crate::shared::test_query_plan::migrated_pool().await;
            for record in &order {
                merge(&pool, record).await;
            }
            let held = get(&pool, RevocationKind::Node, N).await.unwrap().unwrap();
            assert_eq!(held.revoked_at, "2026-12-11T12:00:00.000Z");
            assert_eq!(held.lifted_at.as_deref(), Some("2026-12-11T11:00:00.000Z"));
            assert!(is_revoked(&pool, RevocationKind::Node, N).await.unwrap());
        }
    }

    #[tokio::test]
    async fn merge_reports_only_new_revocations_and_devices_are_never_lifted() {
        let pool = crate::shared::test_query_plan::migrated_pool().await;
        let revoked = node(N, "2026-12-11T10:00:00.000Z", None);
        assert!(merge(&pool, &revoked).await);
        let mut held = stored(&pool).await.unwrap();
        assert!(
            plan(
                &mut held,
                std::slice::from_ref(&revoked),
                SENDER,
                Utc::now()
            )
            .unwrap()
            .is_empty(),
            "nothing to write for a record already held"
        );
        let lifted = node(
            N,
            "2026-12-11T10:00:00.000Z",
            Some("2026-12-11T10:30:00.000Z"),
        );
        assert!(!merge(&pool, &lifted).await);
        assert!(!is_revoked(&pool, RevocationKind::Node, N).await.unwrap());
        assert!(merge(&pool, &node(N, "2026-12-11T11:00:00.000Z", None)).await);

        let device = RevocationRecord {
            kind: RevocationKind::Device,
            lifted_at: Some("2026-12-11T12:00:00.000Z".into()),
            ..node(PHONE, "2026-12-11T10:00:00.000Z", None)
        };
        assert!(merge(&pool, &device).await);
        assert!(is_revoked(&pool, RevocationKind::Device, PHONE)
            .await
            .unwrap());
    }

    #[test]
    fn what_a_peer_sends_is_checked_and_no_lift_comes_from_the_future() {
        let now = Utc::now();
        let mut held = Stored::new();
        let ahead = node(N, "2026-12-11T12:00:00+02:00", Some("2999-01-01T00:00:00Z"));
        let change = plan(&mut held, &[ahead], SENDER, now).unwrap();
        assert_eq!(
            change[0].record.revoked_at, "2026-12-11T10:00:00.000Z",
            "one spelling"
        );
        assert_eq!(
            change[0].record.lifted_at, None,
            "a lift from the future is dropped"
        );
        let drift = stamp(now + TimeDelta::minutes(2));
        let change = plan(
            &mut held,
            &[node(N, "2026-12-11T10:00:00Z", Some(&drift))],
            SENDER,
            now,
        )
        .unwrap();
        assert_eq!(
            change[0].record.lifted_at,
            Some(drift),
            "small drift is kept as sent"
        );

        let error = plan(&mut held, &[node(N, "yesterday", None)], SENDER, now).unwrap_err();
        assert!(error.to_string().contains("RFC 3339"), "{error}");
        let upper = node(&N.to_uppercase(), "2026-12-11T10:00:00Z", None);
        let error = plan(&mut held, &[upper], SENDER, now).unwrap_err();
        assert!(error.to_string().contains("canonical"), "{error}");
    }

    #[test]
    fn a_machine_says_nothing_about_its_own_unpairing() {
        let mut held = Stored::new();
        let own = node(
            SENDER,
            "2026-12-11T10:00:00.000Z",
            Some("2026-12-11T11:00:00.000Z"),
        );
        assert!(plan(&mut held, &[own], SENDER, Utc::now())
            .unwrap()
            .is_empty());
    }

    #[tokio::test]
    async fn a_revocation_stamped_ahead_is_kept_as_sent_and_a_lift_still_answers_it() {
        let pool = crate::shared::test_query_plan::migrated_pool().await;
        // Unpaired by a machine whose clock runs ten minutes ahead.
        let ahead = node(N, &stamp(Utc::now() + TimeDelta::minutes(10)), None);
        assert!(merge(&pool, &ahead).await);
        lift_node(&pool, N, "me").await.unwrap();
        assert!(!is_revoked(&pool, RevocationKind::Node, N).await.unwrap());
        // The same record arrives again: nothing changes, the lift holds.
        assert!(!merge(&pool, &ahead).await);
        assert!(!is_revoked(&pool, RevocationKind::Node, N).await.unwrap());
    }

    #[tokio::test]
    async fn pairing_again_lifts_an_unpairing_and_unpairing_again_wins_whatever_the_clocks() {
        let pool = crate::shared::test_query_plan::migrated_pool().await;
        // Unpaired by a machine whose clock runs an hour ahead.
        let ahead = stamp(Utc::now() + TimeDelta::hours(1));
        store(&pool, &[node(N, &ahead, None)]).await.unwrap();
        assert!(is_revoked(&pool, RevocationKind::Node, N).await.unwrap());
        lift_node(&pool, N, "me").await.unwrap();
        assert!(!is_revoked(&pool, RevocationKind::Node, N).await.unwrap());

        let again = revocation_here(&pool, RevocationKind::Node, N, "me")
            .await
            .unwrap();
        assert!(is_effective(&again.revoked_at, again.lifted_at.as_deref()));
        store(&pool, &[again]).await.unwrap();
        assert!(is_revoked(&pool, RevocationKind::Node, N).await.unwrap());
        assert_eq!(list(&pool).await.unwrap().len(), 1);
    }
}
